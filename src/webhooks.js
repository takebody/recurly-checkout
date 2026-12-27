// Recurly 웹훅 수신 · 서명 검증 · 처리
const crypto = require('crypto')
const store = require('./db')
const svc = require('./recurlyService')

const TOLERANCE_MS = 5 * 60 * 1000

/**
 * recurly-signature: "<timestamp(ms)>,<sig1>[,<sig2>]"
 * HMAC-SHA256(secret, `${timestamp}.${rawBody}`) (hex)
 * 키 교체 기간에는 RECURLY_WEBHOOK_SECRET에 쉼표로 여러 키를 넣을 수 있다.
 */
function verifySignature (header, rawBody, secrets) {
  if (!header) return { valid: false, reason: 'recurly-signature 헤더 없음' }
  const [timestamp, ...signatures] = header.split(',').map(s => s.trim())
  const ts = Number(timestamp)
  if (!Number.isFinite(ts)) return { valid: false, reason: '타임스탬프 형식 오류' }
  if (Math.abs(Date.now() - ts) > TOLERANCE_MS) return { valid: false, reason: '타임스탬프 허용 범위(5분) 초과' }

  for (const secret of secrets) {
    const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
    const expectedBuf = Buffer.from(expected, 'hex')
    const matched = signatures.some(sig => {
      const buf = Buffer.from(sig, 'hex')
      return buf.length === expectedBuf.length && crypto.timingSafeEqual(buf, expectedBuf)
    })
    if (matched) return { valid: true }
  }
  return { valid: false, reason: '서명 불일치' }
}

// 이벤트 객체 타입별로 Recurly API를 재조회해 로컬 상태를 갱신
async function processEvent (p) {
  const client = svc.client
  switch (p.object_type) {
    case 'subscription': {
      if (!p.uuid) return 'uuid 없음 - 건너뜀'
      const s = await client.getSubscription(`uuid-${p.uuid}`)
      store.upsertSubscription(s)
      return `subscription ${s.id} → ${s.state}`
    }
    case 'charge_invoice':
    case 'credit_invoice':
    case 'invoice': {
      if (!p.invoice_number) return 'invoice_number 없음 - 건너뜀'
      const inv = await client.getInvoice(`number-${p.invoice_number}`)
      store.upsertInvoice(inv)
      return `invoice #${inv.number} → ${inv.state}`
    }
    case 'payment':
    case 'credit_payment': {
      if (!p.uuid) return 'uuid 없음 - 건너뜀'
      if (p.object_type === 'credit_payment') return '크레딧 결제 - 로그만 저장'
      const t = await client.getTransaction(`uuid-${p.uuid}`)
      store.upsertTransaction(t)
      if (t.invoice?.id) store.upsertInvoice(await client.getInvoice(t.invoice.id))
      return `transaction ${t.id} (${t.type}) → ${t.status}`
    }
    case 'account': {
      if (!p.account_code) return 'account_code 없음 - 건너뜀'
      const a = await client.getAccount(`code-${p.account_code}`)
      store.upsertAccount(a)
      return `account ${a.code} 갱신`
    }
    default:
      return `처리 대상 아님 (${p.object_type})`
  }
}

async function handleWebhook (req, res) {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '')
  const secrets = (process.env.RECURLY_WEBHOOK_SECRET || '').split(',').map(s => s.trim()).filter(Boolean)

  let signatureValid = null
  if (secrets.length) {
    const result = verifySignature(req.get('recurly-signature'), rawBody, secrets)
    if (!result.valid) {
      console.warn(`[webhook] 서명 검증 실패: ${result.reason}`)
      return res.status(401).json({ error: result.reason })
    }
    signatureValid = true
  } else {
    console.warn('[webhook] RECURLY_WEBHOOK_SECRET 미설정 - 서명 검증 없이 수신합니다.')
  }

  let payload
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return res.status(400).json({ error: 'JSON 웹훅만 지원합니다.' })
  }

  const id = req.get('recurly-notification-id') || payload.id || crypto.randomUUID()
  const inserted = store.insertWebhookEvent({
    id,
    objectType: payload.object_type,
    eventType: payload.event_type,
    objectId: payload.uuid || payload.invoice_number?.toString() || payload.account_code || null,
    signatureValid,
    payload: rawBody
  })

  // 저장 후 즉시 200 응답 (Recurly 재시도 방지)
  res.status(200).json({ received: true, duplicate: !inserted })
  if (!inserted) {
    console.log(`[webhook] 중복 이벤트 무시: ${id}`)
    return
  }

  console.log(`[webhook] ${payload.object_type}.${payload.event_type} (${id})`)
  try {
    const result = await processEvent(payload)
    store.markWebhookProcessed(id, { result })
    console.log(`[webhook] 처리 완료: ${result}`)
  } catch (err) {
    store.markWebhookProcessed(id, { error: err.message })
    console.error(`[webhook] 처리 실패: ${err.message}`)
  }
}

module.exports = { handleWebhook, verifySignature }
