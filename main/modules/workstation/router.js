'use strict';
const U = require('../utils');

const SEQUENCES = [
  { test: /(\babaudit\b|аудит|перевір.*проєкт|полн.*аудит)/i, tools: ['project.scan', 'brain.index', 'optimize.analyze', 'assets.process', 'debug.logs'] },
  { test: /(уменьш|зменш|стисн|сжат|розмір.*гр|size|компрес)/i, tools: ['project.scan', 'assets.process', 'optimize.analyze', 'storage.compress'] },
  { test: /(android|apk|порт|port|перенес.*android)/i, tools: ['project.scan', 'port.analyze', 'build.apk'] },
  { test: /(мод|mod|модифікац)/i, tools: ['project.scan', 'mod.create', 'mod.compat'] },
  { test: /(ghidra|декompil|декомпіл|disassembl|дизасембл|бінар|binary)/i, tools: ['binary.analyze', 'binary.ghidra'] },
  { test: /(міграц|миграц|migration|переход.*движк|unity.*godot|godot.*unity)/i, tools: ['project.scan', 'migrate.analyze'] },
  { test: /(баг|bug|помилк|error|виправ|fix|debugg)/i, tools: ['debug.logs', 'build.test'] },
  { test: /(оптиміз|оптимиз|швидше|fast|gpu|cpu|ram|extreme)/i, tools: ['project.scan', 'optimize.analyze'] },
  { test: /(текстур|асет|ассет|asset|дублікат|duplicate|-model|модел|аудіо)/i, tools: ['project.scan', 'assets.process'] },
  { test: /(встанов|install|adb)/i, tools: ['build.apk'] },
  { test: /(інсталятор|инсталлятор|installer|установщик|setup|встановлювач)/i, tools: ['project.scan', 'build.installer'] },
  { test: /(адапт|adapt|керува|управлен|графік|graph)/i, tools: ['project.scan', 'port.analyze', 'port.adapt'] },
  { test: /(верни|поверни|відкат|rollback|restore|до стану)/i, tools: ['time.restore'] },
  { test: /(якіст|quality|qa|перевір.*якіст|unit test)/i, tools: ['project.scan', 'qa.run'] },
  { test: /(збери|собери|build|сборк|deploy|артефакт)/i, tools: ['project.scan', 'build.project'] },
  { test: /(ресурс|asset|шрифт|font|анімац|video|відео)/i, tools: ['project.scan', 'assets.intelligence'] },
  { test: /(безпек|security|ураз|секрет)/i, tools: ['project.scan', 'security.audit'] },
  { test: /(метрик|perf|productivity|продуктивн|fps)/i, tools: ['perf.record'] }
];

function cleanJson(text) {
  let s = String(text || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const f = s.match(/```(?:json)?\s*([\s\S]*?)```/i); if (f) s = f[1].trim();
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch { return null; }
}

async function route(message, ctx, registry, opts = {}) {
  const q = String(message || '').toLowerCase();
  const known = new Set(registry.list().map(t => t.id));
  const scores = new Map();
  for (const t of registry.list()) {
    let score = 0;
    for (const kw of t.keywords) {
      if (q.includes(kw.toLowerCase())) score += kw.length >= 6 ? 3 : 2;
    }
    if (score) scores.set(t.id, score);
  }
  let ids = [];
  for (const seq of SEQUENCES) if (seq.test.test(q)) { for (const id of seq.tools) if (!ids.includes(id)) ids.push(id); }
  // Add high-scoring tools not already present.
  [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).forEach(([id]) => { if (!ids.includes(id)) ids.push(id); });
  if (!ids.length) ids = ['project.scan', 'chat.ask'];

  // Optional LLM refinement: uses real OpenCode if available, never blocks the deterministic route.
  if (opts.llm && typeof opts.llm === 'function') {
    try {
      const catalog = registry.list().map(t => `${t.id}: ${t.description}`).join('\n');
      const raw = await opts.llm(`Ти Matirq Router. Користувач: "${message}". Доступні інструменти:\n${catalog}\n\nПоверни ТІЛЬКИ JSON-масив id інструментів у порядку виконання (до 8), без пояснень.`);
      const parsed = cleanJson(raw?.output || raw?.text || raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.map(x => String(typeof x === 'string' ? x : x.id || x.toolId || '')).filter(x => known.has(x));
        if (valid.length) ids = [...new Set([...valid, ...ids.filter(id => ['project.scan', 'brain.index'].includes(id))])];
      }
    } catch {}
  }

  ids = ids.filter(id => known.has(id)).slice(0, 8);
  // Any tool that needs a scan gets one first.
  const needsScan = ['optimize.analyze', 'assets.process', 'port.analyze', 'migrate.analyze'];
  if (ids.some(id => needsScan.includes(id)) && !ids.includes('project.scan')) ids.unshift('project.scan');
  const steps = ids.map(id => {
    const t = registry.get(id);
    return {
      id: U.uid('step'), toolId: id, name: t.name, category: t.category, risk: t.risk,
      reason: `Обрано за запитом: «${String(message).slice(0, 140)}»`,
      status: 'queued', attempts: 0, result: null, error: null,
      needsApproval: t.risk !== 'safe' && !opts.autoApprove
    };
  });
  return { ok: true, goal: String(message).slice(0, 4000), steps, intent: q, selectedBy: opts.llm ? 'hybrid' : 'deterministic' };
}

module.exports = { route, SEQUENCES };
