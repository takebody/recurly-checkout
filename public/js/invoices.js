// Invoice · Transaction 조회 화면 (Recurly에서 직접 조회)
(() => {
  const { api, money, dt, toast, esc, badge } = window.App
  const thead = document.getElementById('thead')
  const rows = document.getElementById('rows')
  const countEl = document.getElementById('count')
  const dialog = document.getElementById('detail')
  const detailTitle = document.getElementById('detail-title')
  const detailBody = document.getElementById('detail-body')
  const $ = id => document.getElementById(id)

  let tab = new URLSearchParams(location.search).get('tab') === 'transactions' ? 'transactions' : 'invoices'
  const qsEmail = new URLSearchParams(location.search).get('email')
  if (qsEmail) $('f-email').value = qsEmail

  // ---------- 탭 ----------
  function setTab (t) {
    tab = t
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t))
    document.querySelectorAll('[data-for]').forEach(el => { el.hidden = el.dataset.for !== t })
    load()
  }
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)))

  // ---------- 목록 ----------
  function query () {
    const p = new URLSearchParams()
    const email = $('f-email').value.trim()
    if (email) p.set('email', email)
    p.set('limit', $('f-limit').value)
    if (tab === 'invoices') {
      if ($('f-state').value) p.set('state', $('f-state').value)
      if ($('f-inv-type').value) p.set('type', $('f-inv-type').value)
    } else {
      if ($('f-tx-type').value) p.set('type', $('f-tx-type').value)
      if ($('f-success').value) p.set('success', $('f-success').value)
    }
    return p.toString()
  }

  async function load () {
    const cols = tab === 'invoices' ? 8 : 9
    thead.innerHTML = tab === 'invoices'
      ? '<tr><th>번호</th><th>유형</th><th>고객</th><th>합계</th><th>결제됨</th><th>환불 가능</th><th>상태</th><th>생성</th></tr>'
      : '<tr><th>Transaction ID</th><th>유형</th><th>고객</th><th>금액</th><th>결제수단</th><th>상태</th><th>Invoice</th><th>메시지</th><th>생성</th></tr>'
    rows.innerHTML = `<tr><td colspan="${cols}" class="empty">불러오는 중…</td></tr>`
    countEl.textContent = ''
    try {
      const list = await api(`/api/remote/${tab}?${query()}`)
      countEl.textContent = `${list.length}건 (최신순)`
      if (!list.length) {
        rows.innerHTML = `<tr><td colspan="${cols}" class="empty">조회 결과가 없습니다.</td></tr>`
        return
      }
      rows.innerHTML = list.map(tab === 'invoices' ? invoiceRow : transactionRow).join('')
    } catch (e) {
      rows.innerHTML = `<tr><td colspan="${cols}" class="empty">조회 실패: ${esc(e.message)}</td></tr>`
    }
  }

  const who = a => esc(a?.email || a?.code || '-')

  function invoiceRow (i) {
    return `<tr class="clickable" data-open="invoice" data-id="${esc(i.id)}">
      <td class="mono">#${esc(i.number)}<div class="hint">${esc(i.id)}</div></td>
      <td>${esc(i.type)}<div class="hint">${esc(i.origin || '')}</div></td>
      <td>${who(i.account)}</td>
      <td>${money(i.total, i.currency)}</td>
      <td>${money(i.paid, i.currency)}</td>
      <td>${i.type === 'charge' ? money(i.refundableAmount, i.currency) : '-'}</td>
      <td>${badge(i.state)}</td>
      <td>${dt(i.createdAt)}</td>
    </tr>`
  }

  function transactionRow (t) {
    return `<tr class="clickable" data-open="transaction" data-id="${esc(t.id)}">
      <td class="mono">${esc(t.id)}</td>
      <td>${esc(t.type)}<div class="hint">${esc(t.origin || '')}</div></td>
      <td>${who(t.account)}</td>
      <td>${money(t.amount, t.currency)}</td>
      <td>${esc(t.paymentMethod || '-')}${t.billingInfoId ? `<div class="hint mono">${esc(t.billingInfoId)}</div>` : ''}</td>
      <td>${badge(t.status)}</td>
      <td class="mono">${t.invoice ? `<a href="#" data-open="invoice" data-id="${esc(t.invoice.id)}">#${esc(t.invoice.number)}</a>` : '-'}</td>
      <td class="hint">${esc(t.statusMessage || t.gatewayMessage || '')}</td>
      <td>${dt(t.createdAt)}</td>
    </tr>`
  }

  // ---------- 상세 ----------
  function kv (pairs) {
    return `<dl class="kv">${pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v ?? '-'}</dd>`).join('')}</dl>`
  }
  function rawBlock (raw) {
    return `<details open><summary>원본 JSON</summary><pre>${esc(JSON.stringify(raw, null, 2))}</pre></details>`
  }

  async function openDetail (type, id) {
    detailTitle.textContent = type === 'invoice' ? 'Invoice 상세' : 'Transaction 상세'
    detailBody.innerHTML = '<div class="empty">불러오는 중…</div>'
    if (!dialog.open) dialog.showModal()
    try {
      const d = await api(`/api/remote/${type}s/${encodeURIComponent(id)}`)
      detailBody.innerHTML = type === 'invoice' ? invoiceDetail(d) : transactionDetail(d)
    } catch (e) {
      detailBody.innerHTML = `<div class="empty">조회 실패: ${esc(e.message)}</div>`
    }
  }

  function invoiceDetail ({ summary: s, lineItems, transactions, raw }) {
    return kv([
      ['번호', `<span class="mono">#${esc(s.number)}</span>`],
      ['ID', `<span class="mono">${esc(s.id)}</span>`],
      ['유형 / origin', `${esc(s.type)} / ${esc(s.origin)}`],
      ['상태', badge(s.state)],
      ['고객', who(s.account)],
      ['합계 / 결제됨 / 잔액', `${money(s.total, s.currency)} / ${money(s.paid, s.currency)} / ${money(s.balance, s.currency)}`],
      ['환불 가능', money(s.refundableAmount, s.currency)],
      ['구독', s.subscriptionIds.length ? `<span class="mono">${s.subscriptionIds.map(esc).join(', ')}</span>` : '-'],
      ['생성 / 마감', `${dt(s.createdAt)} / ${dt(s.closedAt)}`]
    ]) +
    `<h4>Line Items (${lineItems.length})</h4>
    <table class="mini"><thead><tr><th>유형</th><th>설명</th><th>수량</th><th>단가</th><th>금액</th><th>상태</th></tr></thead><tbody>
      ${lineItems.map(li => `<tr><td>${esc(li.type)}</td><td>${esc(li.description)}</td><td>${esc(li.quantity)}</td>
        <td>${money(li.unitAmount, s.currency)}</td><td>${money(li.amount, s.currency)}</td><td>${badge(li.state)}</td></tr>`).join('') ||
        '<tr><td colspan="6" class="empty">없음</td></tr>'}
    </tbody></table>
    <h4>Transactions (${transactions.length})</h4>
    <table class="mini"><thead><tr><th>ID</th><th>유형</th><th>금액</th><th>결제수단</th><th>상태</th><th>생성</th></tr></thead><tbody>
      ${transactions.map(t => `<tr><td class="mono"><a href="#" data-open="transaction" data-id="${esc(t.id)}">${esc(t.id)}</a></td>
        <td>${esc(t.type)}</td><td>${money(t.amount, t.currency)}</td><td>${esc(t.paymentMethod || '-')}</td>
        <td>${badge(t.status)}</td><td>${dt(t.createdAt)}</td></tr>`).join('') ||
        '<tr><td colspan="6" class="empty">없음</td></tr>'}
    </tbody></table>` +
    rawBlock(raw)
  }

  function transactionDetail ({ summary: t, raw }) {
    return kv([
      ['ID / UUID', `<span class="mono">${esc(t.id)} / ${esc(t.uuid)}</span>`],
      ['유형 / origin', `${esc(t.type)} / ${esc(t.origin)}`],
      ['상태', `${badge(t.status)} ${t.success ? '' : '<span class="hint">success=false</span>'}`],
      ['금액', money(t.amount, t.currency)],
      ['결제수단', `${esc(t.paymentMethod || '-')}${t.billingInfoId ? ` <span class="mono hint">${esc(t.billingInfoId)}</span>` : ''}`],
      ['고객', who(t.account)],
      ['Invoice', t.invoice ? `<a href="#" data-open="invoice" data-id="${esc(t.invoice.id)}" class="mono">#${esc(t.invoice.number)}</a>` : '-'],
      ['상태 메시지', esc(t.statusMessage)],
      ['게이트웨이', `${esc(t.gatewayMessage)}${t.gatewayReference ? ` <span class="mono hint">${esc(t.gatewayReference)}</span>` : ''}`],
      ['생성 / 수금 / Void', `${dt(t.createdAt)} / ${dt(t.collectedAt)} / ${dt(t.voidedAt)}`]
    ]) + rawBlock(raw)
  }

  document.addEventListener('click', ev => {
    const el = ev.target.closest('[data-open]')
    if (!el) return
    ev.preventDefault()
    ev.stopPropagation()
    openDetail(el.dataset.open, el.dataset.id)
  })
  $('detail-close').addEventListener('click', () => dialog.close())

  $('filter').addEventListener('submit', ev => { ev.preventDefault(); load() })
  $('reload').addEventListener('click', () => load().then(() => toast('새로고침 완료')))
  setTab(tab)
})()
