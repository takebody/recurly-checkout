// 공통 유틸
window.App = (() => {
  async function api (path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const e = new Error(data?.error?.message || `요청 실패 (${res.status})`)
      e.detail = data?.error
      throw e
    }
    return data
  }

  function money (amount, currency = 'USD') {
    if (amount == null) return '-'
    return new Intl.NumberFormat('ko-KR', { style: 'currency', currency }).format(amount)
  }

  function dt (v) {
    if (!v) return '-'
    return new Date(v).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })
  }

  let toastTimer
  function toast (msg, isError = false) {
    let el = document.getElementById('toast')
    if (!el) {
      el = document.createElement('div')
      el.id = 'toast'
      document.body.appendChild(el)
    }
    el.textContent = msg
    el.className = `show${isError ? ' err' : ''}`
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { el.className = '' }, 3500)
  }

  function esc (s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  }

  const STATE_COLORS = {
    active: 'green', paid: 'green', success: 'green', future: 'blue', in_trial: 'blue',
    canceled: 'orange', pending: 'orange', processing: 'orange', past_due: 'orange', open: 'orange',
    expired: 'red', failed: 'red', declined: 'red', voided: 'red', void: 'red', error: 'red'
  }
  function badge (state) {
    return `<span class="badge ${STATE_COLORS[state] || ''}">${esc(state || '-')}</span>`
  }

  // Billing Info 한 줄 표시 (카드 등록 · 결제 페이지 공용)
  function billingInfoHtml (b) {
    const exp = b.expMonth ? ` · 만료 ${String(b.expMonth).padStart(2, '0')}/${b.expYear}` : ''
    const method = b.type === 'credit_card'
      ? `${esc(b.cardType || 'Card')} ****${esc(b.lastFour || '')}${exp}`
      : esc(b.type || '결제수단')
    const flags = (b.primary ? ' <span class="badge green">primary</span>' : '') +
      (b.backup ? ' <span class="badge blue">backup</span>' : '')
    return `<div><div class="name mono">${esc(b.id)}${flags}</div>
      <div class="meta">${method} · ${esc([b.firstName, b.lastName].filter(Boolean).join(' '))}</div></div>`
  }

  function markNav () {
    const page = location.pathname.replace(/\.html$/, '').replace(/^\/$/, '/index')
    document.querySelectorAll('.sidebar nav a:not(.link)').forEach(a => {
      const href = a.getAttribute('href').replace(/\.html$/, '').replace(/^\/$/, '/index')
      if (href === page) a.classList.add('active')
    })
  }
  document.addEventListener('DOMContentLoaded', markNav)

  return { api, money, dt, toast, esc, badge, billingInfoHtml }
})()
