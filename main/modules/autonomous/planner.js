'use strict';
const U = require('../utils');
const { ROLES } = require('../agents/roles');

const ROLE_IDS = ROLES.map(r => r.id);
function cleanJson(text) {
  let s = String(text || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch { return null; }
}
function normalize(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const role = ROLE_IDS.includes(raw.role) ? raw.role : 'developer';
  return {
    id: U.uid('task'),
    title: String(raw.title || `Задача ${index + 1}`).slice(0, 160),
    description: String(raw.description || '').slice(0, 4000),
    priority: Math.max(1, Math.min(5, Number(raw.priority) || 3)),
    role,
    status: 'pending',
    dependencies: Array.isArray(raw.dependsOn) ? raw.dependsOn.map(String).slice(0, 12) : [],
    criteria: Array.isArray(raw.criteria) ? raw.criteria.map(c => String(c).slice(0, 300)).slice(0, 10) : [],
    files: Array.isArray(raw.files) ? raw.files.map(f => String(f).slice(0, 400)).slice(0, 40) : [],
    risky: !!raw.risky,
    verify: typeof raw.verify === 'string' ? raw.verify.slice(0, 400) : '',
    result: '', attempts: 0, error: '', skipped: false, startedAt: null, finishedAt: null
  };
}

async function llmPlan({ goal, context, runPrompt }) {
  if (typeof runPrompt !== 'function') return null;
  const prompt = `Ти Matirq Planner. Склади план виконання для завдання користувача.\n\nЗАВДАННЯ:\n${goal}\n\nКОНТЕКСТ ПРОЄКТУ:\n${String(context || '').slice(0, 9000)}\n\nДоступні ролі: ${ROLE_IDS.join(', ')}.\nПоверни ТІЛЬКИ JSON-масив завдань без пояснень. Кожен об'єкт: {"title","description","priority"(1-5),"role","dependsOn":[],"criteria":[],"files":[],"risky":false,"verify":""}.\nПорядок: аналіз → реалізація → перевірка → тести → ревью → документація. Не створюй більше 12 завдань. Залежності посилай на індекс завдання у масиві (наприклад "1" означає друге завдання), або на порожній список.`;
  try {
    const out = await runPrompt(prompt, 120000);
    if (!out || out.ok === false) return null;
    const parsed = cleanJson(out.output || out.text);
    if (!Array.isArray(parsed) || !parsed.length) return null;
    const tasks = [];
    for (let i = 0; i < Math.min(parsed.length, 12); i++) {
      const t = normalize(parsed[i], i);
      if (!t) continue;
      // map index-based dependencies to generated ids
      t.dependencies = t.dependencies.map(d => {
        const n = Number(d);
        return Number.isInteger(n) && tasks[n] ? tasks[n].id : d;
      });
      tasks.push(t);
    }
    return tasks.length ? tasks : null;
  } catch { return null; }
}

function deterministicPlan({ goal, brain }) {
  const summary = brain?.summary || {};
  const files = brain?.files || [];
  const tests = summary.tests || 0;
  const configs = summary.configs || [];
  const entry = summary.entrypoints || [];
  const interesting = files.filter(f => !f.binary && !f.skipped).slice(0, 20).map(f => f.rel);
  const base = { criteria: [], files: interesting, risky: false, verify: '' };
  const mk = (title, description, role, priority, deps, extra = {}) => ({ ...base, title, description, role, priority, dependsOn: deps, ...extra });
  const raw = [
    mk('Аналіз проєкту та архітектури', `Проаналізувати структуру, конфігурації (${configs.slice(0, 6).join(', ') || 'немає'}), точки входу (${entry.slice(0, 6).join(', ') || 'не виявлено'}), знайти ризики та вузькі місця щодо завдання: ${goal}`, 'architect', 5, []),
    mk('Реалізація основних змін', `Виконати основні зміни в коді відповідно до завдання: ${goal}`, 'developer', 5, ['0'], { risky: true }),
    mk('Діагностика помилок', 'Перевірити логи та виявлені помилки після реалізації, знайти першопричини.', 'debugger', 4, ['1']),
    mk('Перевірка та тестування', `Запустити доступні тести (виявлено тестових файлів: ${tests}), перевірити граничні випадки.`, 'tester', 5, ['1', '2'], { verify: 'auto' }),
    mk('Оптимізація продуктивності', 'Знайти безпечні оптимізації, оцінити вплив на CPU/RAM/IO.', 'optimizer', 3, ['1']),
    mk('Ревью змін', 'Незалежно перевірити всі зміни: баги, безпека, сумісність, дублювання.', 'reviewer', 4, ['3', '4']),
    mk('Оновлення документації', 'Оновити README/інструкції відповідно до реально виконаних змін.', 'documentation', 2, ['5'])
  ];
  const tasks = [];
  for (let i = 0; i < raw.length; i++) {
    const t = normalize(raw[i], i);
    t.dependencies = raw[i].dependsOn.map(n => tasks[Number(n)]?.id).filter(Boolean);
    tasks.push(t);
  }
  return tasks;
}

async function createPlan({ goal, brain, runPrompt, emit = () => {} }) {
  const context = brain?.context || '';
  const tasks = await llmPlan({ goal, context, runPrompt }) || deterministicPlan({ goal, brain: brain?.summary ? brain : { summary: brain || {} } });
  emit({ type: 'plan', level: 'info', msg: `План створено: ${tasks.length} задач` });
  return tasks;
}

module.exports = { createPlan, deterministicPlan, cleanJson };
