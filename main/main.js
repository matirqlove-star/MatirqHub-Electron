const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');

const APP_VERSION = '5.0.0';
const DEFAULT_REPO = 'matirqlove-star/MatirqHub-Electron';

let win = null;
let chatChild = null;
let chatRunId = 0;
let activeChatRunId = 0;
let chatReq = null;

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
  win.on('closed', () => { win = null; });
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
  key: '', playerName: 'slava_gg', updateRepo: DEFAULT_REPO, reduceMotion: false, workDir: ''
}));
ipcMain.handle('settings:set', (_e, s) => writeJson(settingsPath(), s));

// ------------------------------------------------------------------ chat
function sendStatus(text, extra = {}, runId = activeChatRunId) {
  if (runId !== chatRunId || !win) return;
  win.webContents.send('chat:status', { text, ...extra });
}
function sendActivity(a, runId = activeChatRunId) {
  if (runId !== chatRunId || !a || !win) return;
  const item = { icon: a.icon, label: a.label, raw: String(a.raw || '').trim(), time: new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) };
  win.webContents.send('chat:activity', item);
}
function sendChunk(text, runId = activeChatRunId) { if (runId !== chatRunId || !win) return; win.webContents.send('chat:chunk', { text }); }
function sendDone(payload, runId = activeChatRunId) { if (runId !== chatRunId || !win) return; win.webContents.send('chat:done', payload); }

ipcMain.handle('chat:run', async (_e, payload) => {
  if (chatReq) { try { chatReq.destroy(); } catch {} chatReq = null; }
  const runId = ++chatRunId;
  activeChatRunId = runId;
  const { text, history = [], settings = {} } = payload;
  const workDir = String(settings.workDir || '').trim();
  const validWorkDir = workDir && fs.existsSync(workDir) && fs.statSync(workDir).isDirectory() ? workDir : '';

  const endpoint = String(settings.endpoint || '').trim().replace(/\/$/, '');
  if (!endpoint) {
    const msg = 'Не вказано API endpoint. Відкрий Налаштування і вкажи OpenAI-compatible endpoint.';
    sendStatus('⚠️ Помилка', { done: true, ok: false });
    sendDone({ ok: false, text: msg, code: -1 });
    return { started: false, error: msg };
  }
  sendStatus('🤔 Думаю...');
  sendActivity({ icon: '🤔', label: 'Підключаюсь до моделі...', raw: settings.model || '' });
  if (validWorkDir) sendActivity({ icon: '📁', label: `Робоча папка: ${path.basename(validWorkDir)}`, raw: validWorkDir });

  const url = endpoint.endsWith('/chat/completions') ? endpoint : `${endpoint}/chat/completions`;
  const httpMessages = [];
  if (validWorkDir) httpMessages.push({ role: 'system', content: `Working directory: ${validWorkDir}. Use this folder as context for local project tasks.` });
  httpMessages.push(...history.slice(-10).map(m => ({ role: m.role, content: m.text })), { role: 'user', content: String(text || '') });
  const body = JSON.stringify({ model: settings.model, messages: httpMessages, stream: true });

  return await new Promise((resolve) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : require('http');
    const req = mod.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${settings.key || ''}` }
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
              if (!answerStarted) { answerStarted = true; sendActivity({ icon: '✍️', label: 'Генерую відповідь...', raw: '' }); sendStatus('✍️ Генерую відповідь...'); }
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
