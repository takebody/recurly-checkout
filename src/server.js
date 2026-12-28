require('dotenv').config({ quiet: true })

const path = require('path')
const express = require('express')
const store = require('./db')
const svc = require('./recurlyService')
const { handleWebhook } = require('./webhooks')
const { contextMiddleware } = require('./apiLog')

const app = express()
const PORT = Number(process.env.PORT || 3000)
const flag = (v) => String(v).toLowerCase() === 'true'

// Recurly API 로그에 "어느 앱 요청에서 호출됐는지" 남기기 위한 컨텍스트
app.use(contextMiddleware)

// 웹훅은 서명 검증을 위해 raw body로 받는다 (json 파서보다 먼저 등록)
app.post('/webhooks/recurly', express.raw({ type: '*/*', limit: '1mb' }), handleWebhook)

app.use(express.json())
// dotfiles 허용: Apple Pay 도메인 인증 파일(.well-known)을 서빙하기 위함
app.use(express.static(path.join(__dirname, '..', 'public'), { dotfiles: 'allow', extensions: ['html'] }))

const api = express.Router()

api.get('/config', (req, res) => {
  res.json({
    publicKey: process.env.RECURLY_PUBLIC_KEY || '',
    currency: svc.CURRENCY,
    applePay: {
      enabled: flag(process.env.APPLE_PAY_ENABLED),
      country: process.env.APPLE_PAY_COUNTRY || 'US',
      label: process.env.APPLE_PAY_LABEL || 'Recurly Test Store'
    },
    paypal: {
      enabled: flag(process.env.PAYPAL_ENABLED),
      braintreeClientAuthorization: process.env.PAYPAL_BRAINTREE_CLIENT_AUTH || ''
    }
  })
})

api.get('/items', async (req, res) => res.json(await svc.listItems()))
api.get('/plans', async (req, res) => res.json(await svc.listPlans()))

// 카드 등록 (Billing Info / Wallet)
api.get('/billing-infos', async (req, res) => res.json(await svc.listBillingInfosByEmail(req.query.email)))
api.post('/billing-infos', async (req, res) => res.json(await svc.addBillingInfo(req.body)))
api.delete('/accounts/:accountId/billing-infos/:id', async (req, res) =>
  res.json(await svc.removeBillingInfo(req.params.accountId, req.params.id)))

api.post('/purchase', async (req, res) => res.json(await svc.purchaseItems(req.body)))
api.post('/subscribe', async (req, res) => res.json(await svc.subscribe(req.body)))

api.get('/subscriptions', (req, res) => res.json(store.listSubscriptions()))
api.get('/invoices', (req, res) => res.json(store.listInvoices()))

api.post('/subscriptions/:id/cancel', async (req, res) =>
  res.json(await svc.cancelSubscription(req.params.id)))
api.post('/subscriptions/:id/terminate', async (req, res) =>
  res.json(await svc.terminateSubscription(req.params.id, req.body?.refund)))
api.post('/subscriptions/:id/reactivate', async (req, res) =>
  res.json(await svc.reactivateSubscription(req.params.id)))

api.post('/invoices/:id/refund', async (req, res) =>
  res.json(await svc.refundInvoice(req.params.id, req.body?.amount)))
api.post('/invoices/:id/void', async (req, res) =>
  res.json(await svc.voidInvoice(req.params.id)))

api.post('/sync/:type/:id', async (req, res) => {
  await svc.sync(req.params.type, req.params.id)
  res.json({ ok: true })
})

api.get('/webhooks', (req, res) => res.json(store.listWebhookEvents()))

// Invoice · Transaction (Recurly에서 직접 조회)
api.get('/remote/invoices', async (req, res) => res.json(await svc.listRemoteInvoices(req.query)))
api.get('/remote/invoices/:id', async (req, res) => res.json(await svc.getInvoiceDetail(req.params.id)))
api.get('/remote/transactions', async (req, res) => res.json(await svc.listRemoteTransactions(req.query)))
api.get('/remote/transactions/:id', async (req, res) => res.json(await svc.getTransactionDetail(req.params.id)))

// Recurly API 요청/응답 로그
api.get('/api-logs', (req, res) => res.json(store.listApiLogs({
  limit: Math.min(Number(req.query.limit) || 200, 1000),
  q: req.query.q || null
})))
api.get('/api-logs/:id', (req, res) => {
  const log = store.getApiLog(Number(req.params.id))
  if (!log) return res.status(404).json({ error: { message: '로그가 없습니다.' } })
  res.json(log)
})
api.delete('/api-logs', (req, res) => {
  store.clearApiLogs()
  res.json({ ok: true })
})

app.use('/api', api)

// 에러 핸들러 (Express 5는 async 에러를 자동 전달)
app.use((err, req, res, _next) => {
  const status = err.status || err.getResponse?.()?.status || 500
  const body = svc.formatError(err)
  console.error(`[error] ${req.method} ${req.path} → ${status}`, body)
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: body })
})

app.listen(PORT, () => {
  console.log(`Recurly checkout 테스트 서버: http://localhost:${PORT}`)
  if (!process.env.RECURLY_PUBLIC_KEY) console.warn('[config] RECURLY_PUBLIC_KEY가 비어 있습니다.')
})
