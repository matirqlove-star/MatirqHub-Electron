const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

const APP_VERSION = '5.0.4';
const DEFAULT_REPO = 'matirqlove-star/MatirqHub-Electron';

let win = null;
let chatChild = null;
let chatRunId = 0;
let activeChatRunId = 0;
let chatReq = null;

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
  win.on('unresponsive', () => pushLog('warn', 'window-unresponsive'));
  win.on('closed', () => { win = null; });
  pushLog('info', 'app-start', `v${APP_VERSION}`);
}

app.whenReady().then(createWindow);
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
ipcMain.handle('shell:open-path', async (_e, p) => shell.openPath(p));
ipcMain.handle('shell:open-external', async (_e, url) => shell.openExternal(url));

// ------------------------------------------------------------------ settings
ipcMain.handle('settings:get', () => readJson(settingsPath(), {
  provider: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-r1',
  key: '', useOpencode: true, opencodeModel: 'opencode/hy4-flash-free', agent: 'matirq-chat',
  playerName: 'slava_gg', updateRepo: DEFAULT_REPO, reduceMotion: false, workDir: '', diagWebhook: '', diagAutoSend: false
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
function sendStatus(text, extra = {}, runId = activeChatRunId) {
  if (runId !== chatRunId || !win) return;
  win.webContents.send('chat:status', { text, ...extra });
}
function sendActivity(a, runId = activeChatRunId) {
  if (runId !== chatRunId || !a || !win) return;
  const item = { icon: a.icon, label: a.label, raw: stripAnsi(a.raw || '').trim(), time: new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) };
  win.webContents.send('chat:activity', item);
}
function sendChunk(text, runId = activeChatRunId) { if (runId !== chatRunId || !win) return; win.webContents.send('chat:chunk', { text }); }
function sendDone(payload, runId = activeChatRunId) { if (runId !== chatRunId || !win) return; if (payload && payload.ok === false) pushLog('warn', 'chat-done-fail', String(payload.text || payload.code || '').slice(0,300)); win.webContents.send('chat:done', payload); }

// Classify OpenCode CLI progress lines into human-readable actions.
const ACTIVITY_RULES = [
  [/^\$\s|powershell|cmd\s*\/c|bash|shell|command|terminal|\brun\b|exec|команд|write-output|write-host/, '⚙', 'Виконую команду...'],
  [/image|png|jpe?g|webp|gif|зображен|picture|vision|screenshot/, '🖼', 'Переглядаю зображення...'],
  [/web|fetch|http|internet|мереж|browse|url|search engine/, '🌐', 'Звертаюсь до мережі...'],
  [/search|grep|glob|find|locate|пошук|шукаю/, '🔎', 'Шукаю...'],
  [/read|open|cat |file|файл|читаю|directory|folder|папк/, '📄', 'Читаю файл...'],
  [/\b(write|edit|patch|save|create)\b|записую|редагую|створюю/, '✏️', 'Редагую файл...'],
  [/tool|function_call|calling/, '🧰', 'Використовую інструмент...'],
  [/step|крок|\[\d+\/\d+\]/, '🔄', 'Виконую крок...'],
  [/agent|thinking|reason|думаю|аналіз|analyz/, '🤔', 'Думаю...']
];
function classifyRules(text, raw) {
  const low = String(text).toLowerCase();
  for (const [re, icon, label] of ACTIVITY_RULES) {
    if (re.test(low)) return { icon, label, raw };
  }
  return null;
}
function classifyActivity(raw) {
  const clean = stripAnsi(raw).trim();
  if (!clean) return null;
  if (clean.startsWith('>')) {
    const body = clean.replace(/^>\s*/, '').trim();
    if (/·|hy4|flash|model|agent|matirq-/i.test(body)) return { icon: '💭', label: 'Думаю...', raw: clean };
    const special = classifyRules(body, clean);
    if (special) return special;
    const short = body.length > 72 ? body.slice(0, 72) + '…' : body;
    return { icon: '💭', label: short || 'Думаю...', raw: clean };
  }
  return classifyRules(clean, clean);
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
    sendDone({ ok: r.code === 0, text, code: r.code });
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
      sendDone({ ok: false, text: e.message });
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
      settings: { ...settings, key: maskSecret(settings.key) },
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
  const url = info.asset?.url;
  if (!url) return { ok: false, error: 'No update asset' };
  const isZip = /\.zip$/i.test(info.asset.name || url);
  const dest = path.join(userDir(), isZip ? 'MatirqHub.update.zip' : 'MatirqHub.update.exe');
  await new Promise((resolve) => {
    const follow = (u, redirects = 0) => {
      if (redirects > 5) return resolve();
      https.get(u, { headers: { 'User-Agent': 'MatirqHub-Updater' } }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume(); return follow(res.headers.location, redirects + 1);
        }
        const file = fs.createWriteStream(dest);
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let done = 0;
        res.on('data', d => { done += d.length; if (win && total) win.webContents.send('update:progress', Math.round(done / total * 100)); });
        res.on('end', () => { file.end(); resolve(); });
        res.pipe(file);
      }).on('error', () => resolve());
    };
    follow(url);
  });

  let newRoot = null;
  if (isZip) {
    const tmp = path.join(userDir(), 'MatirqHub.update.new');
    const ps = `$ErrorActionPreference='Stop'; if(Test-Path '${tmp.replace(/'/g, "''")}'){Remove-Item -Recurse -Force '${tmp.replace(/'/g, "''")}'}; Expand-Archive -Path '${dest.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force; $exe = Get-ChildItem '${tmp.replace(/'/g, "''")}' -Recurse -Filter MatirqHub.exe | Select-Object -First 1; if(-not $exe){throw 'exe not found'}; Write-Output $exe.DirectoryName`;
    const out = await runPs(ps);
    if (out.startsWith('ERR:') || !fs.existsSync(out)) return { ok: false, error: 'Не вдалося розпакувати оновлення: ' + out.slice(0, 300) };
    newRoot = out;
  } else {
    newRoot = path.dirname(dest);
  }

  const currentExe = app.getPath('exe');
  const appRoot = app.isPackaged ? path.dirname(currentExe) : app.getAppPath();
  const script = path.join(userDir(), 'matirq_update_apply.cmd');
  fs.writeFileSync(script, [
    '@echo off',
    'timeout /t 3 /nobreak >nul',
    `if exist "${appRoot}.old" rd /s /q "${appRoot}.old"`,
    `move /y "${appRoot}" "${appRoot}.old"`,
    'if errorlevel 1 goto :fail',
    `xcopy /E /I /Y /H "${newRoot}\\*" "${appRoot}\\" >nul`,
    'if errorlevel 1 goto :fail',
    `start "" "${appRoot}\\MatirqHub.exe"`,
    `rd /s /q "${appRoot}.old" >nul 2>&1`,
    'exit /b 0',
    ':fail',
    `if exist "${appRoot}.old" move /y "${appRoot}.old" "${appRoot}" >nul 2>&1`,
    'exit /b 1'
  ].join('\r\n'), 'utf8');
  spawn('cmd', ['/C', 'start', '', '/min', script], { windowsHide: true, detached: true }).unref();
  setTimeout(() => app.quit(), 500);
  return { ok: true };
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
