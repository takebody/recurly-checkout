// Recurly API 요청/응답 로그 화면
(() => {
  const { api, toast, esc } = window.App
  const tbody = document.getElementById('logs')
  const qEl = document.getElementById('q')
  const open = new Map() // 펼친 행 id → 상세 데이터 (자동 새로고침 시 유지)

  function pretty (raw) {
    if (raw == null || raw === '') return '(없음)'
    try { return JSON.stringify(JSON.parse(raw), null, 2) } catch { return raw }
  }

  function statusBadge (l) {
    if (l.error) return '<span class="badge red">네트워크 오류</span>'
    const color = l.status >= 500 ? 'red' : l.status >= 400 ? 'orange' : 'green'
    return `<span class="badge ${color}">${esc(l.status)}</span>`
  }

  const size = n => n == null ? '-' : n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`
  const time = v => new Date(v).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'medium' })

  function detailHtml (d) {
    return `<div class="payload">
      <div><h4>Request · ${esc(d.method)} ${esc(d.path)}</h4><pre>${esc(pretty(d.request_body))}</pre></div>
      <div><h4>Response · ${d.error ? esc(d.error) : esc(d.status)}</h4><pre>${esc(pretty(d.response_body))}</pre></div>
    </div>`
  }

  async function load () {
    const q = qEl.value.trim()
    const logs = await api(`/api/api-logs?limit=300${q ? `&q=${encodeURIComponent(q)}` : ''}`)
    document.getElementById('count').textContent = `${logs.length}건`
    if (!logs.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty">기록된 API 호출이 없습니다. 결제·조회 등을 실행해 보세요.</td></tr>'
      return
    }
    tbody.innerHTML = logs.map(l => `
      <tr class="clickable" data-id="${l.id}">
        <td>${time(l.created_at)}</td>
        <td class="mono">${esc(l.app_request || '-')}</td>
        <td><span class="mono"><b>${esc(l.method)}</b> ${esc(l.path)}</span></td>
        <td>${statusBadge(l)}</td>
        <td>${l.duration_ms != null ? `${l.duration_ms} ms` : '-'}</td>
        <td>${size(l.request_size)} / ${size(l.response_size)}</td>
        <td class="mono hint">${esc(l.request_id || '-')}</td>
      </tr>
      ${open.has(l.id) ? `<tr class="detail-row" data-for="${l.id}"><td colspan="7">${detailHtml(open.get(l.id))}</td></tr>` : ''}`).join('')
  }

  tbody.addEventListener('click', async ev => {
    const tr = ev.target.closest('tr.clickable')
    if (!tr) return
    const id = Number(tr.dataset.id)
    if (open.has(id)) {
      open.delete(id)
      tbody.querySelector(`tr.detail-row[data-for="${id}"]`)?.remove()
      return
    }
    try {
      const d = await api(`/api/api-logs/${id}`)
      open.set(id, d)
      tr.insertAdjacentHTML('afterend', `<tr class="detail-row" data-for="${id}"><td colspan="7">${detailHtml(d)}</td></tr>`)
    } catch (e) {
      toast(e.message, true)
    }
  })

  document.getElementById('filter').addEventListener('submit', ev => { ev.preventDefault(); load() })
  document.getElementById('reload').addEventListener('click', () => load().then(() => toast('새로고침 완료')))
  document.getElementById('clear').addEventListener('click', async () => {
    if (!confirm('저장된 API 로그를 모두 삭제할까요? 되돌릴 수 없습니다.')) return
    await api('/api/api-logs', { method: 'DELETE' })
    open.clear()
    load()
    toast('로그를 비웠습니다.')
  })
  setInterval(() => { if (document.getElementById('auto').checked) load().catch(() => {}) }, 5000)
  load().catch(e => toast(e.message, true))
})()
