/* MatirqGPT Unified Workstation — chat-embedded tool orchestration UI */
(function () {
  let H = null, api = null;
  const S = { attachments: [], status: null, running: false, view: 'steps' };
  const esc = s => H.esc(s);
  const time = t => t ? new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

  function init(helpers) {
    H = helpers; api = window.matirq;
    api?.onIntelEvent?.(e => {
      if (e?.type !== 'workstation') return;
      const log = document.getElementById('wsLog');
      if (log) {
        const row = document.createElement('div');
        row.className = 'ws-ev ' + (e.level || 'info');
        row.textContent = `[${time(e.t)}] ${String(e.msg || '').slice(0, 240)}`;
        log.prepend(row); while (log.children.length > 120) log.lastChild.remove();
      }
    });
  }
  const panelHtml = () => `<div class="ws-panel" id="wsPanel">
    <div class="ws-head"><div class="ws-brand">${H.icon('brain', 'icon sm')}<b>MatirqGPT Workstation</b><span class="ws-dot" id="wsDot"></span></div>
      <div class="ws-head-actions">
        <button class="ws-mini" id="wsMode" title="Увімкнути/вимкнути інтелектуальний режим">AI: ${H.state.settings.wsMode === false ? 'OFF' : 'ON'}</button>
        <button class="ws-mini" id="wsProject" title="Обрати робочу папку проєкту">📁 ${esc((H.state.settings.workDir || 'Проєкт').split(/[\\/]/).pop() || 'Проєкт')}</button>
        <button class="ws-mini" id="wsAttach" title="Прикріпити файл">📎 Файл</button>
        <button class="ws-mini" id="wsHistory" title="Історія задач">🕘 Історія</button>
      </div></div>
    <div id="wsAttachments" class="ws-attachments"></div>
    <div id="wsLive" class="ws-live"></div>
    <div class="ws-log-wrap"><div class="ws-log-title">Живі логи</div><div id="wsLog" class="ws-log"></div></div>
  </div>`;

  function bindPanel(c) {
    const p = c.querySelector('#wsPanel'); if (!p) return;
    const mode = p.querySelector('#wsMode');
    if (mode) mode.onclick = async () => {
      H.state.settings.wsMode = H.state.settings.wsMode === false;
      mode.textContent = 'AI: ' + (H.state.settings.wsMode === false ? 'OFF' : 'ON');
      H.saveSettings?.();
      H.toast(H.state.settings.wsMode === false ? 'Класичний чат' : 'Інтелектуальний режим');
    };
    const proj = p.querySelector('#wsProject');
    if (proj) proj.onclick = async () => {
      const dir = await api.pickFolder(); if (!dir) return;
      H.state.settings.workDir = dir; H.saveSettings?.();
      proj.textContent = '📁 ' + (dir.split(/[\\/]/).pop() || dir);
      H.toast('Робочу папку обрано: ' + dir);
    };
    p.querySelector('#wsAttach').onclick = async () => {
      const file = await api.pickAnyFile(); if (!file) return;
      const r = await api.wsAttachRead({ file });
      if (!r.ok) return H.toast(r.error || 'Помилка читання файлу');
      S.attachments.push({ path: file, name: r.name, size: r.size, text: r.text, base64: r.base64 });
      renderAttachments(p); H.toast(`Прикріплено: ${r.name}`);
    };
    p.querySelector('#wsHistory').onclick = async () => {
      const r = await api.wsHistory({});
      const box = p.querySelector('#wsLive');
      box.innerHTML = `<h4>Історія задач</h4>${(r.history || []).length ? r.history.map(h => `<div class="ws-ev" data-hist="${esc(h.id)}">[${time(h.startedAt)}] ${esc(h.goal?.slice(0, 100))} — ${esc(h.report?.verdict || '—')}</div>`).join('') : '<div class="ws-empty">Історії поки немає</div>'}`;
    };
    // drag & drop files onto chat area
    const zone = c.querySelector('#chatScroll') || c;
    zone.ondragover = e => { e.preventDefault(); zone.classList.add('ws-drag'); };
    zone.ondragleave = () => zone.classList.remove('ws-drag');
    zone.ondrop = async e => {
      e.preventDefault(); zone.classList.remove('ws-drag');
      for (const f of [...(e.dataTransfer?.files || [])].slice(0, 5)) {
        try {
          const file = api.getFilePath ? api.getFilePath(f) : null;
          if (!file) continue;
          const r = await api.wsAttachRead({ file });
          if (r.ok) S.attachments.push({ path: file, name: r.name, size: r.size, text: r.text, base64: r.base64 });
        } catch {}
      }
      renderAttachments(p); H.toast('Файли додано');
      renderAttachments(p);
    };
    renderAttachments(p);
    refresh(true);
  }
  function renderAttachments(p) {
    const box = p.querySelector('#wsAttachments'); if (!box) return;
    box.innerHTML = S.attachments.map((a, i) => `<span class="ws-chip" data-rm="${i}">📎 ${esc(a.name)} <b>×</b></span>`).join('');
    box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { S.attachments.splice(+b.dataset.rm, 1); renderAttachments(p); });
  }
  function badge(s) {
    const cls = s === 'done' ? 'ok' : s === 'failed' ? 'bad' : s === 'running' ? 'run' : s === 'waiting' ? 'wait' : '';
    return `<span class="ws-badge ${cls}">${esc(s || 'queued')}</span>`;
  }
  function liveHtml(st) {
    if (!st || !st.goal) return `<div class="ws-empty">Напишіть задачу звичайною мовою — MatirqGPT сам вибере інструменти. Наприклад: «Уменьши размер игры, оптимизируй и подготовь Android APK».</div>`;
    const steps = (st.steps || []).map(s => `<details class="ws-step ${esc(s.status)}" data-step="${esc(s.id)}">
      <summary><span class="ws-step-n">${esc(s.name)}</span>${badge(s.status)}<span class="ws-risk">${esc(s.risk || '')}</span></summary>
      <div class="ws-step-body"><div class="ws-dim">${esc(s.reason || '')}</div>
      ${s.preview ? `<div class="ws-preview"><b>${esc(s.preview.title || 'Попередній перегляд')}</b>${(s.preview.lines || []).map(l => `<div>${esc(l)}</div>`).join('')}</div>` : ''}
      ${s.result?.summary ? `<div class="ws-result">${esc(s.result.summary)}</div>` : ''}
      ${s.error ? `<div class="ws-err">${esc(s.error)}</div>` : ''}
      ${s.status === 'failed' ? `<button class="ws-mini" data-wsretry="${esc(s.id)}">↻ Повторити</button>` : ''}
      ${s.status === 'waiting' ? `<button class="ws-mini ws-approve" data-wsapprove="${esc(s.id)}">✓ Дозволити</button>` : ''}
      ${s.result?.artifact ? `<button class="ws-mini" data-wsartifact="${esc(s.id)}">💾 Зберегти результат</button>` : ''}
      </div></details>`).join('');
    const results = (st.results || []).map(r => `<div class="ws-result-row"><b>${esc(r.name)}</b><span>${esc(String(r.summary || '').slice(0, 180))}</span>${r.artifact ? `<button class="ws-mini" data-wsartifact="${esc(r.stepId)}">💾</button>` : ''}</div>`).join('') || '<div class="ws-empty">Результатів поки немає</div>';
    const rep = st.report ? `<div class="ws-report"><b>Звіт: ${esc(st.report.verdict)}</b><button class="ws-mini" id="wsExport">📄 Експорт звіту</button></div>` : '';
    return `<div class="ws-goal">${esc(st.goal)}</div>
      <div class="ws-progress"><div class="ws-bar"><i style="width:${st.progress || 0}%"></i></div><span>${st.progress || 0}%</span></div>
      <div class="ws-controls"><button class="ws-mini" id="wsPauseBtn">⏸ Пауза</button><button class="ws-mini" id="wsResumeBtn">▶ Продовжити</button><button class="ws-mini" id="wsStopBtn">⏹ Стоп</button><span class="ws-dim">Активний інструмент: ${esc(st.activeTool || '—')}</span></div>
      ${st.modelPlan ? `<div class="ws-dim">🧠 Модель: ${esc(st.modelPlan.model || '—')} · ${esc(st.modelPlan.reason || '')}</div>` : ''}
      ${st.checkpoint ? `<div class="ws-dim">🛡 Checkpoint: ${esc(st.checkpoint.id || '')} (${st.checkpoint.files || 0} файлів)</div>` : ''}
      ${(st.unresolved || []).length ? `<div class="ws-err">Невирішено: ${st.unresolved.map(u => esc(u.title)).join(', ')}</div>` : ''}
      <h4>План і виконання</h4><div class="ws-steps">${steps}</div>
      <h4>Результати</h4>${results}${rep}`;
  }
  async function refresh(force = false) {
    if (!api || H.state.route !== 'chats') return;
    const r = await api.wsStatus().catch(() => null);
    if (!r?.ok) return;
    const st = r.status; S.status = st; S.running = !!st.running;
    const dot = document.getElementById('wsDot'); if (dot) dot.className = 'ws-dot ' + (st.running ? (st.paused ? 'paused' : 'on') : '');
    if (!force && st.events?.length === (S._lastEvents || 0) && st.progress === S._lastProgress) return;
    S._lastEvents = st.events?.length; S._lastProgress = st.progress;
    const live = document.getElementById('wsLive'); if (!live) return;
    live.innerHTML = liveHtml(st);
    bindControls(live);
  }
  function bindControls(live) {
    const pause = live.querySelector('#wsPauseBtn'); if (pause) pause.onclick = async () => H.toast((await api.wsPause()).ok ? 'Пауза' : 'Немає задачі');
    const resume = live.querySelector('#wsResumeBtn'); if (resume) resume.onclick = async () => H.toast((await api.wsResume()).ok ? 'Продовжено' : 'Немає задачі');
    const stop = live.querySelector('#wsStopBtn'); if (stop) stop.onclick = async () => H.toast((await api.wsStop()).ok ? 'Зупинено' : 'Немає задачі');
    const exp = live.querySelector('#wsExport'); if (exp) exp.onclick = async () => {
      const dest = await api.saveFile({ title: 'Звіт MatirqGPT', defaultPath: 'matirqhub-report', filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (!dest) return;
      const r = await api.wsExportReport({ dest }); H.toast(r.ok ? 'Звіт збережено' : r.error);
    };
    live.querySelectorAll('[data-wsapprove]').forEach(b => b.onclick = async () => { await api.wsApprove({ id: b.dataset.wsapprove }); H.toast('Дозволено'); refresh(true); });
    live.querySelectorAll('[data-wsretry]').forEach(b => b.onclick = async () => { await api.wsRetry({ id: b.dataset.wsretry }); H.toast('Повтор'); refresh(true); });
    live.querySelectorAll('[data-wsartifact]').forEach(b => b.onclick = async () => {
      const dest = await api.saveFile({ title: 'Зберегти результат', defaultPath: 'result', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!dest) return; const r = await api.wsSaveResult({ stepId: b.dataset.wsartifact, dest }); H.toast(r.ok ? 'Збережено' : r.error);
    });
  }
  async function handleSend(text) {
    if (S.running && !/^(так|yes|ок|дозвол|продовж)/i.test(text.trim())) {
      const r = await api.wsFollowup({ text });
      H.toast(r.ok ? 'Додано до поточної задачі' : r.error);
      return r;
    }
    const r = await api.wsAsk({ message: text, workDir: H.state.settings.workDir, attachments: S.attachments.map(a => a.path), llm: true });
    if (r.ok && r.answer) H.toast(String(r.answer).slice(0, 300));
    else if (r.ok) { S.attachments = []; H.toast(`MatirqGPT: план з ${r.steps} інструментів`); }
    else H.toast(r.error || 'Помилка');
    refresh(true); return r;
  }
  const isRunning = () => !!S.running;

  window.MHWorkstation = { init, panelHtml, bindPanel, refresh, handleSend, isRunning, attachments: () => S.attachments };
})();
