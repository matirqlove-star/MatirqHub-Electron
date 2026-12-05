/* MatirqHub Intelligence Core — renderer views (loaded before app.js) */
(function () {
  let H = null, api = null;
  const S = { autoDraft: '', brainTab: 'map', brainQuery: '', brainRoot: '', lastAutoSig: '', lastAgentsSig: '' };

  const esc = (s) => H.esc(s);
  const badge = (s) => {
    const map = { pending: 'очікує', running: 'виконується', waiting: 'потрібен дозвіл', done: 'готово', failed: 'помилка', skipped: 'пропущено', cancelled: 'скасовано', Idle: 'простій', Working: 'працює', Completed: 'готово', Failed: 'помилка', Testing: 'тестує', Thinking: 'думає', Waiting: 'очікує' };
    const cls = ['done', 'Completed'].includes(s) ? 'ok' : ['failed', 'Failed', 'cancelled'].includes(s) ? 'bad' : ['running', 'Working', 'Testing'].includes(s) ? 'run' : 'idle';
    return `<span class="mh-badge ${cls}">${esc(map[s] || s || '—')}</span>`;
  };
  const bar = (pct) => `<div class="mh-progress"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
  const time = (t) => t ? new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';

  function init(helpers) {
    H = helpers; api = window.matirq;
    if (api?.onIntelEvent) api.onIntelEvent(evt => {
      if (!evt) return;
      if (window.MHIntel.onEvent) window.MHIntel.onEvent(evt);
      const log = document.getElementById('mhEventFeed');
      if (log) {
        const row = document.createElement('div');
        row.className = 'mh-ev ' + (evt.level || 'info');
        row.textContent = `[${time(evt.t)}] ${evt.type || ''}: ${evt.msg || ''}`;
        log.prepend(row);
        while (log.children.length > 80) log.lastChild.remove();
      }
    });
  }

  /* ------------------------------- Autonomous */
  async function renderAutonomous(c) {
    const draft = H.state.autoGoal ?? S.autoDraft;
    const st = (await api.autoStatus().catch(() => ({})))?.status || {};
    const workDir = H.state.settings.workDir || 'не обрано';
    c.innerHTML = `
      <div class="page-head"><div><h1>Autonomous Mode</h1><p>Одна велика задача — AI сам аналізує, планує, розподіляє, реалізує, тестує й звітує.</p></div>
      <span class="mh-pill">${st.running ? (st.paused ? 'НА ПАУЗІ' : 'АКТИВНО') : 'ГОТОВИЙ'}</span></div>
      <div class="panel" style="margin-bottom:14px">
        <div class="field"><label>Велика задача для MatirqGPT</label>
          <textarea id="mhGoal" class="mh-goal" placeholder="Наприклад: Перевір весь проєкт, знайди помилки, оптимізуй продуктивність і протестуй результат">${esc(draft)}</textarea></div>
        <div class="mh-opts">
          <label>Паралельних агентів <input id="mhParallel" type="number" min="1" max="3" value="2"></label>
          <label>Повторів <input id="mhRetries" type="number" min="0" max="5" value="2"></label>
          <label>Таймаут, сек <input id="mhTimeout" type="number" min="20" max="600" value="180"></label>
          <label class="mh-check"><input id="mhAutoApprove" type="checkbox"> Авто-дозвіл ризикованих дій</label>
        </div>
        <div class="mh-controls">
          <button class="btn" id="mhStart">▶ Запустити автономну задачу</button>
          <button class="btn ghost" id="mhPause">⏸ Пауза</button>
          <button class="btn ghost" id="mhResume">▶ Продовжити</button>
          <button class="btn ghost" id="mhStop">⏹ Зупинити</button>
          <button class="btn ghost" id="mhCancel">✕ Скасувати операцію</button>
          <button class="btn ghost" id="mhRollback">↩ Відкат змін</button>
          <span class="mh-workdir">📁 ${esc(workDir)}</span>
        </div>
        <div id="mhAutoMsg" class="mh-msg"></div>
      </div>
      <div id="mhAutoLive">${autoLive(st)}</div>
      <div class="panel" style="margin-top:14px"><h3>Останні події</h3><div id="mhEventFeed" class="mh-msglog"></div></div>`;
    const goal = c.querySelector('#mhGoal');
    goal.oninput = () => { S.autoDraft = goal.value; H.state.autoGoal = goal.value; };
    const msg = (t) => { const e = c.querySelector('#mhAutoMsg'); if (e) e.textContent = t; H.toast(t); };
    c.querySelector('#mhStart').onclick = async () => {
      const g = goal.value.trim(); if (!g) return msg('Введіть задачу');
      const r = await api.autoStart({ goal: g, workDir: H.state.settings.workDir, options: {
        maxParallel: +c.querySelector('#mhParallel').value, maxRetries: +c.querySelector('#mhRetries').value,
        timeoutMs: +c.querySelector('#mhTimeout').value * 1000, autoApprove: c.querySelector('#mhAutoApprove').checked
      } });
      msg(r.ok ? `Запущено задач: ${r.tasks}` : (r.error || 'Помилка старту'));
      refreshAuto();
    };
    c.querySelector('#mhPause').onclick = async () => msg((await api.autoPause()).ok ? 'Пауза' : 'Немає активної задачі');
    c.querySelector('#mhResume').onclick = async () => msg((await api.autoResume()).ok ? 'Продовжено' : 'Немає активної задачі');
    c.querySelector('#mhStop').onclick = async () => msg((await api.autoStop()).ok ? 'Зупинено' : 'Немає активної задачі');
    c.querySelector('#mhCancel').onclick = async () => msg((await api.autoCancel()).ok ? 'Операцію скасовано' : 'Немає що скасовувати');
    c.querySelector('#mhRollback').onclick = () => H.modal('Відкат змін?', '<div style="font-size:13px;color:#cfd3e6;margin-top:8px">Буде відновлено стан файлів із останнього checkpoint. Поточні зміни в цих файлах буде перезаписано.</div>', async () => {
      const r = await api.autoRollback(); msg(r.ok ? `Відновлено файлів: ${r.restored}` : (r.error || 'Немає checkpoint'));
    });
    bindAutoLive(c);
  }
  function autoLive(st) {
    const agentIcon = (role) => (st.agents || []).find(a => a.id === role)?.icon || 'bot';
    const tasks = st.tasks || [];
    const rows = tasks.map(t => `
      <details class="mh-task ${t.status}" data-task="${esc(t.id)}">
        <summary><span class="mh-task-ic">${H.icon(agentIcon(t.role), 'icon sm')}</span>
          <b>${esc(t.title)}</b>${badge(t.status)}<span class="mh-role">${esc(t.role)}</span>
          <span class="mh-task-actions">
            ${t.status === 'waiting' ? `<button class="mh-mini" data-approve="${esc(t.id)}">✓ Дозволити</button>` : ''}
            ${['failed', 'cancelled', 'skipped'].includes(t.status) ? `<button class="mh-mini" data-retry="${esc(t.id)}">↻ Повторити</button>` : ''}
            ${['pending', 'running', 'waiting'].includes(t.status) ? `<button class="mh-mini" data-skip="${esc(t.id)}">⏭ Пропустити</button>` : ''}
          </span></summary>
        <div class="mh-task-body"><p>${esc(t.description || '')}</p>
          <div class="mh-kv"><span>Пріоритет</span><b>${t.priority}</b><span>Спроби</span><b>${t.attempts || 0}</b><span>Файлів змінено</span><b>${(t.changedFiles || []).length}</b></div>
          ${(t.changedFiles || []).length ? `<div class="mh-files">${t.changedFiles.map(f => `<span>${esc(f)}</span>`).join('')}</div>` : ''}
          ${t.result ? `<pre class="mh-pre">${esc(String(t.result).slice(0, 3000))}</pre>` : ''}
          ${t.error ? `<pre class="mh-pre bad">${esc(String(t.error).slice(0, 1500))}</pre>` : ''}
        </div></details>`).join('');
    const active = (st.activeAgents || []).map(a => `<div class="mh-active"><b>${esc(a.agent || a.role)}</b><span>${esc(a.title)}</span></div>`).join('') || '<div class="mh-empty">Агентів зараз не активно</div>';
    const timeline = (st.timeline || []).slice(-18).reverse().map(x => `<div class="mh-tl ${x.ok ? 'ok' : 'bad'}"><span>${time(x.t)}</span><b>${esc(x.kind === 'test' ? 'Тест' : 'Задача')}</b><span>${esc(x.title || x.command || '')}</span>${x.duration ? `<i>${Math.round(x.duration / 1000)}s</i>` : ''}</div>`).join('') || '<div class="mh-empty">Подій поки немає</div>';
    const rep = st.report ? `<div class="panel" style="margin-top:14px"><h3>Фінальний звіт</h3><div class="mh-kv wide"><span>Вердикт</span><b>${esc(st.report.verdict)}</b><span>Виконано</span><b>${st.report.totals?.done}/${st.report.totals?.all}</b><span>Помилок виправлено</span><b>${st.report.totals?.errorsFixed || 0}</b><span>Файлів змінено</span><b>${(st.report.changedFiles || []).length}</b></div>
      ${(st.report.unresolved || []).length ? `<div class="mh-unresolved">${st.report.unresolved.map(u => `<div>• ${esc(u.title)}: ${esc(u.reason)}</div>`).join('')}</div>` : ''}</div>` : '';
    return `
      <div class="analytics-grid">
        <div class="stat-card"><div class="k">Прогрес</div><div class="v">${st.progress || 0}%</div>${bar(st.progress || 0)}</div>
        <div class="stat-card"><div class="k">Виконано</div><div class="v">${st.totals?.done || 0}</div><div class="s">з ${st.totals?.all || 0} задач</div></div>
        <div class="stat-card"><div class="k">В черзі</div><div class="v">${st.totals?.pending || 0}</div><div class="s">очікууть дозволу: ${st.totals?.waiting || 0}</div></div>
        <div class="stat-card"><div class="k">Помилки</div><div class="v">${st.errorsFound || 0}</div><div class="s">виправлено: ${st.errorsFixed || 0}</div></div>
        <div class="stat-card"><div class="k">Файлів змінено</div><div class="v">${(st.filesChanged || []).length}</div><div class="s">${(st.filesRead || []).length} прочитано</div></div>
        <div class="stat-card"><div class="k">Ітерація</div><div class="v">${st.iteration || 0}</div><div class="s">${esc(time(st.startedAt))}</div></div>
      </div>
      <div class="panel-grid">
        <div class="panel"><h3>План і задачі</h3><div class="mh-tasks">${rows || '<div class="mh-empty">План з’явиться після запуску</div>'}</div></div>
        <div><div class="panel"><h3>Активні агенти</h3>${active}</div>
        <div class="panel" style="margin-top:14px"><h3>Часова шкала</h3><div class="mh-timeline">${timeline}</div></div></div>
      </div>${rep}`;
  }
  function bindAutoLive(c) {
    c.querySelectorAll('[data-approve]').forEach(b => b.onclick = async () => { await api.autoApprove({ id: b.dataset.approve }); refreshAuto(); });
    c.querySelectorAll('[data-retry]').forEach(b => b.onclick = async () => { await api.autoRetry({ id: b.dataset.retry }); refreshAuto(); });
    c.querySelectorAll('[data-skip]').forEach(b => b.onclick = async () => { await api.autoSkip({ id: b.dataset.skip }); refreshAuto(); });
  }
  async function refreshAuto() {
    if (H.state.route !== 'autonomous') return;
    const st = (await api.autoStatus().catch(() => ({})))?.status;
    if (!st) return;
    const el = document.getElementById('mhAutoLive'); if (!el) return;
    const sig = JSON.stringify([st.progress, st.totals, st.tasks?.map(t => t.status), st.timeline?.length, st.report?.verdict]);
    if (sig === S.lastAutoSig) return; S.lastAutoSig = sig;
    el.innerHTML = autoLive(st); bindAutoLive(el);
  }

  /* ------------------------------- Agents */
  async function renderAgents(c) {
    c.innerHTML = `<div class="page-head"><div><h1>Agent Manager</h1><p>Команда спеціалізованих AI-агентів MatirqHub і їхня внутрішня комунікація.</p></div></div>
      <div id="mhAgentsLive"></div>
      <div class="panel" style="margin-top:14px"><h3>Внутрішні повідомлення агентів</h3><div id="mhAgentMsgs" class="mh-msglog"></div></div>`;
    await refreshAgents(true);
  }
  async function refreshAgents(force = false) {
    if (H.state.route !== 'agents') return;
    const [a, m] = await Promise.all([api.agentsList().catch(() => ({})), api.agentsMessages({ limit: 60 }).catch(() => ({}))]);
    const agents = a.agents || []; const messages = m.messages || [];
    const el = document.getElementById('mhAgentsLive'); if (!el) return;
    const sig = JSON.stringify([agents.map(x => [x.status, x.model, x.taskId, x.completed]), messages.length]);
    if (!force && sig === S.lastAgentsSig) return; S.lastAgentsSig = sig;
    el.innerHTML = `<div class="agent-grid">${agents.map(g => `
      <div class="panel agent-card"><div class="agent-head">${H.icon(g.icon || 'bot', 'icon md')}<div><b>${esc(g.name)}</b><span>${esc(g.role || '')}</span></div>${badge(g.status)}</div>
        <div class="mh-kv"><span>Модель</span><b>${esc(g.model || 'за замовчуванням')}</b><span>Завдань</span><b>${g.completed || 0} ✓ / ${g.failed || 0} ✕</b><span>Поточне</span><b>${esc(g.taskId || '—')}</b></div>
        <div class="mh-agent-model"><input data-model="${esc(g.id)}" value="${esc(g.model || '')}" placeholder="Модель OpenCode"><button class="mh-mini" data-setmodel="${esc(g.id)}">Set</button></div>
        <div class="mh-last">${esc(g.lastActivity || 'Активності немає')}</div>
        <details><summary>Історія (${g.historyCount || 0})</summary><div id="mhHist-${esc(g.id)}" class="mh-msglog"></div></details>
      </div>`).join('')}</div>`;
    el.querySelectorAll('[data-setmodel]').forEach(b => b.onclick = async () => {
      const inp = el.querySelector(`[data-model="${b.dataset.setmodel}"]`);
      const r = await api.agentsSetModel({ role: b.dataset.setmodel, model: inp.value.trim() });
      H.toast(r.ok ? 'Модель призначено' : (r.error || 'Помилка')); refreshAgents(true);
    });
    for (const g of agents) {
      const box = el.querySelector(`#mhHist-${g.id}`);
      if (!box) continue;
      const h = await api.agentsHistory({ role: g.id }).catch(() => ({}));
      box.innerHTML = (h.history || []).slice(-8).reverse().map(x => `<div class="mh-ev">[${time(x.t)}] ${esc(x.status)}: ${esc(String(x.result || '').slice(0, 140))}</div>`).join('') || '<div class="mh-empty">Історії поки немає</div>';
    }
    const ml = document.getElementById('mhAgentMsgs');
    if (ml) ml.innerHTML = messages.slice(-30).reverse().map(x => `<div class="mh-ev"><b>${esc(x.sender)} → ${esc(x.receiver)}</b> · ${esc(x.message_type)} · ${esc(String(x.content).slice(0, 160))}</div>`).join('') || '<div class="mh-empty">Повідомлень поки немає</div>';
  }

  /* ------------------------------- Project Brain */
  async function renderBrain(c) {
    const root = H.state.settings.workDir || S.brainRoot || '';
    const st = (await api.brainStatus({ root }).catch(() => ({})))?.status;
    c.innerHTML = `
      <div class="page-head"><div><h1>Project Brain</h1><p>Локальний мозок проєкту: карта, пам’ять, залежності та інтелектуальний пошук.</p></div></div>
      <div class="panel" style="margin-bottom:14px"><div class="mh-controls">
        <input id="mhRoot" class="mh-root" value="${esc(root)}" placeholder="Шлях до папки проєкту">
        <button class="btn" id="mhIndex">🔍 Проіндексувати</button>
        <button class="btn ghost" id="mhFull">♻ Повне сканування</button>
        <span class="mh-workdir" id="mhBrainStatus">${st ? `${st.fileCount} файлів · ${esc((st.types || []).join(', '))} · ${esc(time(st.updatedAt))}` : 'Не проіндексовано'}</span>
      </div></div>
      <div class="mh-tabs">
        <button data-btab="map" class="${S.brainTab === 'map' ? 'on' : ''}">Project Map</button>
        <button data-btab="search" class="${S.brainTab === 'search' ? 'on' : ''}">Semantic Search</button>
        <button data-btab="memory" class="${S.brainTab === 'memory' ? 'on' : ''}">Project Memory</button>
        <button data-btab="impact" class="${S.brainTab === 'impact' ? 'on' : ''}">Dependencies</button>
        <button data-btab="overview" class="${S.brainTab === 'overview' ? 'on' : ''}">Overview</button>
      </div>
      <div id="mhBrainBody" class="panel"></div>`;
    const setRoot = () => { S.brainRoot = c.querySelector('#mhRoot').value.trim(); };
    c.querySelector('#mhRoot').oninput = setRoot;
    c.querySelector('#mhIndex').onclick = async () => {
      setRoot(); const r = await api.brainIndex({ root: S.brainRoot, incremental: true });
      H.toast(r.ok ? `Проіндексовано файлів: ${r.index.fileCount}` : (r.error || 'Помилка')); renderBrain(c);
    };
    c.querySelector('#mhFull').onclick = async () => {
      setRoot(); H.modal('Повне сканування?', '<div style="font-size:13px;color:#cfd3e6;margin-top:8px">Індекс буде перебудовано з нуля.</div>', async () => {
        const r = await api.brainIndex({ root: S.brainRoot, incremental: false });
        H.toast(r.ok ? 'Індекс перебудовано' : (r.error || 'Помилка')); renderBrain(c);
      });
    };
    c.querySelectorAll('[data-btab]').forEach(b => b.onclick = () => { S.brainTab = b.dataset.btab; renderBrain(c); });
    await renderBrainTab(c, root, st);
  }
  async function renderBrainTab(c, root, st) {
    const body = c.querySelector('#mhBrainBody'); if (!body) return;
    if (S.brainTab === 'map') {
      const r = await api.brainMap({ root, limit: 500 }).catch(() => ({}));
      const dirs = {};
      for (const f of r.files || []) { const d = f.rel.split('/').slice(0, -1).join('/') || '.'; (dirs[d] ||= []).push(f); }
      body.innerHTML = `<h3>Project Map</h3>${Object.keys(dirs).sort().slice(0, 80).map(d => `
        <details class="mh-dir"><summary>📁 ${esc(d)} <span>${dirs[d].length}</span></summary>
        ${dirs[d].map(f => `<details class="mh-file"><summary>${f.test ? '🧪' : '📄'} ${esc(f.rel.split('/').pop())} <span>${esc(f.lang)} · ${f.lines || 0}</span></summary>
          <div class="mh-file-body"><div>${(f.symbols || []).map(s => `<span class="mh-sym">${esc(s.name || s)}:${s.line || ''}</span>`).join('') || '<span class="mh-empty">символів не знайдено</span>'}</div>
          <div>${(f.imports || []).map(i => `<span class="mh-imp">${esc(i)}</span>`).join('')}</div>
          <button class="mh-mini" data-open="${esc(f.rel)}">Відкрити файл</button><button class="mh-mini" data-explain="${esc(f.rel)}">💬 Спитати MatirqGPT</button></div></details>`).join('')}</details>`).join('') || '<div class="mh-empty">Спочатку проіндексуйте проєкт</div>'}`;
      body.querySelectorAll('[data-open]').forEach(b => b.onclick = () => api.openPath(String(root).replace(/[\\/]+$/, '') + '\\' + b.dataset.open));
      body.querySelectorAll('[data-explain]').forEach(b => b.onclick = () => {
        H.go('chats');
        setTimeout(() => window.MHWorkstation?.handleSend(`Поясни файл ${b.dataset.explain} у проєкті ${root}: що він робить, зв’язки, проблеми та що можна покращити.`), 350);
      });
    } else if (S.brainTab === 'search') {
      body.innerHTML = `<h3>Інтелектуальний пошук</h3>
        <div class="mh-controls"><input id="mhQ" value="${esc(S.brainQuery)}" placeholder="Где реалізована система збереження?"><button class="btn" id="mhDoSearch">Шукати</button></div>
        <div id="mhSearchRes"></div>`;
      const run = async () => {
        S.brainQuery = body.querySelector('#mhQ').value;
        const r = await api.brainSearch({ root, query: S.brainQuery, limit: 15 }).catch(() => ({}));
        body.querySelector('#mhSearchRes').innerHTML = (r.results || []).map(x => `<div class="mh-result"><b>${esc(x.rel)}</b><span class="mh-score">${x.score}</span><div>${esc(x.reasons.join(', '))}</div>${(x.symbols || []).map(s => `<span class="mh-sym">${esc(s.name)}:${s.line || ''}</span>`).join('')}</div>`).join('') || '<div class="mh-empty">Нічого не знайдено</div>';
      };
      body.querySelector('#mhDoSearch').onclick = run;
      body.querySelector('#mhQ').onkeydown = e => { if (e.key === 'Enter') run(); };
    } else if (S.brainTab === 'memory') {
      const r = await api.brainMemory({ root, action: 'list' }).catch(() => ({}));
      body.innerHTML = `<h3>Project Memory</h3>
        <div class="mh-controls"><input id="memTitle" placeholder="Назва"><input id="memType" value="note" style="width:100px"><button class="btn" id="memAdd">Додати</button></div>
        <textarea id="memContent" class="mh-goal" placeholder="Важлива інформація про проєкт, архітектурне рішення,Rule тощо"></textarea>
        <div class="mh-memlist">${(r.items || []).map(m => `<div class="mh-mem"><div><b>${esc(m.title)}</b> <span class="mh-score">P${m.priority}</span> <span class="mh-dim">${esc(m.type)} · ${esc(m.source)}</span></div><div>${esc(m.content)}</div><button class="mh-mini" data-delmem="${esc(m.id)}">Видалити</button></div>`).join('') || '<div class="mh-empty">Пам’ять порожня</div>'}</div>`;
      body.querySelector('#memAdd').onclick = async () => {
        const title = body.querySelector('#memTitle').value.trim(), content = body.querySelector('#memContent').value.trim();
        if (!title || !content) return H.toast('Вкажіть назву та вміст');
        const res = await api.brainMemory({ root, action: 'add', item: { title, content, type: body.querySelector('#memType').value.trim(), priority: 3, source: 'user' } });
        H.toast(res.ok ? 'Збережено' : 'Помилка'); renderBrain(c);
      };
      body.querySelectorAll('[data-delmem]').forEach(b => b.onclick = async () => { await api.brainMemory({ root, action: 'delete', id: b.dataset.delmem }); renderBrain(c); });
    } else if (S.brainTab === 'impact') {
      body.innerHTML = `<h3>Аналіз залежностей</h3><div class="mh-controls"><input id="mhImpFile" placeholder="src/main.js"><button class="btn" id="mhImpGo">Аналізувати</button></div><div id="mhImpRes"></div>`;
      body.querySelector('#mhImpGo').onclick = async () => {
        const rel = body.querySelector('#mhImpFile').value.trim();
        const r = await api.brainImpact({ root, rel }).catch(() => ({}));
        body.querySelector('#mhImpRes').innerHTML = r.ok ? `<div class="mh-kv wide"><span>Прямі залежні</span><b>${r.direct.length}</b><span>Всього рівнів</span><b>${r.dependentsCount}</b></div>
          <div class="mh-files">${(r.direct || []).map(f => `<span>${esc(f)}</span>`).join('')}</div>
          <h4>Тести для запуску</h4><div class="mh-files">${(r.tests || []).map(f => `<span>${esc(f)}</span>`).join('') || '<span class="mh-empty">немає</span>'}</div>` : `<div class="mh-empty">${esc(r.error || 'Помилка')}</div>`;
      };
    } else {
      const ctx = (await api.brainContext({ root, query: '' }).catch(() => ({})))?.context || '';
      body.innerHTML = `<h3>Project Overview</h3><pre class="mh-pre">${esc(ctx || 'Немає даних. Проіндексуйте проєкт.')}</pre>`;
    }
  }

  window.MHIntel = {
    init,
    renderAutonomous, renderAgents, renderBrain,
    refresh() {
      if (!api || !H) return;
      if (H.state.route === 'autonomous') refreshAuto();
      if (H.state.route === 'agents') refreshAgents();
    }
  };
})();
