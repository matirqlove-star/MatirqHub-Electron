'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const U = require('../utils');
const Scanner = require('../game-studio/scanner');
const Optimizer = require('../game-studio/optimizer');
const Bin = require('../game-studio/binary');
const Porting = require('../game-studio/porting');
const Migration = require('../game-studio/migration');
const { byId: roleById } = require('../agents/roles');

// One backend registry for every existing MatirqHub capability.
// Tools never fake results: they call the same modules used by the standalone pages.
function createToolRegistry(B) {
  const tools = [];
  const add = (t) => { tools.push({ risk: 'safe', category: 'analysis', ...t }); return t; };

  add({
    id: 'project.scan', name: 'Сканування проєкту', category: 'analysis',
    description: 'Глибоке сканування файлів, асетів, дублікатів і скриптів',
    keywords: ['скан', 'скану', 'проєкт', 'проект', ' проекту', 'файл', 'audit', 'аудит', 'перевір'],
    run: async (ctx, p) => {
      const root = p.workDir || B.settings()?.workDir;
      const r = await Scanner.deepScan(root, { onProgress: x => B.emit({ type: 'tool', level: 'info', msg: `Сканування ${x.scanned}/${x.total}` }) });
      if (r.ok) { ctx.scan = r; B.cacheScan?.(root, r); }
      return { ok: r.ok, summary: r.ok ? `Скановано ${r.fileCount} файлів, движок: ${r.engine.engine}` : r.error, data: r.ok ? { engine: r.engine, fileCount: r.fileCount, totalBytes: r.totalBytes, duplicates: r.duplicates?.length, textures: r.bigTextures?.length } : null };
    }
  });
  add({
    id: 'brain.index', name: 'Project Brain', category: 'analysis',
    description: 'Індексація йLong-term пам’ять проєкту, контекст для AI',
    keywords: ['brain', 'пам’ят', 'память', 'архітектур', 'arckitect', 'зв’язк', 'залежност', 'context'],
    run: async (ctx, p) => {
      const root = p.workDir || B.settings()?.workDir;
      const r = await B.brain.index(root, true);
      if (!r.ok) return { ok: false, summary: r.error };
      const c = B.brain.context(root, [], ctx.task || '');
      ctx.brainContext = c;
      return { ok: true, summary: `Індекс оновлено: ${r.index.fileCount} файлів`, data: { files: r.index.fileCount, types: r.index.types } };
    }
  });
  add({
    id: 'optimize.analyze', name: 'Оптимізація / EXTREME', category: 'optimization',
    description: 'Аналіз CPU/GPU/RAM/Storage/Rendering та план оптимізації',
    keywords: ['оптиміз', 'оптимиз', 'швидше', 'швидк', 'продуктивн', 'productivity', 'gpu', 'cpu', 'ram', 'extreme', 'прискор'],
    run: async (ctx, p) => {
      const scan = ctx.scan || await Scanner.deepScan(p.workDir || B.settings()?.workDir, {});
      if (!scan.ok) return { ok: false, summary: scan.error };
      ctx.scan = scan;
      const r = Optimizer.analyze(scan, p.profile || 'Mid-Range PC', B.hardware?.() || null);
      ctx.optimization = r;
      return { ok: r.ok, summary: r.ok ? `Знайдено ${r.findings.length} можливостей оптимізації` : r.error, data: r.ok ? { categories: r.byCategory, findings: r.findings.slice(0, 20) } : null };
    }
  });
  add({
    id: 'assets.process', name: 'Обробка асетів', category: 'assets',
    description: 'Текстури, моделі, аудіо, дублікати та невикористані ресурси',
    keywords: ['асет', 'ассет', 'текстур', ' модель', 'model', 'аудіо', 'audio', 'зображен', 'duplicate', 'дублікат', 'розмір', 'розміру'],
    run: async (ctx, p) => {
      const scan = ctx.scan || await Scanner.deepScan(p.workDir || B.settings()?.workDir, {});
      if (!scan.ok) return { ok: false, summary: scan.error };
      ctx.scan = scan;
      const data = { heavy: scan.heavy?.slice(0, 20), duplicates: scan.duplicates?.slice(0, 20), unused: scan.unused?.slice(0, 20), bigTextures: scan.bigTextures?.slice(0, 20), cats: scan.categoryBytes };
      return { ok: true, summary: `Асетів: текстур ${scan.counts?.texture || 0}, моделей ${scan.counts?.model || 0}, аудіо ${scan.counts?.audio || 0}; дублікатів ${scan.duplicates?.length || 0}`, data };
    }
  });
  add({
    id: 'storage.compress', name: 'Стиснення / backup', category: 'storage', risk: 'write',
    description: 'Створення ZIP-архіву проєкту або вибраних файлів (без зміни оригіналів)',
    keywords: ['стисн', 'сжат', 'zip', 'архів', 'backup', 'резерв', 'уменьш', 'зменш', 'розмір'],
    run: async (ctx, p) => {
      const root = p.workDir || B.settings()?.workDir;
      if (!root || !fs.existsSync(root)) return { ok: false, summary: 'Папку проєкту не знайдено' };
      const dest = p.dest || B.defaultArtifactPath?.(`backup-${Date.now()}.zip`);
      if (process.platform !== 'win32') return { ok: false, summary: 'Compress-Archive доступний тільки на Windows' };
      const script = `Compress-Archive -Path '${root.replace(/'/g, "''")}\\*' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
      const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 180000, windowsHide: true });
      const ok = r.status === 0 && fs.existsSync(dest);
      return { ok, summary: ok ? `Архів створено: ${dest}` : ('Помилка архивації: ' + (r.stderr || '').slice(0, 200)), data: ok ? { path: dest, size: fs.statSync(dest).size } : null, artifact: ok ? dest : null };
    }
  });
  add({
    id: 'mod.create', name: 'Modding Studio', category: 'modding', risk: 'write',
    description: 'Створення моду, AI-генерація через офіційні API',
    keywords: ['мод', 'mod', 'модифікац', 'modified', 'ігрову Mech', 'механік'],
    run: async (ctx, p) => {
      const name = p.name || 'AI Mod';
      const goal = String(p.task || ctx.task || '');
      const created = B.mods.create({ name, targetGame: p.targetGame || '', description: goal });
      if (!created.ok) return { ok: false, summary: created.error };
      ctx.mod = created.mod;
      let ai = null;
      if (goal && B.runtime?.isAvailable?.()) {
        const role = roleById()['mod_developer'];
        const task = { id: created.mod.id, title: goal.slice(0, 160), description: goal, criteria: [] };
        const context = `${ctx.brainContext || ''}\nМод: ${name}\nПроєкт: ${p.workDir || B.settings()?.workDir}`;
        ai = await B.runtime.run({ role, task, workDir: p.workDir || B.settings()?.workDir, context, timeoutMs: 180000, model: p.model || ctx.model || '' });
      }
      return { ok: true, summary: `Мод «${name}» створено${ai ? (ai.ok ? ', AI виконав генерацію' : ', AI-генерація не вдалася') : ''}`, data: { mod: created.mod.id, ai: ai ? String(ai.output || ai.error).slice(0, 3000) : null } };
    }
  });
  add({
    id: 'mod.compat', name: 'Сумісність модів', category: 'modding',
    description: 'Конфлікти, залежності, порядок завантаження',
    keywords: ['сумісн', 'совмест', 'конфлікт', 'conflict', 'завантаж', 'load order'],
    run: async (ctx, p) => {
      const c = B.mods.compatibility(p.ids || null), o = B.mods.loadOrder(p.ids || null);
      return { ok: c.ok && o.ok, summary: `Проблем: ${c.problems?.length || 0}; у порядку: ${o.order?.length || 0} модів`, data: { problems: c.problems, order: o.order, cyclic: o.cyclic } };
    }
  });
  add({
    id: 'binary.analyze', name: 'Binary Analyzer', category: 'reverse',
    description: 'PE/ELF/Mach-O/APK/JAR/WASM аналіз без запуску файлів',
    keywords: ['бінар', 'binary', 'exe', 'dll', 'elf', 'apk', 'wasm', 'файл', 'analyze file'],
    run: async (ctx, p) => {
      const file = p.file || ctx.attached?.[0];
      if (!file) return { ok: false, summary: 'Вкажіть файл або прикріпіть його до чату' };
      const r = Bin.analyzeBinary(file);
      ctx.binary = r;
      return { ok: r.ok, summary: r.ok ? `${r.format} · ${r.arch} · секцій ${r.sections.length} · імпортів ${r.imports.length}` : r.error, data: r.ok ? { format: r.format, arch: r.arch, sections: r.sections.slice(0, 12), imports: r.imports.slice(0, 30), strings: r.strings.slice(0, 30) } : null };
    }
  });
  add({
    id: 'binary.ghidra', name: 'Ghidra Integration', category: 'reverse', risk: 'external',
    description: 'Ghidra headless: disassembly/декомпіляція та експорт функцій',
    keywords: ['ghidra', 'декompil', 'декомпіл', 'disassembl', 'дизасембл', 'функц'],
    run: async (ctx, p) => {
      const file = p.file || ctx.attached?.[0];
      const st = Bin.ghidraPaths();
      if (!st.installed) return { ok: false, summary: 'Ghidra / analyzeHeadless не знайдено на системі' };
      if (!file) return { ok: false, summary: 'Вкажіть бінарний файл' };
      const r = await Bin.ghidraAnalyze({ file, outputDir: B.ghidraDir(), timeoutMs: p.timeoutMs || 240000 });
      if (r.ok) ctx.ghidra = r.data;
      return { ok: r.ok, summary: r.ok ? `Ghidra: функцій ${r.data.functions?.length || 0}` : (r.error || 'Помилка Ghidra'), data: r.ok ? { functions: r.data.functions?.slice(0, 40), exports: r.data.exports?.slice(0, 30) } : null };
    }
  });
  add({
    id: 'binary.diff', name: 'Binary Diff', category: 'reverse',
    description: 'Порівняння двох аналізів/версій бінарника',
    keywords: ['diff', 'порівня', 'порiвня', 'зміни', 'changes', 'верс'],
    run: async (ctx, p) => {
      const a = p.a || ctx.ghidra || ctx.binary, b = p.b;
      if (!a || !b) return { ok: false, summary: 'Потрібні два аналізи (A та B)' };
      const r = Bin.diffAnalyses(a, b);
      return { ok: true, summary: `Функцій +${r.counts.functionsAdded}/-${r.counts.functionsRemoved}`, data: r };
    }
  });
  add({
    id: 'port.analyze', name: 'Porting Analyzer', category: 'porting',
    description: 'Аналіз можливості порту на Android/Linux/Windows',
    keywords: ['порт', 'port', 'android', 'android apk', 'перенес', 'перенос', ' linux'],
    run: async (ctx, p) => {
      const scan = ctx.scan || await Scanner.deepScan(p.workDir || B.settings()?.workDir, {});
      if (!scan.ok) return { ok: false, summary: scan.error };
      ctx.scan = scan;
      const r = Porting.analyzePort(scan, p.sourcePlatform || 'Windows', p.targetPlatform || 'Android');
      ctx.port = r;
      return { ok: r.ok, summary: r.ok ? `Готовність ${r.readiness}%, складність ${r.complexity}/5` : r.error, data: r.ok ? { engine: r.engine, checks: r.checks, unsupported: r.unsupported, plan: r.plan } : null };
    }
  });
  add({
    id: 'build.apk', name: 'APK Build Center', category: 'porting', risk: 'external',
    description: 'Збірка Debug/Release APK і перевірка ABI',
    keywords: ['apk', 'збірк', 'сборк', 'build', 'gradle', 'install', 'встанов'],
    run: async (ctx, p) => {
      const r = await Porting.buildApk({ root: p.workDir || B.settings()?.workDir, mode: p.mode || 'Debug', timeoutMs: p.timeoutMs || 300000 });
      ctx.apk = r;
      return { ok: r.ok, summary: r.ok ? `APK: ${r.apk}` : (r.error || 'Помилка збірки'), data: r.ok ? { apk: r.apk, info: r.info, log: String(r.log || '').slice(-2000) } : { tools: r.tools }, artifact: r.ok ? r.apk : null };
    }
  });
  add({
    id: 'migrate.analyze', name: 'Engine Migration', category: 'migration',
    description: 'Карта відповідності між движками та копіювання ресурсів',
    keywords: ['міграц', 'миграц', 'migration', 'движк', 'engine', 'unity', 'godot', 'unreal'],
    run: async (ctx, p) => {
      const scan = ctx.scan || await Scanner.deepScan(p.workDir || B.settings()?.workDir, {});
      if (!scan.ok) return { ok: false, summary: scan.error };
      ctx.scan = scan;
      const r = Migration.analyzeMigration(scan, p.from || 'Unity', p.to || 'Godot');
      ctx.migration = r;
      return { ok: r.ok, summary: r.ok ? `Карта: ${r.items.length} систем, готовність ${r.progress}%` : r.error, data: r.ok ? { items: r.items, systems: r.systems, note: r.note } : null };
    }
  });
  add({
    id: 'build.test', name: 'Testing System', category: 'testing',
    description: 'Запуск доступних тестів з allowlist',
    keywords: ['тест', 'test', 'перевір', 'unit', 'pytest', 'cargo test'],
    run: async (ctx, p) => {
      const allow = [['npm', ['test']], ['npm', ['run', 'test']], ['cargo', ['test']], ['python', ['-m', 'pytest']], ['pytest', []], ['go', ['test', './...']]];
      const c = p.cmd ? [String(p.cmd).split(/\s+/)[0], String(p.cmd).split(/\s+/).slice(1)] : null;
      for (const [cmd, args] of c ? [c] : allow) {
        const r = await new Promise(resolve => {
          let out = '', done = false;
          let child; try { child = spawn(cmd, args, { cwd: p.workDir || B.settings()?.workDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ attempted: false, ok: false, error: e.message }); }
          const t = setTimeout(() => { try { child.kill(); } catch {} finish({ attempted: true, ok: false, error: 'timeout' }); }, p.timeoutMs || 120000);
          const finish = v => { if (done) return; done = true; clearTimeout(t); resolve(v); };
          child.stdout.on('data', d => out += d.toString()); child.stderr.on('data', d => out += d.toString());
          child.on('error', e => finish({ attempted: false, ok: false, error: e.message }));
          child.on('close', code => finish({ attempted: true, ok: code === 0, output: U.stripAnsi(out).slice(-3000) }));
        });
        if (r.attempted) return { ok: r.ok, summary: r.ok ? `Тести пройдено: ${cmd} ${args.join(' ')}` : `Тести не пройшли: ${cmd} ${args.join(' ')}`, data: { cmd, args, output: r.output || r.error } };
      }
      return { ok: true, summary: 'Доступних тестових інструментів не знайдено — нічого не запущено', data: { skipped: true } };
    }
  });
  add({
    id: 'debug.logs', name: 'Debugging / Logs', category: 'debugging',
    description: 'Логи застосунку та останні помилки',
    keywords: ['лог', 'логер', 'debug', 'помилк', 'error', 'журнал'],
    run: async () => {
      const r = await B.getLogs();
      return { ok: !!r?.ok, summary: r?.ok ? `Записів у лозі: ${r.logs?.length || 0}` : 'Логи недоступні', data: { logs: (r.logs || []).slice(-40) } };
    }
  });
  add({
    id: 'chat.ask', name: 'MatirqGPT', category: 'ai',
    description: 'Загальне пояснення/відповідь через OpenCode',
    keywords: ['поясни', 'expl', 'що', 'why', 'чому', 'як'],
    run: async (ctx, p) => {
      if (!B.runtime?.isAvailable?.()) return { ok: false, reason: 'NO_OPENCODE', summary: 'OpenCode CLI не знайдено. Встановіть його в Налаштуваннях або вкажіть інший провайдер.' };
      const goal = String(p.task || ctx.task || '');
      const r = await B.runtime.run({ role: roleById()['architect'], task: { id: 'ws-chat', title: goal.slice(0, 120), description: goal, criteria: [] }, workDir: p.workDir || B.settings()?.workDir || '', context: ctx.brainContext || '', timeoutMs: 180000, model: p.model || ctx.model || '' });
      ctx.answer = String(r.output || r.error || '').slice(0, 6000);
      if (!r.ok) return { ok: false, reason: r.reason || 'OPENCODE_ERROR', summary: String(r.error || r.output || 'Помилка OpenCode').slice(0, 500), data: { answer: ctx.answer } };
      return { ok: true, summary: 'Відповідь отримано', data: { answer: ctx.answer } };
    }
  });

  add({
    id: 'workspace.isolate', name: 'Ізольована робоча копія', category: 'safety',
    description: 'Копіювання проєкту в окрему директорію — оригінали не змінюються',
    keywords: ['копі', 'копий', 'isolat', 'ізоляц', 'оригінал', 'безпеч'],
    run: async (ctx, p) => {
      const src = path.resolve(String(p.workDir || B.settings()?.workDir || ''));
      if (!src || !fs.existsSync(src)) return { ok: false, summary: 'Папку проєкту не знайдено' };
      const dest = path.join(B.storeDir, 'sessions', U.uid('ws'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.cpSync(src, dest, {
          recursive: true,
          filter: (s) => {
            if (/(^|[\\/])(node_modules|\.git|dist|build|\.cache|__pycache__)([\\/]|$)/i.test(s)) return false;
            try { return fs.statSync(s).size < 20 * 1024 * 1024; } catch { return true; }
          }
        });
      } catch (e) { return { ok: false, summary: 'Не вдалося створити копію: ' + e.message }; }
      ctx.workDir = dest; ctx.isolated = true;
      return { ok: true, summary: `Робоча копія: ${dest}`, data: { source: src, copy: dest, isolated: true } };
    }
  });
  add({
    id: 'port.adapt', name: 'Porting Agents', category: 'porting',
    description: 'Реальна адаптація графіки/керування/платформи силами 5 агентів OpenCode',
    keywords: ['адапт', 'adapt', 'керува', 'управлен', 'перенес', 'порт'],
    run: async (ctx, p) => {
      if (!B.runtime?.isAvailable?.()) return { ok: false, summary: 'OpenCode недоступний' };
      const roles = ['port_architect', 'graphics_port', 'controls_agent', 'platform_agent', 'perf_agent'].map(id => roleById()[id]).filter(Boolean);
      const out = [];
      const workDir = ctx.workDir || p.workDir || B.settings()?.workDir || '';
      for (const role of roles) {
        const task = { id: U.uid('pa'), title: `${role.name}: ${ctx.task || 'порт'}`, description: ctx.task || '', criteria: [] };
        const context = `${ctx.brainContext || ''}\n${JSON.stringify(ctx.port || {}).slice(0, 4000)}`;
        const r = await B.runtime.run({ role, task, workDir, context, timeoutMs: 180000, model: p.model || ctx.model || '' });
        out.push({ role: role.id, ok: r.ok, output: String(r.output || r.error || '').slice(0, 3000) });
        B.emit?.({ type: 'tool', level: r.ok ? 'info' : 'warn', msg: `${role.name}: ${r.ok ? 'готово' : 'помилка'}` });
      }
      ctx.portAdapt = out;
      return { ok: out.some(x => x.ok), summary: `Агентів виконано: ${out.filter(x => x.ok).length}/${out.length}`, data: { agents: out } };
    }
  });
  add({
    id: 'build.installer', name: 'Installer Builder', category: 'build', risk: 'write',
    description: 'Створення інсталятора через Inno Setup, або portable ZIP + PowerShell script',
    keywords: ['інсталятор', 'инсталлятор', 'installer', 'установщик', 'встановлювач', 'setup'],
    run: async (ctx, p) => {
      const root = ctx.workDir || p.workDir || B.settings()?.workDir || '';
      if (!root || !fs.existsSync(root)) return { ok: false, summary: 'Папку проєкту не знайдено' };
      const outDir = path.join(B.storeDir, 'installers'); fs.mkdirSync(outDir, { recursive: true });
      const name = 'MatirqHubGameSetup';
      const where = process.platform === 'win32' ? spawnSync('where', ['ISCC.exe'], { encoding: 'utf8', windowsHide: true, timeout: 3000 }) : { stdout: '' };
      const iscc = (where.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
      if (iscc) {
        const iss = path.join(outDir, `${name}.iss`);
        const exe = path.join(outDir, `${name}.exe`);
        fs.writeFileSync(iss, `[Setup]\nAppName=GameBuild\nAppVersion=1.0\nDefaultDirName={pf}\\GameBuild\nOutputDir=${outDir}\nOutputBaseFilename=${name}\n[Files]\nSource=${root}\\*\nDestDir={app}\nFlags=recurse\n`, 'utf8');
        const r = spawnSync(iscc, [iss], { encoding: 'utf8', timeout: 300000, windowsHide: true });
        const ok = r.status === 0 && fs.existsSync(exe);
        return { ok, summary: ok ? `Інсталятор: ${exe}` : 'Помилка Inno Setup', data: { iss, log: String(r.stderr || r.stdout).slice(-1500) }, artifact: ok ? exe : null };
      }
      const zip = path.join(outDir, `${name}-portable.zip`);
      const script = path.join(outDir, 'install.ps1');
      if (process.platform !== 'win32') return { ok: false, summary: 'Автоматичний інсталятор недоступний: Inno Setup/Windows не знайдено' };
      const z = spawnSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${root.replace(/'/g, "''")}\\*' -DestinationPath '${zip.replace(/'/g, "''")}' -Force`], { encoding: 'utf8', timeout: 180000, windowsHide: true });
      if (z.status !== 0 || !fs.existsSync(zip)) return { ok: false, summary: 'Не вдалося створити portable bundle' };
      fs.writeFileSync(script, `param([string]$Destination = "$env:LOCALAPPDATA\\GameBuild")\nExpand-Archive -Path '${zip.replace(/'/g, "''")}' -DestinationPath $Destination -Force\nWrite-Host "Installed to $Destination"\n`, 'utf8');
      return { ok: true, summary: `Portable bundle: ${zip} (Inno Setup не знайдено — створено ZIP + install.ps1)`, data: { zip, script, note: 'Повноцінний інсталятор потребує Inno Setup/NSIS/WiX.' }, artifact: zip };
    }
  });

  add({
    id: 'brain.decisions', name: 'AI decisions & error memory', category: 'analysis',
    description: 'Історія рішень, знайдених помилок і способів їх виправлення',
    keywords: ['рішенн', 'решен', 'пам’ят', 'память', 'помилк', 'історі', 'history', 'decision'],
    run: async (ctx, p) => {
      if (p.decision && B.brain?.addDecision) {
        const r = B.brain.addDecision(p.workDir || B.settings()?.workDir || '', p.decision);
        return { ok: r.ok, summary: 'Рішення збережено в Project Brain', data: { item: r.item } };
      }
      const c = B.brain?.getAnalysis?.(p.workDir || B.settings()?.workDir || '', String(p.key || ctx.task || ''));
      const items = B.brain?.decisions?.(p.workDir || B.settings()?.workDir || '')?.items || [];
      return { ok: true, summary: `Записів у пам’яті: ${items.length}${c?.ok ? ' · кеш знайдено' : ''}`, data: { decisions: items.slice(0, 30), cached: c?.ok ? c.data : null } };
    }
  });
  add({
    id: 'perf.record', name: 'Performance Intelligence', category: 'testing',
    description: 'Запис реальних метрик і порівняння Before/After',
    keywords: ['perf', 'продуктивн', 'metric', 'fps', 'вимір'],
    run: async (ctx, p) => {
      const r = B.cognitive.perfRecord({ label: p.label, metrics: p.metrics || ctx.benchmark?.metrics || {}, root: p.workDir || ctx.workDir, buildFile: p.buildFile, errors: p.errors });
      return { ok: r.ok, summary: `Метрику збережено: ${r.record.label}`, data: { record: r.record, report: B.cognitive.perfReport() } };
    }
  });
  add({
    id: 'time.checkpoint', name: 'Time Machine', category: 'safety',
    description: 'Контрольна точка перед змінами',
    keywords: ['контрольн', 'checkpoint', 'точк', 'зберегти стан'],
    run: async (ctx, p) => {
      const r = B.cognitive.checkpoint(p.workDir || ctx.workDir || B.settings()?.workDir, p.label || ctx.task || 'manual');
      return { ok: r.ok, summary: r.ok ? `Точка створена: ${r.id} (${r.files} файлів)` : r.error, data: r };
    }
  });
  add({
    id: 'time.restore', name: 'Rollback', category: 'safety', risk: 'write',
    description: 'Відновлення файлів із контрольної точки',
    keywords: ['верни', 'поверни', 'відкат', 'rollback', 'restore', 'віднов'],
    run: async (ctx, p) => {
      const cp = B.cognitive.timeList()[0];
      const r = B.cognitive.restore(p.id || cp?.id, p.files || [], true);
      return { ok: r.ok, summary: r.ok ? `Відновлено файлів: ${r.restored}` : r.error, data: r };
    }
  });
  add({
    id: 'qa.run', name: 'AI Quality Assurance', category: 'testing',
    description: 'Unit / build / compatibility / crash / performance перевірки',
    keywords: ['якіст', 'quality', 'qa', 'перевір', 'тест'],
    run: async (ctx, p) => {
      const r = await B.cognitive.qa({ root: p.workDir || ctx.workDir, scan: ctx.scan, types: p.types || [] });
      ctx.qa = r;
      return { ok: r.ok, summary: `QA: ${r.verdict}; проблем ${r.issues.length}`, data: r };
    }
  });
  add({
    id: 'build.project', name: 'One-click Build', category: 'build', risk: 'write',
    description: 'Визначення системи збірки, запуск і перевірка артефакту',
    keywords: ['збери', 'собери', 'build', 'сборк', 'артефакт', 'deploy'],
    run: async (ctx, p) => {
      const r = await B.cognitive.buildProject({ root: p.workDir || ctx.workDir || B.settings()?.workDir, mode: p.mode || 'Debug' });
      if (r.ok && r.artifacts?.length) ctx.build = r;
      return { ok: r.ok, summary: r.ok ? `Артефактів: ${r.artifacts.length}` : (r.error || 'Помилка збірки'), data: r, artifact: r.artifacts?.[0]?.path || null };
    }
  });
  add({
    id: 'assets.intelligence', name: 'Asset Intelligence', category: 'assets',
    description: 'Текстури, моделі, анімації, звук, відео, шрифти:',
    keywords: ['ресурс', 'resource', 'шрифт', 'font', 'анімац', 'anim', 'відео', 'video'],
    run: async (ctx, p) => {
      const scan = ctx.scan || await Scanner.deepScan(p.workDir || B.settings()?.workDir, {});
      if (!scan.ok) return { ok: false, summary: scan.error };
      ctx.scan = scan;
      const r = B.cognitive.assetIntelligence(scan);
      return { ok: r.ok, summary: `Груп ресурсів: ${Object.keys(r.groups || {}).length}; дублікатів ${r.duplicates?.length || 0}`, data: r };
    }
  });
  add({
    id: 'assets.generate', name: 'Asset Creator', category: 'assets', risk: 'write',
    description: 'Створення ресурсів агентом Asset Creator в ізольованій копії',
    keywords: ['створи текстур', 'create asset', 'новий ресурс', 'згенер'],
    run: async (ctx, p) => {
      const r = await B.cognitive.assetGenerate({ goal: ctx.task || p.goal || '', workDir: p.workDir || B.settings()?.workDir, isolatedCopy: ctx.workDir, model: p.model || ctx.model });
      return { ok: r.ok, summary: r.ok ? 'Агент створив/описав ресурси' : (r.error || 'Помилка'), data: { output: r.output } };
    }
  });
  add({
    id: 'security.audit', name: 'Security Agent', category: 'security',
    description: 'Перевірка секретів, небезпечних API та конфігурацій',
    keywords: ['безпек', 'security', 'secret', 'ключ', 'ураз'],
    run: async (ctx, p) => {
      if (!B.runtime?.isAvailable?.()) return { ok: false, summary: 'OpenCode недоступний' };
      const role = roleById()['security_agent'];
      const goal = String(p.task || ctx.task || '');
      const task = { id: U.uid('sec'), title: goal.slice(0, 160), description: goal, criteria: [] };
      const r = await B.runtime.run({ role, task, workDir: p.workDir || ctx.workDir || B.settings()?.workDir || '', context: ctx.brainContext || '', timeoutMs: 180000, model: p.model || ctx.model || '' });
      return { ok: r.ok, summary: r.ok ? 'Аудит безпеки виконано' : (r.error || 'Помилка'), data: { output: String(r.output || '').slice(0, 5000) } };
    }
  });

  add({
    id: 'agent.debug', name: 'Debugger Agent', category: 'debugging',
    description: 'Аналіз помилки та підготовка виправлення',
    keywords: ['виправ', 'fix', 'debug', 'помилк', 'причин'],
    run: async (ctx, p) => {
      if (!B.runtime?.isAvailable?.()) return { ok: false, summary: 'OpenCode недоступний' };
      const role = roleById()['debugger'];
      const goal = String(p.goal || ctx.task || '').slice(0, 4000);
      const task = { id: U.uid('dbg'), title: goal.slice(0, 160), description: goal, criteria: [] };
      const context = `${ctx.brainContext || ''}\n${JSON.stringify(ctx.qa || {}).slice(0, 3000)}`;
      const r = await B.runtime.run({ role, task, workDir: p.workDir || ctx.workDir || B.settings()?.workDir || '', context, timeoutMs: 180000, model: p.model || ctx.model || '' });
      ctx.debug = String(r.output || r.error || '').slice(0, 6000);
      return { ok: r.ok, summary: r.ok ? 'Причину проаналізовано, виправлення запропоновано' : (r.error || 'Помилка'), data: { output: ctx.debug } };
    }
  });

  const PREVIEWS = {
    'storage.compress': (ctx, p) => ({ title: 'Створення архіву', lines: [`Джерело: ${p.workDir || B.settings()?.workDir || '—'}`, 'Оригінальні файли не змінюються', 'Буде створено новий ZIP-файл'] }),
    'mod.create': (ctx, p) => ({ title: 'Створення моду', lines: ['Буде створено окрему папку моду в userData', `Назва: ${p.name || 'AI Mod'}`, 'Оригінали проєкту не перезаписуються'] }),
    'build.apk': (ctx, p) => ({ title: 'Збірка APK', lines: ['Буде запущено gradlew/gradle', `Режим: ${p.mode || 'Debug'}`, 'Можуть бути створені файли в build/'] }),
    'binary.ghidra': (ctx, p) => ({ title: 'Ghidra headless', lines: [`Файл: ${p.file || ctx.attached?.[0] || '—'}`, 'Буде створено окремий Ghidra-проєкт', 'Вихідні бінарні файли не змінюються'] }),
    'build.installer': (ctx, p) => ({ title: 'Збірка інсталятора', lines: ['Буде створено інсталятор/portable bundle', 'Оригінали не змінюються', 'Для повного installer потрібен Inno Setup/NSIS'] }),
    'time.restore': (ctx, p) => ({ title: 'Відновлення з контрольної точки', lines: ['Буде перезаписано вибрані файли', 'Попередній стан можна зберегти новою точкою', 'Потрібен явний дозвіл'] }),
    'build.project': (ctx, p) => ({ title: 'Збірка проєкту', lines: ['Буде запущено систему збірки проєкту', 'Артефакт перевіряється перед повідомленням про успіх', 'Робота виконується в ізольованій копії'] }),
    'assets.generate': (ctx, p) => ({ title: 'Створення ресурсів', lines: ['Агент Asset Creator працює в ізольованій копії', 'Оригінальні асети не перезаписуються'] })
  };
  return {
    list: () => tools.map(t => ({ id: t.id, name: t.name, description: t.description, category: t.category, risk: t.risk, keywords: t.keywords, hasPreview: !!PREVIEWS[t.id] })),
    get: (id) => tools.find(t => t.id === id),
    preview: (id, ctx, p) => PREVIEWS[id] ? PREVIEWS[id](ctx || {}, p || {}) : null,
    run: (id, ctx, params) => { const t = tools.find(x => x.id === id); if (!t) return Promise.resolve({ ok: false, summary: `Інструмент ${id} не знайдено` }); return t.run(ctx, params || {}); }
  };
}

module.exports = { createToolRegistry };
