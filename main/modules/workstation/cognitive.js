'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const U = require('../utils');
const { byId: roleById } = require('../agents/roles');
const Porting = require('../game-studio/porting');

function createCognitive({ storeDir, settings, getLogs, runtime, emit }) {
  const perfFile = path.join(storeDir, 'performance.json');
  const tmRoot = path.join(storeDir, 'time-machine');
  fs.mkdirSync(tmRoot, { recursive: true });

  /* ---------------- Performance Intelligence */
  function perfRecords() { try { const a = JSON.parse(fs.readFileSync(perfFile, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
  function projectSize(root) {
    let bytes = 0, files = 0;
    const walk = (d, depth = 0) => {
      if (depth > 8) return;
      let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (e.isDirectory()) { if (!/node_modules|\.git|dist|build/i.test(e.name)) walk(path.join(d, e.name), depth + 1); }
        else if (e.isFile()) { try { bytes += fs.statSync(path.join(d, e.name)).size; files++; } catch {} }
      }
    };
    walk(root); return { bytes, files };
  }
  function recordPerf({ label, metrics, root, buildFile, errors }) {
    const rec = { t: U.now(), label: String(label || 'measurement').slice(0, 80), metrics: metrics || {}, project: root ? projectSize(root) : null, buildSize: buildFile && fs.existsSync(buildFile) ? fs.statSync(buildFile).size : null, errors: Number(errors || 0) };
    const all = perfRecords(); all.push(rec);
    fs.writeFileSync(perfFile, JSON.stringify(all.slice(-120), null, 2), 'utf8');
    return { ok: true, record: rec };
  }
  function perfReport() {
    const all = perfRecords();
    const before = [...all].reverse().find(r => /before|до/i.test(r.label));
    const after = [...all].reverse().find(r => /after|після/i.test(r.label));
    const keys = ['avgFps', 'low1Fps', 'frameTimeMs', 'cpuPct', 'gpuPct', 'ramMB', 'vramMB'];
    const rows = keys.map(k => ({ metric: k, before: before?.metrics?.[k] ?? null, after: after?.metrics?.[k] ?? null }));
    return {
      ok: true, before, after, rows, records: all.slice(-20),
      projectSize: { before: before?.project?.bytes ?? null, after: after?.project?.bytes ?? null },
      buildSize: { before: before?.buildSize ?? null, after: after?.buildSize ?? null },
      errors: { before: before?.errors ?? null, after: after?.errors ?? null },
      note: 'Порожні значення означають відсутність реальних вимірювань — вони не вигадуються.'
    };
  }

  /* ---------------- Time Machine */
  function checkpoint(root, label = 'manual', files = null) {
    root = path.resolve(String(root || ''));
    if (!root || !fs.existsSync(root)) return { ok: false, error: 'Папку проєкту не знайдено' };
    const id = U.uid('cp');
    const dir = path.join(tmRoot, id); const fileDir = path.join(dir, 'files');
    fs.mkdirSync(fileDir, { recursive: true });
    const list = (files && files.length ? files : (function () {
      const out = [];
      const walk = (d, depth = 0) => {
        if (depth > 8 || out.length > 800) return;
        let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of es) {
          if (e.isDirectory()) { if (!/node_modules|\.git|dist|build/i.test(e.name)) walk(path.join(d, e.name), depth + 1); }
          else if (e.isFile() && out.length < 800) { try { if (fs.statSync(path.join(d, e.name)).size < 8 * 1024 * 1024) out.push(path.relative(root, path.join(d, e.name)).replace(/\\/g, '/')); } catch {} }
        }
      };
      walk(root); return out;
    })()).slice(0, 800);
    const saved = [];
    for (const rel of list) {
      const src = path.join(root, rel);
      if (!U.isInside(root, src)) continue;
      try {
        const st = fs.statSync(src);
        const dst = path.join(fileDir, rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        saved.push({ rel, size: st.size, mtime: st.mtimeMs, sha: U.sha256(fs.readFileSync(src).subarray(0, 1024 * 64)) });
      } catch {}
    }
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id, at: U.now(), label, root, files: saved }, null, 2), 'utf8');
    return { ok: true, id, at: U.now(), files: saved.length };
  }
  function timeList() {
    const out = [];
    for (const id of fs.readdirSync(tmRoot)) {
      const m = path.join(tmRoot, id, 'meta.json');
      if (fs.existsSync(m)) { try { const j = JSON.parse(fs.readFileSync(m, 'utf8')); out.push({ id: j.id, at: j.at, label: j.label, root: j.root, files: j.files.length }); } catch {} }
    }
    return out.sort((a, b) => String(b.at).localeCompare(a.at));
  }
  function timeCompare(a, b) {
    const read = (id) => { try { return JSON.parse(fs.readFileSync(path.join(tmRoot, id, 'meta.json'), 'utf8')); } catch { return null; } };
    const A = read(a), B = read(b); if (!A || !B) return { ok: false, error: 'Точку не знайдено' };
    const ma = new Map(A.files.map(f => [f.rel, f.sha])), mb = new Map(B.files.map(f => [f.rel, f.sha]));
    const added = [...mb.keys()].filter(k => !ma.has(k)), removed = [...ma.keys()].filter(k => !mb.has(k));
    const changed = [...ma.keys()].filter(k => mb.has(k) && ma.get(k) !== mb.get(k));
    return { ok: true, added, removed, changed, counts: { added: added.length, removed: removed.length, changed: changed.length } };
  }
  function restore(id, selection = [], approved = false) {
    if (!approved) return { ok: false, error: 'Потрібен явний дозвіл користувача на відновлення' };
    const metaPath = path.join(tmRoot, id, 'meta.json');
    if (!fs.existsSync(metaPath)) return { ok: false, error: 'Точку не знайдено' };
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const root = path.resolve(meta.root); if (!fs.existsSync(root)) return { ok: false, error: 'Папку проєкту не знайдено' };
    const wanted = new Set(selection.length ? selection : meta.files.map(f => f.rel));
    let n = 0;
    for (const f of meta.files) {
      if (!wanted.has(f.rel)) continue;
      const src = path.join(tmRoot, id, 'files', f.rel), dst = path.join(root, f.rel);
      if (!U.isInside(root, dst)) continue;
      try { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); n++; } catch {}
    }
    return { ok: true, restored: n, id };
  }

  /* ---------------- Smart Model Router */
  const COST = [/free/i, /hy4/i];
  const FAST = [/flash|fast|mini|haiku|turbo/i];
  const STRONG = [/opus|sonnet|r1|reason|pro|gpt-4/i];
  function availableModels() {
    const s = settings() || {};
    const out = new Set();
    if (s.opencodeModel) out.add(s.opencodeModel);
    if (s.model) out.add(s.model);
    try {
      const j = JSON.parse(fs.readFileSync(path.join(storeDir, '..', 'opencode-models.json'), 'utf8'));
      (Array.isArray(j) ? j : []).forEach(m => { const id = typeof m === 'string' ? m : m.id || m.name; if (id) out.add(id); });
    } catch {}
    return [...out];
  }
  function modelPlan({ task = '', role = 'architect', steps = 1, attachments = 0, auto = null }) {
    const s = settings() || {};
    const autoMode = auto === null ? s.autoModel !== false : !!auto;
    const preferred = s.preferredModel || '';
    const avail = availableModels();
    const text = String(task);
    const complexity = Math.min(5, 1 + Math.floor(text.length / 400) + steps + (attachments ? 1 : 0) + (/ архітектур|security|review|реверс|port/i.test(text) ? 1 : 0));
    const rolePref = s[roleById()[role]?.modelKey || ''] || '';
    if (!autoMode) {
      const chosen = preferred || rolePref || s.opencodeModel || avail[0] || '';
      return { auto: false, model: chosen, reason: 'вручну обрана модель користувачем', complexity };
    }
    const buckets = STRONG.concat(FAST).concat(COST);
    const pick = (pred) => avail.find(m => pred.some(r => r.test(m)));
    let chosen = complexity >= 4 ? (rolePref || pick(STRONG) || pick(FAST)) : complexity <= 2 ? (pick(FAST) || pick(COST)) : (rolePref || pick(STRONG) || pick(FAST));
    chosen = chosen || preferred || s.opencodeModel || avail[0] || '';
    const privacy = attachments > 0 && /openrouter|http|api/i.test(String(s.provider || '')) && !s.allowExternalPrivate;
    if (privacy) return { auto: true, model: '', blocked: true, reason: 'Приватні файли не надсилаються зовнішньому провайдеру без дозволу (увімкніть allowExternalPrivate)', complexity };
    return { auto: true, model: chosen, reason: `Складність ${complexity}/5, роль ${role}, доступних моделей ${avail.length}`, complexity, fallback: s.opencodeModel || avail[0] || '' };
  }

  /* ---------------- QA System */
  function runCommandSafe(cmd, args, cwd, timeoutMs = 120000) {
    return new Promise(resolve => {
      let out = '', done = false; let child;
      // On Windows, npm/npx/python are usually .cmd shims not resolvable by spawn() directly.
      const useShell = process.platform === 'win32' && !/\.(exe|bat|cmd)$/i.test(cmd);
      try {
        child = useShell
          ? spawn('cmd', ['/c', cmd, ...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
          : spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      }
      catch (e) { return resolve({ attempted: false, ok: false, error: e.message }); }
      const t = setTimeout(() => { try { child.kill(); } catch {} finish({ attempted: true, ok: false, error: 'timeout' }); }, timeoutMs);
      const finish = v => { if (done) return; done = true; clearTimeout(t); resolve(v); };
      child.stdout.on('data', d => out += d.toString()); child.stderr.on('data', d => out += d.toString());
      child.on('error', e => finish({ attempted: false, ok: false, error: e.message }));
      child.on('close', code => finish({ attempted: true, ok: code === 0, output: U.stripAnsi(out).slice(-4000) }));
    });
  }
  async function qa({ root, scan, types = [] }) {
    root = path.resolve(String(root || settings()?.workDir || ''));
    const checks = [];
    const want = (t) => !types.length || types.includes(t);
    if (want('unit')) {
      const opts = [['npm', ['test']], ['npm', ['run', 'test']], ['cargo', ['test']], ['python', ['-m', 'pytest']], ['pytest', []], ['go', ['test', './...']]];
      for (const [cmd, args] of opts) {
        const r = await runCommandSafe(cmd, args, root);
        if (r.attempted) { checks.push({ type: 'unit', ok: r.ok, severity: r.ok ? 'info' : 'high', detail: `${cmd} ${args.join(' ')}`, output: r.output || r.error }); break; }
      }
      if (!checks.some(c => c.type === 'unit')) checks.push({ type: 'unit', ok: null, severity: 'info', detail: 'Доступних unit-інструментів не знайдено' });
    }
    if (want('build')) {
      const has = (f) => fs.existsSync(path.join(root, f));
      let cmd = null;
      if (has('gradlew.bat')) cmd = ['gradlew.bat', ['assembleDebug', '--no-daemon']];
      else if (has('package.json')) cmd = ['npm', ['run', 'build']];
      else if (has('Cargo.toml')) cmd = ['cargo', ['build']];
      else if (has('CMakeLists.txt')) cmd = ['cmake', ['--build', '.']];
      if (cmd) { const r = await runCommandSafe(cmd[0], cmd[1], root, 300000); checks.push({ type: 'build', ok: r.ok, severity: r.ok ? 'info' : 'high', detail: cmd.join(' '), output: r.output || r.error }); }
      else checks.push({ type: 'build', ok: null, severity: 'info', detail: 'Систему збірки не визначено' });
    }
    if (want('compatibility') && scan?.ok) {
      const r = Porting.analyzePort(scan, 'Windows', 'Android');
      checks.push({ type: 'compatibility', ok: r.ok && r.readiness >= 60, severity: r.readiness >= 60 ? 'info' : 'medium', detail: `Готовність ${r.readiness}%: ${(r.unsupported || []).join('; ') || 'без зауважень'}` });
    }
    if (want('crash')) {
      const logs = (await getLogs()).logs || [];
      const bad = logs.filter(l => l.level === 'error' || /error|fail|crash/i.test(l.msg)).slice(-20);
      checks.push({ type: 'crash', ok: bad.length === 0, severity: bad.length ? 'high' : 'info', detail: bad.length ? `${bad.length} помилок у логах` : 'Критичних помилок у логах немає', output: bad.map(l => l.msg).join('\n') });
    }
    if (want('performance')) {
      const r = perfReport(); checks.push({ type: 'performance', ok: true, severity: 'info', detail: `Вимірювань: ${(perfRecords().length)}`, output: JSON.stringify(r.rows) });
    }
    const issues = checks.filter(c => c.ok === false).map(c => ({ type: c.type, severity: c.severity, detail: c.detail }));
    return { ok: true, checks, issues, verdict: issues.some(i => i.severity === 'high') ? 'FAIL' : issues.length ? 'WARN' : 'PASS' };
  }

  /* ---------------- One-click build */
  async function buildProject({ root, mode = 'Debug' }) {
    root = path.resolve(String(root || settings()?.workDir || ''));
    const detected = [];
    if (fs.existsSync(path.join(root, 'gradlew.bat'))) detected.push(['gradlew.bat', ['assembleDebug', '--no-daemon']]);
    else if (fs.existsSync(path.join(root, 'package.json'))) detected.push(['npm', ['run', 'build']]);
    else if (fs.existsSync(path.join(root, 'Cargo.toml'))) detected.push(['cargo', ['build']]);
    else if (fs.existsSync(path.join(root, 'CMakeLists.txt'))) detected.push(['cmake', ['--build', '.']]);
    if (!detected.length) return { ok: false, error: 'Систему збірки не знайдено' };
    let last = null;
    for (const [cmd, args] of detected) {
      const r = await runCommandSafe(cmd, args, root, 300000);
      last = r;
      if (!r.attempted) continue;
      if (r.ok) {
        const artifacts = [];
        const walk = (d, depth = 0) => {
          if (depth > 7 || artifacts.length > 30) return;
          let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
          for (const e of es) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p, depth + 1);
            else if (e.isFile() && /\.(exe|apk|zip|msi|AppImage|deb)$/i.test(e.name)) artifacts.push({ path: p, size: fs.statSync(p).size });
          }
        };
        walk(root);
        return { ok: artifacts.length > 0, cmd: `${cmd} ${args.join(' ')}`, artifacts, log: String(r.output || '').slice(-3000), note: artifacts.length ? '' : 'Команда завершилась, але артефакт не знайдено — успіх не заявляється' };
      }
    }
    return { ok: false, error: 'Збірка не вдалася', log: String(last?.output || last?.error || '').slice(-3000) };
  }

  /* ---------------- Asset Intelligence */
  function assetIntelligence(scan) {
    if (!scan?.ok) return { ok: false, error: 'Спочатку скануйте проєкт' };
    const groups = ['texture', 'model', 'audio', 'video', 'shader', 'scene'];
    const byGroup = {};
    for (const g of groups) byGroup[g] = (scan.files || []).filter(f => f.group === g).slice(0, 60).map(f => ({ rel: f.rel, size: f.size, ext: f.ext, image: f.image || null }));
    const fonts = (scan.files || []).filter(f => /ttf|otf|woff2?/i.test(f.ext)).slice(0, 40).map(f => f.rel);
    const animations = (scan.files || []).filter(f => /anim|animation|\.fbx$/i.test(f.rel)).slice(0, 40).map(f => f.rel);
    const compatibility = [];
    if ((scan.counts?.texture || 0) > 0) compatibility.push('Текстури: перевірте BC/ASTC/ETC для цільового GPU');
    if ((scan.counts?.model || 0) > 0) compatibility.push('Моделі: FBX/GLB сумісні; перевірте scale/axis');
    if (fonts.length) compatibility.push('Шрифти: перевірте ліцензію та вбудовування');
    return { ok: true, groups, fonts, animations, duplicates: scan.duplicates?.slice(0, 20), unused: scan.unused?.slice(0, 20), compatibility, suggestions: (scan.bigTextures || []).slice(0, 10).map(t => `Стиснути ${t.rel} (${t.w}×${t.h})`) };
  }
  async function assetGenerate({ goal, workDir, isolatedCopy, model }) {
    if (!runtime?.isAvailable?.()) return { ok: false, error: 'OpenCode недоступний' };
    const role = roleById()['asset_creator'];
    const task = { id: U.uid('asset'), title: goal.slice(0, 160), description: goal, criteria: [] };
    const r = await runtime.run({ role, task, workDir: isolatedCopy || workDir || settings()?.workDir || '', context: '', timeoutMs: 180000, model: model || '' });
    return { ok: r.ok, output: String(r.output || r.error || '').slice(0, 6000) };
  }

  return { perfRecord: recordPerf, perfReport, perfRecords, checkpoint, timeList, timeCompare, restore, modelPlan, availableModels, qa, buildProject, assetIntelligence, assetGenerate };
}

module.exports = { createCognitive };
