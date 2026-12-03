'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const U = require('../utils');
const Bin = require('./binary');

const ENGINE_SUPPORT = {
  'Unity': { android: 'official', linux: 'official', windows: 'official', note: 'Використовуйте офіційний Android Build Support у Hub.' },
  'Unreal Engine': { android: 'official', linux: 'official', windows: 'official', note: 'Потрібні Android SDK/NDK і налаштування в Project Settings.' },
  'Godot': { android: 'official', linux: 'official', windows: 'official', note: 'Export templates для Android обов’язкові.' },
  'GameMaker': { android: 'partial', linux: 'partial', windows: 'official', note: 'Залежить від ліцензії та цільових модулів.' },
  'Source / Valve': { android: 'none', linux: 'official', windows: 'official', note: 'Прямого Android-порту немає — потрібна міграція.' },
  'Custom / C++': { android: 'manual', linux: 'manual', windows: 'official', note: 'Потрібна адаптація під NDK/OpenGL ES/Vulkan.' },
  'Unknown / custom': { android: 'unknown', linux: 'unknown', windows: 'unknown', note: 'Движок не визначено — автоматичні висновки не робляться.' }
};

function detectTools() {
  const check = (cmd) => {
    const r = process.platform === 'win32' ? spawnSync('where', [cmd], { encoding: 'utf8', timeout: 3000, windowsHide: true }) : spawnSync('which', [cmd], { encoding: 'utf8', timeout: 3000 });
    return (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0] || null;
  };
  return {
    java: check('java'), gradle: check('gradle'), adb: check('adb'), keytool: check('keytool'), sdkmanager: check('sdkmanager'),
    androidHome: process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || null,
    javaHome: process.env.JAVA_HOME || null
  };
}

function analyzePort(scan, sourcePlatform = 'Windows', targetPlatform = 'Android') {
  if (!scan?.ok) return { ok: false, error: 'Спочатку проскануйте проєкт' };
  const engine = scan.engine.engine;
  const support = ENGINE_SUPPORT[engine] || { android: 'unknown', linux: 'unknown', windows: 'unknown', note: 'Немає analyzer для цього движка.' };
  const key = String(targetPlatform).toLowerCase().includes('android') ? 'android' : String(targetPlatform).toLowerCase().includes('linux') ? 'linux' : 'windows';
  const hasSource = (scan.counts?.script || 0) > 0;
  const hasAssets = (scan.counts?.texture || 0) + (scan.counts?.model || 0) + (scan.counts?.audio || 0) > 0;
  const shaders = scan.counts?.shader || 0;
  const checks = [
    { name: 'Визначення движка', ok: engine !== 'Unknown / custom', detail: engine },
    { name: 'Наявність вихідного коду', ok: hasSource, detail: `${scan.counts?.script || 0} скриптових файлів` },
    { name: 'Наявність ресурсів', ok: hasAssets, detail: `${(scan.counts?.texture || 0) + (scan.counts?.model || 0) + (scan.counts?.audio || 0)} файлів` },
    { name: 'Офіційна підтримка цілі', ok: support[key] === 'official', detail: `${targetPlatform}: ${support[key]} — ${support.note}` },
    { name: 'Графічні шейдери', ok: shaders === 0 || support[key] === 'official', detail: `${shaders} шейдерів; потрібна перевірка GLSL/ES` },
    { name: 'Система управління', ok: hasSource, detail: 'Потрібна адаптація під touch/джойстик, автоматичне створення не гарантується' },
    { name: 'Платформені залежності', ok: (scan.deps || []).length === 0 || support[key] === 'official', detail: `${(scan.deps || []).length} груп залежностей` }
  ];
  const score = checks.filter(c => c.ok).length;
  const complexity = score >= 6 ? 2 : score >= 4 ? 3 : 4;
  const unsupported = [];
  if (support[key] === 'none' || support[key] === 'manual') unsupported.push('Прямий порт не підтримується — потрібна міграція на сумісний движок.');
  if (shaders > 0 && key === 'android') unsupported.push('Шейдери потребують ручної адаптації під OpenGL ES / Vulkan.');
  if (!hasSource) unsupported.push('Немає доступу до коду — можлива тільки перепаковка, що не є портом.');
  const plan = [
    { step: 1, title: 'Аналіз і підготовка', agent: 'Porting Architect' },
    { step: 2, title: 'Адаптація графіки та шейдерів', agent: 'Graphics Porting Agent' },
    { step: 3, title: 'Адаптація керування', agent: 'Controls Agent' },
    { step: 4, title: 'Платформені API та manifest', agent: 'Platform Agent' },
    { step: 5, title: 'Оптимізація під мобільні обмеження', agent: 'Performance Agent' },
    { step: 6, title: 'Збірка', agent: 'Build Agent' },
    { step: 7, title: 'Тестування сумісності', agent: 'Compatibility Tester' }
  ];
  return {
    ok: true, sourcePlatform, targetPlatform, engine, support: support[key], checks,
    complexity, readiness: Math.round(score / checks.length * 100), unsupported, plan,
    note: 'Оцінка базується на реальних файлах проєкту. Фактичний успіх збірки перевіряється тільки запуском реального build.'
  };
}

function androidProfile(scan) {
  const text = (scan.files || []).filter(f => ['shader', 'script', 'scene'].includes(f.group)).slice(0, 400).map(f => f.rel).join('\n').toLowerCase();
  return {
    vulkanMarkers: (text.match(/vulkan/g) || []).length,
    glesMarkers: (text.match(/opengl\s*es|gles|glsl/g) || []).length,
    textureFormats: ['ktx', 'astc', 'etc2', 'png', 'jpg'].filter(x => text.includes(x)),
    abiLibs: (scan.files || []).filter(f => f.rel.startsWith('lib/')).map(f => f.rel.split('/')[1]).filter(Boolean),
    manifest: (scan.files || []).some(f => /AndroidManifest\.xml$/i.test(f.rel)),
    gradle: (scan.files || []).some(f => /(^|\/)build\.gradle|gradlew($|\.)/i.test(f.rel))
  };
}

async function buildApk({ root, mode = 'Debug', timeoutMs = 300000 }) {
  root = path.resolve(String(root || ''));
  if (!fs.existsSync(root)) return { ok: false, error: 'Папку проєкту не знайдено' };
  const tools = detectTools();
  const gradlewWin = path.join(root, 'gradlew.bat'), gradlewNix = path.join(root, 'gradlew');
  const exe = fs.existsSync(gradlewWin) ? gradlewWin : fs.existsSync(gradlewNix) ? gradlewNix : tools.gradle;
  if (!exe) return { ok: false, error: 'Gradle не знайдено. Вкажіть Gradle або додайте gradlew у проєкт.', tools };
  const task = mode === 'Release' ? 'assembleRelease' : 'assembleDebug';
  return new Promise(resolve => {
    const c = spawn(exe, [task, '--no-daemon'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', done = false;
    const timer = setTimeout(() => { try { c.kill(); } catch {} finish({ ok: false, error: 'Build timeout', log: out.slice(-3000) }); }, timeoutMs);
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    c.stdout.on('data', d => out += d.toString());
    c.stderr.on('data', d => out += d.toString());
    c.on('error', e => finish({ ok: false, error: e.message, tools }));
    c.on('close', code => {
      const apks = [];
      const walk = (d, depth = 0) => {
        if (depth > 8 || apks.length > 20) return;
        let entries = []; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p, depth + 1);
          else if (e.isFile() && /\.apk$/i.test(e.name)) apks.push(p);
        }
      };
      walk(path.join(root, 'build'));
      const apk = apks.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
      finish({ ok: code === 0 && !!apk, code, apk, log: out.slice(-4000), tools, info: apk ? apkInfo(apk) : null });
    });
  });
}
function apkInfo(file) {
  try {
    const b = fs.readFileSync(file);
    const z = Bin.parseZip(b);
    if (!z) return { ok: false, error: 'Не є APK/ZIP' };
    return { ok: true, file, size: fs.statSync(file).size, abis: z.abis, hasManifest: z.hasManifest, entries: z.count, totalUncompressed: z.totalUncompressed, note: 'Сертифікат/підпис перевіряється зовнішніми інструментами (apksigner/keytool).' };
  } catch (e) { return { ok: false, error: e.message }; }
}
function installApk({ apk, tools, approved }) {
  if (!approved) return { ok: false, error: 'Потрібен явний дозвіл користувача на встановлення.' };
  const adb = tools?.adb || detectTools().adb;
  if (!adb) return { ok: false, error: 'ADB не знайдено.' };
  try {
    const r = spawnSync(adb, ['install', '-r', apk], { encoding: 'utf8', timeout: 120000, windowsHide: true });
    return { ok: r.status === 0, output: (r.stdout + r.stderr).slice(-2000) };
  } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { ENGINE_SUPPORT, detectTools, analyzePort, androidProfile, buildApk, apkInfo, installApk };
