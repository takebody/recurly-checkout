// SQLite 저장소 (Node 내장 node:sqlite 사용)
const { DatabaseSync } = require('node:sqlite')
const fs = require('fs')
const path = require('path')

const dataDir = path.join(__dirname, '..', 'data')
fs.mkdirSync(dataDir, { recursive: true })

const db = new DatabaseSync(path.join(dataDir, 'app.db'))

db.exec(`
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  code TEXT,
  email TEXT,
  first_name TEXT,
  last_name TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  number TEXT,
  account_id TEXT,
  account_code TEXT,
  type TEXT,
  state TEXT,
  total REAL,
  refundable_amount REAL,
  currency TEXT,
  kind TEXT,
  description TEXT,
  raw_json TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  invoice_id TEXT,
  type TEXT,
  status TEXT,
  amount REAL,
  currency TEXT,
  payment_method TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  uuid TEXT,
  account_id TEXT,
  account_code TEXT,
  plan_code TEXT,
  plan_name TEXT,
  state TEXT,
  unit_amount REAL,
  currency TEXT,
  current_period_ends_at TEXT,
  canceled_at TEXT,
  expires_at TEXT,
  raw_json TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  object_type TEXT,
  event_type TEXT,
  object_id TEXT,
  signature_valid INTEGER,
  processed INTEGER DEFAULT 0,
  result TEXT,
  error TEXT,
  payload TEXT,
  received_at TEXT
);

-- Recurly API 요청/응답 로그 (Authorization 헤더는 저장하지 않음)
CREATE TABLE IF NOT EXISTS api_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT,
  app_request TEXT,
  method TEXT,
  path TEXT,
  status INTEGER,
  duration_ms INTEGER,
  request_id TEXT,
  error TEXT,
  request_body TEXT,
  response_body TEXT
);
`)

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null)
const now = () => new Date().toISOString()

// SDK 리소스를 JSON으로 안전하게 직렬화 (내부 필드 제외)
function toJson (obj) {
  return JSON.stringify(obj, (k, v) => (k.startsWith('_') ? undefined : v))
}

function upsertAccount (a) {
  if (!a?.id) return
  db.prepare(`
    INSERT INTO accounts (id, code, email, first_name, last_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET code=excluded.code, email=excluded.email,
      first_name=excluded.first_name, last_name=excluded.last_name
  `).run(a.id, a.code ?? null, a.email ?? null, a.firstName ?? null, a.lastName ?? null, iso(a.createdAt) ?? now())
}

function paymentMethodLabel (pm) {
  if (!pm) return null
  if (pm.object === 'credit_card') return `${pm.cardType || 'card'} ****${pm.lastFour || ''}`
  return pm.object || null
}

function upsertTransaction (t, invoiceId) {
  if (!t?.id) return
  db.prepare(`
    INSERT INTO transactions (id, invoice_id, type, status, amount, currency, payment_method, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, type=excluded.type,
      amount=excluded.amount, invoice_id=COALESCE(excluded.invoice_id, transactions.invoice_id)
  `).run(t.id, invoiceId ?? t.invoice?.id ?? null, t.type ?? null, t.status ?? null, t.amount ?? null,
    t.currency ?? null, paymentMethodLabel(t.paymentMethod), iso(t.createdAt) ?? now())
}

function upsertInvoice (inv) {
  if (!inv?.id) return
  const kind = inv.type === 'credit'
    ? 'refund'
    : (inv.subscriptionIds?.length ? 'subscription' : 'one_time')
  const description = (inv.lineItems || []).map(li => li.description).filter(Boolean).join(', ')
  db.prepare(`
    INSERT INTO invoices (id, number, account_id, account_code, type, state, total, refundable_amount,
      currency, kind, description, raw_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state, total=excluded.total,
      refundable_amount=excluded.refundable_amount, description=excluded.description,
      raw_json=excluded.raw_json, updated_at=excluded.updated_at
  `).run(inv.id, inv.number ?? null, inv.account?.id ?? null, inv.account?.code ?? null, inv.type ?? null,
    inv.state ?? null, inv.total ?? null, inv.refundableAmount ?? null, inv.currency ?? null, kind,
    description, toJson(inv), iso(inv.createdAt) ?? now(), now())
  for (const t of inv.transactions || []) upsertTransaction(t, inv.id)
}

function upsertSubscription (s) {
  if (!s?.id) return
  db.prepare(`
    INSERT INTO subscriptions (id, uuid, account_id, account_code, plan_code, plan_name, state, unit_amount,
      currency, current_period_ends_at, canceled_at, expires_at, raw_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state, unit_amount=excluded.unit_amount,
      current_period_ends_at=excluded.current_period_ends_at, canceled_at=excluded.canceled_at,
      expires_at=excluded.expires_at, raw_json=excluded.raw_json, updated_at=excluded.updated_at
  `).run(s.id, s.uuid ?? null, s.account?.id ?? null, s.account?.code ?? null, s.plan?.code ?? null,
    s.plan?.name ?? null, s.state ?? null, s.unitAmount ?? null, s.currency ?? null,
    iso(s.currentPeriodEndsAt), iso(s.canceledAt), iso(s.expiresAt), toJson(s), now())
}

function listSubscriptions () {
  return db.prepare(`
    SELECT s.*, a.email FROM subscriptions s LEFT JOIN accounts a ON a.id = s.account_id
    ORDER BY s.updated_at DESC
  `).all()
}

function listInvoices () {
  const invoices = db.prepare(`
    SELECT i.*, a.email FROM invoices i LEFT JOIN accounts a ON a.id = i.account_id
    ORDER BY i.created_at DESC
  `).all()
  const txStmt = db.prepare('SELECT * FROM transactions WHERE invoice_id = ? ORDER BY created_at')
  return invoices.map(({ raw_json: _raw, ...inv }) => ({ ...inv, transactions: txStmt.all(inv.id) }))
}

function findAccountByEmail (email) {
  return db.prepare('SELECT * FROM accounts WHERE lower(email) = lower(?)').get(email)
}

// 웹훅 이벤트 저장. 이미 받은 이벤트면 false 반환
function insertWebhookEvent (e) {
  const r = db.prepare(`
    INSERT OR IGNORE INTO webhook_events (id, object_type, event_type, object_id, signature_valid, payload, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(e.id, e.objectType ?? null, e.eventType ?? null, e.objectId ?? null,
    e.signatureValid === null ? null : (e.signatureValid ? 1 : 0), e.payload, now())
  return r.changes > 0
}

function markWebhookProcessed (id, { result = null, error = null }) {
  db.prepare('UPDATE webhook_events SET processed = ?, result = ?, error = ? WHERE id = ?')
    .run(error ? 0 : 1, result, error, id)
}

function listWebhookEvents (limit = 200) {
  return db.prepare('SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT ?').all(limit)
}

// ---------- API 로그 ----------
const API_LOG_KEEP = 2000

function insertApiLog (l) {
  db.prepare(`
    INSERT INTO api_logs (created_at, app_request, method, path, status, duration_ms, request_id, error,
      request_body, response_body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(l.createdAt, l.appRequest ?? null, l.method, l.path, l.status ?? null, l.durationMs ?? null,
    l.requestId ?? null, l.error ?? null, l.requestBody ?? null, l.responseBody ?? null)
  // 오래된 로그 정리
  db.prepare('DELETE FROM api_logs WHERE id <= (SELECT MAX(id) FROM api_logs) - ?').run(API_LOG_KEEP)
}

// 목록에는 본문 대신 크기만 내려준다 (상세 조회에서 본문 제공)
function listApiLogs ({ limit = 200, q } = {}) {
  const where = q ? 'WHERE path LIKE ? OR app_request LIKE ? OR request_id LIKE ?' : ''
  const args = q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []
  return db.prepare(`
    SELECT id, created_at, app_request, method, path, status, duration_ms, request_id, error,
      length(request_body) AS request_size, length(response_body) AS response_size
    FROM api_logs ${where} ORDER BY id DESC LIMIT ?
  `).all(...args, limit)
}

function getApiLog (id) {
  return db.prepare('SELECT * FROM api_logs WHERE id = ?').get(id)
}

function clearApiLogs () {
  db.prepare('DELETE FROM api_logs').run()
}

module.exports = {
  db,
  insertApiLog,
  listApiLogs,
  getApiLog,
  clearApiLogs,
  upsertAccount,
  upsertInvoice,
  upsertTransaction,
  upsertSubscription,
  listSubscriptions,
  listInvoices,
  findAccountByEmail,
  insertWebhookEvent,
  markWebhookProcessed,
  listWebhookEvents
}
