// 결제·구독 관리 화면
(() => {
  const { api, money, dt, toast, esc, badge } = window.App
  const subsEl = document.getElementById('subs')
  const invEl = document.getElementById('invoices')
  let invoices = []

  async function load () {
    const [subs, invs] = await Promise.all([api('/api/subscriptions'), api('/api/invoices')])
    invoices = invs
    renderSubs(subs)
    renderInvoices(invs)
  }

  function renderSubs (subs) {
    if (!subs.length) {
      subsEl.innerHTML = '<tr><td colspan="7" class="empty">구독이 없습니다. 구독결제 페이지에서 만들어 보세요.</td></tr>'
      return
    }
    subsEl.innerHTML = subs.map(s => {
      const actions = []
      if (['active', 'in_trial', 'future'].includes(s.state)) {
        actions.push(`<button class="sm warn" data-act="cancel" data-id="${s.id}">기간 말 취소</button>`)
      }
      if (s.state === 'canceled') {
        actions.push(`<button class="sm" data-act="reactivate" data-id="${s.id}">취소 철회</button>`)
      }
      if (['active', 'in_trial', 'canceled', 'future', 'paused'].includes(s.state)) {
        actions.push(`<button class="sm danger" data-act="terminate" data-id="${s.id}">즉시 해지</button>`)
      }
      actions.push(`<button class="sm" data-act="sync-sub" data-id="${s.id}">동기화</button>`)
      return `<tr>
        <td class="mono">${esc(s.id)}</td>
        <td>${esc(s.email || s.account_code || '-')}</td>
        <td>${esc(s.plan_name)}<div class="hint mono">${esc(s.plan_code)}</div></td>
        <td>${money(s.unit_amount, s.currency || 'USD')}</td>
        <td>${badge(s.state)}${s.state === 'canceled' && s.expires_at ? `<div class="hint">${dt(s.expires_at)} 만료 예정</div>` : ''}</td>
        <td>${dt(s.current_period_ends_at)}</td>
        <td><div class="actions">${actions.join('')}</div></td>
      </tr>`
    }).join('')
  }

  const KIND = { one_time: '단건', subscription: '구독', refund: '환불(크레딧)' }

  function renderInvoices (invs) {
    if (!invs.length) {
      invEl.innerHTML = '<tr><td colspan="9" class="empty">인보이스가 없습니다.</td></tr>'
      return
    }
    invEl.innerHTML = invs.map(i => {
      const actions = []
      if (i.type === 'charge' && i.refundable_amount > 0) {
        actions.push(`<button class="sm danger" data-act="refund" data-id="${i.id}">환불</button>`)
      }
      if (i.type === 'charge' && ['pending', 'processing', 'past_due', 'failed'].includes(i.state)) {
        actions.push(`<button class="sm danger" data-act="void" data-id="${i.id}">Void</button>`)
      }
      actions.push(`<button class="sm" data-act="sync-inv" data-id="${i.id}">동기화</button>`)
      const txs = (i.transactions || []).map(t =>
        `<div><span class="mono">${esc(t.type)}</span> ${badge(t.status)} ${money(t.amount, t.currency || i.currency)}
          ${t.payment_method ? `<span class="hint">${esc(t.payment_method)}</span>` : ''}</div>`).join('')
      return `<tr>
        <td class="mono">#${esc(i.number)}</td>
        <td>${KIND[i.kind] || esc(i.kind)}</td>
        <td>${esc(i.email || i.account_code || '-')}</td>
        <td>${esc(i.description || '-')}</td>
        <td>${money(i.total, i.currency)}</td>
        <td>${i.type === 'charge' ? money(i.refundable_amount, i.currency) : '-'}</td>
        <td>${badge(i.state)}</td>
        <td>${txs || '-'}</td>
        <td><div class="actions">${actions.join('')}</div></td>
      </tr>`
    }).join('')
  }

  function ask (dialog) {
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true })
      dialog.showModal()
    })
  }

  async function run (label, fn) {
    try {
      await fn()
      toast(`${label} 완료`)
    } catch (e) {
      toast(`${label} 실패: ${e.message}`, true)
      console.error(e.detail || e)
    } finally {
      await load()
    }
  }

  // 환불 다이얼로그: 부분 환불 선택 시에만 금액 입력 활성화
  const refundDialog = document.getElementById('refund-dialog')
  const refundAmount = document.getElementById('refund-amount')
  refundDialog.querySelectorAll('input[name=rtype]').forEach(r => r.addEventListener('change', () => {
    refundAmount.disabled = refundDialog.querySelector('input[name=rtype]:checked').value !== 'partial'
  }))

  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-act]')
    if (!btn) return
    const id = btn.dataset.id
    switch (btn.dataset.act) {
      case 'cancel':
        if (!confirm('현재 결제 기간이 끝나면 구독을 종료할까요? (기간 종료 전에는 취소를 철회할 수 있습니다)')) return
        return run('기간 말 취소', () => api(`/api/subscriptions/${id}/cancel`, { method: 'POST' }))
      case 'reactivate':
        return run('취소 철회', () => api(`/api/subscriptions/${id}/reactivate`, { method: 'POST' }))
      case 'terminate': {
        const dialog = document.getElementById('terminate-dialog')
        if (!(await ask(dialog))) return
        const refund = dialog.querySelector('input[name=refund]:checked').value
        return run('즉시 해지', () => api(`/api/subscriptions/${id}/terminate`, { method: 'POST', body: { refund } }))
      }
      case 'refund': {
        const inv = invoices.find(i => i.id === id)
        document.getElementById('refund-info').textContent =
          `인보이스 #${inv.number} · 환불 가능 금액 ${money(inv.refundable_amount, inv.currency)}`
        refundAmount.max = inv.refundable_amount
        refundAmount.value = ''
        if (!(await ask(refundDialog))) return
        const partial = refundDialog.querySelector('input[name=rtype]:checked').value === 'partial'
        if (partial && !(Number(refundAmount.value) > 0)) return toast('환불 금액을 입력하세요.', true)
        return run('환불', async () => {
          const res = await api(`/api/invoices/${id}/refund`, {
            method: 'POST', body: partial ? { amount: Number(refundAmount.value) } : {}
          })
          const types = (res.transactions || []).map(t => t.type).join(', ')
          if (types) toast(`크레딧 인보이스 #${res.creditInvoice} 생성 (${types})`)
        })
      }
      case 'void':
        if (!confirm('이 인보이스를 Void 처리할까요? 되돌릴 수 없습니다.')) return
        return run('Void', () => api(`/api/invoices/${id}/void`, { method: 'POST' }))
      case 'sync-sub':
        return run('동기화', () => api(`/api/sync/subscription/${id}`, { method: 'POST' }))
      case 'sync-inv':
        return run('동기화', () => api(`/api/sync/invoice/${id}`, { method: 'POST' }))
    }
  })

  document.getElementById('reload').addEventListener('click', () => load().then(() => toast('새로고침 완료')))
  load().catch(e => toast(e.message, true))
})()
