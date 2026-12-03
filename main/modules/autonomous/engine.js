'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../utils');
const { createPlan } = require('./planner');
const { byId: roleById } = require('../agents/roles');

const ALLOWED_TESTS = [
  ['npm', ['test']], ['npm', ['run', 'test']], ['cargo', ['test']],
  ['python', ['-m', 'pytest']], ['pytest', []], ['python', ['-m', 'unittest', 'discover']], ['go', ['test', './...']]
];
const TERMINAL = new Set(['done', 'failed', 'skipped', 'cancelled']);

class AutonomousEngine {
  constructor(deps) {
    this.deps = deps; // { plannerRunPrompt, runtime, agents, brain, storeDir, emit, settings, logger, runCommand }
    this.state = this.blank();
    this.checkpointRoot = path.join(deps.storeDir, 'checkpoints');
    this.stateFile = path.join(deps.storeDir, 'autonomous-state.json');
    fs.mkdirSync(this.checkpointRoot, { recursive: true });
    this.currentRuns = new Map();
    this.restore();
  }
  saveState() {
    try {
      const s = this.state;
      const copy = { ...s, locks: {}, approvals: s.approvals || {} };
      fs.writeFileSync(this.stateFile, JSON.stringify(copy, null, 2), 'utf8');
    } catch {}
  }
  restore() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (!saved || !saved.startedAt || !saved.tasks?.length) return;
      const wasRunning = saved.running && !saved.finishedAt;
      this.state = { ...this.blank(), ...saved, running: false, paused: false, stopping: false, finishedAt: null };
      if (wasRunning) {
        for (const t of this.state.tasks) if (!TERMINAL.has(t.status)) { t.status = 'cancelled'; t.error = 'Перервано перезапуском'; }
        this.emit('warn', 'Автономну задачу перервано перезапуском — стан відновлено');
        this.finish();
      }
    } catch {}
  }
  blank() {
    return {
      running: false, paused: false, stopping: false, goal: '', workDir: '', startedAt: null, finishedAt: null,
      tasks: [], events: [], timeline: [], approvals: {}, locks: {}, iteration: 0,
      stats: { done: 0, failed: 0, skipped: 0, retries: 0, filesChanged: 0, errorsFound: 0, errorsFixed: 0, tools: 0 },
      report: null, unresolved: [], signatureHits: {}, lastProgressAt: Date.now()
    };
  }
  emit(level, msg, extra = {}) {
    const e = { t: U.now(), level, msg, ...extra };
    this.state.events.push(e);
    if (this.state.events.length > 800) this.state.events.shift();
    this.deps.emit?.({ type: 'autonomous', ...e });
    this.deps.logger?.(`auto-${level}`, msg);
  }
  status() {
    const s = this.state;
    if (s.startedAt && Date.now() - (this._lastSaved || 0) > 3000) { this._lastSaved = Date.now(); this.saveState(); }
    const tasks = s.tasks;
    const done = tasks.filter(t => t.status === 'done').length;
    const progress = tasks.length ? Math.round((done + tasks.filter(t => t.status === 'failed' || t.status === 'skipped').length * 0.5) / tasks.length * 100) : 0;
    return {
      running: s.running, paused: s.paused, stopping: s.stopping, goal: s.goal, workDir: s.workDir,
      startedAt: s.startedAt, finishedAt: s.finishedAt, progress, iteration: s.iteration,
      totals: { all: tasks.length, done, failed: s.stats.failed, skipped: s.stats.skipped, pending: tasks.filter(t => t.status === 'pending').length, running: tasks.filter(t => t.status === 'running').length, waiting: tasks.filter(t => t.status === 'waiting').length },
      activeAgents: tasks.filter(t => t.status === 'running').map(t => ({ role: t.role, taskId: t.id, title: t.title, agent: this.deps.agents?.get(t.role)?.name || t.role })),
      agents: this.deps.agents?.list() || [],
      filesRead: [...new Set(tasks.flatMap(t => t.filesRead || []))].slice(0, 100),
      filesChanged: [...new Set(tasks.flatMap(t => t.changedFiles || []))].slice(0, 100),
      commands: (s.timeline || []).filter(x => x.kind === 'test').map(x => x.command).slice(-40),
      errorsFound: s.stats.errorsFound, errorsFixed: s.stats.errorsFixed,
      events: s.events.slice(-120), timeline: s.timeline.slice(-120),
      report: s.report, unresolved: s.unresolved
    };
  }
  taskDetails(id) { return this.state.tasks.find(t => t.id === id) || null; }

  async start({ goal, workDir, options = {} }) {
    if (this.state.running) return { ok: false, error: 'Автономна задача вже виконується' };
    const s = this.state = this.blank();
    s.goal = String(goal || '').trim().slice(0, 4000);
    s.workDir = path.resolve(String(workDir || this.deps.settings()?.workDir || ''));
    if (!s.goal) return { ok: false, error: 'Порожня задача' };
    if (!s.workDir || !fs.existsSync(s.workDir) || !fs.statSync(s.workDir).isDirectory()) return { ok: false, error: 'Оберіть існуючу робочу папку проєкту' };
    s.running = true; s.startedAt = U.now(); s.lastProgressAt = Date.now();
    this.runOptions = {
      maxParallel: Math.max(1, Math.min(3, Number(options.maxParallel) || 2)),
      maxIterations: Math.max(5, Math.min(80, Number(options.maxIterations) || 40)),
      maxRetries: Math.max(0, Math.min(5, Number(options.maxRetries) ?? 2)),
      timeoutMs: Math.max(20000, Math.min(600000, Number(options.timeoutMs) || 180000)),
      noProgressMs: Math.max(60000, Math.min(900000, Number(options.noProgressMs) || 300000)),
      autoApprove: !!options.autoApprove
    };
    this.emit('info', `Старт: ${s.goal.slice(0, 140)}`, { workDir: s.workDir });
    this.deps.agents?.resetAll();
    try {
      const brain = this.deps.brain || {};
      if (brain.index && (!brain.load || !brain.load(s.workDir))) await brain.index(s.workDir, true).catch(() => {});
      const ctx = brain.context ? brain.context(s.workDir, [], s.goal) : '';
      s.tasks = await createPlan({ goal: s.goal, brain: { summary: brain.summary?.(s.workDir), context: ctx, files: brain.map?.(s.workDir)?.files || [] }, runPrompt: this.deps.plannerRunPrompt, emit: (e) => this.emit(e.level, e.msg) });
      this.emit('info', `План: ${s.tasks.length} задач`);
      await this.makeCheckpoint();
      this.saveState();
      this.emit('info', 'Checkpoint створено до внесення змін');
    } catch (e) {
      this.emit('error', 'Помилка планування: ' + e.message);
      s.running = false; s.finishedAt = U.now();
      return { ok: false, error: e.message };
    }
    this.loop().catch(e => this.emit('error', 'Помилка циклу: ' + e.message));
    return { ok: true, tasks: s.tasks.length };
  }

  async makeCheckpoint() {
    const s = this.state;
    const dir = path.join(this.checkpointRoot, U.uid('cp'));
    fs.mkdirSync(dir, { recursive: true });
    const files = (this.deps.brain?.load?.(s.workDir)?.files || []).filter(f => !f.binary).slice(0, 120);
    let n = 0;
    for (const f of files) {
      try {
        const src = path.join(s.workDir, f.rel);
        if (!U.isInside(s.workDir, src) || fs.statSync(src).size > 2 * 1024 * 1024) continue;
        const dst = path.join(dir, f.rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst); n++;
      } catch {}
    }
    s.checkpoint = { dir, files: n, at: U.now() };
    return n;
  }
  async rollback() {
    const cp = this.state.checkpoint;
    if (!cp || !fs.existsSync(cp.dir)) return { ok: false, error: 'Checkpoint недоступний' };
    let restored = 0;
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const src = path.join(d, e.name);
        if (e.isDirectory()) walk(src);
        else {
          const rel = path.relative(cp.dir, src).replace(/\\/g, '/');
          const dst = path.join(this.state.workDir, rel);
          if (!U.isInside(this.state.workDir, dst)) continue;
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst); restored++;
        }
      }
    };
    walk(cp.dir);
    this.emit('warn', `Відкат: відновлено файлів ${restored}`);
    return { ok: true, restored };
  }

  snapshot() {
    const s = this.state;
    const files = (this.deps.brain?.load?.(s.workDir)?.files || []).slice(0, 500);
    const map = {};
    for (const f of files) { try { map[f.rel] = U.fileHash(path.join(s.workDir, f.rel)); } catch {} }
    return map;
  }
  diffSnapshots(a, b) { return Object.keys(b).filter(k => a[k] !== b[k]); }
  isLocked(task) { return (task.files || []).some(f => Object.values(this.state.locks).some(x => x.includes(f))); }
  readyTasks() {
    const s = this.state;
    return s.tasks.filter(t => {
      if (!['pending', 'waiting'].includes(t.status)) return false;
      if (!t.dependencies.every(d => {
        const dep = s.tasks.find(x => x.id === d || x.title === d);
        return !dep || TERMINAL.has(dep.status);
      })) return false;
      if (t.risky && !s.approvals[t.id] && !this.runOptions.autoApprove) {
        if (t.status !== 'waiting') { t.status = 'waiting'; this.emit('warn', `Потрібне підтвердження: ${t.title}`, { taskId: t.id }); }
        return false;
      }
      if (this.isLocked(t)) return false;
      return true;
    }).sort((a, b) => b.priority - a.priority);
  }
  async loop() {
    const s = this.state;
    let reason = 'complete';
    while (s.running && !s.stopping) {
      if (s.paused) { await new Promise(r => setTimeout(r, 350)); continue; }
      if (s.iteration >= this.runOptions.maxIterations) { this.emit('warn', 'Досягнуто ліміту ітерацій'); reason = 'limit'; break; }
      if (Date.now() - s.lastProgressAt > this.runOptions.noProgressMs) { this.emit('warn', 'Немає прогресу — завершую'); reason = 'no-progress'; break; }
      const ready = this.readyTasks();
      const runningCount = s.tasks.filter(t => t.status === 'running').length;
      const slots = this.runOptions.maxParallel - runningCount;
      if (ready.length && slots > 0) {
        s.iteration++;
        for (const t of ready.slice(0, slots)) this.executeTask(t).catch(e => this.emit('error', `Збій задачі ${t.id}: ${e.message}`));
        await new Promise(r => setTimeout(r, 250));
        continue;
      }
      if (!s.tasks.some(t => !TERMINAL.has(t.status))) break;
      await new Promise(r => setTimeout(r, 350));
    }
    this.finish(reason);
  }

  async executeTask(task) {
    const s = this.state;
    const role = this.deps.agents?.get(task.role);
    if (!role) { task.status = 'failed'; task.error = 'Роль агента не знайдена'; s.stats.failed++; this.emit('error', task.error, { taskId: task.id }); return; }
    task.attempts++;
    task.status = 'running'; task.startedAt = U.now();
    s.locks[task.id] = (task.files || []).slice();
    this.deps.agents.setStatus(task.role, 'Working', task.id, task.title);
    const before = this.snapshot();
    const runId = U.uid('exec');
    this.currentRuns.set(task.id, runId);
    let ok = false, output = '', error = '';
    try {
      const depResults = task.dependencies.map(d => s.tasks.find(x => x.id === d)).filter(Boolean).map(d => `${d.title}: ${String(d.result || '').slice(0, 1200)}`).join('\n');
      const context = [
        this.deps.brain?.context?.(s.workDir, task.files || [], task.title) || '',
        depResults ? `Результати попередніх задач:\n${depResults}` : '',
        `Робоча папка: ${s.workDir}`
      ].join('\n\n');
      const definition = roleById()[task.role] || { id: task.role, name: role.name, system: 'Виконай завдання.', taskPrompt: (t, c) => `${t.description}\n\n${c}` };
      const res = await this.deps.runtime.run({ role: definition, task, workDir: s.workDir, context, timeoutMs: this.runOptions.timeoutMs, runId });
      ok = !!res.ok; output = res.output || ''; error = res.error || '';
    } catch (e) { error = e.message; }
    this.currentRuns.delete(task.id);
    delete s.locks[task.id];
    const after = this.snapshot();
    task.changedFiles = this.diffSnapshots(before, after);
    task.filesRead = [...new Set([...(task.files || []), ...(task.changedFiles || [])])].slice(0, 60);
    s.stats.filesChanged += task.changedFiles.length;
    task.result = String(output || error || '').slice(0, 6000);
    s.timeline.push({ t: U.now(), kind: 'task', taskId: task.id, role: task.role, title: task.title, ok, duration: (Date.now() - new Date(task.startedAt).getTime()), files: task.changedFiles });

    if (!ok) {
      s.stats.errorsFound++;
      const sig = U.sha256(`${task.id}:${String(output || error).slice(0, 300)}`);
      s.signatureHits[sig] = (s.signatureHits[sig] || 0) + 1;
      this.deps.agents.send({ from: task.role, to: 'debugger', task_id: task.id, message_type: 'error', content: String(output || error).slice(0, 3000), files: task.changedFiles, status: 'error' });
      if (task.attempts <= this.runOptions.maxRetries && s.signatureHits[sig] < 2) {
        s.stats.retries++; task.status = 'pending';
        this.emit('warn', `Повтор задачі «${task.title}» (спроба ${task.attempts})`, { taskId: task.id });
        this.deps.agents.complete(task.role, error, false);
        return;
      }
      task.status = 'failed'; s.stats.failed++; s.unresolved.push({ taskId: task.id, title: task.title, reason: String(error || output).slice(0, 500) });
      this.emit('error', `Задача не виконана: ${task.title}`, { taskId: task.id });
      this.deps.agents.complete(task.role, error, false);
      return;
    }

    // verification
    let verifyOk = true;
    if (task.verify === 'auto' || /test|перевір/i.test(task.title)) {
      const r = await this.runTests(task);
      verifyOk = r.ok;
      task.verification = r;
      s.timeline.push({ t: U.now(), kind: 'test', taskId: task.id, command: r.command, ok: r.ok, output: String(r.output || '').slice(-1500) });
      if (!r.ok) { s.stats.errorsFound++; this.deps.agents.send({ from: 'tester', to: 'debugger', task_id: task.id, message_type: 'test_failed', content: String(r.output || '').slice(0, 3000), status: 'error' }); }
    }
    if (!verifyOk && task.attempts <= this.runOptions.maxRetries) {
      s.stats.retries++; task.status = 'pending';
      this.emit('warn', `Тести не пройшли — повтор: ${task.title}`, { taskId: task.id });
      this.deps.agents.complete(task.role, 'test failed', false);
      return;
    }
    if (!verifyOk) s.unresolved.push({ taskId: task.id, title: task.title, reason: 'Тести не пройшли після повторів' });

    task.status = verifyOk ? 'done' : 'failed';
    if (!verifyOk) s.stats.failed++; else { s.stats.done++; s.stats.errorsFixed++; }
    task.finishedAt = U.now();
    this.deps.agents.complete(task.role, output, verifyOk);
    this.deps.agents.send({ from: task.role, to: 'reviewer', task_id: task.id, message_type: 'result', content: String(output).slice(0, 3000), files: task.changedFiles, status: verifyOk ? 'ok' : 'error' });
    try { this.deps.brain?.addMemory?.(s.workDir, { type: 'task-result', title: task.title, content: String(output).slice(0, 1200), source: task.role, priority: task.risky ? 4 : 2 }); } catch {}
    s.lastProgressAt = Date.now();
    this.emit(verifyOk ? 'info' : 'error', `${verifyOk ? '✓' : '✕'} ${task.title}${task.changedFiles.length ? ` · файлів: ${task.changedFiles.length}` : ''}`, { taskId: task.id });
  }

  async runTests(task) {
    const settings = this.deps.settings() || {};
    const configured = String(task.verify || '').trim();
    let candidates = ALLOWED_TESTS;
    if (configured && configured !== 'auto' && /^(npm|cargo|pytest|python|go)\b/.test(configured)) candidates = [[configured.split(/\s+/)[0], configured.split(/\s+/).slice(1)]];
    if (this.deps.runCommand) {
      for (const [cmd, args] of candidates) {
        // only run if tool is plausibly present via a lightweight existence check delegated to main
        const r = await this.deps.runCommand({ cmd, args, cwd: this.state.workDir, timeoutMs: Math.min(this.runOptions.timeoutMs, 120000) });
        if (r.attempted) return { ok: r.ok, command: `${cmd} ${args.join(' ')}`.trim(), output: r.output || r.error || '' };
      }
    }
    return { ok: true, command: 'немає доступних тестів', output: '', skipped: true };
  }

  skipTask(id) {
    const s = this.state; const t = s.tasks.find(x => x.id === id);
    if (!t || TERMINAL.has(t.status)) return { ok: false, error: 'Задачу не можна пропустити' };
    const skip = (task, reason) => {
      if (TERMINAL.has(task.status)) return;
      task.status = 'skipped'; task.error = reason; task.finishedAt = U.now();
      for (const dep of s.tasks.filter(x => x.dependencies.includes(task.id))) skip(dep, `Залежність пропущена: ${task.title}`);
    };
    skip(t, 'Пропущено користувачем'); s.stats.skipped++;
    this.emit('warn', `Задачу пропущено: ${t.title}`, { taskId: id });
    return { ok: true };
  }
  retryTask(id) {
    const s = this.state; const t = s.tasks.find(x => x.id === id);
    if (!t) return { ok: false, error: 'Задачу не знайдено' };
    t.status = 'pending'; t.attempts = 0; t.error = ''; t.result = '';
    s.unresolved = s.unresolved.filter(u => u.taskId !== id);
    this.emit('info', `Повтор задачі: ${t.title}`, { taskId: id });
    return { ok: true };
  }
  approve(id) {
    const s = this.state; const t = s.tasks.find(x => x.id === id);
    if (!t) return { ok: false, error: 'Задачу не знайдено' };
    s.approvals[id] = true;
    if (t.status === 'waiting') t.status = 'pending';
    this.emit('info', `Дозволено ризиковану дію: ${t.title}`, { taskId: id });
    return { ok: true };
  }
  pause() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.paused = true; this.emit('warn', 'Пауза'); return { ok: true }; }
  resume() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.paused = false; this.state.lastProgressAt = Date.now(); this.emit('info', 'Продовжено'); return { ok: true }; }
  cancel() {
    const s = this.state;
    for (const [taskId, runId] of this.currentRuns) {
      this.deps.runtime.cancel(runId);
      const t = s.tasks.find(x => x.id === taskId);
      if (t && t.status === 'running') { t.status = 'cancelled'; t.error = 'Скасовано користувачем'; }
    }
    this.currentRuns.clear();
    this.emit('warn', 'Поточну операцію скасовано');
    return { ok: true };
  }
  stop() {
    const s = this.state;
    if (!s.running) return { ok: false, error: 'Немає активної задачі' };
    s.stopping = true; s.running = false; s.paused = false;
    this.deps.runtime.cancelAll(); this.currentRuns.clear();
    for (const t of s.tasks) if (t.status === 'running' || t.status === 'waiting') { t.status = 'cancelled'; t.finishedAt = U.now(); }
    this.deps.agents?.resetAll();
    this.emit('warn', 'Зупинено безпечно');
    this.finish();
    return { ok: true };
  }
  finish(reason = 'complete') {
    const s = this.state;
    if (!s.startedAt || s.finishedAt) return;
    if (reason !== 'complete') {
      try { this.deps.runtime.cancelAll(); } catch {}
      this.currentRuns.clear();
      for (const t of s.tasks) {
        if (!TERMINAL.has(t.status)) {
          t.status = 'cancelled'; t.finishedAt = U.now();
          t.error = reason === 'limit' ? 'Ліміт ітерацій' : reason === 'no-progress' ? 'Немає прогресу' : (t.error || 'Перервано');
        }
      }
      try { this.deps.agents?.resetAll(); } catch {}
    }
    s.finishedAt = U.now(); s.running = false;
    const done = s.tasks.filter(t => t.status === 'done');
    const failed = s.tasks.filter(t => t.status === 'failed');
    s.report = {
      goal: s.goal, workDir: s.workDir, startedAt: s.startedAt, finishedAt: s.finishedAt,
      durationMs: new Date(s.finishedAt) - new Date(s.startedAt),
      totals: { ...s.stats, all: s.tasks.length, done: done.length, failed: failed.length },
      completed: done.map(t => ({ title: t.title, role: t.role, files: t.changedFiles, result: String(t.result || '').slice(0, 1200) })),
      unresolved: s.unresolved,
      changedFiles: [...new Set(s.tasks.flatMap(t => t.changedFiles || []))],
      checkpoints: s.checkpoint ? [s.checkpoint] : [],
      verdict: s.unresolved.length || failed.length ? 'Частково виконано' : (s.tasks.some(t => t.status === 'cancelled') ? 'Перервано' : 'Виконано')
    };
    this.emit('info', `Звіт: ${s.report.verdict} · виконано ${done.length}/${s.tasks.length}`);
    this.saveState();
  }
}

module.exports = { AutonomousEngine, TERMINAL };
