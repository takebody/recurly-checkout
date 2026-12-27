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
  const { email, firstName, lastName } = input
  if (!email) throw Object.assign(new Error('이메일은 필수입니다.'), { status: 400 })
  if (!input.tokenId) throw Object.assign(new Error('결제수단 토큰이 없습니다.'), { status: 400 })

  const existing = await findAccountByEmail(email)
  const billingInfo = buildBillingInfo(input)
  const account = existing
    ? { id: existing.id, billingInfo }
    : {
        code: `test-${crypto.randomBytes(6).toString('hex')}`,
        email,
        firstName,
        lastName,
        billingInfo
      }

  const body = { currency: CURRENCY, account }
  if (lineItems) body.lineItems = lineItems
  if (subscriptions) body.subscriptions = subscriptions

  log('createPurchase', { email, existing: !!existing, lineItems, subscriptions })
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
  purchaseItems,
  subscribe,
  cancelSubscription,
  terminateSubscription,
  reactivateSubscription,
  refundInvoice,
  voidInvoice,
  syncAccountInvoices,
  sync,
  formatError
}
