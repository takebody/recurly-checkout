// Recurly API v3 연동 로직
const crypto = require('crypto')
const recurly = require('recurly')
const store = require('./db')

const CURRENCY = process.env.CURRENCY || 'USD'

if (!process.env.RECURLY_API_KEY) {
  console.warn('[recurly] RECURLY_API_KEY가 설정되지 않았습니다. .env를 확인하세요.')
}
const client = new recurly.Client(process.env.RECURLY_API_KEY || 'missing',
  process.env.RECURLY_REGION ? { region: process.env.RECURLY_REGION } : undefined)
// 모든 Recurly API 요청/응답을 api_logs에 기록
require('./apiLog').instrument(client)

function log (action, detail) {
  console.log(`[recurly] ${action}`, detail ?? '')
}

async function collect (pager) {
  const out = []
  for await (const r of pager.each()) out.push(r)
  return out
}

// ---------- 카탈로그 ----------
async function listItems () {
  const items = await collect(client.listItems({ params: { limit: 200, state: 'active' } }))
  return items
    .map(i => {
      const price = (i.currencies || []).find(c => c.currency === CURRENCY)
      return price && { code: i.code, name: i.name, description: i.description, unitAmount: price.unitAmount }
    })
    .filter(Boolean)
}

async function listPlans () {
  const plans = await collect(client.listPlans({ params: { limit: 200, state: 'active' } }))
  return plans
    .map(p => {
      const price = (p.currencies || []).find(c => c.currency === CURRENCY)
      return price && {
        code: p.code,
        name: p.name,
        unitAmount: price.unitAmount,
        setupFee: price.setupFee || 0,
        intervalUnit: p.intervalUnit,
        intervalLength: p.intervalLength,
        trialUnit: p.trialUnit,
        trialLength: p.trialLength
      }
    })
    .filter(Boolean)
}

// ---------- 계정 ----------
async function findAccountByEmail (email) {
  // 1) Recurly에서 이메일로 조회 (소스 오브 트루스)
  const pager = client.listAccounts({ params: { email, limit: 1 } })
  for await (const acc of pager.each()) return acc
  return null
}

function newAccountCode () {
  return `test-${crypto.randomBytes(6).toString('hex')}`
}

async function getOrCreateAccount ({ email, firstName, lastName }) {
  const existing = await findAccountByEmail(email)
  if (existing) return existing
  const code = newAccountCode()
  log('createAccount', { email, code })
  const account = await client.createAccount({ code, email, firstName, lastName })
  store.upsertAccount(account)
  return account
}

// ---------- Billing Info (Wallet) ----------
function summarizeBillingInfo (b) {
  const pm = b.paymentMethod || {}
  return {
    id: b.id,
    primary: !!b.primaryPaymentMethod,
    backup: !!b.backupPaymentMethod,
    type: pm.object || null,
    cardType: pm.cardType || null,
    lastFour: pm.lastFour || null,
    expMonth: pm.expMonth || null,
    expYear: pm.expYear || null,
    firstName: b.firstName,
    lastName: b.lastName,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt
  }
}

function summarizeAccount (a) {
  return a && { id: a.id, code: a.code, email: a.email, firstName: a.firstName, lastName: a.lastName }
}

async function listBillingInfosByEmail (email) {
  if (!email) throw Object.assign(new Error('이메일은 필수입니다.'), { status: 400 })
  const account = await findAccountByEmail(email)
  if (!account) return { account: null, billingInfos: [] }
  const infos = await collect(client.listBillingInfos(account.id, { params: { limit: 50 } }))
  return { account: summarizeAccount(account), billingInfos: infos.map(summarizeBillingInfo) }
}

async function addBillingInfo (input) {
  const { email, tokenId, threeDSecureActionResultTokenId, primary } = input
  if (!email) throw Object.assign(new Error('이메일은 필수입니다.'), { status: 400 })
  if (!tokenId) throw Object.assign(new Error('카드 토큰이 없습니다.'), { status: 400 })

  const account = await getOrCreateAccount(input)
  const body = buildBillingInfo({ tokenId, threeDSecureActionResultTokenId })
  if (primary) body.primaryPaymentMethod = true

  log('createBillingInfo', { accountId: account.id, primary: !!primary })
  try {
    const info = await client.createBillingInfo(account.id, body)
    return { ok: true, account: summarizeAccount(account), billingInfo: summarizeBillingInfo(info) }
  } catch (err) {
    const actionTokenId = extract3DS(err)
    if (actionTokenId) {
      log('3DS 인증 필요 (카드 등록)', actionTokenId)
      return { threeDSecureActionTokenId: actionTokenId }
    }
    throw err
  }
}

async function removeBillingInfo (accountId, billingInfoId) {
  log('removeABillingInfo', { accountId, billingInfoId })
  await client.removeABillingInfo(accountId, billingInfoId)
  return { ok: true }
}

// ---------- 결제 공통 ----------
function buildBillingInfo ({ tokenId, threeDSecureActionResultTokenId }) {
  const billingInfo = { tokenId }
  if (threeDSecureActionResultTokenId) {
    billingInfo.threeDSecureActionResultTokenId = threeDSecureActionResultTokenId
  }
  return billingInfo
}

async function saveCollection (collection, accountId) {
  const charge = collection?.chargeInvoice
  if (charge) {
    store.upsertInvoice(charge)
    accountId = accountId || charge.account?.id
  }
  for (const credit of collection?.creditInvoices || []) store.upsertInvoice(credit)
  if (accountId) {
    const account = await client.getAccount(accountId)
    store.upsertAccount(account)
  }
  return accountId
}

// 3DS가 필요한 경우 actionTokenId를 꺼낸다
function extract3DS (err) {
  return err?.transactionError?.threeDSecureActionTokenId || null
}

function formatError (err) {
  return {
    message: err?.transactionError?.message || err.message,
    type: err.type || err.name,
    code: err?.transactionError?.code,
    declineCode: err?.transactionError?.declineCode,
    params: err.params
  }
}

async function purchase (input, { lineItems, subscriptions }) {
  const { email, firstName, lastName, billingInfoId } = input
  if (!email) throw Object.assign(new Error('이메일은 필수입니다.'), { status: 400 })
  if (!input.tokenId && !billingInfoId) {
    throw Object.assign(new Error('결제수단(Billing Info 또는 토큰)이 없습니다.'), { status: 400 })
  }

  const existing = await findAccountByEmail(email)
  let account
  if (billingInfoId) {
    // 등록된 Billing Info(Wallet)로 결제: 해당 이메일 계정의 결제수단인지 확인
    if (!existing) throw Object.assign(new Error('이 이메일로 등록된 Account가 없습니다. 카드 등록 후 결제하세요.'), { status: 400 })
    await client.getABillingInfo(existing.id, billingInfoId)
    if (input.threeDSecureActionResultTokenId) {
      // 3DS Challenge 결과를 저장된 Billing Info에 반영한 뒤 재결제
      log('updateABillingInfo (3DS 결과 반영)', billingInfoId)
      await client.updateABillingInfo(existing.id, billingInfoId, {
        threeDSecureActionResultTokenId: input.threeDSecureActionResultTokenId
      })
    }
    account = { id: existing.id }
  } else {
    const billingInfo = buildBillingInfo(input)
    account = existing
      ? { id: existing.id, billingInfo }
      : { code: newAccountCode(), email, firstName, lastName, billingInfo }
  }

  const body = { currency: CURRENCY, account }
  if (billingInfoId) body.billingInfoId = billingInfoId
  if (lineItems) body.lineItems = lineItems
  if (subscriptions) body.subscriptions = subscriptions

  log('createPurchase', { email, existing: !!existing, billingInfoId, lineItems, subscriptions })
  try {
    const collection = await client.createPurchase(body)
    const accountId = await saveCollection(collection, existing?.id)
    return { collection, accountId }
  } catch (err) {
    const actionTokenId = extract3DS(err)
    if (actionTokenId) {
      log('3DS 인증 필요', actionTokenId)
      return { threeDSecureActionTokenId: actionTokenId }
    }
    throw err
  }
}

async function purchaseItems (input) {
  const items = (input.items || []).filter(i => i.code && Number(i.quantity) > 0)
  if (!items.length) throw Object.assign(new Error('Item을 선택하세요.'), { status: 400 })
  const lineItems = items.map(i => ({ itemCode: i.code, quantity: Number(i.quantity), currency: CURRENCY }))
  const result = await purchase(input, { lineItems })
  if (result.threeDSecureActionTokenId) return result
  return summarize(result.collection)
}

async function subscribe (input) {
  if (!input.planCode) throw Object.assign(new Error('Plan을 선택하세요.'), { status: 400 })
  const result = await purchase(input, { subscriptions: [{ planCode: input.planCode }] })
  if (result.threeDSecureActionTokenId) return result

  // 무료 체험 등으로 chargeInvoice가 없을 수 있으므로 계정의 구독 전체를 동기화
  const subs = []
  if (result.accountId) {
    for (const s of await collect(client.listAccountSubscriptions(result.accountId, { params: { limit: 50 } }))) {
      store.upsertSubscription(s)
      subs.push(s)
    }
  }
  const created = subs.find(s => result.collection?.chargeInvoice?.subscriptionIds?.includes(s.id)) ||
    subs.find(s => s.plan?.code === input.planCode)
  return {
    ...summarize(result.collection),
    subscription: created && {
      id: created.id, uuid: created.uuid, state: created.state, plan: created.plan?.name,
      currentPeriodEndsAt: created.currentPeriodEndsAt
    }
  }
}

function summarize (collection) {
  const inv = collection?.chargeInvoice
  return {
    ok: true,
    invoice: inv && {
      id: inv.id,
      number: inv.number,
      state: inv.state,
      total: inv.total,
      currency: inv.currency,
      transactions: (inv.transactions || []).map(t => ({ id: t.id, type: t.type, status: t.status, amount: t.amount }))
    }
  }
}

// ---------- 구독 관리 ----------
async function cancelSubscription (id) {
  log('cancelSubscription', id)
  const s = await client.cancelSubscription(id, { body: { timeframe: 'term_end' } })
  store.upsertSubscription(s)
  return s
}

async function terminateSubscription (id, refund = 'none') {
  if (!['full', 'partial', 'none'].includes(refund)) {
    throw Object.assign(new Error('refund는 full / partial / none 중 하나여야 합니다.'), { status: 400 })
  }
  log('terminateSubscription', { id, refund })
  const s = await client.terminateSubscription(id, { params: { refund } })
  store.upsertSubscription(s)
  // 환불로 생성된 크레딧 인보이스 등 계정 인보이스를 갱신
  if (s.account?.id) await syncAccountInvoices(s.account.id)
  return s
}

async function reactivateSubscription (id) {
  log('reactivateSubscription', id)
  const s = await client.reactivateSubscription(id)
  store.upsertSubscription(s)
  return s
}

// ---------- 인보이스 관리 ----------
async function refundInvoice (id, amount) {
  const inv = await client.getInvoice(id)
  const refundAmount = amount != null && amount !== '' ? Number(amount) : inv.refundableAmount
  if (!(refundAmount > 0)) throw Object.assign(new Error('환불 가능한 금액이 없습니다.'), { status: 400 })
  log('refundInvoice', { id, refundAmount })
  const credit = await client.refundInvoice(id, { type: 'amount', amount: refundAmount })
  store.upsertInvoice(credit)
  store.upsertInvoice(await client.getInvoice(id))
  return {
    creditInvoice: credit.number,
    // 미정산 거래는 Recurly가 refund 대신 void 처리한다
    transactions: (credit.transactions || []).map(t => ({ id: t.id, type: t.type, status: t.status, amount: t.amount }))
  }
}

async function voidInvoice (id) {
  log('voidInvoice', id)
  const inv = await client.voidInvoice(id)
  store.upsertInvoice(inv)
  return inv
}

async function syncAccountInvoices (accountId) {
  const invoices = await collect(client.listAccountInvoices(accountId, { params: { limit: 50 } }))
  invoices.forEach(store.upsertInvoice)
}

// ---------- Invoice · Transaction 조회 (Recurly에서 직접) ----------
async function firstPage (pager) {
  for await (const page of pager.eachPage()) return page
  return []
}

function listParams ({ limit, ...filters }) {
  const params = { limit: Math.min(Math.max(Number(limit) || 50, 1), 200), order: 'desc', sort: 'created_at' }
  for (const [k, v] of Object.entries(filters)) if (v != null && v !== '') params[k] = v
  return { params }
}

async function accountIdForEmail (email) {
  if (!email) return null
  const acc = await findAccountByEmail(email)
  if (!acc) throw Object.assign(new Error('이 이메일의 Account가 없습니다.'), { status: 404 })
  return acc.id
}

function paymentMethodText (pm) {
  if (!pm) return null
  if (pm.object === 'credit_card') {
    return `${pm.cardType || 'Card'} ****${pm.lastFour || ''}`
  }
  return pm.object || null
}

function summarizeTransaction (t) {
  return {
    id: t.id,
    uuid: t.uuid,
    type: t.type,
    origin: t.origin,
    status: t.status,
    success: t.success,
    amount: t.amount,
    currency: t.currency,
    paymentMethod: paymentMethodText(t.paymentMethod),
    billingInfoId: t.billingInfoId || null,
    account: t.account && { id: t.account.id, code: t.account.code, email: t.account.email },
    invoice: t.invoice && { id: t.invoice.id, number: t.invoice.number },
    statusMessage: t.statusMessage,
    gatewayMessage: t.gatewayMessage,
    gatewayReference: t.gatewayReference,
    createdAt: t.createdAt,
    collectedAt: t.collectedAt,
    voidedAt: t.voidedAt
  }
}

function summarizeInvoice (inv) {
  return {
    id: inv.id,
    number: inv.number,
    type: inv.type,
    origin: inv.origin,
    state: inv.state,
    total: inv.total,
    paid: inv.paid,
    balance: inv.balance,
    refundableAmount: inv.refundableAmount,
    currency: inv.currency,
    account: inv.account && { id: inv.account.id, code: inv.account.code, email: inv.account.email },
    subscriptionIds: inv.subscriptionIds || [],
    createdAt: inv.createdAt,
    closedAt: inv.closedAt
  }
}

async function listRemoteInvoices ({ email, limit, state, type } = {}) {
  const accountId = await accountIdForEmail(email)
  const opts = listParams({ limit, state, type })
  const pager = accountId ? client.listAccountInvoices(accountId, opts) : client.listInvoices(opts)
  return (await firstPage(pager)).map(summarizeInvoice)
}

async function listRemoteTransactions ({ email, limit, type, success } = {}) {
  const accountId = await accountIdForEmail(email)
  const opts = listParams({ limit, type, success })
  const pager = accountId ? client.listAccountTransactions(accountId, opts) : client.listTransactions(opts)
  return (await firstPage(pager)).map(summarizeTransaction)
}

// 상세: 요약 + 원본 리소스 JSON
function rawJson (resource) {
  return JSON.parse(JSON.stringify(resource, (k, v) => (k.startsWith('_') ? undefined : v)))
}

async function getInvoiceDetail (id) {
  const inv = await client.getInvoice(id)
  return {
    summary: summarizeInvoice(inv),
    lineItems: (inv.lineItems || []).map(li => ({
      id: li.id, type: li.type, description: li.description, quantity: li.quantity,
      unitAmount: li.unitAmount, amount: li.amount, state: li.state, origin: li.origin
    })),
    transactions: (inv.transactions || []).map(summarizeTransaction),
    raw: rawJson(inv)
  }
}

async function getTransactionDetail (id) {
  const t = await client.getTransaction(id)
  return { summary: summarizeTransaction(t), raw: rawJson(t) }
}

// ---------- 동기화 ----------
async function sync (type, id) {
  if (type === 'subscription') {
    const s = await client.getSubscription(id)
    store.upsertSubscription(s)
    return s
  }
  if (type === 'invoice') {
    const inv = await client.getInvoice(id)
    store.upsertInvoice(inv)
    return inv
  }
  throw Object.assign(new Error(`알 수 없는 타입: ${type}`), { status: 400 })
}

module.exports = {
  client,
  CURRENCY,
  listItems,
  listPlans,
  listBillingInfosByEmail,
  addBillingInfo,
  removeBillingInfo,
  purchaseItems,
  subscribe,
  cancelSubscription,
  terminateSubscription,
  reactivateSubscription,
  refundInvoice,
  voidInvoice,
  syncAccountInvoices,
  listRemoteInvoices,
  listRemoteTransactions,
  getInvoiceDetail,
  getTransactionDetail,
  sync,
  formatError
}
