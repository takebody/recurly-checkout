// 웹훅 로그 화면
(() => {
  const { api, dt, toast, esc } = window.App
  const tbody = document.getElementById('events')
  const open = new Set() // 펼친 원문 유지
  document.getElementById('endpoint').textContent = `${location.origin}/webhooks/recurly`

  function sigBadge (v) {
    if (v === 1) return '<span class="badge green">검증됨</span>'
    if (v === 0) return '<span class="badge red">실패</span>'
    return '<span class="badge orange">미검증</span>'
  }

  function pretty (raw) {
    try { return JSON.stringify(JSON.parse(raw), null, 2) } catch { return raw }
  }

  async function load () {
    const events = await api('/api/webhooks')
    document.getElementById('count').textContent = `${events.length}건`
    if (!events.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty">아직 받은 웹훅이 없습니다.</td></tr>'
      return
    }
    tbody.innerHTML = events.map(e => `<tr>
      <td>${dt(e.received_at)}</td>
      <td><b>${esc(e.object_type)}</b>.${esc(e.event_type)}<div class="hint mono">${esc(e.id)}</div></td>
      <td class="mono">${esc(e.object_id || '-')}</td>
      <td>${sigBadge(e.signature_valid)}</td>
      <td>${e.error ? '<span class="badge red">오류</span>' : e.processed ? '<span class="badge green">완료</span>' : '<span class="badge">대기</span>'}</td>
      <td>${esc(e.error || e.result || '-')}
        <details data-id="${esc(e.id)}" ${open.has(e.id) ? 'open' : ''}><summary>원문 JSON</summary><pre>${esc(pretty(e.payload))}</pre></details>
      </td>
    </tr>`).join('')
  }

  tbody.addEventListener('toggle', (ev) => {
    const d = ev.target
    if (d.tagName !== 'DETAILS') return
    d.open ? open.add(d.dataset.id) : open.delete(d.dataset.id)
  }, true)

  document.getElementById('reload').addEventListener('click', () => load().then(() => toast('새로고침 완료')))
  setInterval(() => { if (document.getElementById('auto').checked) load().catch(() => {}) }, 5000)
  load().catch(e => toast(e.message, true))
})()
