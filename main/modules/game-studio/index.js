'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ipcMain } = require('electron');
const U = require('../utils');
const Scanner = require('./scanner');
const Optimizer = require('./optimizer');
const { ModdingStudio } = require('./modding');
const Binary = require('./binary');
const Porting = require('./porting');
const Migration = require('./migration');
const { ROLES } = require('../agents/roles');

function createGameStudio({ userDir, getSettings, getWindow, logger, runtime, emit }) {
  const storeDir = path.join(userDir(), 'game-studio');
  fs.mkdirSync(storeDir, { recursive: true });
  const cache = new Map();
  const mods = new ModdingStudio(storeDir);
  const H = (ch, fn) => ipcMain.handle(ch, async (_e, p) => {
    try { return await fn(p || {}); } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });
  const rootOf = (p) => String(p.root || getSettings()?.workDir || '');

  H('studio:scan', async (p) => {
    const root = rootOf(p);
    const r = await Scanner.deepScan(root, { onProgress: x => emit?.({ type: 'studio', level: 'info', msg: `Сканування ${x.scanned}/${x.total}` }) });
    if (r.ok) cache.set(U.sha256(root), r);
    return r;
  });
  H('studio:last-scan', (p) => cache.get(U.sha256(rootOf(p))) || null);
  H('studio:profiles', () => ({ ok: true, profiles: Optimizer.profileKeys, spec: Optimizer.PROFILES }));
  H('studio:hardware', async (p) => ({ ok: true, hardware: Optimizer.hardware(p.screenInfo || null), suggested: Optimizer.suggestProfile(Optimizer.hardware(p.screenInfo || null)) }));
  H('studio:optimize', (p) => {
    const root = rootOf(p);
    const scan = cache.get(U.sha256(root)) || null;
    return Optimizer.analyze(scan || null, p.profile, p.hardware || Optimizer.hardware());
  });
  H('studio:benchmark', (p) => new Promise(resolve => {
    if (!p.approved) return resolve({ ok: false, error: 'Потрібен явний дозвіл на запуск бенчмарку' });
    const cmd = String(p.cmd || '').trim(); const args = Array.isArray(p.args) ? p.args.map(String) : [];
    if (!cmd) return resolve({ ok: false, error: 'Не вказано команду' });
    const c = spawn(cmd, args, { cwd: p.cwd || rootOf(p), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', done = false;
    const timer = setTimeout(() => { try { c.kill(); } catch {} finish({ ok: false, error: 'Timeout', parsed: Optimizer.parseBenchmark(out) }); }, Math.min(Number(p.timeoutMs) || 120000, 600000));
    const finish = v => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    c.stdout.on('data', d => out += d.toString()); c.stderr.on('data', d => out += d.toString());
    c.on('error', e => finish({ ok: false, error: e.message }));
    c.on('close', code => finish({ ok: code === 0, parsed: Optimizer.parseBenchmark(out) }));
  }));

  H('mod:list', () => ({ ok: true, mods: mods.list() }));
  H('mod:get', p => ({ ok: !!mods.get(p.id), mod: mods.get(p.id) }));
  H('mod:create', p => mods.create(p));
  H('mod:update', p => mods.update(p.id, p.patch || {}));
  H('mod:add-files', p => mods.addFiles(p.id, String(p.source || '')));
  H('mod:import', p => mods.importMod(String(p.source || '')));
  H('mod:export', p => mods.exportMod(p.id, String(p.dest || '')));
  H('mod:backup', p => mods.backup(p.id));
  H('mod:compare', p => mods.compare(p.a, p.b));
  H('mod:delete', p => mods.delete(p.id));
  H('mod:toggle', p => mods.toggle(p.id, p.enabled));
  H('mod:compat', p => mods.compatibility(p.ids || null));
  H('mod:order', p => mods.loadOrder(p.ids || null));
  H('mod:ai', async (p) => {
    if (!runtime?.isAvailable?.()) return { ok: false, error: 'OpenCode недоступний' };
    const mod = mods.get(p.id); if (!mod) return { ok: false, error: 'Мод не знайдено' };
    const role = ROLES.find(r => r.id === (p.role || 'mod_developer')) || ROLES[0];
    const task = { id: p.id, title: String(p.goal || '').slice(0, 200), description: p.goal, criteria: [] };
    const workDir = p.workDir || getSettings()?.workDir || '';
    const context = `Мод: ${mod.manifest.name} v${mod.manifest.version}\nЦільова гра: ${mod.manifest.targetGame}\nВерсія гри: ${mod.manifest.gameVersion}\nФайли моду: ${Object.keys(mod.files || {}).join(', ')}\nПроєкт: ${workDir}`;
    const res = await runtime.run({ role, task, workDir, context, timeoutMs: Math.min(Number(p.timeoutMs) || 180000, 600000) });
    return { ok: res.ok, output: res.output, error: res.error };
  });

  H('bin:analyze', p => Binary.analyzeBinary(String(p.file || '')));
  H('bin:ghidra-status', () => ({ ok: true, ...Binary.ghidraPaths() }));
  H('bin:ghidra-run', p => Binary.ghidraAnalyze({ file: String(p.file || ''), outputDir: path.join(storeDir, 'ghidra', U.uid('an')), timeoutMs: Number(p.timeoutMs) || 240000 }));
  H('bin:diff', p => Binary.diffAnalyses(p.a, p.b));

  H('port:analyze', p => {
    const scan = cache.get(U.sha256(rootOf(p))) || null;
    return Porting.analyzePort(scan, p.sourcePlatform || 'Windows', p.targetPlatform || 'Android');
  });
  H('port:tools', () => ({ ok: true, tools: Porting.detectTools() }));
  H('port:android-profile', p => ({ ok: true, profile: Porting.androidProfile(cache.get(U.sha256(rootOf(p))) || { files: [] }) }));
  H('port:build', p => Porting.buildApk({ root: rootOf(p), mode: p.mode || 'Debug', timeoutMs: Number(p.timeoutMs) || 300000 }));
  H('port:apk-info', p => Porting.apkInfo(String(p.file || '')));
  H('port:install', p => Porting.installApk({ apk: String(p.apk || ''), tools: p.tools || Porting.detectTools(), approved: !!p.approved }));

  H('migrate:analyze', p => {
    const scan = cache.get(U.sha256(rootOf(p))) || null;
    return Migration.analyzeMigration(scan, p.from || 'Unity', p.to || 'Godot');
  });
  H('migrate:plan', p => Migration.migrationPlan(p.analysis));
  H('migrate:assets', p => Migration.copyCompatibleAssets(rootOf(p), String(p.dest || path.join(storeDir, 'migration', U.uid('mig')))));

  return { mods, cache, storeDir };
}

module.exports = { createGameStudio };
