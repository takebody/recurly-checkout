// Recurly API 요청/응답(payload) 로깅
// SDK의 HTTP 어댑터를 감싸서 실제로 전송된 요청과 받은 원본 응답을 저장한다.
const { AsyncLocalStorage } = require('async_hooks')
const store = require('./db')

const MAX_BODY = 256 * 1024 // 본문 저장 한도 (초과분은 잘라냄)
const context = new AsyncLocalStorage()

function truncate (s) {
  if (s == null) return null
  const str = typeof s === 'string' ? s : String(s)
  return str.length > MAX_BODY ? `${str.slice(0, MAX_BODY)}\n…(truncated, ${str.length} bytes)` : str
}

// 어떤 앱 요청(예: POST /api/purchase)에서 발생한 Recurly 호출인지 기록하기 위한 미들웨어
function contextMiddleware (req, res, next) {
  context.run({ appRequest: `${req.method} ${req.originalUrl.split('?')[0]}` }, next)
}

function save (entry) {
  try {
    store.insertApiLog(entry)
  } catch (e) {
    console.error('[apiLog] 저장 실패', e.message)
  }
}

function instrument (client) {
  const adapter = client._httpAdapter
  const execute = adapter.execute.bind(adapter)
  adapter.execute = async (method, url, headers, body) => {
    const started = Date.now()
    const u = new URL(url)
    const base = {
      createdAt: new Date(started).toISOString(),
      appRequest: context.getStore()?.appRequest || null,
      method,
      path: u.pathname + u.search,
      requestBody: truncate(body) // Authorization 등 헤더는 저장하지 않음
    }
    try {
      const res = await execute(method, url, headers, body)
      save({
        ...base,
        status: res.statusCode,
        durationMs: Date.now() - started,
        requestId: res.headers?.['x-request-id'] || null,
        responseBody: truncate(res.body)
      })
      return res
    } catch (err) {
      save({ ...base, durationMs: Date.now() - started, error: err.message })
      throw err
    }
  }
}

module.exports = { instrument, contextMiddleware }
