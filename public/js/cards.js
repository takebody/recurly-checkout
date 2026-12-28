// 카드 등록 페이지: Account의 Billing Info(Wallet) 조회 · 추가 · 삭제
(async () => {
  const { api, toast, esc, dt, billingInfoHtml } = window.App
  const emailEl = document.getElementById('email')
  const listEl = document.getElementById('billing-list')
  const accountEl = document.getElementById('account-info')
  const cardForm = document.getElementById('card-form')
  const addBtn = document.getElementById('add-card')
  const resultEl = document.getElementById('result')

  let account = null
  let busy = false

  const config = await api('/api/config').catch(e => { showResult(false, '설정 조회 실패', e); return null })
  if (!config) return
  if (!config.publicKey) return showResult(false, 'RECURLY_PUBLIC_KEY가 설정되지 않았습니다. .env를 확인하세요.')
  recurly.configure({ publicKey: config.publicKey })

  const elements = recurly.Elements()
  elements.CardElement({
    style: { fontSize: '15px', fontColor: '#1f2430', placeholder: { color: '#9ca3af' } }
  }).attach('#card-element')

  // 결제 페이지 등에서 ?email= 로 넘어온 경우 바로 조회
  const qsEmail = new URLSearchParams(location.search).get('email')
  if (qsEmail) {
    emailEl.value = qsEmail
    load()
  }

  document.getElementById('lookup-form').addEventListener('submit', ev => {
    ev.preventDefault()
    load()
  })

  // ---------- 조회 ----------
  async function load () {
    const email = emailEl.value.trim()
    if (!email) return toast('이메일을 입력하세요.', true)
    listEl.innerHTML = '<div class="empty">불러오는 중…</div>'
    try {
      const res = await api(`/api/billing-infos?email=${encodeURIComponent(email)}`)
      account = res.account
      renderAccount()
      renderList(res.billingInfos)
    } catch (e) {
      account = null
      listEl.innerHTML = `<div class="empty">조회 실패: ${esc(e.message)}</div>`
    }
  }

  function renderAccount () {
    if (!account) {
      accountEl.innerHTML = '이 이메일의 Account가 없습니다. 아래에서 카드를 등록하면 새 Account가 만들어집니다.'
      return
    }
    accountEl.innerHTML = `Account <span class="mono">${esc(account.code)}</span> (id <span class="mono">${esc(account.id)}</span>)` +
      (account.firstName || account.lastName ? ` · ${esc([account.firstName, account.lastName].filter(Boolean).join(' '))}` : '')
    if (account.firstName) document.getElementById('first_name').value = account.firstName
    if (account.lastName) document.getElementById('last_name').value = account.lastName
  }

  function renderList (infos) {
    if (!infos.length) {
      listEl.innerHTML = '<div class="empty">등록된 Billing Info가 없습니다.</div>'
      return
    }
    listEl.innerHTML = infos.map(b => `
      <div class="product billing" data-id="${esc(b.id)}">
        ${billingInfoHtml(b)}
        <div class="meta">${dt(b.createdAt)}</div>
        <button type="button" class="sm danger" data-action="delete">삭제</button>
      </div>`).join('')
    listEl.querySelectorAll('[data-action=delete]').forEach(btn => {
      const row = btn.closest('.billing')
      const info = infos.find(b => b.id === row.dataset.id)
      btn.addEventListener('click', () => confirmDelete(info))
    })
  }

  // ---------- 삭제 ----------
  const delDialog = document.getElementById('delete-dialog')
  let pendingDelete = null
  function confirmDelete (info) {
    pendingDelete = info
    document.getElementById('delete-text').innerHTML =
      `<span class="mono">${esc(info.id)}</span> (${esc(info.cardType || info.type)} ****${esc(info.lastFour || '')})를 Recurly에서 삭제합니다. 되돌릴 수 없습니다.`
    delDialog.showModal()
  }
  document.getElementById('delete-cancel').addEventListener('click', () => delDialog.close())
  document.getElementById('delete-confirm').addEventListener('click', async () => {
    delDialog.close()
    if (!pendingDelete || !account) return
    try {
      await api(`/api/accounts/${encodeURIComponent(account.id)}/billing-infos/${encodeURIComponent(pendingDelete.id)}`, { method: 'DELETE' })
      toast('Billing Info를 삭제했습니다.')
      showResult(true, `Billing Info ${pendingDelete.id} 삭제됨`)
      load()
    } catch (e) {
      showResult(false, '삭제 실패', e)
    }
  })

  // ---------- 추가 ----------
  cardForm.addEventListener('submit', ev => {
    ev.preventDefault()
    if (busy) return
    if (!emailEl.value.trim()) return toast('먼저 이메일을 입력하세요.', true)
    setBusy(true)
    recurly.token(elements, cardForm, (err, token) => {
      if (err) {
        setBusy(false)
        return showResult(false, '카드 토큰 생성 실패', err)
      }
      submit(token.id)
    })
  })

  async function submit (tokenId, threeDSecureActionResultTokenId) {
    setBusy(true)
    try {
      const res = await api('/api/billing-infos', {
        method: 'POST',
        body: {
          email: emailEl.value.trim(),
          firstName: document.getElementById('first_name').value.trim(),
          lastName: document.getElementById('last_name').value.trim(),
          primary: document.getElementById('primary').checked,
          tokenId,
          threeDSecureActionResultTokenId
        }
      })
      if (res.threeDSecureActionTokenId) return start3DS(res.threeDSecureActionTokenId, tokenId)
      showResult(true, `카드가 등록되었습니다: ${res.billingInfo.id}`, res)
      toast('카드를 등록했습니다.')
      load()
    } catch (e) {
      showResult(false, '카드 등록 실패', e)
    } finally {
      setBusy(false)
    }
  }

  // ---------- 3-D Secure ----------
  function start3DS (actionTokenId, tokenId) {
    const dialog = document.getElementById('three-ds-dialog')
    const container = document.getElementById('three-ds-container')
    container.innerHTML = ''
    const threeDSecure = recurly.Risk().ThreeDSecure({ actionTokenId })
    threeDSecure.on('error', err => {
      dialog.close()
      showResult(false, '3-D Secure 인증 실패', err)
    })
    threeDSecure.on('token', resultToken => {
      dialog.close()
      toast('3DS 인증 완료 - 카드 등록을 다시 요청합니다.')
      submit(tokenId, resultToken.id)
    })
    dialog.showModal()
    threeDSecure.attach(container)
  }
  document.getElementById('three-ds-cancel').addEventListener('click', () => {
    document.getElementById('three-ds-dialog').close()
    toast('3DS 인증을 취소했습니다.', true)
  })

  // ---------- 화면 ----------
  function setBusy (v) {
    busy = v
    addBtn.disabled = v
    addBtn.textContent = v ? '처리 중…' : '카드 등록'
  }

  function showResult (ok, title, data) {
    resultEl.className = `card result show ${ok ? 'ok' : 'err'}`
    let detail = data
    if (data instanceof Error || data?.message) {
      detail = { message: data.message, ...(data.detail || {}), ...(data.code ? { code: data.code } : {}), ...(data.fields ? { fields: data.fields } : {}) }
    }
    resultEl.innerHTML = `<h2>${ok ? '✅' : '❌'} ${esc(title)}</h2>
      ${detail ? `<pre>${esc(JSON.stringify(detail, null, 2))}</pre>` : ''}`
  }
})()
