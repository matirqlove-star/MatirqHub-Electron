/* MatirqHub v4 — Electron renderer. All AI/network/file operations go through preload IPC. */
const api = window.matirq;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const state = {
  route: 'dashboard',
  settings: {
    provider: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-r1',
    key: '', useOpencode: true, opencodeModel: 'opencode/hy4-flash-free', agent: 'matirq-chat',
    playerName: 'slava_gg', updateRepo: 'matirqlove-star/MatirqHub-Electron', reduceMotion: false, workDir: '',
    diagWebhook: '', diagAutoSend: false, telegramToken: '', telegramChatId: '',
    autoModel: true, preferredModel: '', allowExternalPrivate: false
  },
  sessions: [],
  activeSessionId: null,
  projects: [],
  streaming: false,
  streamText: '',
  chatStatus: '',
  activityLog: [],
  agentEvents: [],
  toolCounts: {},
  totalTools: 0,
  expandedDiffs: {},
  activityAutoScroll: true,
  ocModels: [],
  ocModelsLoading: false,
  statusDone: false,
  attachedImage: '',
  update: null,
  updateDownloading: false,
  search: '',
  sessionFilter: '',
  chatSearchOpen: false,
  chatSearchQuery: '',
  chatSearchIdx: 0,
  chatSearchCount: 0,
  fusion: { sources: [], components: ['Assets', 'Mekanіка', 'Сюжет', 'Audio', 'UI'], blueprint: '' },
  lab: { scan: null, profile: 'Balanced' },
  detachChat: []
};

/* ------------------------------------------------------------- helpers */
const uid = () => 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const nowTime = () => new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b > 1e3 ? (b / 1e3).toFixed(0) + ' KB' : b + ' B';
const shortText = (s, n = 90) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name, cls = 'icon') => `<img class="${cls}" src="assets/icons/${name}.png" alt="">`;
const ICON_MAP = { '🤔':'bot','🔍':'search','📖':'projects','⚙️':'settings','▶️':'send','🖼':'image','📁':'folder','✓':'check','⚠️':'warn','⏹':'stop','🧠':'brain','✨':'sparkles','🚀':'rocket','💬':'chat','🎮':'game' };
const iconHtml = (v) => { const n = ICON_MAP[v] || v; return /^[a-z0-9-]+$/.test(n) ? icon(n, 'icon sm') : escapeHtml(v || '•'); };

function stripChoiceBlock(src) {
  const lines = String(src || '').split('\n');
  const out = []; let skipping = false;
  for (const line of lines) {
    if (!skipping && /^\s*(ВИБІР|ВИБОР|CHOICE|Вибір|Choice)\s*:/i.test(line)) { skipping = true; continue; }
    if (skipping) {
      if (/^\s*$/.test(line)) { skipping = false; continue; }
      if (/^\s*(?:\d+[\)\.\:]\s+|[-*•]\s+)/.test(line)) continue;
      skipping = false; out.push(line); continue;
    }
    out.push(line);
  }
  return out.join('\n');
}
function parseChoices(text) {
  const s = String(text || '');
  let question = '', after = '';
  const m = s.match(/(?:^|\n)[ \t]*(?:ВИБІР|ВИБОР|CHOICE|Вибір|Choice)[ \t]*:[ \t]*(.*)/i);
  if (m) {
    question = (m[1] || '').trim();
    after = s.slice(m.index + m[0].length);
  } else {
    if (!/(що краще|який варіант|обери|вибери|variants?|choose|which is better)/i.test(s)) return null;
    const lines = s.split(/\r?\n/);
    const start = lines.findIndex(l => /^\s*\d+[\)\.\:]\s+/.test(l));
    if (start < 0) return null;
    question = (lines[start - 1] || '').trim().slice(0, 140) || 'Оберіть варіант:';
    after = lines.slice(start).join('\n');
  }
  const options = [];
  for (const raw of after.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { if (options.length) break; continue; }
    const om = line.match(/^(?:(\d+)[\)\.\:]\s*|[-*•]\s+)(.+)$/);
    if (!om) { if (options.length) break; continue; }
    options.push({ n: options.length + 1, text: om[2].trim() });
  }
  if (options.length < 2) return null;
  return { question: question || 'Оберіть варіант:', options };
}
function chooseOption(msgIndex, optIndex) {
  const s = activeSession(); const m = s?.messages?.[msgIndex];
  if (!m || m.role === 'user' || m.choice != null) return;
  const ch = parseChoices(m.text); const opt = ch?.options?.[optIndex];
  if (!opt) return;
  m.choice = optIndex; s.updated = Date.now(); persistSessions();
  toast(`Обрано варіант ${opt.n}`);
  if (state.route === 'chats') render(); else if (state.route === 'dashboard') renderRightPanel();
  sendMessage(`Обираю варіант ${opt.n}: ${opt.text}\n\nПродовжуй саме з цим варіантом. Якщо потрібні додаткові рішення — знову запропонуй варіанти для вибору.`);
}
function choicesHtml(m, i) {
  const ch = parseChoices(m.text); if (!ch) return '';
  if (m.choice != null) {
    const opt = ch.options[m.choice];
    return `<div class="choice-block"><div class="choice-done">✅ Обрано: варіант ${opt?.n ?? m.choice + 1} — ${escapeHtml(shortText(opt?.text || '', 90))}</div></div>`;
  }
  return `<div class="choice-block"><div class="choice-q">${escapeHtml(ch.question)}</div><div class="choice-btns">${ch.options.map((o, idx) =>
    `<button class="choice-btn" data-choose="${idx}" data-msg="${i}" title="${escapeHtml(o.text)}"><b>${o.n}.</b><span>${escapeHtml(shortText(o.text, 72))}</span></button>`
  ).join('')}</div></div>`;
}

function markdown(src) {
  let s = escapeHtml(stripChoiceBlock(src));
  const fences = [];
  s = s.replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const i = fences.length;
    fences.push(`<div class="code-wrap"><div class="code-head"><span>${escapeHtml(lang || 'code')}</span><button class="copy-code" data-i="${i}">Копіювати</button></div><pre><code>${code.trim()}</code></pre></div>`);
    return `\u0000CODE${i}\u0000`;
  });
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/\n/g, '<br>');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => fences[+i]);
  return s;
}

function fileExtIcon(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  const map = { py:'py',js:'js',mjs:'js',cjs:'js',ts:'ts',tsx:'ts',jsx:'js',html:'html',htm:'html',css:'css',json:'json',md:'md',cpp:'cpp',cc:'cpp',c:'c',h:'c',hpp:'cpp',cs:'cs',java:'java',go:'default',rs:'default',php:'php',rb:'rb',sh:'sh',bash:'sh',ps1:'sh',bat:'sh',txt:'txt',xml:'xml',yml:'yml',yaml:'yml',svg:'png',png:'png',jpg:'png',jpeg:'png',gif:'png',webp:'png',vue:'js' };
  return map[ext] || 'default';
}
function fileIcon(filePath) {
  const name = fileExtIcon(filePath);
  return `<img class="file-icon" src="assets/icons/files/${name}.png" alt="">`;
}
function fmtDur(ms) {
  if (!ms || ms < 1000) return `${Math.max(0, ms || 0)}ms`;
  const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s/60)}m ${s%60}s`;
}
function toolSummary() {
  const entries = Object.entries(state.toolCounts || {}).filter(([,v]) => v > 0);
  const names = entries.map(([k,v]) => `${k}${v>1?` ${v}`:''}`).join(', ');
  return { total: state.totalTools || 0, names, entries };
}
function diffHtml(evt) {
  if (!evt.diff || !evt.diff.lines || !evt.diff.lines.length) return '';
  const lines = evt.diff.lines.map(l => {
    const cls = l.t === 'add' ? 'diff-add' : l.t === 'del' ? 'diff-del' : l.t === 'skip' ? 'diff-skip' : 'diff-ctx';
    const sign = l.t === 'add' ? '+' : l.t === 'del' ? '-' : ' ';
    return `<div class="diff-line ${cls}"><span class="diff-sign">${sign}</span><span>${escapeHtml(l.s ?? '')}</span></div>`;
  }).join('');
  return `<div class="diff-view">${lines}${evt.diff.truncated ? `<div class="diff-line diff-skip"><span class="diff-sign"> </span><span>… diff скорочено</span></div>` : ''}</div>`;
}
function agentEventHtml(evt) {
  const isDone = evt.status === 'done' || evt.status === 'error';
  const running = evt.status === 'running';
  const hasDiff = !!(evt.diff && evt.diff.lines && evt.diff.lines.length);
  const expanded = !!state.expandedDiffs[evt.id];
  const file = evt.file ? String(evt.file) : '';
  const shortFile = file ? file.split(/[\\/]/).pop() : '';
  const diffStats = (evt.added || evt.removed) ? `<span class="diff-stats"><span class="a">+${evt.added||0}</span> <span class="r">-${evt.removed||0}</span></span>` : '';
  const duration = evt.durationMs ? `<span class="ev-dur">${fmtDur(evt.durationMs)}</span>` : (running ? `<span class="ev-dur live">…</span>` : '');
  const icon = evt.file ? fileIcon(file) : iconHtml(evt.icon || 'bot');
  const kind = evt.type === 'Thought' ? 'thought' : (evt.type === 'Error' ? 'error' : '');
  const label = evt.type === 'Thought' ? `Думка${evt.durationMs ? ' ' + fmtDur(evt.durationMs) : ''}` : escapeHtml(evt.label || evt.tool || evt.type);
  const sub = evt.type === 'Thought' ? `<div class="ev-sub">${escapeHtml(evt.raw || evt.label || '')}</div>` : (file ? `<div class="ev-sub ev-file" data-open-file="${escapeHtml(file)}">${fileIcon(file)}<span class="ev-path" title="${escapeHtml(file)}">${escapeHtml(shortFile)}</span>${diffStats}</div>` : (evt.raw && evt.raw !== evt.label ? `<div class="ev-sub">${escapeHtml(shortText(evt.raw, 120))}</div>` : ''));
  return `<div class="agent-event ${kind} ${running?'running':''} ${isDone?'done':''}" data-evt="${escapeHtml(evt.id)}">
    <div class="ev-main" ${hasDiff ? `data-toggle-diff="${escapeHtml(evt.id)}"` : ''}>
      <span class="ev-icon">${icon}</span>
      <div class="ev-body"><div class="ev-title">${evt.type==='Thought'?label:`<span class="ev-tool">${escapeHtml(evt.tool||evt.type)}</span> <span class="ev-label">${escapeHtml(evt.label||'')}</span>`}</div>${sub}</div>
      <div class="ev-meta">${duration}${hasDiff?`<span class="ev-expand">${expanded?'▾':'▸'}</span>`:''}</div>
    </div>
    ${hasDiff && expanded ? diffHtml(evt) : ''}
  </div>`;
}
function activityPanelHtml(events = state.agentEvents, opts = {}) {
  const { live = false } = opts;
  const summary = toolSummary();
  const grouped = [];
  for (const e of events) {
    const g = e.group || 'Робота агента';
    if (!grouped.length || grouped[grouped.length-1].name !== g) grouped.push({ name: g, items: [] });
    grouped[grouped.length-1].items.push(e);
  }
  const groupsHtml = grouped.map(g => `<div class="agent-group"><div class="agent-group-head">${escapeHtml(g.name)}</div>${g.items.map(agentEventHtml).join('')}</div>`).join('');
  return `<div class="agent-activity ${live?'live':''} ${state.statusDone?'done':''}">
    <div class="agent-activity-head">
      <div class="agent-activity-title"><span class="activity-pulse"></span><b>Live Agent Activity</b><span class="agent-total">Використано ${summary.total} раз${summary.total===1?'':'ів'}</span></div>
      <div class="agent-tools" title="${escapeHtml(summary.names)}">${summary.entries.slice(0,5).map(([k,v])=>`<span class="tool-chip">${escapeHtml(k)} <b>${v}</b></span>`).join('')}${summary.entries.length>5?`<span class="tool-chip">+${summary.entries.length-5}</span>`:''}</div>
    </div>
    <div class="agent-activity-body" id="activityBody">${groupsHtml || `<div class="agent-empty">${live?escapeHtml(state.chatStatus||'Думаю...'):'Немає подій'}</div>`}</div>
  </div>`;
}
function bindActivityInteractions(root = document) {
  $$('.ev-main[data-toggle-diff]', root).forEach(el => el.onclick = (e) => {
    if (e.target.closest('[data-open-file]')) return;
    const id = el.dataset.toggleDiff; state.expandedDiffs[id] = !state.expandedDiffs[id]; updateActivityCard();
  });
  $$('[data-open-file]', root).forEach(el => el.onclick = async (e) => {
    e.stopPropagation();
    const p = el.dataset.openFile;
    if (p) try { await api.openPath(p); } catch { toast('Не вдалося відкрити файл'); }
  });
  const total = root.querySelector('.agent-total');
  if (total) { total.style.cursor = 'pointer'; total.onclick = () => { const s = toolSummary(); modal('Статистика інструментів', `<div style="display:flex;flex-direction:column;gap:8px">${s.entries.map(([k,v])=>`<div class="kv"><span>${escapeHtml(k)}</span><span>${v}</span></div>`).join('') || '<div class="empty-state">Немає даних</div>'}<div class="kv"><span><b>Всього</b></span><span><b>${s.total}</b></span></div></div>`); }; }
  const body = $('#activityBody', root);
  if (body) {
    body.onscroll = () => { const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40; state.activityAutoScroll = nearBottom; };
    if (state.activityAutoScroll) body.scrollTop = body.scrollHeight;
  }
}
function activityRow(a) { // legacy fallback
  const evt = { id:a.id||uid(), type:a.type||'Thought', tool:a.tool||a.type||'Tool', icon:a.icon||'•', label:a.label||'', raw:a.raw||'', time:a.time||'', status:a.status||'done' };
  return agentEventHtml(evt);
}
function updateActivityCard() {
  const card = $('#activityCard');
  if (card) {
    card.outerHTML = `<div id="activityCard">${activityPanelHtml(state.agentEvents, { live: state.streaming || !state.statusDone })}</div>`;
    bindActivityInteractions($('#activityCard')?.parentElement || document);
  }
  const rp = $('#rpStatus');
  if (rp) { rp.textContent = state.chatStatus || ''; rp.classList.toggle('done', !!state.statusDone); }
  const sc = $('#chatScroll');
  if (sc) { const near = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 60; if (near) sc.scrollTop = sc.scrollHeight; }
}

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
function tgStatus(msg) {
  const el = $('#tgStatus'); if (el) el.textContent = msg;
  toast(msg);
}
function tgCreds() { return { token: '', chatId: '' }; }
async function tgTest() {
  tgStatus('Перевіряю Telegram...');
  const r = await api.telegramTest(tgCreds());
  if (!r?.ok) return tgStatus('❌ ' + (r?.error || 'помилка'));
  state.settings.telegramChatId = r.chatId || state.settings.telegramChatId; saveSettings();
  tgStatus(`✅ @${r.bot} · chat ${r.chatId || 'не визначено'}${r.detected ? ' (знайдено автоматично)' : ''}`);
}
async function tgSendOne(kind) {
  const { token, chatId } = tgCreds();
  if (!token || !chatId) { tgStatus('Спочатку вкажіть Bot token і Chat ID'); return false; }
  let payload;
  if (kind === 'screen') {
    tgStatus('Роблю скріншот...');
    const cap = await api.diagCapture();
    if (!cap?.ok) { tgStatus('❌ Скріншот: ' + (cap?.error || '')); return false; }
    payload = { type: 'photo', fileBase64: cap.screenshot, caption: `📸 MatirqHub · ${new Date().toLocaleString('uk-UA')}` };
  } else {
    tgStatus('Збираю логи...');
    const r = await api.diagGetLogs();
    const text = r?.ok && r.logs?.length
      ? r.logs.map(l => `[${l.t}] ${l.level} ${l.msg}${l.extra ? ' | ' + l.extra : ''}`).join('\n')
      : 'Логи недоступні';
    payload = { type: 'log', text, fileName: `matirqhub-${Date.now()}.log`, caption: `📄 Логи MatirqHub · ${new Date().toLocaleString('uk-UA')}` };
  }
  const res = await api.telegramSend({ ...payload, token, chatId });
  if (!res?.ok) { tgStatus('❌ ' + (res?.error || 'помилка надсилання')); return false; }
  tgStatus(kind === 'screen' ? '✅ Скріншот надіслано в Telegram' : '✅ Логи надіслано в Telegram');
  return true;
}
async function tgSend(kind) {
  if (kind === 'both') {
    const a = await tgSendOne('screen'); const b = await tgSendOne('log');
    if (a && b) tgStatus('✅ Скріншот і логи надіслано в Telegram');
    return;
  }
  await tgSendOne(kind);
}
function modal(title, bodyHtml, onOk) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal"><h3>${escapeHtml(title)}</h3>${bodyHtml}<div class="modal-actions"><button class="btn ghost" data-cancel>Скасувати</button><button class="btn" data-ok>ОК</button></div></div>`;
  root.classList.add('open');
  const close = () => { root.classList.remove('open'); root.innerHTML = ''; };
  root.querySelector('[data-cancel]').onclick = close;
  root.querySelector('[data-ok]').onclick = () => { const val = root.querySelector('input')?.value; close(); onOk?.(val); };
  root.addEventListener('click', e => { if (e.target === root) close(); }, { once: true });
}

function persistSessions() { localStorage.setItem('mh_sessions', JSON.stringify(state.sessions)); renderSidebarSessions(); }
function loadSessions() {
  try { state.sessions = JSON.parse(localStorage.getItem('mh_sessions') || '[]'); } catch { state.sessions = []; }
  if (!state.sessions.length) {
    const s = newSession('MatirqGPT Chat');
    s.messages.push({ role: 'assistant', text: 'Привіт! 👋 Я твій AI-помічник у MatirqHub. Чим можу допомогти?', time: nowTime() });
  }
  state.activeSessionId = state.sessions[0]?.id || null;
}
function newSession(title = 'Новий чат') {
  const s = { id: uid(), title, created: Date.now(), updated: Date.now(), messages: [] };
  state.sessions.unshift(s);
  return s;
}
function activeSession() { return state.sessions.find(s => s.id === state.activeSessionId) || state.sessions[0]; }
function saveSettings() { api.setSettings(state.settings); }

/* ------------------------------------------------------------- routing */
const ROUTES = {
  dashboard: 'project / MatirqGPT Chat', chats: 'project / Чаты', analytics: 'project / Аналітика',
  autonomous: 'project / Autonomous Mode', agents: 'project / Agent Manager', brain: 'project / Project Brain',
  taskhistory: 'project / Історія задач',
  optstudio: 'project / Optimization Studio', modstudio: 'project / Modding Studio', reverselab: 'project / Reverse Engineering Lab',
  porting: 'project / Game Porting Studio', migration: 'project / Engine Migration', apkbuild: 'project / APK Build Center',
  fusion: 'project / Game Fusion',
  decompiler: 'project / Декомпилятор', optimization: 'project / Оптимізація', reduce: 'project / Сжатие игры',
  graphics: 'project / Улучшение графики', projects: 'project / Проекты', profile: 'project / Профиль',
  settings: 'project / Настройки'
};
const ADVANCED_ROUTES = new Set(['optstudio', 'modstudio', 'reverselab', 'porting', 'migration', 'apkbuild']);
function go(route, force = false) {
  if (!force && route === state.route && $('#content')?.firstChild) return;
  state.route = route;
  if (ADVANCED_ROUTES.has(route)) $('#advancedNav')?.classList.remove('collapsed');
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.route === route));
  $('#breadcrumb').textContent = ROUTES[route] || 'project / MatirqGPT Chat';
  $('#shell').classList.toggle('no-right', route !== 'dashboard');
  render();
}

function render() {
  const c = $('#content');
  switch (state.route) {
    case 'dashboard': c.innerHTML = viewDashboard(); bindDashboard(); break;
    case 'analytics': c.innerHTML = viewAnalytics(); bindAnalytics(); break;
    case 'autonomous': window.MHIntel?.renderAutonomous(c); break;
    case 'agents': window.MHIntel?.renderAgents(c); break;
    case 'brain': window.MHIntel?.renderBrain(c); break;
    case 'taskhistory': {
      c.innerHTML = `<div class="page-head"><div><h1>Історія задач</h1><p>Реальні звіти MatirqGPT із збереженими результатами.</p></div></div>
        <div class="panel" id="taskHistoryList"><div class="mh-skeleton" style="height:120px"></div></div>`;
      api.wsHistory().then(r => {
        const box = document.getElementById('taskHistoryList'); if (!box) return;
        const items = r.history || [];
        box.innerHTML = items.length ? items.map(h => `<details class="mh-task"><summary><b>${escapeHtml(String(h.goal || '').slice(0, 100))}</b> <span class="mh-badge ${h.report?.verdict === 'Виконано' ? 'ok' : ''}">${escapeHtml(h.report?.verdict || '—')}</span> <span class="mh-dim">${escapeHtml(new Date(h.startedAt).toLocaleString('uk-UA'))}</span></summary>
          <div class="mh-task-body">${(h.report?.steps || []).map(s => `<div class="mh-ev">${escapeHtml(s.name)}: ${escapeHtml(String(s.summary || '').slice(0, 160))}</div>`).join('') || '<div class="mh-empty">Деталей немає</div>'}</div></details>`).join('') : '<div class="mh-empty">Історії поки немає. Запустіть задачу в чаті.</div>';
      }).catch(() => { const b = document.getElementById('taskHistoryList'); if (b) b.innerHTML = '<div class="mh-empty">Не вдалося завантажити історію</div>'; });
      break;
    }
    case 'optstudio': window.MHStudio?.renderOptimization(c); break;
    case 'modstudio': window.MHStudio?.renderModding(c); break;
    case 'reverselab': window.MHStudio?.renderReverse(c); break;
    case 'porting': window.MHStudio?.renderPorting(c); break;
    case 'migration': window.MHStudio?.renderMigration(c); break;
    case 'apkbuild': window.MHStudio?.renderApk(c); break;
    case 'chats': {
      const prevInput = $('#chatInput')?.value || '';
      renderChatPage(c);
      if (prevInput) { const inp = $('#chatInput', c); if (inp) inp.value = prevInput; }
      break;
    }
    case 'fusion': c.innerHTML = viewFusion(); bindFusion(); break;
    case 'decompiler': c.innerHTML = viewLab('decompiler'); bindLab('decompiler'); break;
    case 'optimization': c.innerHTML = viewLab('optimization'); bindLab('optimization'); break;
    case 'reduce': c.innerHTML = viewLab('reduce'); bindLab('reduce'); break;
    case 'graphics': c.innerHTML = viewLab('graphics'); bindLab('graphics'); break;
    case 'projects': c.innerHTML = viewProjects(); bindProjects(); break;
    case 'profile': c.innerHTML = viewProfile(); bindProfile(); break;
    case 'settings': c.innerHTML = viewSettings(); bindSettings(); break;
  }
  renderSidebarSessions();
  c.classList.remove('page-enter'); void c.offsetWidth; c.classList.add('page-enter');
  if (state.route === 'dashboard') renderRightPanel();
}

/* ------------------------------------------------------------- sidebar */
let lastSessionSig = '';
function renderSidebarSessions() {
  const el = $('#sidebarSessions');
  if (!el) return;
  const sig = JSON.stringify([state.sessionFilter, state.activeSessionId, state.sessions.map(s => [s.id, s.title, s.pinned, s.messages?.length, s.updated])]);
  if (sig === lastSessionSig && el.firstChild) return;
  lastSessionSig = sig;
  $('#sessionCount').textContent = state.sessions.length;
  $('#chatCount').textContent = state.sessions.length;
  const q = (state.sessionFilter || '').toLowerCase().trim();
  const list = state.sessions
    .filter(s => !q || String(s.title || '').toLowerCase().includes(q) || (s.messages || []).some(m => String(m.text || '').toLowerCase().includes(q)))
    .sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.updated || 0) - (a.updated || 0)));
  if (!list.length) { el.innerHTML = `<div class="session-empty">Чатів не знайдено</div>`; return; }
  el.innerHTML = list.map(s => {
    const last = (s.messages || []).at(-1);
    return `<div class="session-item ${s.pinned ? 'pinned' : ''} ${s.id === state.activeSessionId ? 'active' : ''}" data-id="${s.id}">
      <div class="s-avatar">M</div><div class="s-body"><div class="s-title">${escapeHtml(s.title)}</div>
      <div class="s-last">${escapeHtml(last ? String(last.text).slice(0, 26) : 'Порожній чат')}</div></div>
      <button class="s-act pin ${s.pinned ? 'on' : ''}" data-pin="${s.id}" title="${s.pinned ? 'Відкріпити' : 'Закріпити'}">★</button>
      <button class="s-act" data-rename="${s.id}" title="Перейменувати">✎</button>
      <button class="s-act" data-dup="${s.id}" title="Дублювати">⧉</button>
      <button class="s-del" data-del="${s.id}" title="Видалити">×</button></div>`;
  }).join('');
  $$('.session-item', el).forEach(n => n.onclick = (e) => {
    if (e.target.closest('button')) return;
    state.activeSessionId = n.dataset.id; persistSessions();
    if (state.route === 'chats') render(); else { go('chats'); }
  });
  $$('[data-pin]', el).forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const s = state.sessions.find(x => x.id === b.dataset.pin);
    if (s) s.pinned = !s.pinned;
    persistSessions(); toast(s?.pinned ? 'Чат закріплено' : 'Чат відкріплено');
  });
  $$('[data-rename]', el).forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const s = state.sessions.find(x => x.id === b.dataset.rename); if (!s) return;
    modal('Перейменувати чат', `<input class="input" style="width:100%;margin-top:10px" value="${escapeHtml(s.title)}" maxlength="80">`, val => {
      if (!val || !val.trim()) return;
      s.title = val.trim().slice(0, 80); s.updated = Date.now();
      persistSessions(); render(); toast('Назву оновлено');
    });
  });
  $$('[data-dup]', el).forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    const s = state.sessions.find(x => x.id === b.dataset.dup); if (!s) return;
    const cp = JSON.parse(JSON.stringify(s));
    cp.id = uid(); cp.title = `${s.title || 'Чат'} (копія)`; cp.created = Date.now(); cp.updated = Date.now(); cp.pinned = false;
    state.sessions.unshift(cp); state.activeSessionId = cp.id;
    persistSessions(); render(); toast('Чат дубльовано');
  });
  $$('[data-del]', el).forEach(b => b.onclick = (e) => {
    e.stopPropagation();
    modal('Видалити чат?', `<div style="font-size:13px;color:#cfd3e6;line-height:1.5;margin-top:8px">Чат буде видалено з локального списку.Цю дію не можна скасувати.</div>`, () => {
      state.sessions = state.sessions.filter(s => s.id !== b.dataset.del);
      if (state.activeSessionId === b.dataset.del) state.activeSessionId = state.sessions[0]?.id || null;
      if (!state.sessions.length) { const s = newSession('MatirqGPT Chat'); state.activeSessionId = s.id; }
      persistSessions(); render(); toast('Чат видалено');
    });
  });
}

/* ------------------------------------------------------------- sessions io */
function sessionToMarkdown(s) {
  const head = `# ${s.title || 'Чат'}\n\n> Створено: ${new Date(s.created || Date.now()).toLocaleString('uk-UA')}\n> Оновлено: ${new Date(s.updated || Date.now()).toLocaleString('uk-UA')}\n\n---\n\n`;
  return head + (s.messages || []).map(m => `## ${m.role === 'user' ? 'Ви' : 'MatirqGPT'} · ${m.time || ''}\n\n${m.text || ''}\n`).join('\n');
}
async function exportSessions(all = false) {
  const list = all ? state.sessions : [activeSession()].filter(Boolean);
  if (!list.length) return toast('Немає чатів для експорту');
  const json = JSON.stringify({ app: 'MatirqHub', version: 6, exportedAt: new Date().toISOString(), sessions: list }, null, 2);
  const p = await api.saveFile({ title: all ? 'Експорт усіх чатів' : 'Експорт чату', defaultPath: all ? 'matirqhub-chats' : String(list[0].title || 'chat').replace(/[^\p{L}\p{N} _-]+/gu, '_'), filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (!p) return;
  const r = await api.writeTextFile(p, json);
  toast(r.ok ? (all ? 'Усі чати експортовано' : 'Чат експортовано') : 'Помилка експорту: ' + (r.error || ''));
}
function safeSession(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.messages)) return null;
  return {
    id: uid(), title: String(raw.title || 'Імпортований чат').slice(0, 80),
    created: Number(raw.created) || Date.now(), updated: Number(raw.updated) || Date.now(),
    pinned: !!raw.pinned,
    messages: raw.messages.filter(m => m && typeof m === 'object' && typeof m.text === 'string')
      .map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text, time: String(m.time || '') }))
  };
}
async function importSessions() {
  const p = await api.pickJson(); if (!p) return;
  const r = await api.readTextFile(p);
  if (!r?.ok) return toast('Помилка читання файлу: ' + (r?.error || ''));
  try {
    const data = JSON.parse(r.data);
    const incoming = Array.isArray(data) ? data : (data?.sessions || []);
    if (!Array.isArray(incoming)) return toast('Некоректний файл чатів');
    const added = incoming.map(safeSession).filter(Boolean);
    if (!added.length) return toast('У файлі немає валідних чатів');
    state.sessions.unshift(...added);
    state.activeSessionId = state.sessions[0].id;
    persistSessions(); go('chats'); toast(`Імпортовано чатів: ${added.length}`);
  } catch (e) { toast('Помилка імпорту: ' + (e.message || e)); }
}

/* ------------------------------------------------------------- chat search */
function clearChatHighlights(root) {
  root.querySelectorAll('mark.cs-hit').forEach(m => {
    const p = m.parentNode; if (!p) return;
    p.replaceChild(document.createTextNode(m.textContent), m); p.normalize();
  });
}
function markChatHighlights(root, query) {
  const q = query.toLowerCase(); if (!q) return 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; let n;
  while ((n = walker.nextNode())) nodes.push(n);
  let count = 0;
  for (const node of nodes) {
    const txt = node.textContent || ''; const low = txt.toLowerCase();
    if (!low.includes(q)) continue;
    const frag = document.createDocumentFragment(); let i = 0, idx;
    while ((idx = low.indexOf(q, i)) !== -1) {
      if (idx > i) frag.appendChild(document.createTextNode(txt.slice(i, idx)));
      const mark = document.createElement('mark');
      mark.className = 'cs-hit'; mark.dataset.cs = String(count++);
      mark.textContent = txt.slice(idx, idx + q.length); frag.appendChild(mark);
      i = idx + q.length;
    }
    if (i < txt.length) frag.appendChild(document.createTextNode(txt.slice(i)));
    node.parentNode.replaceChild(frag, node);
  }
  return count;
}
function updateChatSearchUI() {
  const c = $('#chatSearchCount');
  if (c) c.textContent = state.chatSearchCount ? `${state.chatSearchIdx + 1}/${state.chatSearchCount}` : '0/0';
}
function applyChatSearch() {
  const root = $('#chatScroll'); if (!root) return;
  clearChatHighlights(root);
  state.chatSearchCount = markChatHighlights(root, (state.chatSearchQuery || '').trim());
  state.chatSearchIdx = 0;
  if (state.chatSearchCount) jumpChatSearch(0);
  updateChatSearchUI();
}
function jumpChatSearch(dir) {
  const marks = $$('#chatScroll mark.cs-hit'); if (!marks.length) return;
  marks.forEach(m => m.classList.remove('cs-cur'));
  state.chatSearchIdx = (state.chatSearchIdx + dir + marks.length) % marks.length;
  marks[state.chatSearchIdx].classList.add('cs-cur');
  marks[state.chatSearchIdx].scrollIntoView({ block: 'center', behavior: 'smooth' });
  updateChatSearchUI();
}
function toggleChatSearch() {
  state.chatSearchOpen = !state.chatSearchOpen;
  if (!state.chatSearchOpen) { state.chatSearchQuery = ''; state.chatSearchIdx = 0; const root = $('#chatScroll'); if (root) clearChatHighlights(root); }
  if (state.route !== 'chats') { go('chats'); } else render();
  setTimeout(() => $('#chatSearchInput')?.focus(), 0);
}

/* ------------------------------------------------------------- shortcuts */
const SHORTCUTS = [
  ['Швидка команда', 'Ctrl + K'], ['Фокус-режим', 'Ctrl + Shift + F'], ['Пошук у чаті', 'Ctrl + F'],
  ['Гарячі клавіші', 'Ctrl + /'], ['Новий чат', 'Новий чат (sidebar)'], ['Надіслати', 'Enter'],
  ['Новий рядок', 'Shift + Enter'], ['Вставити зображення', 'Ctrl + V'], ['Закрити вікно', 'Esc'],
  ['Зупинити генерацію', 'Кнопка Стоп'], ['Експорт чату', 'Кнопка Експорт'], ['Скрін у Telegram', 'Кнопка 📸'], ['Перевірка оновлень', 'Налаштування']
];
function toggleShortcuts() {
  modal('Гарячі клавіші MatirqHub',
    `<div style="font-size:12px;color:#9aa2b8;margin-top:8px">Клавіші працюють у межах застосунку.</div><div class="shortcut-sheet">${SHORTCUTS.map(([l, k]) => `<div class="shortcut-row"><span>${escapeHtml(l)}</span><kbd>${escapeHtml(k)}</kbd></div>`).join('')}</div>`);
}

/* ------------------------------------------------------------- analytics */
function viewAnalytics() {
  const sessions = state.sessions;
  const msgs = sessions.flatMap(s => s.messages || []);
  const userMsgs = msgs.filter(m => m.role === 'user').length;
  const words = msgs.reduce((a, m) => a + String(m.text || '').trim().split(/\s+/).filter(Boolean).length, 0);
  const events = msgs.flatMap(m => m.agentEvents || []);
  const files = new Set(events.map(e => e.file).filter(Boolean));
  const thoughts = events.filter(e => e.type === 'Thought').length;
  const tools = Object.entries(state.toolCounts || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const active = [...sessions].sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 7);
  const maxMsgs = Math.max(1, ...active.map(s => (s.messages || []).length));
  const maxTools = Math.max(1, ...tools.map(t => t[1]));
  const maxSession = Math.max(1, ...sessions.map(s => (s.messages || []).length));

  const cards = [
    ['Чати', sessions.length, `${sessions.filter(s => s.pinned).length} закріплено`, 'brain'],
    ['Повідомлення', msgs.length, `${userMsgs} ваших · ${msgs.length - userMsgs} AI`, 'chat'],
    ['Слів у чатах', words, 'Підсумок текстів', 'code'],
    ['Дій агента', state.totalTools || 0, `${events.length} подій`, 'rocket'],
    ['Файлів змінено', files.size, 'У поточних сесіях', 'folder'],
    ['Думок AI', thoughts, 'Записаних думок', 'sparkles']
  ].map(([k, v, s, ic]) => `<div class="stat-card"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${escapeHtml(s)} ${icon(ic, 'icon sm')}</div></div>`).join('');

  const bar = active.map(s => {
    const n = (s.messages || []).length;
    return `<div class="bar-col" title="${escapeHtml(s.title)}"><div class="val">${n}</div><div class="bar" style="height:${Math.max(4, Math.round(n / maxMsgs * 100))}%"></div><div class="lbl">${escapeHtml(String(s.title || '').slice(0, 7))}</div></div>`;
  }).join('') || `<div class="session-empty">Ще немає чатів</div>`;

  const toolRows = tools.length ? tools.slice(0, 6).map(([k, v]) => `<div class="hbar"><span class="name">${escapeHtml(k)}</span><span class="track"><i class="fill" style="display:block;width:${Math.round(v / maxTools * 100)}%"></i></span><span class="num">${v}</span></div>`).join('') : `<div class="session-empty">Дії агента з'являться під час роботи AI</div>`;
  const sessionRows = [...sessions].sort((a, b) => (b.messages?.length || 0) - (a.messages?.length || 0)).slice(0, 5).map(s => {
    const n = (s.messages || []).length;
    return `<div class="hbar"><span class="name" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span><span class="track"><i class="fill" style="display:block;width:${Math.round(n / maxSession * 100)}%"></i></span><span class="num">${n}</span></div>`;
  }).join('') || `<div class="session-empty">Немає даних</div>`;

  return `<div class="section-title" style="margin-bottom:4px">Аналітика MatirqHub</div>
    <div style="font-size:12px;color:#8f96b2;margin-bottom:12px">Реальні дані з ваших локальних чатів та активності агента.</div>
    <div class="analytics-grid">${cards}</div>
    <div class="chart-panel"><div class="chart-title">Активність останніх чатів (повідомлення)</div><div class="bar-chart">${bar}</div></div>
    <div class="chart-panel"><div class="chart-title">Інструменти агента</div>${toolRows}</div>
    <div class="chart-panel"><div class="chart-title">Найактивніші чати</div>${sessionRows}</div>
    <div class="chart-panel"><div class="chart-title">Дані та резервні копії</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" data-export-all>${icon('copy','icon sm')} Експортувати всі чати (JSON)</button>
        <button class="btn ghost" data-import>${icon('folder','icon sm')} Імпортувати чати (JSON)</button>
      </div>
      <div style="font-size:11px;color:#8289a5;margin-top:10px">Експорт/імпорт працює через системний діалог файлів. Дані зберігаються локально.</div>
    </div>`;
}

function bindAnalytics() {
  const c = $('#content');
  const all = $('[data-export-all]', c); if (all) all.onclick = () => exportSessions(true);
  const imp = $('[data-import]', c); if (imp) imp.onclick = importSessions;
}

/* ------------------------------------------------------------- dashboard */
function viewDashboard() {
  const updateBanner = state.update?.available ? `<div class="panel" style="margin-top:14px;border-color:var(--neon)">
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap"><b>Доступне нове оновлення v${escapeHtml(state.update.version)}</b>
    <button class="btn" data-update-now>Оновити</button><span style="color:#8b8fae;font-size:11px">${escapeHtml((state.update.notes || '').slice(0, 120))}</span></div></div>` : '';
  const projects = state.projects.filter(p => (p.title || '').toLowerCase().includes(state.search.toLowerCase())).slice(0, 4);
  const projectHtml = projects.length ? projects.map(p => `
    <div class="project-row"><div class="project-cover"><img class="icon lg" src="assets/icons/game.png" alt=""></div><div class="p-main"><b>${escapeHtml(p.title)}</b><span>${escapeHtml((p.sourceNames || []).join(' + ') || 'Локальний проєкт')}</span></div>
    <span class="pill">● ${escapeHtml(p.status || 'Готово')}</span>
    <span class="p-meta">${fmtSize(p.size || 0)} • ${new Date(p.updatedAt || Date.now()).toLocaleDateString('uk-UA')}</span>
    <button class="play-btn" data-open-project="${p.id}" title="Відкрити папку">▶</button></div>`).join('')
    : `<div class="empty-state"><b>Ще немає проєктів</b><span>Створіть перший проєкт у Game Fusion.</span><br><br><button class="btn" data-route="fusion">Створити проєкт</button></div>`;

  const workLabel = state.settings.workDir ? state.settings.workDir.split(/[\\/]/).pop() : 'Не обрано';
  const pulse = `<section class="live-pulse page-enter">
    <div class="pulse-card"><div class="k">Локальний час</div><div class="v" id="pulseClock">${new Date().toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'})}</div><div class="s">Matirq Pulse</div></div>
    <div class="pulse-card"><div class="k">Чати</div><div class="v">${state.sessions.length}</div><div class="s">${state.streaming ? 'AI працює' : 'Готовий'}</div></div>
    <div class="pulse-card"><div class="k">Проєкти</div><div class="v">${state.projects.length}</div><div class="s">Локальний workspace</div></div>
    <div class="pulse-card"><div class="k">Робоча папка</div><div class="v" style="font-size:14px;line-height:1.2;margin-top:8px">${escapeHtml(workLabel)}</div><div class="s">${state.settings.model ? escapeHtml(state.settings.model) : 'Модель не задана'}</div></div>
  </section>`;
  return `${updateBanner}
  ${pulse}
  <section class="hero page-enter">
    <img class="hero-art" src="../assets/hero-matirq.png" alt="MatirqGPT — AI асистент">
    <div class="hero-content"><h1>MatirqHub <span>v12.0.1</span></h1><h2>Створюй. Модифікуй. Удосконалюй.</h2>
    <p>Об'єднуй ігри, оптимізуй проєкти та використовуй силу AI для унікального ігрового досвіду.</p>
    <button class="cta" data-start>Почати роботу →</button></div>
  </section>
  <section class="section"><div class="section-title">Можливості</div>
    <div class="feature-grid">
      <button class="feature-card" data-route="fusion"><div class="feature-icon"><img src="assets/icons/game.png" alt=""></div><h3>Game Fusion</h3><p>Смешивай 2–3 ігри<br>в одну.</p></button>
      <button class="feature-card" data-route="optimization"><div class="feature-icon"><img src="assets/icons/rocket.png" alt=""></div><h3>Оптимізація</h3><p>Покращуй продуктивність<br>і зменшуй затримки.</p></button>
      <button class="feature-card" data-route="decompiler"><div class="feature-icon"><img src="assets/icons/code.png" alt=""></div><h3>Декомпілятор</h3><p>Вилучай доступні асети<br>та аналізуй код.</p></button>
      <button class="feature-card" data-route="graphics"><div class="feature-icon"><img src="assets/icons/graphics.png" alt=""></div><h3>Улучшение графики</h3><p>Підвищуй якість графіки<br>за допомогою AI.</p></button>
    </div>
  </section>
  <section class="section"><div class="section-title">Популярные функции</div>
    <div class="popular-grid">
      <button class="popular-card" data-route="fusion"><div class="pop-art world"><span class="em">🌳</span></div><div class="pop-body"><div class="t"><h3>Game Fusion</h3><p>Наприклад: Minecraft + GTA</p></div><span class="round-btn">→</span></div></button>
      <button class="popular-card" data-route="optimization"><div class="pop-art gpu"><span class="em">🕹</span></div><div class="pop-body"><div class="t"><h3>Optimize Game</h3><p>Підвищ FPS і прибери лаги</p></div><span class="round-btn">→</span></div></button>
      <button class="popular-card" data-route="reduce"><div class="pop-art files"><span class="em">🗂</span></div><div class="pop-body"><div class="t"><h3>Reduce Game Size</h3><p>Зменши розмір гри</p></div><span class="round-btn">→</span></div></button>
    </div>
  </section>
  <section class="section"><div class="section-title">Мои проекты <button class="link" data-route="projects">Все проекты →</button></div>${projectHtml}</section>`;
}
function bindDashboard() {
  $$('[data-route]', $('#content')).forEach(b => b.onclick = () => go(b.dataset.route));
  $('[data-start]')?.addEventListener('click', () => { if (!state.sessions.length) newSession('MatirqGPT Chat'); go('chats'); });
  $('[data-update-now]')?.addEventListener('click', doUpdate);
  $$('[data-open-project]').forEach(b => b.onclick = () => {
    const p = state.projects.find(x => x.id === b.dataset.openProject); if (p) api.openPath(p.dir);
  });
}

/* ------------------------------------------------------------- right AI panel */
async function loadOcModels(force = false) {
  if (state.ocModelsLoading) return;
  if (state.ocModelsLoaded && !force) return;
  state.ocModelsLoading = true;
  try {
    const res = await api.opencodeModels();
    let list = [];
    if (Array.isArray(res?.models)) list = res.models;
    else if (Array.isArray(res)) list = res;
    else if (typeof res?.text === 'string') list = res.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(s => !/^models?:/i.test(s));
    state.ocModels = [...new Set(list.map(m => typeof m === 'string' ? m : (m.id || m.name || m.model || '')).filter(Boolean))];
    if (!state.ocModels.includes(state.settings.opencodeModel)) state.ocModels.unshift(state.settings.opencodeModel);
    state.ocModelsLoaded = true;
  } catch { state.ocModels = [state.settings.opencodeModel].filter(Boolean); }
  state.ocModelsLoading = false;
}
function modelPickerHtml(prefix) {
  const cur = state.settings.opencodeModel || 'opencode/hy4-flash-free';
  const short = cur.split('/').pop();
  return `<div class="model-picker" data-mp="${prefix}">
    <button class="model-picker-btn" id="${prefix}ModelBtn" title="${escapeHtml(cur)}"><img class="icon sm" src="assets/icons/brain.png" alt=""><span class="mp-label">${escapeHtml(short)}</span><span class="mp-caret">▾</span></button>
    <div class="model-picker-menu" id="${prefix}ModelMenu" hidden></div>
  </div>`;
}
function bindModelPicker(root, prefix) {
  const btn = $(`#${prefix}ModelBtn`, root);
  const menu = $(`#${prefix}ModelMenu`, root);
  if (!btn || !menu) return;
  const close = () => { menu.hidden = true; menu.innerHTML = ''; };
  const renderMenu = () => {
    const cur = state.settings.opencodeModel;
    const items = state.ocModels.length ? state.ocModels : [cur];
    menu.innerHTML = `<div class="mp-head">Модель OpenCode</div>` + items.map(m => `<button class="mp-item ${m===cur?'active':''}" data-model="${escapeHtml(m)}"><span>${escapeHtml(m)}</span>${m===cur?'<b>✓</b>':''}</button>`).join('') + `<div class="mp-foot">${state.ocModelsLoading?'Завантаження...':'Натисни, щоб змінити для діалогу'}</div>`;
    $$('.mp-item', menu).forEach(b => b.onclick = () => {
      state.settings.opencodeModel = b.dataset.model;
      saveSettings();
      close();
      const label = root.querySelector(`#${prefix}ModelBtn .mp-label`);
      if (label) label.textContent = state.settings.opencodeModel.split('/').pop();
      btn.title = state.settings.opencodeModel;
      toast('Модель: ' + state.settings.opencodeModel);
    });
  };
  btn.onclick = async (e) => {
    e.stopPropagation();
    if (!menu.hidden) { close(); return; }
    menu.hidden = false;
    menu.innerHTML = `<div class="mp-head">Модель OpenCode</div><div class="mp-foot">Завантаження...</div>`;
    await loadOcModels();
    renderMenu();
  };
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); }, { once:false });
}

function renderRightPanel() {
  const el = $('#rightPanel');
  const s = activeSession();
  const last = s?.messages.at(-1);
  el.innerHTML = `
    <div class="tabs"><button class="tab active" data-tab="chats">${icon('chat','icon sm')} Чаты (${state.sessions.length})</button><button class="tab" data-tab="notifications">${icon('bell','icon sm')} Уведомления</button></div>
    <div id="rpBody"></div>`;
  const body = $('#rpBody', el);
  const renderTab = () => {
    if (el.dataset.tab === 'notifications') {
      body.innerHTML = `<div style="margin-top:14px" class="panel"><h3>Уведомления</h3>${state.update?.available ? `<p style="color:#c1a6ff;font-size:12px">Доступне оновлення v${escapeHtml(state.update.version)}</p>` : `<p style="color:#8b8fae;font-size:12px">Нових повідомлень немає.</p>`}</div>`;
    } else {
      body.innerHTML = `<button class="rp-new" id="rpNew">+ Новый чат</button>
      <div class="rp-sessions">${state.sessions.map(x => {
        const m = x.messages.at(-1);
        return `<div class="rp-session ${x.id === state.activeSessionId ? 'active' : ''}" data-id="${x.id}">
          <div class="rp-avatar">${x.title.toLowerCase().includes('game') ? icon('game','icon sm') : x.title.toLowerCase().includes('developer') ? icon('code','icon sm') : icon('bot','icon sm')}</div>
          <div class="b"><b>${escapeHtml(x.title)}</b><span>${escapeHtml(m ? m.text.slice(0, 30) : 'Порожній чат')}</span></div>
          <span class="rp-time">${m?.time || ''}</span></div>`;
      }).join('')}</div>
      <div class="rp-welcome"><div class="who">MatirqGPT</div><b>Привіт! 👋</b><p>Я твій AI-помічник у MatirqHub.<br>Чим можу допомогти?</p></div>
      <div class="quick-actions"><button data-q="Створи гру">Створити гру</button><button data-tpl-send="0">⚡ Оптимізуй (варіанти)</button><button data-q="Смешай ігри">Смешать ігри</button><button data-q="Допомога">Помощь</button></div>
      <div class="rp-workdir" id="rpWorkDir" title="${escapeHtml(state.settings.workDir || 'Обрати робочу папку')}">${icon('folder','icon sm')} <span>${escapeHtml(state.settings.workDir ? state.settings.workDir.split(/[\\\\/]/).pop() : 'Обрати робочу папку')}</span></div>
      <div class="rp-live-status ${state.statusDone ? 'done' : ''}" id="rpStatus">${(state.streaming || state.chatStatus) ? escapeHtml(state.chatStatus || 'Думаю...') : ''}</div>
      ${state.attachedImage ? `<div class="attach-chip" id="attachChip">${icon('image','icon sm')} ${escapeHtml(state.attachedImage.split('\\').pop())} <span>✕</span></div>` : ''}
      <div class="composer" style="margin-top:18px"><div class="composer-row"><button class="send-btn" id="rpAttach" title="Прикріпити файл">${icon('attach','icon sm')}</button>
        <input id="rpInput" placeholder="Написати повідомлення..."><button class="send-btn" id="rpSend">${icon('send','icon sm')}</button></div>
        <div class="composer-tools">${modelPickerHtml('rp')}<button class="tpl-btn sm" id="tplBtnRp" title="Шаблони">${icon('sparkles','icon sm')}</button><span title="Зображення">${icon('image','icon sm')}</span><span title="Код">${icon('code','icon sm')}</span></div></div>`;
      $('#rpNew', body).onclick = createChat;
      const chip = $('#attachChip', body);
      if (chip) chip.onclick = () => { state.attachedImage = ''; renderRightPanel(); };
      const wd = $('#rpWorkDir', body);
      if (wd) wd.onclick = async () => {
        const p = await api.pickFolder();
        if (!p) return;
        state.settings.workDir = p;
        saveSettings();
        toast('Робочу папку обрано: ' + p.split(/[\\/]/).pop());
        renderRightPanel();
        if (state.route === 'chats') render();
      };
      $$('.rp-session', body).forEach(n => n.onclick = () => { state.activeSessionId = n.dataset.id; persistSessions(); renderRightPanel(); });
      $$('[data-q]', body).forEach(b => b.onclick = () => sendMessage(b.dataset.q));
      $$('[data-tpl-send]', body).forEach(b => b.onclick = () => sendMessage(PROMPT_TEMPLATES[+b.dataset.tplSend]?.text || ''));
      $('#rpSend', body).onclick = () => {
        const v = $('#rpInput', body).value.trim(); if (v) { $('#rpInput', body).value = ''; sendMessage(v); }
      };
      $('#rpInput', body).onkeydown = e => { if (e.key === 'Enter') $('#rpSend', body).click(); };
      $('#rpAttach', body).onclick = async () => {
        const p = await api.pickFile();
        if (p) { state.attachedImage = p; toast('Зображення прикріплено: ' + p.split('\\').pop()); renderRightPanel(); }
      };
      bindModelPicker(body, 'rp');
      const tplBtnRp = $('#tplBtnRp', body);
      if (tplBtnRp) tplBtnRp.onclick = (e) => { e.stopPropagation(); toggleTplMenu('tplBtnRp', 'rpInput'); };
    }
  };
  el.dataset.tab = 'chats';
  $$('.tab', el).forEach(b => b.onclick = () => {
    el.dataset.tab = b.dataset.tab;
    $$('.tab', el).forEach(t => t.classList.toggle('active', t === b));
    renderTab();
  });
  renderTab();
}
function createChat() {
  const s = newSession('Новий чат');
  state.activeSessionId = s.id; persistSessions();
  if (state.route === 'chats') render(); else { go('chats'); }
  toast('Створено новий чат');
}

/* ------------------------------------------------------------- prompt templates */
const PROMPT_TEMPLATES = [
  { icon: 'rocket', label: 'Оптимізуй будь-якою ціною', text: 'Перероби та оптимізуй код/проєкт будь-якою ціною, але НЕ змінюй файли, поки я не оберу варіант. Спочатку запропонуй мінімум 3 різні підходи — від безпечного до радикального. Для кожного вкажи: суть, плюси, мінуси, ризики, очікуваний приріст і вартість (час/ресурси). Потім обов’язково додай блок у точному форматі:\nВИБІР:\n1) Коротка назва — суть\n2) Коротка назва — суть\n3) Коротка назва — суть\nі спитай, який варіант я обираю.' },
  { icon: 'brain', label: 'Що краще? Порівняй', text: 'Порівняй можливі підходи до цієї задачі та чітко скажи, що краще і коли. Для кожного варіанту наведи плюси, мінуси та коли його варто обрати. Наприкінці додай блок:\nВИБІР:\n1) Варіант — суть\n2) Варіант — суть\n3) Варіант — суть\nі спитай мене, який варіант обрати. Поки я не відповім — нічого не змінюй.' },
  { icon: 'sparkles', label: 'Поясни код', text: 'Поясни цей код просто і коротко: що він робить, як працює, і де можливі проблеми.' },
  { icon: 'search', label: 'Знайди баг', text: 'Знайди можливі баги, edge-cases і проблеми безпеки в цьому коді. Запропонуй конкретні фікси.' },
  { icon: 'code', label: 'Рефакторинг', text: 'Зроби рефакторинг цього коду: покращ читабельність, структуру і назви, без зміни поведінки.' },
  { icon: 'file', label: 'Напиши тести', text: 'Напиши тести для цього коду. Покрий основні сценарії та edge-cases.' },
  { icon: 'rocket', label: 'Оптимізуй', text: 'Оптимізуй цей код за продуктивністю та простотою. Поясни, що саме змінилось.' },
  { icon: 'chat', label: 'Зроби коміт-меседж', text: 'Подивись на зміни в робочій папці та запропонуй короткий, зрозумілий commit message.' },
];
function closeTplMenu() { document.getElementById('tplMenu')?.remove(); }
function toggleTplMenu(anchorId, inputId) {
  const existing = document.getElementById('tplMenu');
  if (existing) { existing.remove(); if (existing.dataset.anchor === anchorId) return; }
  const anchor = document.getElementById(anchorId);
  const input = document.getElementById(inputId);
  if (!anchor || !input) return;
  const menu = document.createElement('div');
  menu.id = 'tplMenu'; menu.className = 'tpl-menu'; menu.dataset.anchor = anchorId;
  menu.innerHTML = `<div class="tpl-menu-head">Шаблони промптів</div>` + PROMPT_TEMPLATES.map((t, i) =>
    `<button class="tpl-item" data-tpl="${i}"><span class="tpl-ic">${iconHtml(t.icon)}</span><span class="tpl-lbl">${escapeHtml(t.label)}</span></button>`
  ).join('');
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mw = 280;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.left)) + 'px';
  menu.style.bottom = Math.max(8, window.innerHeight - r.top + 8) + 'px';
  menu.querySelectorAll('[data-tpl]').forEach(btn => btn.onclick = (e) => {
    e.stopPropagation();
    const t = PROMPT_TEMPLATES[+btn.dataset.tpl];
    if (!t) return;
    const inp = document.getElementById(inputId);
    if (inp) { inp.value = t.text; inp.focus(); inp.selectionStart = inp.selectionEnd = inp.value.length; }
    closeTplMenu();
  });
  setTimeout(() => document.addEventListener('click', function onDoc(ev) {
    if (!document.getElementById('tplMenu')) { document.removeEventListener('click', onDoc); return; }
    if (ev.target.closest('#tplMenu') || ev.target.closest('#' + anchorId)) return;
    closeTplMenu(); document.removeEventListener('click', onDoc);
  }), 0);
}

function toggleFocusMode() {
  const sh = document.getElementById('shell');
  if (!sh) return;
  const on = sh.classList.toggle('focus-mode');
  document.querySelectorAll('.focus-btn').forEach(b => b.classList.toggle('active', on));
  toast(on ? 'Фокус-режим увімкнено' : 'Фокус-режим вимкнено');
}

/* ------------------------------------------------------------- chat */
function renderChatPage(c) {
  const s = activeSession();
  c.innerHTML = `<div class="chat-page">
    <div class="chat-head"><h2>${escapeHtml(s?.title || 'Чат')}</h2><span class="status ${state.statusDone ? 'done' : ''}" id="chatStatus">${escapeHtml(state.chatStatus || '')}</span>
      <button class="btn ghost" id="chatWorkDir" title="${escapeHtml(state.settings.workDir || 'Обрати робочу папку')}">${icon('folder','icon sm')} ${escapeHtml(state.settings.workDir ? state.settings.workDir.split(/[\\\\/]/).pop() : 'Папка')}</button>
      <button class="btn ghost" id="chatStop" style="margin-left:auto" ${state.streaming ? '' : 'disabled'}>${icon('stop','icon sm')} Зупинити</button>
      <button class="btn ghost focus-btn ${document.getElementById('shell')?.classList.contains('focus-mode') ? 'active' : ''}" id="chatFocus" title="Фокус-режим (Ctrl+Shift+F)">${icon('panel','icon sm')} Фокус</button>
      <button class="btn ghost" id="chatRegen">${icon('refresh','icon sm')} Регенерувати</button>
      <button class="btn ghost" id="chatExport" title="Експортувати чат у JSON">${icon('copy','icon sm')} Експорт</button></div>
    ${state.chatSearchOpen ? `<div class="chat-search-bar"><img class="icon sm" src="assets/icons/search.png" alt=""><input id="chatSearchInput" placeholder="Пошук у чаті..." value="${escapeHtml(state.chatSearchQuery)}"><span class="cs-count" id="chatSearchCount">0/0</span><button id="chatSearchPrev" title="Попередній">↑</button><button id="chatSearchNext" title="Наступний">↓</button><button id="chatSearchClose" title="Закрити">✕</button></div>` : ''}
    <div class="chat-scroll" id="chatScroll">${(s?.messages || []).map((m, i) => ({ m, i })).slice(-80).map(({ m, i }) => `
      <div class="msg ${m.role === 'user' ? 'user' : ''}" data-i="${i}"><div class="who">${m.role === 'user' ? 'Ви' : 'MatirqGPT'} · ${m.time || ''}</div>
      <div class="md">${markdown(m.text)}</div>
      ${m.role !== 'user' ? choicesHtml(m, i) : ''}
      ${(m.agentEvents && m.agentEvents.length) ? `<details class="agent-history"><summary>Активність агента · ${m.totalTools || m.agentEvents.length} дій</summary>${activityPanelHtml(m.agentEvents, { live:false })}</details>` : (m.activities && m.activities.length ? `<div class="activity-trace">${m.activities.map(a => activityRow(a)).join('')}</div>` : '')}
      <div class="msg-actions"><button data-copy="${i}">Копіювати</button>${m.role === 'assistant' ? `<button data-regen="${i}">↻ Повторити</button>` : ''}</div></div>`).join('')}
      ${state.streaming ? `<div id="activityCard">${activityPanelHtml(state.agentEvents, { live: true })}</div>
      <div class="msg" id="streamBubble"><div class="who">MatirqGPT · ${nowTime()}</div><div class="md" id="streamText">${markdown(state.streamText || '')}</div></div>` : ''}
    </div>
    ${window.MHWorkstation?.panelHtml() || ''}
    <div class="chat-composer-wrap">
      ${state.attachedImage ? `<div class="attach-chip" id="chatAttachChip">${icon('image','icon sm')} ${escapeHtml(state.attachedImage.split(/[\\/]/).pop())} <span title="Прибрати">✕</span></div>` : ''}
      <div class="chat-composer-bar">${modelPickerHtml('chat')}<button class="tpl-btn" id="chatAttachFile" title="Прикріпити файл до задачі">${icon('attach','icon sm')} Файл</button><button class="tpl-btn" id="chatAttachImage" title="Прикріпити зображення">${icon('image','icon sm')} Фото</button><span class="composer-hint">Модель можна змінити під час діалогу</span><button class="tpl-btn" id="tplBtnChat" title="Шаблони промптів">${icon('sparkles','icon sm')} Шаблони</button></div>
      <div class="chat-composer"><textarea id="chatInput" placeholder="Напишіть повідомлення... (Enter — надіслати, Ctrl+V — вставити зображення)"></textarea>
      <button class="btn" id="chatSend" ${state.streaming ? 'disabled' : ''}>${state.streaming ? 'Працюю...' : icon('send','icon sm') + ' Надіслати'}</button></div>
    </div></div>`;

  $('#chatSend', c).onclick = () => {
    const v = $('#chatInput', c).value.trim(); if (!v) return;
    $('#chatInput', c).value = ''; sendMessage(v);
  };
  $('#chatInput', c).onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chatSend', c).click(); }
  };
  $('#chatStop', c).onclick = async () => { await api.chatStop(); finishStream({ stopped: true }); toast('Генерацію зупинено'); };
  $('#chatRegen', c).onclick = () => regenerate();
  const focusBtn = $('#chatFocus', c);
  if (focusBtn) focusBtn.onclick = () => toggleFocusMode();
  const expBtn = $('#chatExport', c);
  if (expBtn) expBtn.onclick = () => exportSessions(false);
  if (state.chatSearchOpen) {
    const si = $('#chatSearchInput', c);
    if (si) si.oninput = () => { state.chatSearchQuery = si.value; applyChatSearch(); };
    const prev = $('#chatSearchPrev', c); if (prev) prev.onclick = () => jumpChatSearch(-1);
    const next = $('#chatSearchNext', c); if (next) next.onclick = () => jumpChatSearch(1);
    const close = $('#chatSearchClose', c); if (close) close.onclick = () => toggleChatSearch();
    if (si) si.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); jumpChatSearch(e.shiftKey ? -1 : 1); } if (e.key === 'Escape') { e.preventDefault(); toggleChatSearch(); } };
    applyChatSearch();
  }
  $('#chatWorkDir', c).onclick = async () => {
    const p = await api.pickFolder();
    if (!p) return;
    state.settings.workDir = p;
    saveSettings();
    toast('Робочу папку обрано: ' + p.split(/[\\/]/).pop());
    if (state.route === 'chats') render();
  };
  const attachFile = $('#chatAttachFile', c);
  if (attachFile) attachFile.onclick = async () => {
    const file = await api.pickAnyFile(); if (!file) return;
    const r = await api.wsAttachRead({ file });
    if (!r.ok) return toast(r.error || 'Не вдалося прочитати файл');
    toast(`Файл додано до контексту: ${r.name}`);
  };
  const attachImage = $('#chatAttachImage', c);
  if (attachImage) attachImage.onclick = async () => {
    const p = await api.pickFile(); if (!p) return;
    state.attachedImage = p; toast('Зображення прикріплено'); render();
  };
  const tplBtnChat = $('#tplBtnChat', c);
  if (tplBtnChat) tplBtnChat.onclick = (e) => { e.stopPropagation(); toggleTplMenu('tplBtnChat', 'chatInput'); };
  const chatChip = $('#chatAttachChip', c);
  if (chatChip) chatChip.onclick = () => { state.attachedImage = ''; if (state.route === 'chats') render(); };
  $$('[data-choose]', c).forEach(b => b.onclick = () => chooseOption(+b.dataset.msg, +b.dataset.choose));
  $$('[data-copy]', c).forEach(b => b.onclick = () => {
    const m = activeSession()?.messages[+b.dataset.copy];
    navigator.clipboard?.writeText(m?.text || '');
    toast('Повідомлення скопійовано');
  });
  $$('[data-regen]', c).forEach(b => b.onclick = () => regenerate(+b.dataset.regen));
  $$('.copy-code', c).forEach(b => b.onclick = () => {
    const code = b.closest('.code-wrap')?.querySelector('code')?.textContent || '';
    navigator.clipboard?.writeText(code); toast('Код скопійовано');
  });
  const sc = $('#chatScroll', c); if (sc) sc.scrollTop = sc.scrollHeight;
  bindActivityInteractions(c);
  bindModelPicker(c, 'chat');
  window.MHWorkstation?.bindPanel(c);
}
function regenerate(index) {
  const s = activeSession(); if (!s) return;
  const i = index == null ? s.messages.length - 1 : index;
  const msg = s.messages[i];
  if (msg?.role === 'user') { sendMessage(msg.text); return; }
  const prev = [...s.messages.slice(0, i)].reverse().find(m => m.role === 'user');
  if (prev) { s.messages.splice(i, 1); persistSessions(); sendMessage(prev.text); }
}
function finishStream(result) {
  if (!state.streaming) return;
  const activities = state.activityLog.slice();
  const agentEvents = state.agentEvents.slice();
  const toolCounts = { ...state.toolCounts };
  const totalTools = state.totalTools;
  const stopped = !!(result && result.stopped);
  const ok = stopped ? true : (!result || result.ok !== false);
  state.streaming = false;
  state.statusDone = true;
  state.chatStatus = stopped ? 'Зупинено' : (ok ? 'Готово' : 'Помилка');
  const s = activeSession();
  let text = state.streamText.trim();
  if (!text && result && result.ok === false && result.text) {
    text = 'Помилка: ' + result.text.replace(/\x1b\[[0-9;]*m/g, '').trim();
  }
  if (s && text) {
    s.messages.push({ role: 'assistant', text, time: nowTime(), activities, agentEvents, toolCounts, totalTools });
    persistSessions();
  }
  state.streamText = '';
  state.activityLog = [];
  state.agentEvents = [];
  state.toolCounts = {};
  state.totalTools = 0;
  state.expandedDiffs = {};
  if (state.route === 'chats') render(); else if (state.route === 'dashboard') renderRightPanel();
}
async function sendMessage(text) {
  if (state.streaming || !text?.trim()) return;
  let s = activeSession();
  if (!s) { s = newSession('MatirqGPT Chat'); state.activeSessionId = s.id; }
  if (s.title === 'Новий чат' || s.title === 'MatirqGPT Chat') {
    s.title = text.trim().slice(0, 42).replace(/\n/g, ' ');
  }
  s.messages.push({ role: 'user', text: text.trim(), time: nowTime() });
  s.updated = Date.now(); persistSessions();
  if (state.settings.wsMode !== false && window.MHWorkstation) {
    if (state.route === 'chats') render(); else renderSidebarSessions();
    window.MHWorkstation.handleSend(text.trim());
    return;
  }
  state.streaming = true; state.streamText = ''; state.chatStatus = 'Думаю...';
  state.activityLog = []; state.agentEvents = []; state.toolCounts = {}; state.totalTools = 0; state.expandedDiffs = {}; state.statusDone = false;
  if (state.route === 'chats') render(); else renderSidebarSessions();

  const history = s.messages.slice(-10).map(m => ({ role: m.role, content: m.text }));
  const imagePath = state.attachedImage;
  state.attachedImage = '';
  await api.chat({ text: text.trim(), history, settings: state.settings, imagePath });
}

/* ------------------------------------------------------------- fusion */
function viewFusion() {
  const src = state.fusion.sources;
  return `<div class="page-head"><div><h1>Game Fusion</h1><p>Обирай 1–3 локальні ігри та створюй новий проєкт. Оригінали ніколи не змінюються.</p></div><button class="btn" id="addSource">+ Додати гру</button></div>
  <div class="panel-grid">
    <div class="panel"><h3>Вихідні ігри</h3><div id="fusionSources">${src.length ? src.map((x, i) => `<div class="kv"><span>${i + 1}. ${escapeHtml(x.name)}</span><span>${fmtSize(x.totalBytes || 0)} · ${(x.assets || []).length} ассетів</span></div>`).join('') : `<div class="empty-state">Додайте локальну папку з грою</div>`}</div>
      <div style="margin-top:14px"><h3>Компоненти для змішування</h3><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${state.fusion.components.map(c => `<button class="chip on" data-comp="${c}">${c}</button>`).join('')}</div></div>
      <div style="margin-top:18px"><button class="btn" id="makeBlueprint" ${src.length ? '' : 'disabled'}>${icon('brain','icon sm')} Створити blueprint</button>
      <button class="btn ghost" id="createProject" ${state.fusion.blueprint ? '' : 'disabled'}>📦 Створити проєкт</button></div></div>
    <div class="panel"><h3>Blueprint / план</h3><div class="log" id="fusionLog">${escapeHtml(state.fusion.blueprint || 'Поки порожньо. Додайте ігри та натисніть «Створити blueprint».')}</div></div>
  </div>`;
}
function bindFusion() {
  $('#addSource').onclick = async () => {
    if (state.fusion.sources.length >= 3) return toast('Максимум 3 ігри');
    const p = await api.pickFolder(); if (!p) return;
    toast('Сканую папку...');
    const r = await api.scanFolder(p);
    if (!r.ok) return toast(r.error);
    state.fusion.sources.push(r); render();
  };
  $$('[data-comp]').forEach(b => b.onclick = () => {
    const c = b.dataset.comp;
    state.fusion.components = state.fusion.components.includes(c) ? state.fusion.components.filter(x => x !== c) : [...state.fusion.components, c];
    render();
  });
  $('#makeBlueprint').onclick = () => {
    const names = state.fusion.sources.map(s => s.name);
    const kinds = {};
    state.fusion.sources.forEach(s => Object.entries(s.kinds || {}).forEach(([k, v]) => kinds[k] = (kinds[k] || 0) + v));
    state.fusion.blueprint = [
      `# Blueprint: ${names.join(' × ')}`,
      ``,
      `Компоненти: ${state.fusion.components.join(', ')}`,
      `Вихідні папки (не змінюються): ${state.fusion.sources.map(s => s.path).join(' | ')}`,
      ``,
      `Виявлені типи ассетів: ${Object.entries(kinds).sort((a,b)=>b[1]-a[1]).slice(0,10).map(([k,v])=>`${k} (${v})`).join(', ')}`,
      `Загальний розмір вихідних файлів: ${fmtSize(state.fusion.sources.reduce((a,s)=>a+s.totalBytes,0))}`,
      ``,
      `План: створити окремий проєкт з маніфестом та посиланнями на вихідні папки.`,
      `Original games are never modified or copied. No DRM bypass, no pirated downloads.`
    ].join('\n');
    render();
  };
  $('#createProject').onclick = async () => {
    const r = await api.makeProject({ title: state.fusion.sources.map(s => s.name).join(' + '), sources: state.fusion.sources, blueprint: state.fusion.blueprint, components: state.fusion.components });
    if (r.ok) { state.projects = await api.listProjects(); toast('Проєкт створено'); go('projects'); }
  };
}

/* ------------------------------------------------------------- lab pages */
const LAB_TITLES = {
  decompiler: ['Декомпілятор', 'Аналіз локальної папки: список доступних ассетів та безпечна робоча копія.'],
  optimization: ['Оптимізація', 'Профілі продуктивності та безпечна обробка копії ассетів.'],
  reduce: ['Сжатие игры', 'Оцінка розміру та створення оптимізованої робочої копії.'],
  graphics: ['Улучшение графики', 'Аналіз текстур і підготовка покращеної копії (AI-профіль).']
};
function viewLab(kind) {
  const [title, sub] = LAB_TITLES[kind];
  const s = state.lab.scan;
  const kinds = s ? Object.entries(s.kinds).sort((a, b) => b[1] - a[1]).slice(0, 10) : [];
  return `<div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div><button class="btn" id="pickFolder">${icon('folder','icon sm')} Обрати папку</button></div>
  <div class="panel-grid">
    <div class="panel"><h3>Аналіз</h3>${s ? `
      <div class="kv"><span>Папка</span><span>${escapeHtml(s.name)}</span></div>
      <div class="kv"><span>Файлів</span><span>${s.fileCount}</span></div>
      <div class="kv"><span>Розмір</span><span>${fmtSize(s.totalBytes)}</span></div>
      <div class="kv"><span>Ассетів</span><span>${s.assets.length}</span></div>
      <div style="margin-top:12px">${kinds.map(([k, v]) => `<span class="chip" style="display:inline-block;margin:3px">${k}: ${v}</span>`).join('')}</div>
      <div style="margin-top:16px"><button class="btn" id="makeWorkspace">🛡 Створити безпечну копію</button></div>
      <div class="log" id="labLog" style="margin-top:12px"></div>` : `<div class="empty-state">Оберіть локальну папку для аналізу</div>`}</div>
    <div class="panel"><h3>${kind === 'graphics' ? 'Порівняння графіки' : kind === 'reduce' ? 'Розмір' : 'Ассети'}</h3>
      ${kind === 'graphics' ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><div><div class="pop-art gpu" style="height:140px;display:grid;place-items:center">До</div><p style="font-size:11px;color:#888ca8;margin-top:6px">Оригінальна текстура</p></div><div><div class="pop-art files" style="height:140px;display:grid;place-items:center">Після</div><p style="font-size:11px;color:#888ca8;margin-top:6px">AI-профіль (план)</p></div></div>` : ''}
      ${s ? `<div style="max-height:320px;overflow:auto;margin-top:10px">${s.assets.slice(0, 60).map(a => `<div class="kv"><span>${escapeHtml(a.name)}</span><span>${a.ext} · ${fmtSize(a.size)}</span></div>`).join('')}</div>` : `<p style="color:#7f83a3;font-size:12px">Після аналізу тут з'явиться список файлів.</p>`}
    </div>
  </div>`;
}
function bindLab(kind) {
  $('#pickFolder').onclick = async () => {
    const p = await api.pickFolder(); if (!p) return;
    const r = await api.scanFolder(p);
    if (!r.ok) return toast(r.error);
    state.lab.scan = r; render();
  };
  $('#makeWorkspace')?.addEventListener('click', async () => {
    const kinds = state.route === 'graphics' ? ['png','jpg','jpeg','webp','dds','tga'] : state.route === 'reduce' ? ['png','jpg','wav','ogg','mp3'] : [];
    const r = await api.makeWorkspace({ source: state.lab.scan.root, kinds });
    const log = $('#labLog');
    if (r.ok && log) log.textContent = `Створено безпечну робочу копію:\n${r.dir}\nСкопійовано файлів: ${r.copied}\nРозмір: ${fmtSize(r.bytes)}\nОригінальні файли не змінено.`;
    else toast(r.error || 'Помилка');
  });
}

/* ------------------------------------------------------------- projects */
function viewProjects() {
  return `<div class="page-head"><div><h1>Проекты</h1><p>Локальні проєкти MatirqHub. Оригінальні ігри не копіюються.</p></div><button class="btn" data-route="fusion">+ Новий проєкт</button></div>
  ${state.projects.length ? state.projects.map(p => `<div class="project-row"><div class="project-cover">📦</div><div class="p-main"><b>${escapeHtml(p.title)}</b><span>${escapeHtml((p.sourceNames || []).join(' + '))}</span></div>
    <span class="pill">${escapeHtml(p.status || 'Готово')}</span><span class="p-meta">${fmtSize(p.size || 0)}</span>
    <button class="play-btn" data-open="${p.id}" title="Відкрити папку">↗</button><button class="btn ghost" data-del="${p.id}">Видалити</button></div>`).join('') : `<div class="empty-state"><b>Проєктів немає</b><span>Створіть перший у Game Fusion.</span></div>`}`;
}
function bindProjects() {
  $$('[data-route]').forEach(b => b.onclick = () => go(b.dataset.route));
  $$('[data-open]').forEach(b => b.onclick = () => { const p = state.projects.find(x => x.id === b.dataset.open); if (p) api.openPath(p.dir); });
  $$('[data-del]').forEach(b => b.onclick = () => {
    modal('Видалити проєкт?', '<p style="color:#9296b5;font-size:12px">Проєкт і його папка будуть видалені. Оригінальні ігри не постраждають.</p>', async () => {
      await api.deleteProject(b.dataset.del); state.projects = await api.listProjects(); render(); toast('Видалено');
    });
  });
}

/* ------------------------------------------------------------- profile */
function viewProfile() {
  return `<div class="page-head"><div><h1>Профиль</h1><p>Локальний профіль MatirqHub.</p></div></div>
  <div class="panel" style="max-width:560px"><div style="display:flex;align-items:center;gap:16px;margin-bottom:18px">
    <div class="avatar" style="width:64px;height:64px;font-size:24px">${escapeHtml((state.settings.playerName || 'S')[0].toUpperCase())}</div>
    <div><h2 style="font-size:20px">${escapeHtml(state.settings.playerName || 'slava_gg')}</h2><span style="color:#10b981;font-size:12px">● Онлайн</span></div></div>
    <div class="field"><label>Ім'я користувача</label><input id="profName" value="${escapeHtml(state.settings.playerName || '')}"></div>
    <div class="field"><label>Статус</label><input value="Онлайн" disabled></div>
    <button class="btn" id="profSave">Зберегти</button></div>`;
}
function bindProfile() {
  $('#profSave').onclick = () => {
    state.settings.playerName = $('#profName').value.trim() || 'slava_gg';
    saveSettings(); $('#profileName').textContent = state.settings.playerName;
    $('#profileAvatar').textContent = state.settings.playerName[0].toUpperCase();
    toast('Профіль збережено');
  };
}

/* ------------------------------------------------------------- settings */
function viewSettings() {
  const st = state.settings;
  return `<div class="page-head"><div><h1>Налаштування</h1><p>AI-провайдер, робоча папка, оновлення та інтерфейс.</p></div></div>
  <div class="panel-grid">
    <div class="panel"><h3>AI / чат</h3>
      <div class="toggle-row"><span>Використовувати OpenCode CLI</span><div class="switch ${st.useOpencode ? 'on' : ''}" id="swOpencode"></div></div>
      <div class="field"><label>Модель OpenCode</label><input id="setOcModel" value="${escapeHtml(st.opencodeModel || 'opencode/hy4-flash-free')}"></div>
      <div class="field"><label>Агент OpenCode</label><input id="setAgent" value="${escapeHtml(st.agent || 'matirq-chat')}"></div>
      <div class="field"><label>Провайдер (HTTP fallback)</label><input id="setProvider" value="${escapeHtml(st.provider)}"></div>
      <div class="field"><label>Endpoint (OpenAI-compatible)</label><input id="setEndpoint" value="${escapeHtml(st.endpoint)}"></div>
      <div class="field"><label>Модель</label><input id="setModel" value="${escapeHtml(st.model)}"></div>
      <div class="field"><label>API ключ</label><input id="setKey" type="password" value="${escapeHtml(st.key)}"></div>
      <div class="toggle-row"><span>Автоматичний вибір моделі (Smart Model Router)</span><div class="switch ${st.autoModel !== false ? 'on' : ''}" id="swAutoModel"></div></div>
      <div class="field"><label>Бажана модель (якщо авто вимкнено)</label><input id="setPreferredModel" value="${escapeHtml(st.preferredModel || '')}" placeholder="provider/model"></div>
      <div class="toggle-row"><span>Дозволити надсилати приватні файли зовнішньому провайдеру</span><div class="switch ${st.allowExternalPrivate ? 'on' : ''}" id="swExternal"></div></div>
      <div class="field"><label>Робоча папка</label><div style="display:flex;gap:8px"><input id="setWorkDir" value="${escapeHtml(st.workDir || '')}" placeholder="Обери папку для проєктів/контексту" style="flex:1"><button class="btn ghost" id="pickWorkDir">Обрати</button></div></div>
      <div style="display:flex;gap:8px"><button class="btn" id="saveSettings">Зберегти</button><button class="btn ghost" id="testConn">Порада</button></div></div>
    <div class="panel"><h3>Оновлення та інтерфейс</h3>
      <div class="field"><label>GitHub репозиторій оновлень</label><input id="setRepo" value="${escapeHtml(st.updateRepo)}"></div>
      <button class="btn" id="checkUpdate">Перевірити оновлення</button><div id="updText" style="color:#9296b5;font-size:12px;margin-top:8px"></div>
      <div class="toggle-row" style="margin-top:16px"><span>Зменшити анімації (Reduce Motion)</span><div class="switch ${st.reduceMotion ? 'on' : ''}" id="swMotion"></div></div>
      <div class="field" style="margin-top:12px"><label>Візуальний профіль</label><select id="setVisualProfile" class="mh-select">
        <option value="auto" ${(st.visualProfile || 'auto') === 'auto' ? 'selected' : ''}>Авто (рекомендовано)</option>
        <option value="quality" ${st.visualProfile === 'quality' ? 'selected' : ''}>QUALITY — максимальна якість</option>
        <option value="balanced" ${(st.visualProfile || 'auto') === 'balanced' ? 'selected' : ''}>BALANCED — баланс</option>
        <option value="performance" ${st.visualProfile === 'performance' ? 'selected' : ''}>PERFORMANCE — продуктивність</option>
      </select></div>
      <div class="field"><label>Інтенсивність анімацій: ${st.animationIntensity ?? 1}×</label><input id="setAnimIntensity" type="range" min="0.3" max="1.5" step="0.1" value="${st.animationIntensity ?? 1}"></div>
      <div style="font-size:10px;color:#7f879f">Поточний профіль: <b id="motionCurrent">${window.Motion?.profile || 'balanced'}</b> · FPS: <b id="motionFps">вимірювання…</b></div>
      <div style="margin-top:16px"><button class="btn ghost" id="installOc">Встановити OpenCode</button></div>
      <div class="log" id="setLog" style="margin-top:12px"></div></div>
  </div>
  <div class="panel" style="margin-top:14px"><h3>Діагностика / Логер</h3>
    <div class="field"><label>Webhook URL (Discord/HTTP)</label><input id="setDiagWebhook" value="${escapeHtml(st.diagWebhook || '')}" placeholder="https://discord.com/api/webhooks/... або https://..."></div>
    <div class="toggle-row"><span>Авто-відправка звіту при помилці</span><div class="switch ${st.diagAutoSend ? 'on' : ''}" id="swDiagAuto"></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="sendDiag">Надіслати звіт зараз</button><button class="btn ghost" id="viewDiag">Показати логи</button></div>
    <div class="log" id="diagLog" style="margin-top:12px;max-height:180px;overflow:auto"></div></div>
  <div class="panel" style="margin-top:14px"><h3>Telegram Bot</h3>
    <div style="font-size:11px;color:#8f96b2;margin-bottom:10px">Використовується вбудований бот MatirqHub (токен зашифровано в коді). Chat ID визначається автоматично. Команди в Telegram: <b>/ask &lt;задача&gt;</b>, /status, /pause, /resume, /stop, /approve, /tools, /history, /model, /qa, /build, /checkpoint, /restore, /screen, /log, /help. Кнопки на картці комп’ютера теж керують MatirqGPT.</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" id="tgTest">Перевірити / знайти chat</button>
      <button class="btn ghost" id="tgScreen">📸 Скрін у Telegram</button>
      <button class="btn ghost" id="tgLog">📄 Логи в Telegram</button>
      <button class="btn ghost" id="tgBoth">📦 Скрін + логи</button>
    </div>
    <div class="log" id="tgStatus" style="margin-top:12px;min-height:20px"></div></div>`;
}
function bindSettings() {
  $('#swOpencode').onclick = e => { state.settings.useOpencode = !state.settings.useOpencode; e.currentTarget.classList.toggle('on', state.settings.useOpencode); saveSettings(); };
  $('#swMotion').onclick = e => {
    state.settings.reduceMotion = !state.settings.reduceMotion;
    e.currentTarget.classList.toggle('on', state.settings.reduceMotion);
    document.body.classList.toggle('reduce-motion', state.settings.reduceMotion);
    saveSettings();
  };
  $('#saveSettings').onclick = () => {
    Object.assign(state.settings, {
      opencodeModel: $('#setOcModel').value.trim(), agent: $('#setAgent').value.trim(),
      workDir: $('#setWorkDir').value.trim(),
      provider: $('#setProvider').value.trim(), endpoint: $('#setEndpoint').value.trim(),
      model: $('#setModel').value.trim(), key: $('#setKey').value.trim(), updateRepo: $('#setRepo').value.trim(),
      diagWebhook: $('#setDiagWebhook').value.trim(),
      preferredModel: $('#setPreferredModel').value.trim(),
      visualProfile: $('#setVisualProfile')?.value || 'auto',
      animationIntensity: Number($('#setAnimIntensity')?.value || 1)
    });
    saveSettings(); toast('Налаштування збережено');
  };
  $('#testConn').onclick = () => toast(state.settings.useOpencode ? 'Використовується OpenCode CLI (з HTTP fallback у налаштуваннях).' : 'Вкажи OpenAI-compatible endpoint, модель і API ключ.');
  $('#checkUpdate').onclick = async () => {
    $('#updText').textContent = 'Перевіряю...';
    await checkUpdate(false);
    const r = state.update;
    $('#updText').textContent = r?.ok ? (r.available ? `Доступне оновлення v${r.version}` : `У вас актуальна версія`) : ($('#updText').textContent || 'Не вдалося перевірити');
  };
  $('#pickWorkDir').onclick = async () => {
    const p = await api.pickFolder();
    if (!p) return;
    $('#setWorkDir').value = p;
    state.settings.workDir = p;
    saveSettings();
    toast('Робочу папку обрано');
  };
  $('#installOc').onclick = async () => {
    $('#setLog').textContent = 'Завантажую OpenCode...';
    const r = await api.opencodeInstall();
    $('#setLog').textContent = r.ok ? `Встановлено: ${r.path}` : r.error;
  };
  $('#swDiagAuto').onclick = e => { state.settings.diagAutoSend = !state.settings.diagAutoSend; e.currentTarget.classList.toggle('on', state.settings.diagAutoSend); saveSettings(); };
  const prof = $('#setVisualProfile'), intens = $('#setAnimIntensity');
  if (prof) prof.onchange = () => {
    state.settings.visualProfile = prof.value;
    const p = prof.value === 'auto' ? window.Motion.detect() : prof.value;
    window.Motion.apply(p, Number(intens?.value || 1)); saveSettings();
    toast('Профіль: ' + p);
  };
  if (intens) intens.oninput = () => {
    state.settings.animationIntensity = Number(intens.value);
    window.Motion.apply(state.settings.visualProfile === 'auto' ? window.Motion.detect() : state.settings.visualProfile, Number(intens.value));
    const label = intens.parentElement?.querySelector('label'); if (label) label.textContent = `Інтенсивність анімацій: ${Number(intens.value).toFixed(1)}×`;
    saveSettings();
  };
  $('#swAutoModel').onclick = e => { state.settings.autoModel = state.settings.autoModel === false; e.currentTarget.classList.toggle('on', state.settings.autoModel !== false); saveSettings(); };
  $('#swExternal').onclick = e => { state.settings.allowExternalPrivate = !state.settings.allowExternalPrivate; e.currentTarget.classList.toggle('on', state.settings.allowExternalPrivate); saveSettings(); };
  $('#viewDiag').onclick = async () => {
    const r = await api.diagGetLogs();
    $('#diagLog').textContent = r.ok ? r.logs.map(l => `[${l.t}] ${l.level} ${l.msg}${l.extra?' | '+l.extra:''}`).join('\n') : r.error;
  };
  $('#sendDiag').onclick = async () => {
    const webhook = $('#setDiagWebhook').value.trim();
    state.settings.diagWebhook = webhook; saveSettings();
    $('#diagLog').textContent = 'Збираю скріншот і логи...';
    const cap = await api.diagCapture();
    const r = await api.diagSend({ webhook, screenshot: cap.ok ? cap.screenshot : null, note: 'manual' });
    $('#diagLog').textContent = r.ok ? '✅ Звіт надіслано' : '❌ ' + r.error;
    toast(r.ok ? 'Діагностичний звіт надіслано' : 'Помилка діагностики: ' + r.error);
  };
  $('#tgTest').onclick = tgTest;
  $('#tgScreen').onclick = () => tgSend('screen');
  $('#tgLog').onclick = () => tgSend('log');
  $('#tgBoth').onclick = () => tgSend('both');
}

/* ------------------------------------------------------------- OTA */
async function checkUpdate(silent = true) {
  try {
    const r = await api.updateCheck(state.settings.updateRepo);
    if (!r.ok) { if (!silent) toast('Не вдалося перевірити оновлення: ' + (r.error || '')); return; }
    state.update = r;
    const has = !!r.available;
    $('#tbUpdate').hidden = !has;
    $('#tbUpdate').textContent = has ? `⬇ Оновити до v${r.version}` : '';
    const mini = $('#updateMini');
    const fl = $('#updateFloat');
    mini.hidden = !has; fl.hidden = !has;
    if (has) {
      const html = `<span class="um-title">Вийшло оновлення v${escapeHtml(r.version)}</span><span class="um-sub">Натисни, щоб встановити безпечно</span>`;
      mini.innerHTML = html;
      fl.innerHTML = `<span class="uf-title">Вийшло оновлення v${escapeHtml(r.version)}</span><span class="uf-sub">Натисни, щоб завантажити та встановити</span>`;
      mini.onclick = () => confirmUpdate();
      fl.onclick = () => confirmUpdate();
      if (!silent) toast(`Доступне оновлення v${r.version}`);
    }
  } catch (e) { if (!silent) toast('Помилка перевірки оновлення'); }
}
function confirmUpdate() {
  if (!state.update?.available) return toast('Оновлень немає');
  if (state.updateDownloading) return toast('Оновлення вже завантажується...');
  const v = state.update.version || '';
  modal('Оновлення MatirqHub', `<div style="font-size:13px;color:#cfd3e6;line-height:1.5">Доступна версія <b>v${escapeHtml(v)}</b>.<br><br>Перед встановленням буде завантажено офіційний реліз з GitHub. Під час застосування додаток перезапуститься.</div>`, () => doUpdate());
}
async function doUpdate() {
  if (!state.update?.asset) return toast('Немає файлу оновлення');
  if (state.updateDownloading) return;
  state.updateDownloading = true;
  $('#tbUpdate').disabled = true;
  $('#tbUpdate').textContent = 'Завантажую 0%';
  const mini = $('#updateMini'); const fl = $('#updateFloat');
  if (mini) mini.innerHTML = `<span class="um-title">Завантаження оновлення...</span><span class="um-sub">0%</span>`;
  if (fl) fl.innerHTML = `<span class="uf-title">Завантаження оновлення...</span><span class="uf-sub">0%</span>`;
  toast('Завантаження оновлення...');
  const off = api.onUpdateProgress(p => {
    $('#tbUpdate').textContent = `Завантажую ${p}%`;
    if (mini && !mini.hidden) mini.innerHTML = `<span class="um-title">Завантаження оновлення...</span><span class="um-sub">${p}%</span>`;
    if (fl && !fl.hidden) fl.innerHTML = `<span class="uf-title">Завантаження оновлення...</span><span class="uf-sub">${p}%</span>`;
  });
  try {
    const r = await api.updateDownload(state.update);
    off?.();
    state.updateDownloading = false;
    $('#tbUpdate').disabled = false;
    if (!r.ok) {
      $('#tbUpdate').textContent = `⬇ Оновити до v${state.update.version}`;
      const errHtmlMini = `<span class="um-title">Вийшло оновлення v${escapeHtml(state.update.version)}</span><span class="um-sub">Помилка: натисни для повтору</span>`;
      const errHtmlFl = `<span class="uf-title">Вийшло оновлення v${escapeHtml(state.update.version)}</span><span class="uf-sub">Помилка: натисни для повтору</span>`;
      if (mini) mini.innerHTML = errHtmlMini;
      if (fl) fl.innerHTML = errHtmlFl;
      return toast('Помилка оновлення: ' + (r.error || 'невідома'));
    }
    if (fl) fl.innerHTML = `<span class="uf-title">Оновлення завантажено</span><span class="uf-sub">Застосовую та перезапускаю...</span>`;
    toast('Оновлення завантажено, застосовую...');
  } catch (e) {
    off?.(); state.updateDownloading = false; $('#tbUpdate').disabled = false;
    if (fl) fl.innerHTML = `<span class="uf-title">Помилка оновлення</span><span class="uf-sub">Натисни для повтору</span>`;
    toast('Помилка оновлення: ' + (e?.message || e));
  }
}

/* ------------------------------------------------------------- command palette */
const palette = { open: false, idx: 0, items: [] };
function paletteCommands() {
  const nav = [
    ['dashboard','Головна','home'],['chats','Чати','chat'],['fusion','Game Fusion','fusion'],['decompiler','Декомпілятор','decompiler'],
    ['optimization','Оптимізація','optimization'],['reduce','Стиснення','reduce'],['graphics','Графіка','graphics'],['projects','Проєкти','projects'],['profile','Профіль','profile'],['settings','Налаштування','settings']
  ].map(([route,label,ic]) => ({ icon:ic, label:`Перейти: ${label}`, hint:'Сторінка', run: () => go(route) }));
  const actions = [
    { icon:'new-chat', label:'Новий чат', hint:'Дія', run: () => createChat() },
    { icon:'folder', label:'Обрати робочу папку', hint:'Дія', run: async () => { const p=await api.pickFolder(); if(p){ state.settings.workDir=p; saveSettings(); toast('Робочу папку обрано'); render(); } } },
    { icon:'update', label:'Перевірити оновлення', hint:'Дія', run: () => { go('settings'); setTimeout(checkUpdate, 50); } },
    { icon:'sparkles', label:'Перемкнути Reduce Motion', hint:'Дія', run: () => { state.settings.reduceMotion=!state.settings.reduceMotion; saveSettings(); document.body.classList.toggle('reduce-motion', !!state.settings.reduceMotion); toast(state.settings.reduceMotion?'Анімації зменшено':'Анімації увімкнено'); } },
    { icon:'panel', label:'Фокус-режим (Zen)', hint:'Дія', run: () => toggleFocusMode() },
    { icon:'brain', label:'Відкрити Аналітику', hint:'Сторінка', run: () => go('analytics') },
    { icon:'rocket', label:'Autonomous Mode', hint:'Сторінка', run: () => go('autonomous') },
    { icon:'bot', label:'Agent Manager', hint:'Сторінка', run: () => go('agents') },
    { icon:'brain', label:'Project Brain', hint:'Сторінка', run: () => go('brain') },
    { icon:'rocket', label:'Optimization Studio', hint:'Studio', run: () => go('optstudio') },
    { icon:'game', label:'Modding Studio', hint:'Studio', run: () => go('modstudio') },
    { icon:'decompiler', label:'Reverse Engineering Lab', hint:'Studio', run: () => go('reverselab') },
    { icon:'fusion', label:'Game Porting Studio', hint:'Studio', run: () => go('porting') },
    { icon:'refresh', label:'Engine Migration', hint:'Studio', run: () => go('migration') },
    { icon:'optimization', label:'APK Build Center', hint:'Studio', run: () => go('apkbuild') },
    { icon:'search', label:'Пошук у чаті', hint:'Дія', run: () => toggleChatSearch() },
    { icon:'copy', label:'Експортувати всі чати', hint:'Дія', run: () => exportSessions(true) },
    { icon:'folder', label:'Імпортувати чати (JSON)', hint:'Дія', run: importSessions },
    { icon:'code', label:'Гарячі клавіші', hint:'Довідка', run: toggleShortcuts },
    { icon:'image', label:'Надіслати скрін у Telegram', hint:'Telegram', run: () => tgSend('screen') },
    { icon:'file', label:'Надіслати логи в Telegram', hint:'Telegram', run: () => tgSend('log') },
    { icon:'rocket', label:'Надіслати скрін + логи в Telegram', hint:'Telegram', run: () => tgSend('both') },
    { icon:'settings', label:'Налаштувати Telegram Bot', hint:'Telegram', run: () => go('settings') },
  ];
  const sessions = state.sessions.slice(0,6).map(s => ({ icon:'chat', label:`Чат: ${s.title}`, hint:'Сесія', run: () => { state.activeSessionId=s.id; persistSessions(); go('chats'); } }));
  return [...actions, ...nav, ...sessions];
}
function renderPalette() {
  const list = $('#cmdkList');
  const q = ($('#cmdkInput')?.value || '').toLowerCase().trim();
  palette.items = paletteCommands().filter(i => !q || i.label.toLowerCase().includes(q) || i.hint.toLowerCase().includes(q)).slice(0, 12);
  palette.idx = Math.min(palette.idx, Math.max(0, palette.items.length - 1));
  list.innerHTML = palette.items.length ? palette.items.map((it, i) => `<div class="cmdk-item ${i===palette.idx?'active':''}" data-i="${i}"><span class="cmdk-ic">${iconHtml(it.icon)}</span><span>${escapeHtml(it.label)}</span><span class="k">${escapeHtml(it.hint)}</span></div>`).join('') : `<div class="cmdk-empty">Нічого не знайдено</div>`;
  $$('.cmdk-item', list).forEach(el => el.onclick = () => runPalette(+el.dataset.i));
}
function openPalette() { palette.open=true; palette.idx=0; $('#cmdkOverlay').classList.add('open'); const inp=$('#cmdkInput'); inp.value=''; renderPalette(); setTimeout(()=>inp.focus(),0); }
function closePalette() { palette.open=false; $('#cmdkOverlay').classList.remove('open'); }
function runPalette(i=palette.idx) { const it = palette.items[i]; if(!it) return; closePalette(); it.run(); }

/* ------------------------------------------------------------- system hud */
function fmtBytes(b) { const gb = b / 1073741824; return gb >= 10 ? gb.toFixed(0) + 'G' : gb.toFixed(1) + 'G'; }
async function refreshSystemHud() {
  try {
    const r = await api.systemStats();
    if (!r?.ok) return;
    const cpu = Math.max(0, Math.min(100, Math.round(r.cpuPercent ?? 0)));
    const memPct = r.memTotal ? Math.max(0, Math.min(100, Math.round((r.memUsed / r.memTotal) * 100))) : 0;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const bar = (id, v) => { const el = document.getElementById(id); if (el) el.style.width = v + '%'; };
    set('sysCpu', (r.cpuPercent == null ? '--' : cpu) + '%');
    set('sysRam', r.memTotal ? fmtBytes(r.memUsed) : '--');
    bar('sysCpuBar', r.cpuPercent == null ? 0 : cpu);
    bar('sysRamBar', memPct);
    set('sysHudTime', new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' }));
    const hud = document.getElementById('sysHud');
    if (hud) hud.title = `CPU ${r.cpuPercent == null ? 'n/a' : cpu + '%'} · RAM ${fmtBytes(r.memUsed)} / ${fmtBytes(r.memTotal)} · Uptime ${Math.floor((r.uptimeSec||0)/3600)}h`;
  } catch {}
}

async function handlePasteImage(e) {
  try {
    const items = Array.from(e.clipboardData?.items || []);
    const img = items.find(it => it.type && it.type.startsWith('image/'));
    if (!img) return;
    const file = img.getAsFile?.();
    if (!file) return;
    e.preventDefault();
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = rej; r.readAsDataURL(file); });
    const saved = await api.saveClipboardImage({ dataUrl });
    if (!saved?.ok) return toast('Не вдалося вставити зображення: ' + (saved?.error || ''));
    state.attachedImage = saved.path;
    toast('Зображення вставлено з буфера');
    if (state.route === 'chats') render(); else renderRightPanel();
  } catch (err) { console.warn('paste image failed', err); }
}

/* ------------------------------------------------------------- boot */
async function boot() {
  api.onAppEvent?.(evt => {
    if (evt !== 'performance-mode') return;
    state.settings.reduceMotion = true;
    state.settings.visualProfile = 'performance';
    window.Motion?.apply('performance', 0.6);
    document.body.classList.add('reduce-motion');
    window.matirqLiquidGlass?.disable?.();
    saveSettings();
    toast('Увімкнено режим продуктивності: анімації та LiquidGlass вимкнено.');
  });
  window.MHIntel?.init({ $, $$, esc: escapeHtml, icon, toast, modal, state, go });
  window.MHStudio?.init({ $, $$, esc: escapeHtml, icon, toast, modal, state, go });
  window.MHWorkstation?.init({ $, $$, esc: escapeHtml, icon, toast, modal, state, go, saveSettings });
  state.settings = await api.getSettings();
  const visualProfile = state.settings.visualProfile || 'auto';
  const chosenProfile = visualProfile === 'auto' ? window.Motion?.detect() || 'balanced' : visualProfile;
  window.Motion?.apply(chosenProfile, state.settings.animationIntensity ?? 1);
  document.body.classList.toggle('reduce-motion', !!state.settings.reduceMotion || window.Motion?.reduced);
  if (state.settings.workDir) {
    const exists = await api.fsExists({ path: state.settings.workDir }).catch(() => true);
    if (!exists) {
      state.settings.workDir = '';
      saveSettings();
      setTimeout(() => toast('Папку проєкту не знайдено — виберіть нову кнопкою 📁'), 800);
    }
  }
  const bootProject = $('#topProjectName');
  if (bootProject) bootProject.textContent = state.settings.workDir ? (state.settings.workDir.split(/[\\/]/).pop() || state.settings.workDir) : 'Проєкт не обрано';
  loadSessions();
  state.projects = await api.listProjects();
  $('#profileName').textContent = state.settings.playerName || 'slava_gg';
  $('#profileAvatar').textContent = (state.settings.playerName || 'S')[0].toUpperCase();
  $('#tbUpdate').onclick = confirmUpdate;
  $('#premiumBtn').onclick = () => toast('Premium Access доступний у повній версії MatirqHub');
  $('#exitBtn').onclick = () => api.close();
  const ss = $('#sessionSearch');
  if (ss) ss.oninput = () => { state.sessionFilter = ss.value; renderSidebarSessions(); };
  $('#newChatBtn').onclick = createChat;
  const collapse = $('#navCollapse');
  if (collapse) collapse.onclick = () => {
    const sh = $('#shell'); sh.classList.toggle('sidebar-collapsed');
    collapse.querySelector('.ni').textContent = sh.classList.contains('sidebar-collapsed') ? '»' : '«';
    window.Motion?.animateIn($('#content'), 'fade');
  };
  const proj = $('#topProject');
  if (proj) proj.onclick = async () => {
    const dir = await api.pickFolder(); if (!dir) return;
    state.settings.workDir = dir; saveSettings();
    $('#topProjectName').textContent = dir.split(/[\\/]/).pop() || dir;
    toast('Проєкт обрано: ' + dir);
  };
  const ctxMenu = $('#ctxMenu');
  const moreBtn = $('#topMoreBtn');
  if (moreBtn && ctxMenu) {
    moreBtn.onclick = (e) => { e.stopPropagation(); ctxMenu.hidden = !ctxMenu.hidden; window.Motion?.animateIn(ctxMenu, 'scale'); };
    document.addEventListener('click', e => { if (!ctxMenu.hidden && !ctxMenu.contains(e.target) && e.target !== moreBtn) ctxMenu.hidden = true; });
    ctxMenu.querySelectorAll('[data-ctx]').forEach(b => b.onclick = () => {
      ctxMenu.hidden = true;
      const a = b.dataset.ctx;
      if (a === 'screen') tgSend('screen');
      else if (a === 'shortcuts') toggleShortcuts();
      else if (a === 'panel') $('#shell').classList.toggle('no-right');
      else if (a === 'palette') openPalette();
      else if (a === 'settings') go('settings');
    });
  }
  const topName = $('#topProjectName');
  if (topName && state.settings.workDir) topName.textContent = state.settings.workDir.split(/[\\/]/).pop() || state.settings.workDir;
  $('#winMin').onclick = () => api.minimize();
  $('#winMax').onclick = () => api.maximize();
  $('#winClose').onclick = () => api.close();
  $('#globalSearch').addEventListener('focus', () => { openPalette(); $('#globalSearch').blur(); });
  $('#globalSearch').addEventListener('click', () => { openPalette(); $('#globalSearch').blur(); });
  $('#cmdkInput').addEventListener('input', () => { palette.idx=0; renderPalette(); });
  $('#cmdkOverlay').addEventListener('click', e => { if (e.target.id === 'cmdkOverlay') closePalette(); });
  document.addEventListener('paste', handlePasteImage);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); palette.open ? closePalette() : openPalette(); return; }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); toggleFocusMode(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); toggleChatSearch(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') { e.preventDefault(); toggleShortcuts(); return; }
    if (!palette.open) return;
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); palette.idx = Math.min(palette.items.length-1, palette.idx+1); renderPalette(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); palette.idx = Math.max(0, palette.idx-1); renderPalette(); }
    if (e.key === 'Enter') { e.preventDefault(); runPalette(); }
  });
  $$('.nav-item').forEach(b => { if (b.id !== 'navCollapse') b.onclick = () => go(b.dataset.route); });

  const pushAgentEvent = (evt, isUpdate = false) => {
    if (!evt) return;
    const i = state.agentEvents.findIndex(e => e.id === evt.id);
    if (i >= 0) state.agentEvents[i] = { ...state.agentEvents[i], ...evt };
    else if (!isUpdate) state.agentEvents.push(evt);
    // legacy mirror
    const a = { icon: evt.icon, label: evt.label, raw: evt.raw, time: evt.time, type: evt.type, tool: evt.tool, id: evt.id, status: evt.status };
    const last = state.activityLog.at(-1);
    if (!isUpdate && !(last && last.id === a.id)) state.activityLog.push(a);
    else if (isUpdate && i >= 0) { const li = state.activityLog.findIndex(x => x.id === a.id); if (li >= 0) state.activityLog[li] = a; }
    updateActivityCard();
  };

  api.onChatStatus(d => {
    state.chatStatus = d.text;
    if (typeof d.done === 'boolean') state.statusDone = d.done;
    const el = $('#chatStatus');
    if (el) { el.textContent = d.text; el.classList.toggle('done', !!state.statusDone); }
    updateActivityCard();
  });
  api.onChatActivity(a => { // legacy fallback
    if (!a || a.id) return;
    const last = state.activityLog.at(-1);
    if (last && last.icon === a.icon && last.label === a.label) return;
    state.activityLog.push(a);
    updateActivityCard();
  });
  if (api.onChatEvent) api.onChatEvent(evt => pushAgentEvent(evt, false));
  if (api.onChatEventUpdate) api.onChatEventUpdate(evt => pushAgentEvent(evt, true));
  if (api.onChatTools) api.onChatTools(d => { state.totalTools = d.total || 0; state.toolCounts = d.counts || {}; updateActivityCard(); });
  let streamPaintScheduled = false;
  api.onChatChunk(d => {
    state.streamText += d.text;
    if (streamPaintScheduled) return;
    streamPaintScheduled = true;
    (window.Motion?.frame || requestAnimationFrame)(() => {
      streamPaintScheduled = false;
      const t = $('#streamText'); if (!t) return;
      // Cheap escaped text while streaming; full markdown is rendered once on completion.
      t.innerHTML = escapeHtml(state.streamText).replace(/\n/g, '<br>');
      const sc = $('#chatScroll');
      if (sc) { const near = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80; if (near) sc.scrollTop = sc.scrollHeight; }
    });
  });
  api.onChatDone((d) => {
    if (d && Array.isArray(d.events) && d.events.length) state.agentEvents = d.events;
    if (d && d.toolCounts) state.toolCounts = d.toolCounts;
    if (d && typeof d.totalTools === 'number') state.totalTools = d.totalTools;
    finishStream(d);
    if (d && d.reason === 'USAGE_LIMIT') {
      modal('Ліміт OpenCode', `<div style="font-size:13px;color:#cfd3e6;line-height:1.5;margin-top:8px">${escapeHtml(d.text || 'Ліміт використання вичерпано.')}<br><br>Відкрийте Налаштування й виберіть іншу модель або підключіть власного провайдера.</div>`, () => go('settings'));
    } else if (d && d.ok === false && d.text) toast('AI: ' + d.text.slice(0, 160));
    if (d && d.ok === false && d.reason !== 'USAGE_LIMIT' && state.settings.diagAutoSend && state.settings.diagWebhook) {
      api.diagCapture().then(cap => api.diagSend({ webhook: state.settings.diagWebhook, screenshot: cap.ok ? cap.screenshot : null, note: 'auto:chat_error' })).catch(()=>{});
    }
  });

  go('dashboard');
  checkUpdate();
  loadOcModels().catch(()=>{});
  refreshSystemHud();
  setInterval(() => { const c=$('#pulseClock'); if(c) c.textContent=new Date().toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'}); }, 30000);
  setInterval(refreshSystemHud, 10000);
  setInterval(() => window.MHIntel?.refresh(), 4000);
  setInterval(() => window.MHWorkstation?.refresh(), 2500);
  setTimeout(() => window.Motion?.report(), 6000);
  setInterval(() => {
    const f = $('#motionFps'); if (f && window.Motion) { const m = window.Motion.metrics(); f.textContent = m.fps ? `${m.fps} FPS` : 'вимірювання…'; }
    const c = $('#motionCurrent'); if (c) c.textContent = window.Motion?.profile || 'balanced';
  }, 3000);
}
boot();
