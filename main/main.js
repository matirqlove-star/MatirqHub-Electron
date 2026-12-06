const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createIntelligence } = require('./modules/intelligence');
const { createGameStudio } = require('./modules/game-studio');
const { createWorkstation } = require('./modules/workstation');
const { createTelegramController } = require('./modules/telegram-controller');

const APP_VERSION = '12.0.1';
const DEFAULT_REPO = 'matirqlove-star/MatirqHub-Electron';

let win = null;
let chatChild = null;
let chatRunId = 0;
let activeChatRunId = 0;
let chatReq = null;
let INTEL = null;
let STUDIO = null;
let WS = null;
let TG_CTRL = null;
let tgLockOwned = false;
let tgPollBackoff = 3000;
let tgConflictCount = 0;
let tgHeartbeatTimer = null;
let unresponsiveCount = 0;
let lastUnresponsive = 0;
let performanceModeSent = false;

const APP_LOG = [];
function pushLog(level, msg, extra = '') {
  const entry = { t: new Date().toISOString(), level, msg: String(msg || '').slice(0, 1000), extra: String(extra || '').slice(0, 2000) };
  APP_LOG.push(entry);
  if (APP_LOG.length > 400) APP_LOG.splice(0, APP_LOG.length - 400);
  try { fs.appendFileSync(path.join(userDir(), 'matirqhub.log'), `[${entry.t}] ${level} ${entry.msg}${extra ? ' | ' + extra : ''}\n`); } catch {}
}

const userDir = () => app.getPath('userData');
const settingsPath = () => path.join(userDir(), 'settings.json');
const projectsPath = () => path.join(userDir(), 'projects.json');

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    frame: false,
    backgroundColor: '#080912',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    const lvl = ['debug','info','warn','error'][level] || 'info';
    pushLog(lvl, message, `${sourceId}:${line}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => pushLog('error', 'render-process-gone', JSON.stringify(details)));
  win.on('unresponsive', () => {
    const now = Date.now();
    if (now - lastUnresponsive < 60000) return;
    lastUnresponsive = now; unresponsiveCount++;
    pushLog('warn', 'window-unresponsive', `count=${unresponsiveCount}`);
    if (unresponsiveCount >= 2 && !performanceModeSent && win && !win.isDestroyed()) {
      performanceModeSent = true;
      try { win.webContents.send('app:performance-mode'); } catch {}
      pushLog('info', 'performance-mode-on', 'LiquidGlass/animations disabled after repeated hangs');
    }
  });
  win.on('responsive', () => { if (unresponsiveCount) pushLog('info', 'window-responsive'); });
  win.on('closed', () => { win = null; });

  app.on('before-quit', () => { tgReleaseLock(); });
  pushLog('info', 'app-start', `v${APP_VERSION}`);
}

app.whenReady().then(() => {
  createWindow();
  try {
    INTEL = createIntelligence({
      userDir, getSettings: () => readJson(settingsPath(), {}),
      exe: opencodeExe, configDir: opencodeConfigDir,
      getWindow: () => win, logger: (msg, extra) => pushLog('info', msg, extra)
    });
    pushLog('info', 'intelligence-core-ready');
    STUDIO = createGameStudio({
      userDir, getSettings: () => readJson(settingsPath(), {}),
      getWindow: () => win, logger: (msg, extra) => pushLog('info', msg, extra),
      runtime: INTEL?.runtime,
      emit: (e) => { try { win?.webContents.send('intel:event', e); } catch {} }
    });
    pushLog('info', 'game-studio-ready');
    WS = createWorkstation({
      userDir, getSettings: () => readJson(settingsPath(), {}),
      getWindow: () => win, logger: (msg, extra) => pushLog('info', msg, extra),
      getLogs: () => ({ ok: true, logs: APP_LOG.slice(-200) }),
      intel: INTEL, studio: STUDIO
    });
    pushLog('info', 'unified-workstation-ready');
    TG_CTRL = createTelegramController({
      ws: WS?.ws, registry: WS?.registry, cognitive: WS?.backend?.cognitive,
      settings: () => readJson(settingsPath(), {}),
      setSettings: (s) => writeJson(settingsPath(), s),
      sendText: (chatId, text, markup) => tgPost(tgBuiltinToken(), 'sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) }).catch(() => {}),
      sendDocument: (chatId, name, buffer, caption) => tgUpload(tgBuiltinToken(), 'sendDocument', { chat_id: chatId, caption }, name, buffer, 'application/octet-stream').catch(() => {}),
      answer: (id, text) => tgPost(tgBuiltinToken(), 'answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => {}),
      getLogs: async () => ({ ok: true, logs: APP_LOG.slice(-200) }),
      capture: async () => { const r = await (async () => { try { const img = await win.webContents.capturePage(); return img.toJPEG(70); } catch { return null; } })(); return r; }
    });
    pushLog('info', 'telegram-control-ready');
  } catch (e) { pushLog('error', 'intelligence-core-fail', e.message); }
  tgStartPolling().catch(e => pushLog('warn', 'telegram-bot-start-fail', e.message));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// ------------------------------------------------------------------ window
ipcMain.on('app:minimize', () => win && win.minimize());
ipcMain.on('app:maximize', () => {
  if (!win) return;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
});
ipcMain.on('app:close', () => app.quit());

// ------------------------------------------------------------------ dialogs
ipcMain.handle('dialog:pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:pick-file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:save-file', async (_e, opts = {}) => {
  const r = await dialog.showSaveDialog(win, {
    title: opts.title || 'Зберегти файл',
    defaultPath: opts.defaultPath || 'MatirqHub',
    filters: opts.filters || [{ name: 'Text', extensions: ['txt', 'md', 'json'] }]
  });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('dialog:pick-json', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('fs:exists', async (_e, p) => {
  try { const f = String(p?.path || ''); return !!(f && fs.existsSync(f) && fs.statSync(f).isDirectory()); }
  catch { return false; }
});
ipcMain.handle('fs:read-text-file', async (_e, p) => {
  try {
    if (typeof p !== 'string') return { ok: false, error: 'Invalid path' };
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return { ok: false, error: 'File too large or invalid' };
    return { ok: true, data: fs.readFileSync(p, 'utf8') };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('fs:write-text-file', async (_e, p, data) => {
  try {
    if (typeof p !== 'string' || typeof data !== 'string') return { ok: false, error: 'Invalid input' };
    fs.writeFileSync(p, data, 'utf8');
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('dialog:pick-any-file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('clipboard:save-image', async (_e, payload = {}) => {
  try {
    const dataUrl = String(payload.dataUrl || '');
    const m = dataUrl.match(/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i);
    if (!m) return { ok: false, error: 'Invalid image data' };
    const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLower();
    const buf = Buffer.from(m[3], 'base64');
    if (!buf.length || buf.length > 8 * 1024 * 1024) return { ok: false, error: 'Image too large' };
    const dir = path.join(userDir(), 'clipboard-images');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
    fs.writeFileSync(file, buf);
    return { ok: true, path: file };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('shell:open-path', async (_e, p) => shell.openPath(p));
ipcMain.handle('shell:open-external', async (_e, url) => shell.openExternal(url));

// ------------------------------------------------------------------ settings
ipcMain.handle('settings:get', () => readJson(settingsPath(), {
  provider: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-r1',
  key: '', useOpencode: true, opencodeModel: 'opencode/hy4-flash-free', agent: 'matirq-chat',
  playerName: 'slava_gg', updateRepo: DEFAULT_REPO, reduceMotion: false, workDir: '', diagWebhook: '', diagAutoSend: false,
  telegramToken: '', telegramChatId: '', autoModel: true, preferredModel: '', allowExternalPrivate: false,
  visualProfile: 'auto', animationIntensity: 1
}));
ipcMain.handle('settings:set', (_e, s) => writeJson(settingsPath(), s));

// ------------------------------------------------------------------ opencode
function opencodeExe() {
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'opencode.exe'),
    path.join(app.getAppPath(), 'assets', 'bin', 'opencode.exe'),
    path.join(process.cwd(), 'bin', 'opencode.exe')
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

// OpenCode must read its config from a real folder (asar is not readable by a spawned exe).
function opencodeConfigDir() {
  const dir = path.join(userDir(), 'opencode-config');
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(app.getAppPath(), 'assets', 'opencode.json');
  const dst = path.join(dir, 'opencode.json');
  if (fs.existsSync(src) && (!fs.existsSync(dst) || fs.statSync(src).mtimeMs > fs.statSync(dst).mtimeMs)) {
    fs.copyFileSync(src, dst);
  }
  return dir;
}
ipcMain.handle('opencode:status', () => ({ installed: !!opencodeExe(), path: opencodeExe() }));
ipcMain.handle('opencode:models', async () => {
  const exe = opencodeExe();
  if (!exe) return { ok: false, error: 'OpenCode binary not found. Place opencode.exe in assets/bin.' };
  return await new Promise((resolve) => {
    const c = spawn(exe, ['models'], { cwd: opencodeConfigDir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    c.stdout.on('data', d => out += d.toString());
    c.stderr.on('data', d => err += d.toString());
    c.on('close', code => code === 0 ? resolve({ ok: true, text: out }) : resolve({ ok: false, error: err || out }));
    c.on('error', e => resolve({ ok: false, error: e.message }));
  });
});
ipcMain.handle('opencode:install', async () => {
  const dest = path.join(app.getAppPath(), 'assets', 'bin', 'opencode.exe');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const url = 'https://github.com/opencode-ai/opencode/releases/latest/download/opencode-windows-amd64.exe';
  return await new Promise((resolve) => {
    const file = fs.createWriteStream(dest);
    const req = https.get(url, { headers: { 'User-Agent': 'MatirqHub-Updater' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        const req2 = https.get(res.headers.location, { headers: { 'User-Agent': 'MatirqHub-Updater' } }, res2 => {
          res2.pipe(fs.createWriteStream(dest));
          res2.on('end', () => resolve({ ok: true, path: dest }));
        });
        req2.on('error', e => resolve({ ok: false, error: e.message }));
        return;
      }
      res.pipe(file);
      res.on('end', () => resolve({ ok: true, path: dest }));
    });
    req.on('error', e => resolve({ ok: false, error: e.message }));
  });
});

// ------------------------------------------------------------------ chat
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
}
function shortText(s, n = 90) { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function nowIso() { return new Date().toISOString(); }
function nowClock() { return new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }

function simpleDiff(before, after, maxLines = 120) {
  const a = String(before || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(after || '').replace(/\r\n/g, '\n').split('\n');
  if (a.length === 1 && a[0] === '' && b.length === 1 && b[0] === '') return { added: 0, removed: 0, lines: [] };
  // Simple LCS diff (small files/changes are common)
  const m = a.length, n = b.length;
  const max = 6000;
  if (m * n > max * max) {
    let added = 0, removed = 0; const lines = [];
    const common = Math.min(m, n);
    for (let i = 0; i < common; i++) { if (a[i] === b[i]) lines.push({ t: 'ctx', s: a[i] }); else { removed++; added++; lines.push({ t: 'del', s: a[i] }); lines.push({ t: 'add', s: b[i] }); } }
    for (let i = common; i < m; i++) { removed++; lines.push({ t: 'del', s: a[i] }); }
    for (let i = common; i < n; i++) { added++; lines.push({ t: 'add', s: b[i] }); }
    return { added, removed, lines: lines.slice(0, maxLines), truncated: lines.length > maxLines };
  }
  const dp = Array(m + 1).fill(null).map(() => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lines = []; let i = 0, j = 0, added = 0, removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { lines.push({ t: 'ctx', s: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { lines.push({ t: 'del', s: a[i] }); removed++; i++; }
    else { lines.push({ t: 'add', s: b[j] }); added++; j++; }
  }
  while (i < m) { lines.push({ t: 'del', s: a[i] }); removed++; i++; }
  while (j < n) { lines.push({ t: 'add', s: b[j] }); added++; j++; }
  // Compact context: keep lines around changes
  const keep = new Set();
  for (let k = 0; k < lines.length; k++) if (lines[k].t !== 'ctx') for (let d = -2; d <= 2; d++) if (k + d >= 0 && k + d < lines.length) keep.add(k + d);
  const compact = [];
  let skipped = false;
  for (let k = 0; k < lines.length; k++) {
    if (keep.has(k)) { compact.push(lines[k]); skipped = false; }
    else if (!skipped) { compact.push({ t: 'skip', s: '…' }); skipped = true; }
  }
  return { added, removed, lines: compact.slice(0, maxLines), truncated: compact.length > maxLines };
}

function extractPath(raw) {
  const s = stripAnsi(raw || '');
  const m = s.match(/([A-Za-z]:\\[^\s"'<>|]+|\.?[\\/][\w.\-\\/\\ ]+\.\w{1,10}|\b[\w.\-\\/]+\.(?:js|ts|tsx|jsx|css|html|json|md|py|cpp|c|h|cs|java|go|rs|php|rb|sh|ps1|bat|yml|yaml|xml|svg|png|jpg)\b)/i);
  if (!m) return '';
  let p = m[1].replace(/[),.;]+$/, '');
  try { if (p.length > 2 && !/^[A-Za-z]:\\/.test(p)) p = path.resolve(p); } catch {}
  return p;
}

const runTrackers = new Map();
function createRunTracker(runId) {
  const t = {
    runId, events: [], toolCounts: {}, total: 0, fileSnapshots: new Map(), groups: [], currentGroup: null,
  };
  runTrackers.set(runId, t);
  return t;
}
function getTracker(runId = activeChatRunId) { return runTrackers.get(runId); }
function finishEvent(evt, status = 'done', patch = {}) {
  if (!evt || evt.status === 'done' || evt.status === 'error') return evt;
  evt.status = status;
  evt.end = nowIso();
  evt.durationMs = Math.max(0, Date.parse(evt.end) - Date.parse(evt.start));
  Object.assign(evt, patch);
  if (runIdIsActive(evt.runId)) win.webContents.send('chat:event:update', { ...evt });
  return evt;
}
function runIdIsActive(runId) { return runId === chatRunId && !!win; }
function snapshotFile(tracker, file) {
  if (!tracker || !file) return;
  try {
    const p = path.resolve(file);
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) { if (!tracker.fileSnapshots.has(p)) tracker.fileSnapshots.set(p, { before: '', existed: false }); return; }
    if (tracker.fileSnapshots.has(p)) return;
    const buf = fs.readFileSync(p);
    if (buf.length > 300000) return;
    tracker.fileSnapshots.set(p, { before: buf.toString('utf8'), existed: true });
  } catch {}
}
function finalizeFileDiff(tracker, evt) {
  if (!tracker || !evt || !evt.file) return;
  try {
    const p = path.resolve(evt.file);
    const snap = tracker.fileSnapshots.get(p);
    const afterExists = fs.existsSync(p) && fs.statSync(p).isFile();
    const after = afterExists ? fs.readFileSync(p, 'utf8') : '';
    if (after.length > 300000) return;
    const before = snap ? snap.before : (evt.type === 'Write' ? '' : after);
    if (before === after && evt.type !== 'Write') return;
    const d = simpleDiff(before, after);
    evt.diff = d; evt.added = d.added; evt.removed = d.removed; evt.file = p;
    tracker.fileSnapshots.set(p, { before: after, existed: afterExists });
    if (runIdIsActive(evt.runId)) win.webContents.send('chat:event:update', { ...evt });
  } catch {}
}

function emitEvent(runId, base) {
  if (!runIdIsActive(runId)) return null;
  const tracker = getTracker(runId) || createRunTracker(runId);
  const evt = {
    id: 'evt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
    runId, start: nowIso(), end: null, durationMs: 0, status: 'running',
    type: 'Thought', tool: 'Thought', label: '', raw: '', params: {}, result: null,
    file: null, diff: null, added: 0, removed: 0, error: null, group: tracker.currentGroup || 'Робота агента',
    ...base,
  };
  evt.label = String(evt.label || evt.tool || evt.type || 'Подія');
  evt.raw = stripAnsi(evt.raw || '').trim();
  evt.time = nowClock();
  if (evt.file) evt.file = path.resolve(evt.file);
  // group heuristic
  const g = /Grep|Read|Search/.test(evt.type) ? 'Аналіз' : /Edit|Write/.test(evt.type) ? 'Зміни' : /Shell|Build|Test/.test(evt.type) ? 'Виконання' : /Error/.test(evt.type) ? 'Помилки' : 'Думка / План';
  evt.group = evt.group && evt.group !== 'Робота агента' ? evt.group : g;
  tracker.currentGroup = evt.group;
  // finish previous running thoughts
  for (const p of tracker.events) if (p !== evt && p.status === 'running' && p.type === 'Thought') finishEvent(p, 'done');
  if ((evt.type === 'Edit' || evt.type === 'Write') && evt.file) snapshotFile(tracker, evt.file);
  tracker.events.push(evt);
  tracker.total++;
  tracker.toolCounts[evt.tool] = (tracker.toolCounts[evt.tool] || 0) + 1;
  win.webContents.send('chat:event', { ...evt });
  win.webContents.send('chat:tools', { total: tracker.total, counts: { ...tracker.toolCounts } });
  win.webContents.send('chat:activity', { icon: evt.icon || '•', label: evt.label, raw: evt.raw, time: evt.time, type: evt.type, tool: evt.tool, id: evt.id });
  if ((evt.type === 'Edit' || evt.type === 'Write') && evt.file) setTimeout(() => finalizeFileDiff(tracker, evt), 800);
  return evt;
}

function sendStatus(text, extra = {}, runId = activeChatRunId) {
  if (runId !== chatRunId || !win) return;
  win.webContents.send('chat:status', { text, ...extra });
}
function sendActivity(a, runId = activeChatRunId) {
  if (!runIdIsActive(runId) || !a) return null;
  const evt = emitEvent(runId, normalizeActivityEvent(a));
  // finish quick status-like events immediately unless explicitly running
  if (evt && evt.status === 'running' && !a.keepRunning) finishEvent(evt, 'done');
  return evt;
}
function classifyAiFailure(text) {
  const low = String(text || '').toLowerCase();
  if (/free usage limit|usage limit reached|rate limit|quota exceeded|subscribe to opencode|connect a provider/.test(low)) {
    return { reason: 'USAGE_LIMIT', message: 'Ліміт безкоштовного використання OpenCode вичерпано. Змініть модель у Налаштуваннях або підключіть свого провайдера/підписку.' };
  }
  return { reason: 'AI_ERROR', message: String(text || 'Невідома помилка AI').slice(0, 500) };
}
function sendChunk(text, runId = activeChatRunId) { if (runId !== chatRunId || !win) return; win.webContents.send('chat:chunk', { text }); }
function sendDone(payload, runId = activeChatRunId) {
  if (runId !== chatRunId || !win) return;
  const tracker = getTracker(runId);
  if (tracker) {
    for (const e of tracker.events) if ((e.type === 'Edit' || e.type === 'Write') && e.file && !e.diff) finalizeFileDiff(tracker, e);
    for (const e of tracker.events) if (e.status === 'running') finishEvent(e, payload?.ok === false ? 'error' : 'done');
  }
  if (payload && payload.ok === false) pushLog('warn', 'chat-done-fail', String(payload.text || payload.code || '').slice(0,300));
  win.webContents.send('chat:done', { ...payload, events: tracker ? tracker.events : [], toolCounts: tracker ? tracker.toolCounts : {}, totalTools: tracker ? tracker.total : 0 });
}

function fileTypeIcon(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  const map = { py:'py',js:'js',mjs:'js',cjs:'js',ts:'ts',tsx:'ts',jsx:'js',html:'html',htm:'html',css:'css',json:'json',md:'md',cpp:'cpp',cc:'cpp',c:'c',h:'c',hpp:'cpp',cs:'cs',java:'java',go:'go',rs:'rs',php:'php',rb:'rb',sh:'sh',bash:'sh',ps1:'sh',bat:'sh',txt:'txt',xml:'xml',yml:'yml',yaml:'yml',svg:'svg',png:'png',jpg:'png',jpeg:'png',gif:'png',webp:'png' };
  return map[ext] || 'default';
}

function normalizeActivityEvent(a) {
  const raw = stripAnsi(a.raw || a.label || '');
  const lower = raw.toLowerCase();
  const file = a.file || extractPath(raw);
  let type = a.type, tool = a.tool, icon = a.icon, label = a.label;
  if (!type || !tool) {
    if (/grep|search|glob|find|пошук|шукаю/i.test(lower)) { type='Grep'; tool='Grep'; icon=icon||'search'; label=label||'Пошук у коді...'; }
    else if (/read|cat\b|open|читаю|reading/i.test(lower)) { type='Read'; tool='Read'; icon=icon||'projects'; label=label||`Читання ${file ? path.basename(file) : 'файлу'}`; }
    else if (/edit|patch|apply|редагую|змінюю/i.test(lower)) { type='Edit'; tool='Edit'; icon=icon||'code'; label=label||`Редагування ${file ? path.basename(file) : 'файлу'}`; }
    else if (/write|create|створюю|записую|save/i.test(lower)) { type='Write'; tool='Write'; icon=icon||'new-chat'; label=label||`Запис ${file ? path.basename(file) : 'файлу'}`; }
    else if (/shell|powershell|cmd|bash|npm|node|python|cargo|git|build|test|запускаю|команд/i.test(lower)) { type=/build/i.test(lower)?'Build':/test/i.test(lower)?'Test':'Shell'; tool=type; icon=icon||'settings'; label=label||'Виконую команду...'; }
    else if (/think|думк|аналіз|план|reason/i.test(lower)) { type='Thought'; tool='Thought'; icon=icon||'brain'; label=label||shortText(raw.replace(/^>\s*/,''), 80); }
    else { type='Thought'; tool=a.tool||'Shell'; icon=icon||'bot'; label=label||shortText(raw, 80); }
  }
  return { ...a, type, tool, icon, label, raw, file: file || null, fileIcon: file ? fileTypeIcon(file) : null };
}

function classifyActivity(raw) {
  const clean = stripAnsi(raw).trim();
  if (!clean) return null;
  if (clean.startsWith('>')) {
    const body = clean.replace(/^>\s*/, '').trim();
    if (/·|hy4|flash|model|agent|matirq-/i.test(body)) return { type:'Thought', tool:'Thought', icon: 'brain', label: 'Думаю...', raw: clean, keepRunning: true };
    const ev = normalizeActivityEvent({ raw: clean, label: shortText(body, 80) });
    if (/^(Grep|Read|Edit|Write|Shell|Build|Test)$/.test(ev.type)) ev.keepRunning = true;
    return ev;
  }
  const ev = normalizeActivityEvent({ raw: clean });
  return ev.type === 'Thought' && ev.label === shortText(clean,80) ? ev : ev;
}

function lineSink(onLine) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  };
}

ipcMain.handle('chat:run', async (_e, payload) => {
  if (chatChild) { try { chatChild.kill(); } catch {} chatChild = null; }
  const runId = ++chatRunId;
  activeChatRunId = runId;
  const { text, history = [], settings = {}, imagePath = '' } = payload;
  const workDir = String(settings.workDir || '').trim();
  const validWorkDir = workDir && fs.existsSync(workDir) && fs.statSync(workDir).isDirectory() ? workDir : '';
  const prompt = [
    validWorkDir ? `Working directory: ${validWorkDir}` : '',
    ...history.slice(-8).map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${String(m.text).slice(0, 1200)}`),
    `User: ${text}`,
    'Assistant:'
  ].filter(Boolean).join('\n');

  if (settings.useOpencode && opencodeExe()) {
    sendStatus('🤔 Підключаюсь до OpenCode...');
    sendActivity({ icon: '🤔', label: 'Підключаюсь до моделі...', raw: settings.opencodeModel || '' });
    if (validWorkDir) sendActivity({ icon: '📁', label: `Працюю в папці: ${path.basename(validWorkDir)}`, raw: validWorkDir });
    if (imagePath) sendActivity({ icon: '🖼', label: 'Переглядаю зображення...', raw: imagePath });
    const runOnce = (args) => new Promise((resolve) => {
      const c = spawn(opencodeExe(), args, {
        cwd: opencodeConfigDir(),
        env: { ...process.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      chatChild = c;
      let out = '', err = '', lastActivity = '', answerStarted = false;
      const emit = (a) => {
        if (!a || a.label === lastActivity) return;
        lastActivity = a.label;
        sendActivity(a);
        sendStatus(`${a.icon} ${a.label}`);
      };
      const outLines = lineSink(line => {
        const clean = stripAnsi(line).trim();
        if (!clean) return;
        if (clean.startsWith('>')) { emit(classifyActivity(line)); return; }
        if (!answerStarted) { answerStarted = true; emit({ icon: '✍️', label: 'Формулюю відповідь...', raw: line }); }
      });
      const errLines = lineSink(line => { const a = classifyActivity(line); if (a) emit(a); });
      c.stdout.on('data', d => {
        const s = d.toString();
        out += s;
        outLines(s);
        sendChunk(s);
      });
      c.stderr.on('data', d => {
        const s = d.toString();
        err += s;
        errLines(s);
      });
      c.on('close', code => { if (chatChild === c) chatChild = null; resolve({ code, out, err }); });
      c.on('error', e => { if (chatChild === c) chatChild = null; resolve({ code: -1, out: '', err: e.message }); });
    });

    const base = ['run', '--model', settings.opencodeModel || 'opencode/hy4-flash-free'];
    if (imagePath) base.push('--file', imagePath);
    const msgArgs = validWorkDir ? [validWorkDir, prompt] : [prompt];
    let r = await runOnce(settings.agent ? [...base, '--agent', settings.agent, ...msgArgs] : [...base, ...msgArgs]);
    // Agent config can be missing in a portable build — retry without --agent.
    if ((r.err + r.out).toLowerCase().includes('agent not found') && settings.agent) {
      sendStatus('⚙ Повторний запуск без агента...');
      sendActivity({ icon: '⚙', label: 'Повторний запуск без агента...', raw: '' });
      r = await runOnce([...base, ...msgArgs]);
    }
    const text = (r.out + (r.err && !r.out ? '\n' + r.err : '')).replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (runId !== chatRunId) return { started: false, stale: true };
    sendStatus(r.code === 0 ? '✓ Завершено' : '⚠️ Помилка', { done: true, ok: r.code === 0 });
    const fail = r.code === 0 ? null : classifyAiFailure(text);
    sendDone({ ok: r.code === 0, text: fail ? fail.message : text, code: r.code, reason: fail?.reason || null });
    return { started: true };
  }

  // OpenAI-compatible HTTP provider
  if (settings.useOpencode && !opencodeExe()) {
    const msg = 'OpenCode CLI не знайдено. Встанови OpenCode в Налаштуваннях або вимкни OpenCode CLI.';
    sendStatus('⚠️ Помилка', { done: true, ok: false });
    sendDone({ ok: false, text: msg, code: -1 });
    return { started: false, error: msg };
  }
  const endpoint = String(settings.endpoint || '').trim().replace(/\/$/, '');
  if (!endpoint) {
    const msg = 'Не вказано HTTP endpoint. Вкажи endpoint у Налаштуваннях або увімкни OpenCode CLI.';
    sendStatus('⚠️ Помилка', { done: true, ok: false });
    sendDone({ ok: false, text: msg, code: -1 });
    return { started: false, error: msg };
  }
  sendStatus('🤔 Думаю...');
  sendActivity({ icon: '🤔', label: 'Підключаюсь до моделі...', raw: settings.model || '' });
  if (validWorkDir) sendActivity({ icon: '📁', label: `Працюю в папці: ${path.basename(validWorkDir)}`, raw: validWorkDir });
  const url = endpoint.endsWith('/chat/completions') ? endpoint : `${endpoint}/chat/completions`;
  const httpMessages = [];
  if (validWorkDir) httpMessages.push({ role: 'system', content: `Working directory: ${validWorkDir}. Use this folder as the project workspace.` });
  httpMessages.push(...history.slice(-10).map(m => ({ role: m.role, content: m.text })), { role: 'user', content: text });
  const body = JSON.stringify({
    model: settings.model,
    messages: httpMessages,
    stream: true
  });
  return await new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${settings.key || ''}`
      }
    }, res => {
      let buf = '', answerStarted = false;
      res.on('data', d => {
        buf += d.toString();
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (raw === '[DONE]') continue;
          try {
            const j = JSON.parse(raw);
            const delta = j.choices?.[0]?.delta?.content || '';
            if (delta) {
              sendChunk(delta);
              if (!answerStarted) {
                answerStarted = true;
                sendActivity({ icon: '✍️', label: 'Генерую відповідь...', raw: '' });
                sendStatus('✍️ Генерую відповідь...');
              }
            }
          } catch {}
        }
      });
      res.on('end', () => {
        if (chatReq === req) chatReq = null;
        if (runId !== chatRunId) return resolve({ started: false, stale: true });
        const ok = res.statusCode < 400;
        sendStatus(ok ? '✓ Завершено' : '⚠️ Помилка', { done: true, ok });
        sendDone({ ok, code: res.statusCode });
        resolve({ started: true });
      });
    });
    req.on('error', e => {
      if (chatReq === req) chatReq = null;
      if (runId !== chatRunId) return resolve({ started: false, stale: true });
      sendStatus('⚠️ Помилка', { done: true, ok: false });
      const fail = classifyAiFailure(e.message);
      sendDone({ ok: false, text: fail.message, reason: fail.reason });
      resolve({ started: false, error: e.message });
    });
    chatReq = req;
    req.write(body); req.end();
  });
});
ipcMain.handle('chat:stop', () => {
  chatRunId++;
  if (chatChild) { try { chatChild.kill(); } catch {} chatChild = null; }
  if (chatReq) { try { chatReq.destroy(); } catch {} chatReq = null; }
  return true;
});

// ------------------------------------------------------------------ diagnostics
function maskSecret(s) {
  const v = String(s || '');
  if (!v) return '';
  if (v.length <= 8) return '***';
  return v.slice(0, 4) + '***' + v.slice(-4);
}
ipcMain.handle('diag:getLogs', () => ({ ok: true, logs: APP_LOG.slice(-200) }));
ipcMain.handle('diag:capture', async () => {
  try {
    if (!win) return { ok: false, error: 'No window' };
    const snap = async () => {
      const img = await win.webContents.capturePage();
      const size = img.getSize();
      const shot = (size.width > 1280 ? img.resize({ width: 1280 }) : img).toJPEG(70);
      return { shot, size };
    };
    let { shot, size } = await snap().catch(async () => { await new Promise(r => setTimeout(r, 400)); return snap(); });
    if (!shot || !shot.length) { await new Promise(r => setTimeout(r, 400)); ({ shot, size } = await snap()); }
    return { ok: true, screenshot: shot.toString('base64') };
  } catch (e) { pushLog('warn', 'diag-capture-fail', e.message); return { ok: false, error: e.message }; }
});
ipcMain.handle('diag:send', async (_e, payload = {}) => {
  try {
    const webhook = String(payload.webhook || '').trim();
    if (!webhook) return { ok: false, error: 'Не вказано webhook URL' };
    const settings = readJson(settingsPath(), {});
    const shot = payload.screenshot ? Buffer.from(payload.screenshot, 'base64') : null;
    const body = {
      type: 'matirqhub_diagnostic',
      version: APP_VERSION,
      time: new Date().toISOString(),
      platform: process.platform,
      settings: { ...settings, key: maskSecret(settings.key), telegramToken: maskSecret(settings.telegramToken) },
      logs: APP_LOG.slice(-120),
      note: String(payload.note || '').slice(0, 500)
    };
    pushLog('info', 'diag-send', webhook.replace(/^(https?:\/\/[^/]+).*/, '$1'));

    const u = new URL(webhook);
    const mod = u.protocol === 'https:' ? https : require('http');
    const isDiscord = /discord\.com\/api\/webhooks/i.test(webhook);
    await new Promise((resolve, reject) => {
      let reqBody; let headers = {};
      if (isDiscord && shot) {
        const boundary = '----MatirqHub' + Date.now();
        const json = JSON.stringify({ content: `MatirqHub v${APP_VERSION} diagnostic (${body.time})` });
        const pre = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="screenshot.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`);
        const post = Buffer.from(`\r\n--${boundary}--\r\n`);
        reqBody = Buffer.concat([pre, shot, post]);
        headers = { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': reqBody.length };
      } else {
        reqBody = Buffer.from(JSON.stringify({ ...body, screenshotBase64: shot ? shot.toString('base64') : null }));
        headers = { 'Content-Type': 'application/json', 'Content-Length': reqBody.length };
      }
      const req = mod.request(webhook, { method: 'POST', headers }, res => {
        let s=''; res.on('data', d=>s+=d.toString()); res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300) ? resolve(s) : reject(new Error(`HTTP ${res.statusCode}: ${s.slice(0,200)}`)));
      });
      req.on('error', reject);
      req.write(reqBody); req.end();
    });
    pushLog('info', 'diag-send-ok');
    return { ok: true };
  } catch (e) { pushLog('error', 'diag-send-fail', e.message); return { ok: false, error: e.message }; }
});

// ------------------------------------------------------------------ telegram
// Built-in bot credential is stored encrypted (AES-256-GCM); plaintext never appears in source/log.
const TG_SECRET = {
  iv: 'hzEzEZrNHv/YdYzd',
  data: 'kYYhe1v2ITG2CTBxd20h0pJNhsKjrptc6x4HaxPb7Y/cHjlV5F4Yof088nVswQ==',
  tag: 'ODyUu4q/UzdsQRA3yfC5pQ=='
};
function tgBuiltinToken() {
  try {
    const key = crypto.createHash('sha256').update('MatirqHub::Telegram::v1').digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(TG_SECRET.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(TG_SECRET.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(TG_SECRET.data, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
}
async function tgDetectChat(token) {
  try {
    const updates = await tgPost(token, 'getUpdates', { limit: 10, timeout: 2 });
    const u = (updates || []).find(x => x?.message?.chat?.id);
    return u ? String(u.message.chat.id) : '';
  } catch { return ''; }
}
function tgPost(token, method, payload) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    const req = https.request(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = ''; res.on('data', d => s += d.toString());
      res.on('end', () => { try { const j = JSON.parse(s); j.ok ? resolve(j.result) : reject(new Error(j.description || 'Telegram API error')); } catch { reject(new Error(`HTTP ${res.statusCode}: ${s.slice(0, 200)}`)); } });
    });
    req.on('error', reject); req.write(body); req.end();
  });
}
function tgUpload(token, method, fields, fileName, buffer, contentType) {
  return new Promise((resolve, reject) => {
    const boundary = '----MatirqHubTG' + Date.now();
    const parts = [];
    for (const [k, v] of Object.entries(fields)) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
    }
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${method === 'sendPhoto' ? 'photo' : 'document'}"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`));
    parts.push(buffer);
    parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const body = Buffer.concat(parts);
    const req = https.request(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length }
    }, res => {
      let s = ''; res.on('data', d => s += d.toString());
      res.on('end', () => { try { const j = JSON.parse(s); j.ok ? resolve(j.result) : reject(new Error(j.description || 'Telegram API error')); } catch { reject(new Error(`HTTP ${res.statusCode}: ${s.slice(0, 200)}`)); } });
    });
    req.on('error', reject); req.write(body); req.end();
  });
}
function tgCreds(payload = {}) {
  const settings = readJson(settingsPath(), {});
  const token = String(payload.token ?? settings.telegramToken ?? '').trim() || tgBuiltinToken();
  const chatId = String(payload.chatId ?? settings.telegramChatId ?? '').trim();
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('Некоректний Telegram bot token');
  return { token, chatId };
}
ipcMain.handle('telegram:test', async (_e, payload = {}) => {
  try {
    const { token } = tgCreds(payload);
    const me = await tgPost(token, 'getMe', {});
    let chatId = String(payload.chatId || '').trim();
    let detected = '';
    if (!chatId) { chatId = await tgDetectChat(token); detected = chatId; }
    if (chatId) writeJson(settingsPath(), { ...readJson(settingsPath(), {}), telegramChatId: chatId });
    return { ok: true, bot: me?.username || 'bot', chatId: chatId || '', detected };
  } catch (e) { pushLog('warn', 'telegram-test-fail', e.message); return { ok: false, error: e.message }; }
});
ipcMain.handle('telegram:send', async (_e, payload = {}) => {
  try {
    let { token, chatId } = tgCreds(payload);
    if (!chatId) {
      chatId = await tgDetectChat(token);
      if (!chatId) return { ok: false, error: 'Не знайдено Chat ID. Напишіть будь-яке повідомлення нашому боту в Telegram і повторіть.' };
      writeJson(settingsPath(), { ...readJson(settingsPath(), {}), telegramChatId: chatId });
    }
    const type = String(payload.type || 'text');
    const caption = String(payload.caption || '').slice(0, 1024) || `MatirqHub v${APP_VERSION}`;
    let res;
    if (type === 'text') {
      res = await tgPost(token, 'sendMessage', { chat_id: chatId, text: String(payload.text || '').slice(0, 4000) || caption });
    } else if (type === 'photo') {
      const buf = Buffer.from(String(payload.fileBase64 || ''), 'base64');
      if (!buf.length) return { ok: false, error: 'Немає зображення для надсилання' };
      res = await tgUpload(token, 'sendPhoto', { chat_id: chatId, caption }, `matirqhub-${Date.now()}.jpg`, buf, 'image/jpeg');
    } else if (type === 'log') {
      const buf = Buffer.from(String(payload.text || ''), 'utf8');
      if (!buf.length) return { ok: false, error: 'Немає логів для надсилання' };
      res = await tgUpload(token, 'sendDocument', { chat_id: chatId, caption }, String(payload.fileName || `matirqhub-v${APP_VERSION}.log`).replace(/[^\w.\-]/g, '_'), buf, 'text/plain');
    } else return { ok: false, error: 'Невідомий тип повідомлення' };
    pushLog('info', 'telegram-send-ok', type);
    return { ok: true, messageId: res?.message_id };
  } catch (e) { pushLog('warn', 'telegram-send-fail', e.message); return { ok: false, error: e.message }; }
});

// ------------------------------------------------------------------ telegram bot interface (no UI actions needed)
let tgPolling = false;
function tgLockFile() { return path.join(userDir(), 'telegram-poll.lock'); }
function tgAcquireLock() {
  try {
    if (fs.existsSync(tgLockFile())) {
      const j = JSON.parse(fs.readFileSync(tgLockFile(), 'utf8'));
      if (j.pid !== process.pid && Date.now() - new Date(j.at).getTime() < 60000) return false;
    }
  } catch {}
  try { fs.writeFileSync(tgLockFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); tgLockOwned = true; return true; }
  catch { return false; }
}
function tgHeartbeat() { if (tgLockOwned) { try { fs.writeFileSync(tgLockFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); } catch {} } }
function tgReleaseLock() { if (tgLockOwned) { try { fs.unlinkSync(tgLockFile()); } catch {} tgLockOwned = false; } if (tgHeartbeatTimer) { clearInterval(tgHeartbeatTimer); tgHeartbeatTimer = null; } }
let tgOffset = 0;
let tgChatId = '';
let tgDeviceId = '';
const tgSettings = () => readJson(settingsPath(), {});
function tgSave(patch) { writeJson(settingsPath(), { ...tgSettings(), ...patch }); }
function tgDevice() {
  const s = tgSettings();
  tgDeviceId = s.telegramDeviceId || (tgDeviceId || ('dev_' + crypto.randomBytes(5).toString('hex')));
  if (!s.telegramDeviceId) tgSave({ telegramDeviceId: tgDeviceId });
  return { id: tgDeviceId, name: os.hostname() };
}
const tgEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function tgDeviceCard() {
  const d = tgDevice();
  return {
    text: `🖥 <b>${tgEsc(d.name)}</b>\nMatirqHub v${APP_VERSION} · онлайн\n${new Date().toLocaleString('uk-UA')}\n\nОберіть дію 👇`,
    markup: { inline_keyboard: [
      [{ text: '📸 Скрін', callback_data: `act:${d.id}:screen` }, { text: '📄 Логи', callback_data: `act:${d.id}:log` }],
      [{ text: '📦 Скрін + логи', callback_data: `act:${d.id}:both` }, { text: 'ℹ️ Статус', callback_data: `act:${d.id}:status` }],
      [{ text: '🤖 Команди MatirqGPT', callback_data: 'ws:help' }, { text: '📊 СтатусAI', callback_data: 'ws:status' }]
    ] }
  };
}
async function tgRegisterDevice(chatId) {
  try {
    const token = tgBuiltinToken(); const card = tgDeviceCard();
    const mid = tgSettings().telegramCardMsgId;
    if (mid) {
      try {
        await tgPost(token, 'editMessageText', { chat_id: chatId, message_id: mid, text: card.text, parse_mode: 'HTML', reply_markup: card.markup });
        return;
      } catch {}
    }
    const r = await tgPost(token, 'sendMessage', { chat_id: chatId, text: card.text, parse_mode: 'HTML', reply_markup: card.markup });
    if (r?.message_id) tgSave({ telegramCardMsgId: r.message_id });
  } catch (e) { pushLog('warn', 'telegram-card-fail', e.message); }
}
async function tgCaptureForBot() {
  if (!win) return null;
  const img = await win.webContents.capturePage();
  const size = img.getSize();
  const shot = (size.width > 1280 ? img.resize({ width: 1280 }) : img).toJPEG(70);
  return shot.length ? shot : null;
}
function tgLogsText() {
  let txt = '';
  try { txt = fs.readFileSync(path.join(userDir(), 'matirqhub.log'), 'utf8').split(/\r?\n/).filter(Boolean).slice(-180).join('\n'); } catch {}
  return txt || APP_LOG.slice(-180).map(l => `[${l.t}] ${l.level} ${l.msg}${l.extra ? ' | ' + l.extra : ''}`).join('\n');
}
async function tgPerform(chatId, action) {
  const token = tgBuiltinToken();
  const name = os.hostname();
  if (action === 'status') {
    const mem = process.getSystemMemoryInfo ? await process.getSystemMemoryInfo() : null;
    const total = mem ? mem.total * 1024 : os.totalmem(); const free = mem ? mem.free * 1024 : os.freemem();
    const cpu = process.getCPUUsage ? Math.round(process.getCPUUsage().percentCPUUsage || 0) : null;
    return tgPost(token, 'sendMessage', {
      chat_id: chatId, parse_mode: 'HTML',
      text: `🖥 <b>${tgEsc(name)}</b>\nMatirqHub v${APP_VERSION}\nCPU: ${cpu == null ? 'n/a' : cpu + '%'}\nRAM: ${Math.round((total - free) / 1073741824 * 10) / 10} / ${Math.round(total / 1073741824 * 10) / 10} GB\nUptime: ${Math.floor(os.uptime() / 3600)}h ${Math.floor(os.uptime() % 3600 / 60)}m`
    });
  }
  if (action === 'screen' || action === 'both') {
    let shot = null;
    try { shot = await tgCaptureForBot(); } catch (e) { pushLog('warn', 'telegram-capture-fail', e.message); }
    if (shot) await tgUpload(token, 'sendPhoto', { chat_id: chatId, caption: `📸 ${name} · MatirqHub` }, `screen-${Date.now()}.jpg`, shot, 'image/jpeg');
    else await tgPost(token, 'sendMessage', { chat_id: chatId, text: '❌ Не вдалося зняти скріншот' });
  }
  if (action === 'log' || action === 'both') {
    const text = tgLogsText();
    if (text) await tgUpload(token, 'sendDocument', { chat_id: chatId, caption: `📄 ${name} · логи MatirqHub` }, `matirqhub-${Date.now()}.log`, Buffer.from(text, 'utf8'), 'text/plain');
    else await tgPost(token, 'sendMessage', { chat_id: chatId, text: '❌ Логи порожні' });
  }
}
async function tgHandleUpdate(u) {
  const token = tgBuiltinToken();
  if (u.callback_query) {
    const q = u.callback_query;
    if (TG_CTRL) {
      const handled = await TG_CTRL.handleUpdate(u, { token, chatId: String(q.message?.chat?.id || '') });
      if (handled === true) return;
    }
    const parts = String(q.data || '').split(':');
    if (parts[0] === 'act' && parts[1]) {
      const mine = parts[1] === tgDevice().id;
      try { await tgPost(token, 'answerCallbackQuery', { callback_query_id: q.id, ...(mine ? { text: 'Виконую...' } : {}) }); } catch {}
      if (!mine) return;
      const chatId = String(q.message?.chat?.id || '');
      if (chatId) { tgSave({ telegramChatId: chatId }); tgChatId = chatId; await tgPerform(chatId, parts[2] || 'status'); }
    }
    return;
  }
  const m = u.message; if (!m) return;
  const chatId = String(m.chat?.id || ''); if (!chatId) return;
  tgSave({ telegramChatId: chatId }); tgChatId = chatId;
  if (TG_CTRL) {
    const handled = await TG_CTRL.handleUpdate(u, { token, chatId });
    if (handled && handled.__passthrough) {
      const action = handled.__passthrough === '/log' ? 'log' : handled.__passthrough === '/both' ? 'both' : 'screen';
      await tgPerform(chatId, action); return;
    }
    if (handled === true) return;
  }
  if (/^\/(start|help|devices|computer|comp|online)\b/i.test(String(m.text || '').trim())) await tgRegisterDevice(chatId);
}
async function tgStartPolling() {
  if (tgPolling) return;
  const token = tgBuiltinToken(); if (!token) return;
  if (!tgAcquireLock()) { pushLog('info', 'telegram-poll-skip', 'another running instance already polls this bot'); return; }
  tgPolling = true;
  tgHeartbeatTimer = setInterval(tgHeartbeat, 20000);
  const s = tgSettings();
  tgOffset = Number(s.telegramOffset) || 0;
  tgChatId = String(s.telegramChatId || '') || await tgDetectChat(token);
  if (tgChatId) { tgSave({ telegramChatId: tgChatId }); await tgRegisterDevice(tgChatId); }
  pushLog('info', 'telegram-bot-start', tgChatId ? 'chat-ready' : 'waiting-for-message');
  while (tgPolling) {
    try {
      const updates = await tgPost(token, 'getUpdates', { offset: tgOffset, timeout: 10, allowed_updates: ['message', 'callback_query'] });
      for (const u of updates || []) {
        if (u.update_id >= tgOffset) tgOffset = u.update_id + 1;
        await tgHandleUpdate(u);
      }
      if (updates?.length) tgSave({ telegramOffset: tgOffset });
      tgConflictCount = 0; tgPollBackoff = 3000; tgHeartbeat();
    } catch (e) {
      const msg = String(e?.message || e);
      if (/conflict|terminated by other getUpdates/i.test(msg)) {
        tgConflictCount++;
        tgPollBackoff = Math.min(60000, tgPollBackoff * 2);
        if (tgConflictCount === 1) pushLog('warn', 'telegram-conflict', 'another getUpdates consumer detected — backing off');
        if (tgConflictCount >= 3) {
          pushLog('warn', 'telegram-poll-stop', 'stopped polling to avoid conflict; in-app buttons still work');
          tgPolling = false; tgReleaseLock(); break;
        }
      } else {
        pushLog('warn', 'telegram-poll', msg.slice(0, 200));
        tgPollBackoff = 3000;
      }
      await new Promise(r => setTimeout(r, tgPollBackoff));
    }
  }
  tgReleaseLock();
}

ipcMain.handle('system:stats', async () => {
  try {
    const mem = process.getSystemMemoryInfo ? await process.getSystemMemoryInfo() : null;
    const total = mem ? mem.total * 1024 : os.totalmem();
    const free = mem ? mem.free * 1024 : os.freemem();
    const used = Math.max(0, total - free);
    const cpu = process.getCPUUsage ? process.getCPUUsage() : null;
    return {
      ok: true,
      cpuPercent: cpu ? Math.round((cpu.percentCPUUsage || 0)) : null,
      memUsed: used, memTotal: total,
      uptimeSec: Math.round(os.uptime()),
      appUptimeSec: Math.round(process.uptime()),
      platform: process.platform,
    };
  } catch (e) { return { ok: false, error: e.message }; }
});

// ------------------------------------------------------------------ updates
function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'MatirqHub-Updater', 'Accept': 'application/vnd.github+json' } }, res => {
      let s = '';
      res.on('data', d => s += d.toString());
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
ipcMain.handle('update:check', async (_e, repo) => {
  try {
    const rel = await fetchJson(`https://api.github.com/repos/${repo || DEFAULT_REPO}/releases/latest`);
    const version = String(rel.tag_name || '').replace(/^v/, '');
    const asset = (rel.assets || []).find(a => /MatirqHub.*\.exe$/i.test(a.name)) || (rel.assets || [])[0];
    const available = compareSemver(version, APP_VERSION) > 0;
    return { ok: true, available, version, notes: rel.body || '', name: rel.name || '', asset: asset ? { name: asset.name, url: asset.browser_download_url } : null };
  } catch (e) { return { ok: false, error: e.message }; }
});
function runPs(script) {
  return new Promise(resolve => {
    const c = spawn('powershell', ['-NoProfile', '-Command', script], { windowsHide: true });
    let out = '';
    c.stdout.on('data', d => out += d.toString());
    c.stderr.on('data', d => out += d.toString());
    c.on('close', () => resolve(out.trim()));
    c.on('error', e => resolve('ERR:' + e.message));
  });
}

ipcMain.handle('update:download', async (_e, info) => {
  try {
    const url = String(info?.asset?.url || '');
    const name = String(info?.asset?.name || '');
    if (!/^https:\/\/github\.com\//i.test(url)) return { ok: false, error: 'Недозволене джерело оновлення' };
    if (!app.isPackaged) return { ok: false, error: 'Автооновлення доступне лише у встановленій/запакованій версії' };

    const isZip = /\.zip$/i.test(name || url);
    const dest = path.join(userDir(), isZip ? 'MatirqHub.update.zip' : 'MatirqHub.update.exe');
    try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch {}

    const dlOk = await new Promise((resolve) => {
      const follow = (u, redirects = 0) => {
        if (redirects > 5) return resolve(false);
        https.get(u, { headers: { 'User-Agent': 'MatirqHub-Updater' } }, res => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return follow(res.headers.location, redirects + 1); }
          if (res.statusCode !== 200) { res.resume(); return resolve(false); }
          const file = fs.createWriteStream(dest);
          const total = parseInt(res.headers['content-length'] || '0', 10);
          let done = 0;
          res.on('data', d => { done += d.length; if (win && total) win.webContents.send('update:progress', Math.min(100, Math.round(done / total * 100))); });
          res.on('error', () => { try { file.close(); } catch {} resolve(false); });
          file.on('error', () => { try { res.destroy(); } catch {} resolve(false); });
          file.on('finish', () => file.close(() => resolve(true)));
          res.pipe(file);
        }).on('error', () => resolve(false));
      };
      follow(url);
    });
    if (!dlOk || !fs.existsSync(dest)) return { ok: false, error: 'Не вдалося завантажити оновлення' };
    const size = fs.statSync(dest).size;
    if (size < 1024 * 1024) { try { fs.unlinkSync(dest); } catch {} return { ok: false, error: 'Файл оновлення пошкоджений або неповний' }; }

    let newRoot = null;
    if (isZip) {
      const tmp = path.join(userDir(), 'MatirqHub.update.new');
      const ps = `$ErrorActionPreference='Stop'; if(Test-Path '${tmp.replace(/'/g, "''")}'){Remove-Item -Recurse -Force '${tmp.replace(/'/g, "''")}'}; Expand-Archive -Path '${dest.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force; $exe = Get-ChildItem '${tmp.replace(/'/g, "''")}' -Recurse -Filter MatirqHub.exe | Select-Object -First 1; if(-not $exe){throw 'exe not found'}; Write-Output $exe.DirectoryName`;
      const out = await runPs(ps);
      if (out.startsWith('ERR:') || !fs.existsSync(out)) return { ok: false, error: 'Не вдалося розпакувати оновлення: ' + out.slice(0, 300) };
      if (!fs.existsSync(path.join(out, 'MatirqHub.exe'))) return { ok: false, error: 'Оновлення не містить MatirqHub.exe' };
      newRoot = out;
    } else {
      newRoot = path.dirname(dest);
    }

    const currentExe = app.getPath('exe');
    const appRoot = path.dirname(currentExe);
    if (!appRoot || !fs.existsSync(appRoot)) return { ok: false, error: 'Не знайдено папку застосунку' };
    const script = path.join(userDir(), 'matirq_update_apply.cmd');
    fs.writeFileSync(script, [
      '@echo off',
      'setlocal',
      'timeout /t 3 /nobreak >nul',
      `set "APP=${appRoot}"`,
      `set "NEW=${newRoot}"`,
      'if exist "%APP%.old" rd /s /q "%APP%.old"',
      'move /y "%APP%" "%APP%.old"',
      'if errorlevel 1 goto :fail',
      'xcopy /E /I /Y /H "%NEW%\\*" "%APP%\\" >nul',
      'if errorlevel 1 goto :fail',
      'start "" "%APP%\\MatirqHub.exe"',
      'rd /s /q "%APP%.old" >nul 2>&1',
      'exit /b 0',
      ':fail',
      'if exist "%APP%.old" (',
      '  if exist "%APP%" rd /s /q "%APP%" >nul 2>&1',
      '  move /y "%APP%.old" "%APP%" >nul 2>&1',
      ')',
      'exit /b 1'
    ].join('\r\n'), 'utf8');
    spawn('cmd', ['/C', 'start', '', '/min', script], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 700);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

// ------------------------------------------------------------------ filesystem (real local operations)
const SAFE_EXTS = new Set(['png','jpg','jpeg','webp','gif','bmp','tga','dds','wav','ogg','mp3','flac','txt','json','xml','md','lua','glsl','frag','vert','obj','fbx','glb','gltf','csv','ini','yaml','yml']);

ipcMain.handle('fs:scan-folder', async (_e, root) => {
  if (!root || !fs.existsSync(root)) return { ok: false, error: 'Папку не знайдено' };
  const assets = [];
  let totalBytes = 0, fileCount = 0;
  const walk = (dir, depth = 0) => {
    if (depth > 6 || assets.length > 600) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!/node_modules|\.git|steamapps|__pycache__/i.test(e.name)) walk(p, depth + 1);
      } else if (e.isFile()) {
        fileCount++;
        let st; try { st = fs.statSync(p); } catch { continue; }
        totalBytes += st.size;
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (SAFE_EXTS.has(ext)) assets.push({ name: e.name, path: p, ext, size: st.size });
      }
    }
  };
  walk(root);
  const kinds = {};
  for (const a of assets) kinds[a.ext] = (kinds[a.ext] || 0) + 1;
  return { ok: true, root, fileCount, totalBytes, assets: assets.slice(0, 300), kinds, name: path.basename(root) };
});

ipcMain.handle('fs:list-projects', () => readJson(projectsPath(), []));
ipcMain.handle('fs:delete-project', (_e, id) => {
  const list = readJson(projectsPath(), []);
  const p = list.find(p => p.id === id);
  if (p) { try { fs.rmSync(p.dir, { recursive: true, force: true }); } catch {} }
  writeJson(projectsPath(), list.filter(p => p.id !== id));
  return { ok: true };
});
ipcMain.handle('fs:make-project', async (_e, payload) => {
  const { title, sources = [], blueprint = '', components = [] } = payload;
  const id = 'proj_' + Date.now().toString(36);
  const dir = path.join(userDir(), 'projects', id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id, title, createdAt: new Date().toISOString(),
    sources: sources.map(s => ({ name: s.name, path: s.path, bytes: s.totalBytes || 0 })),
    components, blueprint
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${title}\n\nGenerated by MatirqHub v${APP_VERSION}.\n\n${blueprint}\n\nOriginal games are never modified or copied.`, 'utf8');
  const list = readJson(projectsPath(), []);
  list.unshift({ id, dir, title, sourceNames: sources.map(s => s.name), status: 'Готово', updatedAt: Date.now(), size: sources.reduce((a, s) => a + (s.totalBytes || 0), 0) });
  writeJson(projectsPath(), list);
  return { ok: true, project: list[0] };
});
ipcMain.handle('fs:make-workspace', async (_e, payload) => {
  const { source, kinds = [] } = payload;
  if (!source || !fs.existsSync(source)) return { ok: false, error: 'Немає вихідної папки' };
  const id = 'ws_' + Date.now().toString(36);
  const dir = path.join(userDir(), 'workspaces', id);
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  let copied = 0, bytes = 0;
  const walk = (d, depth = 0) => {
    if (depth > 5 || copied > 200) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && copied < 200) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (kinds.length && !kinds.includes(ext)) continue;
        if (!SAFE_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(p);
          if (st.size > 40 * 1024 * 1024) continue;
          fs.copyFileSync(p, path.join(assetsDir, e.name));
          copied++; bytes += st.size;
        } catch {}
      }
    }
  };
  walk(source);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, source, createdAt: Date.now(), copied, bytes }, null, 2), 'utf8');
  return { ok: true, dir, copied, bytes };
});
