// 단건/구독 결제 페이지 (등록된 카드 Billing Info · PayPal · Apple Pay · 3-D Secure)
(async () => {
  const { api, money, toast, esc, billingInfoHtml } = window.App
  const MODE = document.body.dataset.mode // 'purchase' | 'subscribe'
  const form = document.getElementById('checkout-form')
  const resultEl = document.getElementById('result')
  const productList = document.getElementById('product-list')

  let config
  let catalog = []
  let busy = false
  let applePay = null
  let applePayTimer

  // ---------- 초기화 ----------
  try {
    config = await api('/api/config')
  } catch (e) {
    return showResult(false, '설정 조회 실패', e)
  }
  if (!config.publicKey) {
    return showResult(false, 'RECURLY_PUBLIC_KEY가 설정되지 않았습니다. .env를 확인하세요.')
  }
  recurly.configure({ publicKey: config.publicKey })

  // 등록된 카드(Billing Info) 목록: 이메일 입력 시 조회
  const emailEl = document.getElementById('email')
  const billingList = document.getElementById('billing-list')
  let billingInfos = []
  let loadedEmail = null
  emailEl.addEventListener('change', () => loadBillingInfos())
  document.getElementById('reload-billing').addEventListener('click', () => loadBillingInfos(true))
  document.getElementById('go-cards').addEventListener('click', ev => {
    const email = emailEl.value.trim()
    if (email) ev.currentTarget.href = `/cards.html?email=${encodeURIComponent(email)}`
  })

  // 결제수단 탭
  document.querySelectorAll('.tabs button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b === btn))
      document.querySelectorAll('.pane').forEach(p => p.classList.toggle('active', p.dataset.pane === btn.dataset.tab))
    })
  })

  await loadCatalog()
  setupPayPal()

  // ---------- 상품/Plan ----------
  async function loadCatalog () {
    try {
      catalog = await api(MODE === 'purchase' ? '/api/items' : '/api/plans')
    } catch (e) {
      productList.innerHTML = `<div class="empty">불러오기 실패: ${esc(e.message)}</div>`
      return
    }
    if (!catalog.length) {
      productList.innerHTML = `<div class="empty">${config.currency} 가격이 있는 활성 ${MODE === 'purchase' ? 'Item' : 'Plan'}이 없습니다.<br>Recurly Sandbox 관리자 화면에서 먼저 만들어 주세요.</div>`
      return
    }
    productList.innerHTML = catalog.map((p, i) => MODE === 'purchase'
      ? `<label class="product" data-idx="${i}">
          <input type="checkbox" class="pick">
          <div><div class="name">${esc(p.name)}</div><div class="meta mono">${esc(p.code)}</div></div>
          <input type="number" class="qty" min="1" value="1">
          <div class="price">${money(p.unitAmount, config.currency)}</div>
        </label>`
      : `<label class="product" data-idx="${i}">
          <input type="radio" name="plan" class="pick" ${i === 0 ? 'checked' : ''}>
          <div><div class="name">${esc(p.name)}</div>
            <div class="meta"><span class="mono">${esc(p.code)}</span> · ${intervalText(p)}${p.trialLength ? ` · 무료체험 ${p.trialLength}${unitText(p.trialUnit)}` : ''}${p.setupFee ? ` · 가입비 ${money(p.setupFee, config.currency)}` : ''}</div></div>
          <div></div>
          <div class="price">${money(p.unitAmount, config.currency)}</div>
        </label>`).join('')

    productList.addEventListener('change', onSelectionChange)
    productList.addEventListener('input', onSelectionChange)
    onSelectionChange()
  }

  // ---------- 등록된 카드 ----------
  async function loadBillingInfos (force = false) {
    const email = emailEl.value.trim()
    if (!email) {
      billingInfos = []
      loadedEmail = null
      billingList.innerHTML = '<div class="empty">이메일을 입력하면 등록된 카드를 불러옵니다.</div>'
      return
    }
    if (!force && email === loadedEmail) return
    billingList.innerHTML = '<div class="empty">불러오는 중…</div>'
    try {
      const res = await api(`/api/billing-infos?email=${encodeURIComponent(email)}`)
      loadedEmail = email
      billingInfos = res.billingInfos
    } catch (e) {
      billingList.innerHTML = `<div class="empty">조회 실패: ${esc(e.message)}</div>`
      return
    }
    if (!billingInfos.length) {
      billingList.innerHTML = `<div class="empty">이 이메일로 등록된 카드가 없습니다.<br>
        <a href="/cards.html?email=${encodeURIComponent(email)}">카드 등록 페이지에서 먼저 등록하세요 →</a></div>`
      return
    }
    // 기본(primary) 결제수단을 미리 선택
    const defaultId = (billingInfos.find(b => b.primary) || billingInfos[0]).id
    billingList.innerHTML = billingInfos.map(b => `
      <label class="product billing-pick${b.id === defaultId ? ' selected' : ''}">
        <input type="radio" name="billing_info" value="${esc(b.id)}" ${b.id === defaultId ? 'checked' : ''}>
        ${billingInfoHtml(b)}
      </label>`).join('')
  }
  billingList.addEventListener('change', () => {
    billingList.querySelectorAll('.product').forEach(el =>
      el.classList.toggle('selected', el.querySelector('input').checked))
  })

  function selectedBillingInfoId () {
    return billingList.querySelector('input[name=billing_info]:checked')?.value || null
  }

  function unitText (u) { return u === 'days' ? '일' : u === 'months' ? '개월' : (u || '') }
  function intervalText (p) { return `${p.intervalLength}${unitText(p.intervalUnit)}마다` }

  function selection () {
    return [...productList.querySelectorAll('.product')]
      .filter(el => el.querySelector('.pick').checked)
      .map(el => {
        const p = catalog[Number(el.dataset.idx)]
        const qty = MODE === 'purchase' ? Math.max(1, Number(el.querySelector('.qty').value) || 1) : 1
        return { ...p, quantity: qty }
      })
  }

  // 결제 금액 (구독은 첫 결제 기준: 무료체험이면 가입비만)
  function totalAmount () {
    return selection().reduce((sum, p) => {
      if (MODE === 'purchase') return sum + p.unitAmount * p.quantity
      return sum + (p.trialLength ? 0 : p.unitAmount) + (p.setupFee || 0)
    }, 0)
  }

  function onSelectionChange () {
    productList.querySelectorAll('.product').forEach(el =>
      el.classList.toggle('selected', el.querySelector('.pick').checked))
    const sel = selection()
    document.getElementById('summary-lines').innerHTML = sel.length
      ? sel.map(p => `<div class="line"><span>${esc(p.name)}${MODE === 'purchase' ? ` × ${p.quantity}` : ''}</span>
          <span>${money(MODE === 'purchase' ? p.unitAmount * p.quantity : p.unitAmount, config.currency)}</span></div>`).join('') +
        (MODE === 'subscribe' && sel[0]?.setupFee ? `<div class="line"><span>가입비</span><span>${money(sel[0].setupFee, config.currency)}</span></div>` : '') +
        (MODE === 'subscribe' && sel[0]?.trialLength ? '<div class="line hint"><span>무료체험 기간 동안 플랜 금액은 청구되지 않음</span></div>' : '')
      : '<div class="hint">상품을 선택하세요.</div>'
    document.getElementById('summary-total').textContent = sel.length ? money(totalAmount(), config.currency) : '-'
    scheduleApplePay()
  }

  // ---------- 결제 요청 ----------
  function validate () {
    if (!document.getElementById('email').value.trim()) throw new Error('이메일을 입력하세요.')
    if (!selection().length) throw new Error(MODE === 'purchase' ? 'Item을 선택하세요.' : 'Plan을 선택하세요.')
  }

  // payment: { tokenId } (PayPal/Apple Pay) 또는 { billingInfoId } (등록된 카드)
  async function submitToServer (payment, threeDSecureActionResultTokenId) {
    const sel = selection()
    const body = {
      email: emailEl.value.trim(),
      firstName: document.getElementById('first_name').value.trim(),
      lastName: document.getElementById('last_name').value.trim(),
      ...payment,
      threeDSecureActionResultTokenId
    }
    if (MODE === 'purchase') body.items = sel.map(p => ({ code: p.code, quantity: p.quantity }))
    else body.planCode = sel[0].code

    setBusy(true)
    try {
      const res = await api(MODE === 'purchase' ? '/api/purchase' : '/api/subscribe', { method: 'POST', body })
      if (res.threeDSecureActionTokenId) {
        return start3DS(res.threeDSecureActionTokenId, payment)
      }
      showResult(true, MODE === 'purchase' ? '결제가 완료되었습니다.' : '구독이 생성되었습니다.', res)
      toast('완료되었습니다.')
    } catch (e) {
      showResult(false, '결제 실패', e)
    } finally {
      setBusy(false)
    }
  }

  // 등록된 카드(Billing Info)로 결제
  form.addEventListener('submit', (ev) => {
    ev.preventDefault()
    if (busy) return
    try { validate() } catch (e) { return toast(e.message, true) }
    if (emailEl.value.trim() !== loadedEmail) {
      loadBillingInfos()
      return toast('등록된 카드를 불러왔습니다. 카드를 확인한 뒤 다시 결제하세요.', true)
    }
    const billingInfoId = selectedBillingInfoId()
    if (!billingInfoId) return toast('결제할 Billing Info를 선택하세요.', true)
    submitToServer({ billingInfoId })
  })

  // PayPal
  function setupPayPal () {
    const btn = document.getElementById('pay-paypal')
    const hint = document.getElementById('paypal-hint')
    if (!config.paypal.enabled) {
      btn.disabled = true
      hint.textContent = 'PayPal이 비활성화되어 있습니다. .env의 PAYPAL_ENABLED=true로 켜세요.'
      return
    }
    const paypal = config.paypal.braintreeClientAuthorization
      ? recurly.PayPal({ braintree: { clientAuthorization: config.paypal.braintreeClientAuthorization } })
      : recurly.PayPal({ display: { displayName: 'Recurly Test Store' } })
    paypal.on('error', err => showResult(false, 'PayPal 오류', err))
    paypal.on('cancel', () => toast('PayPal 결제가 취소되었습니다.', true))
    paypal.on('token', token => submitToServer({ tokenId: token.id }))
    btn.addEventListener('click', () => {
      try { validate() } catch (e) { return toast(e.message, true) }
      paypal.start()
    })
  }

  // Apple Pay: 금액이 바뀔 때마다 인스턴스를 다시 만든다
  function scheduleApplePay () {
    clearTimeout(applePayTimer)
    applePayTimer = setTimeout(setupApplePay, 300)
  }
  function setupApplePay () {
    const btn = document.getElementById('pay-applepay')
    const hint = document.getElementById('applepay-hint')
    btn.style.display = 'none'
    if (!config.applePay.enabled) {
      hint.textContent = 'Apple Pay가 비활성화되어 있습니다. .env의 APPLE_PAY_ENABLED=true로 켜세요.'
      return
    }
    if (!window.ApplePaySession || !ApplePaySession.canMakePayments()) {
      hint.textContent = '이 브라우저는 Apple Pay를 지원하지 않습니다. (HTTPS 도메인 + Safari/Apple 기기 필요)'
      return
    }
    const total = totalAmount()
    if (!(total > 0)) {
      hint.textContent = '결제 금액이 0보다 커야 Apple Pay를 사용할 수 있습니다.'
      return
    }
    hint.textContent = 'Apple Pay 준비 중…'
    applePay = recurly.ApplePay({
      country: config.applePay.country,
      currency: config.currency,
      label: config.applePay.label,
      total: total.toFixed(2)
    })
    const instance = applePay
    instance.on('ready', () => {
      if (instance !== applePay) return
      btn.style.display = 'block'
      hint.textContent = `결제 금액 ${money(total, config.currency)}`
    })
    instance.on('error', err => showResult(false, 'Apple Pay 오류', err))
    instance.on('cancel', () => toast('Apple Pay 결제가 취소되었습니다.', true))
    instance.on('token', token => submitToServer({ tokenId: token.id }))
  }
  document.getElementById('pay-applepay').addEventListener('click', () => {
    try { validate() } catch (e) { return toast(e.message, true) }
    applePay?.begin()
  })

  // ---------- 3-D Secure ----------
  function start3DS (actionTokenId, payment) {
    const dialog = document.getElementById('three-ds-dialog')
    const container = document.getElementById('three-ds-container')
    container.innerHTML = ''
    const risk = recurly.Risk()
    const threeDSecure = risk.ThreeDSecure({ actionTokenId })
    threeDSecure.on('error', err => {
      dialog.close()
      showResult(false, '3-D Secure 인증 실패', err)
    })
    threeDSecure.on('token', resultToken => {
      dialog.close()
      toast('3DS 인증 완료 - 결제를 다시 요청합니다.')
      submitToServer(payment, resultToken.id)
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
    document.getElementById('pay-card').disabled = v
    document.getElementById('pay-card').textContent = v ? '처리 중…' : (MODE === 'purchase' ? '결제하기' : '구독 시작하기')
  }

  function showResult (ok, title, data) {
    resultEl.className = `card result show ${ok ? 'ok' : 'err'}`
    let detail = data
    if (data instanceof Error || data?.message) {
      detail = { message: data.message, ...(data.detail || {}), ...(data.code ? { code: data.code } : {}), ...(data.fields ? { fields: data.fields } : {}) }
    }
    resultEl.innerHTML = `<h2>${ok ? '✅' : '❌'} ${esc(title)}</h2>
      ${ok ? '<a href="/admin.html">결제·구독 관리에서 보기 →</a>' : ''}
      ${detail ? `<pre>${esc(JSON.stringify(detail, null, 2))}</pre>` : ''}`
    resultEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
})()
