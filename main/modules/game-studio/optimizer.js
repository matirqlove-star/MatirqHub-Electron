'use strict';
const os = require('os');
const { spawnSync } = require('child_process');

const PROFILES = {
  'Low-End PC': { ramGB: 4, vramGB: 1, textureMax: 1024, maxDrawCalls: 900, shadowMap: 1024, lodBias: 1 },
  'Mid-Range PC': { ramGB: 8, vramGB: 4, textureMax: 2048, maxDrawCalls: 1800, shadowMap: 2048 },
  'High-End PC': { ramGB: 16, vramGB: 8, textureMax: 4096, maxDrawCalls: 4000, shadowMap: 4096 },
  'Integrated Graphics': { ramGB: 8, vramGB: 0.5, textureMax: 1024, maxDrawCalls: 700, shadowMap: 512 },
  'Gaming Laptop': { ramGB: 16, vramGB: 4, textureMax: 2048, maxDrawCalls: 1600, shadowMap: 1024 },
  'Xbox One-class': { ramGB: 8, vramGB: 1, textureMax: 2048, maxDrawCalls: 1500, shadowMap: 1024 },
  'Android Low-End': { ramGB: 2, vramGB: 0.5, textureMax: 512, maxDrawCalls: 300, shadowMap: 512 },
  'Android Mid-Range': { ramGB: 4, vramGB: 1, textureMax: 1024, maxDrawCalls: 600, shadowMap: 1024 },
  'Android High-End': { ramGB: 8, vramGB: 4, textureMax: 2048, maxDrawCalls: 1200, shadowMap: 2048 }
};
const keys = Object.keys(PROFILES);

function hardware(screenInfo = null) {
  const cpu = os.cpus()[0]?.model || 'невідомо';
  let gpu = 'недоступно', vram = 'недоступно', storage = 'недоступно';
  if (process.platform === 'win32') {
    try {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name"], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      if (r.status === 0 && r.stdout?.trim()) gpu = r.stdout.trim();
    } catch {}
    try {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_DiskDrive | Where-Object {$_.MediaType -like '*SSD*'} | Select-Object -First 1 -ExpandProperty Model"], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      if (r.status === 0 && r.stdout?.trim()) storage = r.stdout.trim();
      else storage = 'не вдалося визначити тип';
    } catch {}
  }
  const ramGB = Math.round(os.totalmem() / 1073741824 * 10) / 10;
  return {
    cpu, cores: os.cpus().length, ramGB, gpu, vram, storage,
    resolution: screenInfo?.resolution || 'недоступно',
    platform: process.platform, arch: process.arch,
    note: 'VRAM і GPU визначаються через системні API, якщо вони доступні. Відсутні значення не вигадуються.'
  };
}

function suggestProfile(hw) {
  const ram = hw.ramGB || 0;
  if (/android/i.test(String(hw.platform || ''))) return ram < 4 ? 'Android Low-End' : ram < 8 ? 'Android Mid-Range' : 'Android High-End';
  if (ram <= 4) return 'Low-End PC';
  if (ram <= 8) return 'Mid-Range PC';
  if (ram <= 16) return 'Gaming Laptop';
  return 'High-End PC';
}

function analyze(scan, profileName, hw = null) {
  if (!scan?.ok) return { ok: false, error: 'Спочатку проскануйте проєкт' };
  const profile = PROFILES[profileName] || PROFILES['Mid-Range PC'];
  const findings = [];
  const add = (category, severity, title, detail, action, gain) => findings.push({ category, severity, title, detail, action, gain: gain || 'потрібна перевірка' });
  const mb = (b) => Math.round(b / 1048576 * 10) / 10;

  if (scan.engine.engine === 'Unknown / custom') add('CPU', 'info', 'Движок не визначено', 'Автоматичні оптимізації не застосовуються без ідентифікації движка.', 'Вкажіть движок вручну або додайте analyzer.', '—');

  const waste = (scan.duplicates || []).reduce((a, d) => a + (d.wasted || 0), 0);
  if (scan.duplicates?.length) add('Storage', 'high', 'Дублікати ассетів', `Знайдено ${scan.duplicates.length} груп, потенційно ${mb(waste)} МБ надлишку.`, 'Після підтвердження — консолідувати посилання або видалити копії.', `${mb(waste)} МБ`);
  const unusedBytes = (scan.unused || []).reduce((a, f) => a + f.size, 0);
  if (scan.unused?.length) add('Storage', 'medium', 'Можливо невикористані ресурси', `${scan.unused.length} файлів (~${mb(unusedBytes)} МБ) не знайдено в текстових посиланнях.`, 'Перевірити вручну перед видаленням; автоматичне видалення вимкнено.', `до ${mb(unusedBytes)} МБ`);
  const bigTextures = scan.bigTextures || [];
  if (bigTextures.length) add('GPU', 'high', 'Текстури перевищують ліміт профілю', `Наприклад ${bigTextures.slice(0, 3).map(t => `${t.rel} ${t.w}×${t.h}`).join(', ')}. Ліміт профілю: ${profile.textureMax}px.`, 'Зменшити/стиснути текстури або увімкнути mipmaps/streaming.', 'VRAM');
  if (scan.categoryBytes?.texture > 200 * 1048576) add('Storage', 'medium', 'Великий обсяг текстур', `${mb(scan.categoryBytes.texture)} МБ текстур.`, 'Розглянути BC/ASTC/ETC стиснення для цільової платформи.', 'VRAM + розмір');
  if (scan.categoryBytes?.audio > 80 * 1048576) add('RAM', 'low', 'Великі audio-ассети', `${mb(scan.categoryBytes.audio)} МБ аудіо.`, 'Компресія OGG/ADPCM, стрімінг замість повного завантаження.', 'RAM');
  if (scan.heavyScripts?.length) add('CPU', 'medium', 'Важкі скрипти', `${scan.heavyScripts.length} файлів із >600 рядків або >25 циклів.`, 'Профілювати гарячі шляхи, винести важкі обчислення, кешувати результати.', 'CPU frame time');
  if (scan.scriptTotals?.todos > 20) add('CPU', 'info', 'Багато незавершених позначень', `TODO/FIXME: ${scan.scriptTotals.todos}.`, 'Перевірити, чи не приховані вони в гарячих шляхах.', '—');
  if (scan.deps?.some(d => d.count > 80)) add('RAM', 'medium', 'Надлишок залежностей', 'Понад 80 залежностей в одному з менеджерів пакетів.', 'Видалити невикористані залежності, перевірити tree-shaking.', 'RAM + старт');
  const shaderCount = scan.counts?.shader || 0;
  if (shaderCount) add('GPU', 'info', `Знайдено ${shaderCount} шейдерів`, 'Аналіз вартості шейдерів потребує підтримки движка.', 'Перевірити MATERIAL/LOD/shader variant count у движку.', 'GPU');
  add('Rendering', 'info', 'Occlusion / Frustum / LOD', 'Автоматична оцінка ефективності залежить від движка й сцени.', 'Увімкнути culling/LOD через налаштування движка після профілювання.', 'GPU');

  const byCategory = findings.reduce((a, f) => { a[f.category] = (a[f.category] || 0) + 1; return a; }, {});
  return {
    ok: true, profile: profileName, profileSpec: profile, hardware: hw,
    engine: scan.engine.engine, findings, byCategory,
    note: 'Оцінки впливу якісні. Чисельні FPS/VRAM не вигадуються — див. Benchmark.'
  };
}

function parseBenchmark(output) {
  const text = String(output || '');
  const metrics = { avgFps: null, low1Fps: null, frameTimeMs: null, cpuPct: null, gpuPct: null, ramMB: null, vramMB: null };
  const pick = (re) => { const m = text.match(re); return m ? Number(m[1]) : null; };
  metrics.avgFps = pick(/(?:avg|average)\s*fps\s*[:\=]\s*([\d.]+)/i);
  metrics.low1Fps = pick(/1\s*%\s*low\s*[:\=]\s*([\d.]+)/i);
  metrics.frameTimeMs = pick(/frame\s*time\s*[:\=]\s*([\d.]+)/i);
  metrics.cpuPct = pick(/cpu\s*(?:usage|load)\s*[:\=]\s*([\d.]+)/i);
  metrics.gpuPct = pick(/gpu\s*(?:usage|load)\s*[:\=]\s*([\d.]+)/i);
  metrics.ramMB = pick(/ram\s*[:\=]\s*([\d.]+)/i);
  metrics.vramMB = pick(/vram\s*[:\=]\s*([\d.]+)/i);
  return { metrics, available: Object.values(metrics).some(v => v != null), rawTail: text.slice(-3000) };
}

module.exports = { PROFILES, profileKeys: keys, hardware, suggestProfile, analyze, parseBenchmark };
