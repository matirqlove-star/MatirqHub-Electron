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
    <div class="ws-head">
      <div class="ws-brand">${H.icon('brain', 'icon sm')}<b>Task Monitor</b><span class="ws-dot" id="wsDot"></span><span class="ws-state" id="wsStatePill">Idle</span></div>
      <div class="ws-head-actions"><span class="ws-dim" id="wsTaskName"></span><button class="ws-mini" id="wsCollapse" title="Згорнути / розгорнути монітор">▾</button></div>
    </div>
    <div id="wsSummary" class="ws-summary"></div>
    <div class="ws-tabs" id="wsTabs">
      <button data-wstab="plan" class="${S.view === 'plan' ? 'on' : ''}">План</button>
      <button data-wstab="tools" class="${S.view === 'tools' ? 'on' : ''}">Інструменти AI</button>
      <button data-wstab="logs" class="${S.view === 'logs' ? 'on' : ''}">Логи</button>
      <button data-wstab="results" class="${S.view === 'results' ? 'on' : ''}">Результати</button>
    </div>
    <div id="wsLive" class="ws-live"></div>
  </div>`;

  function bindPanel(c) {
    const p = c.querySelector('#wsPanel'); if (!p) return;
    const collapse = p.querySelector('#wsCollapse');
    if (collapse) collapse.onclick = () => {
      const collapsed = p.classList.toggle('collapsed');
      collapse.textContent = collapsed ? '▸' : '▾';
    };
    p.querySelectorAll('[data-wstab]').forEach(b => b.onclick = () => {
      S.view = b.dataset.wstab;
      p.querySelectorAll('[data-wstab]').forEach(x => x.classList.toggle('on', x === b));
      window.Motion?.animateIn(document.getElementById('wsLive'), 'fade');
      refresh(true);
    });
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
      H.toast(`Файлів додано: ${S.attachments.length}`);
    };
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
  function stateLabel(st) {
    if (!st || !st.goal) return 'Idle';
    if (st.paused) return 'Paused';
    if (st.approval) return 'Waiting';
    if (st.running) return 'Running';
    if (st.report) return st.report.verdict === 'Виконано' ? 'Completed' : 'Failed';
    return 'Planning';
  }
  function summaryHtml(st) {
    if (!st || !st.goal) return '';
    const done = st.steps?.filter(x => x.status === 'done').length || 0;
    const next = st.steps?.find(x => x.status === 'queued' || x.status === 'waiting');
    return `<div class="ws-progress"><div class="ws-bar"><i style="width:${st.progress || 0}%"></i></div><span>${st.progress || 0}%</span></div>
      <div class="ws-controls"><button class="ws-mini" id="wsPauseBtn">⏸</button><button class="ws-mini" id="wsResumeBtn">▶</button><button class="ws-mini" id="wsStopBtn">⏹</button>
      <span class="ws-dim">${done}/${st.steps?.length || 0} · ${esc(st.activeTool || (next ? 'Далі: ' + next.name : '—'))}</span></div>`;
  }
  function stepDetails(s, withHeader = true) {
    return `${withHeader ? `<div class="ws-tools-name">${esc(s.name)} ${badge(s.status)}</div>` : ''}
      <div class="ws-step-body"><div class="ws-dim">${esc(s.reason || '')}</div>
      ${s.preview ? `<div class="ws-preview"><b>${esc(s.preview.title || 'Попередній перегляд')}</b>${(s.preview.lines || []).map(l => `<div>${esc(l)}</div>`).join('')}</div>` : ''}
      ${s.result?.summary ? `<div class="ws-result">${esc(s.result.summary)}</div>` : ''}
      ${s.error ? `<div class="ws-err">${esc(s.error)}</div>` : ''}
      ${s.status === 'failed' ? `<button class="ws-mini" data-wsretry="${esc(s.id)}">↻ Повторити</button>` : ''}
      ${s.status === 'waiting' ? `<button class="ws-mini ws-approve" data-wsapprove="${esc(s.id)}">✓ Дозволити</button>` : ''}
      ${s.result?.artifact ? `<button class="ws-mini" data-wsartifact="${esc(s.id)}">💾 Результат</button>` : ''}</div>`;
  }
  function liveHtml(st) {
    if (!st || !st.goal) return `<div class="ws-empty">Напишіть задачу — MatirqGPT сам вибере інструменти. Наприклад: «Оптимізуй гру і підготуй Android APK».</div>`;
    if (S.view === 'tools') {
      const tools = st.steps || [];
      return `<div class="ws-tools">${tools.length ? tools.map(s => `<details class="ws-tool-card ${esc(s.status)}"><summary><span class="ws-tool-ic">▣</span><b>${esc(s.name)}</b>${badge(s.status)}<span class="ws-dim">${esc(s.toolId || '')}</span></summary>${stepDetails(s, false)}</details>`).join('') : '<div class="ws-empty">Інструменти з’являться після запуску задачі</div>'}</div>`;
    }
    if (S.view === 'logs') {
      return `<div class="ws-logs">${(st.events || []).slice(-80).reverse().map(e => `<div class="ws-ev ${esc(e.level || 'info')}"><span class="ws-dim">${time(e.t)}</span> ${esc(String(e.msg || '').slice(0, 260))}</div>`).join('') || '<div class="ws-empty">Логів поки немає</div>'}</div>`;
    }
    if (S.view === 'results') {
      const results = (st.results || []).map(r => `<div class="ws-result-row"><b>${esc(r.name)}</b><span>${esc(String(r.summary || '').slice(0, 200))}</span>${r.artifact ? `<button class="ws-mini" data-wsartifact="${esc(r.stepId)}">💾</button>` : ''}</div>`).join('') || '<div class="ws-empty">Результатів поки немає</div>';
      const rep = st.report ? `<div class="ws-report"><b>Звіт: ${esc(st.report.verdict)}</b><button class="ws-mini" id="wsExport">📄 Експорт</button></div>` : '';
      const unresolved = (st.unresolved || []).length ? `<div class="ws-err">Невирішено: ${st.unresolved.map(u => esc(u.title)).join(', ')}</div>` : '';
      return `<h4>Результати інструментів</h4>${results}${unresolved}${rep}`;
    }
    const steps = (st.steps || []).map((s, i) => {
      const idx = (st.steps || []).findIndex(x => x.status === 'running');
      const phase = s.status === 'done' ? '✓ Виконано' : s.id === (st.steps || [])[idx]?.id ? '▶ Поточний етап' : s.status === 'waiting' ? '⏁ Очікує підтвердження' : s.status === 'failed' ? '✕ Помилка' : `${i + 1}. У черзі`;
      return `<div class="ws-plan-row ${esc(s.status)}"><span class="ws-phase">${esc(phase)}</span><b>${esc(s.name)}</b>${badge(s.status)}</div>`;
    }).join('') || '<div class="ws-empty">План з’явиться після запуску</div>';
    return `<div class="ws-goal">${esc(st.goal)}</div>
      ${st.modelPlan ? `<div class="ws-dim">🧠 ${esc(st.modelPlan.model || '—')}</div>` : ''}
      ${st.checkpoint ? `<div class="ws-dim">🛡 Checkpoint ${esc(st.checkpoint.id || '')}</div>` : ''}
      <div class="ws-plan">${steps}</div>`;
  }
  async function refresh(force = false) {
    if (!api || H.state.route !== 'chats') return;
    const r = await api.wsStatus().catch(() => null);
    if (!r?.ok) return;
    const st = r.status; S.status = st; S.running = !!st.running;
    const label = stateLabel(st);
    const dot = document.getElementById('wsDot'); if (dot) dot.className = 'ws-dot ' + (st.running ? (st.paused ? 'paused' : 'on') : '');
    const pill = document.getElementById('wsStatePill'); if (pill) pill.textContent = label;
    const name = document.getElementById('wsTaskName'); if (name) name.textContent = String(st.goal || '').slice(0, 60);
    const summary = document.getElementById('wsSummary'); if (summary) { summary.innerHTML = summaryHtml(st); bindControls(summary); }
    const sig = JSON.stringify([S.view, st.progress, st.steps?.map(x => x.status), st.events?.length, st.report?.verdict]);
    if (!force && sig === S._lastSig) return;
    S._lastSig = sig;
    const live = document.getElementById('wsLive'); if (!live) return;
    live.innerHTML = liveHtml(st);
    bindControls(live);
  }
  function bindControls(live) {
    const pause = live.querySelector('#wsPauseBtn'); if (pause) pause.onclick = async () => H.toast((await api.wsPause()).ok ? 'Пауза' : 'Немає задачі');
    const resume = live.querySelector('#wsResumeBtn'); if (resume) resume.onclick = async () => {
      const r = await api.wsResume();
      if (r.waitingApproval) H.toast(`Спочатку підтвердьте дію: ${r.name || 'ризикований крок'}`);
      else H.toast(r.ok ? 'Продовжено' : 'Немає задачі');
    };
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
  function showAskResult(r) {
    if (r.ok && r.answer) H.toast(String(r.answer).slice(0, 300));
    else if (r.ok) { S.attachments = []; H.toast(`MatirqGPT: план з ${r.steps} інструментів`); }
    else H.toast(r.error || 'Помилка');
    refresh(true);
  }
  async function handleSend(text) {
    if (S.running && !/^(так|yes|ок|дозвол|продовж)/i.test(text.trim())) {
      const r = await api.wsFollowup({ text });
      if (r.answer) H.toast(String(r.answer).slice(0, 300));
      else H.toast(r.ok ? 'Додано до поточної задачі' : r.error);
      return r;
    }
    let r = await api.wsAsk({ message: text, workDir: H.state.settings.workDir, attachments: S.attachments.map(a => a.path), llm: true });
    if (!r.ok && r.needsWorkDir) {
      const dir = await api.pickFolder();
      if (!dir) { H.toast(r.error); return r; }
      H.state.settings.workDir = dir; H.saveSettings?.();
      H.toast('Папку проєкту обрано — повторюю запит');
      const proj = document.getElementById('wsProject'); if (proj) proj.textContent = '📁 ' + (dir.split(/[\\/]/).pop() || dir);
      r = await api.wsAsk({ message: text, workDir: dir, attachments: S.attachments.map(a => a.path), llm: true });
    }
    showAskResult(r); return r;
  }
  const isRunning = () => !!S.running;

  window.MHWorkstation = { init, panelHtml, bindPanel, refresh, handleSend, isRunning, attachments: () => S.attachments };
})();
