'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../utils');
const { route } = require('./router');

class WorkstationOrchestrator {
  constructor(deps) {
    this.deps = deps; // { registry, brain, settings, emit, logger, storeDir, ghidraDir, defaultArtifactPath, llm }
    this.file = path.join(deps.storeDir, 'workstation-state.json');
    this.historyFile = path.join(deps.storeDir, 'workstation-history.json');
    this.state = this.blank();
    this.restore();
  }
  blank() {
    return {
      running: false, paused: false, stopping: false, goal: '', workDir: '', steps: [], ctx: {},
      events: [], startedAt: null, finishedAt: null, report: null, approvals: {}, iteration: 0,
      attachments: [], followups: [], unresolved: [], healed: 0, checkpoint: null, stats: { ok: 0, failed: 0, retries: 0 }
    };
  }
  emit(level, msg, extra = {}) {
    const e = { t: U.now(), level, msg, ...extra };
    this.state.events.push(e); if (this.state.events.length > 600) this.state.events.shift();
    this.deps.emit?.({ type: 'workstation', ...e });
    this.deps.logger?.(`ws-${level}`, msg);
  }
  save() {
    try {
      const s = this.state;
      fs.writeFileSync(this.file, JSON.stringify({ ...s, ctx: { brainContext: String(s.ctx?.brainContext || '').slice(0, 4000) } }, null, 2), 'utf8');
    } catch {}
  }
  saveHistory() {
    try {
      let h = []; try { h = JSON.parse(fs.readFileSync(this.historyFile, 'utf8')); } catch {}
      if (!Array.isArray(h)) h = [];
      h.unshift({ id: U.uid('task'), goal: this.state.goal, startedAt: this.state.startedAt, finishedAt: this.state.finishedAt, report: this.state.report });
      fs.writeFileSync(this.historyFile, JSON.stringify(h.slice(0, 30), null, 2), 'utf8');
    } catch {}
  }
  restore() {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!s || !s.startedAt) return;
      const interrupted = s.running && !s.finishedAt;
      this.state = { ...this.blank(), ...s, running: false, paused: false, stopping: false };
      if (interrupted) {
        for (const st of this.state.steps || []) if (!['done', 'failed', 'skipped', 'cancelled'].includes(st.status)) { st.status = 'cancelled'; st.error = 'Перервано перезапуском'; }
        this.emit('warn', 'Задачу перервано перезапуском — історію відновлено');
        this.finish('recovered');
      }
    } catch {}
  }
  history() { try { const h = JSON.parse(fs.readFileSync(this.historyFile, 'utf8')); return Array.isArray(h) ? h.slice(0, 30) : []; } catch { return []; } }

  status() {
    const s = this.state;
    const done = s.steps.filter(x => x.status === 'done').length;
    return {
      running: s.running, paused: s.paused, stopping: s.stopping, goal: s.goal, workDir: s.workDir,
      progress: s.steps.length ? Math.round((done + s.steps.filter(x => x.status === 'failed' || x.status === 'skipped').length * 0.5) / s.steps.length * 100) : 0,
      startedAt: s.startedAt, finishedAt: s.finishedAt,
      steps: s.steps.map(x => ({ ...x, result: x.result ? { summary: x.result.summary, data: x.result.data } : null })),
      activeTool: s.steps.find(x => x.status === 'running')?.name || (s.steps.find(x => x.status === 'waiting')?.name || null),
      approval: s.steps.find(x => x.status === 'waiting') || null,
      events: s.events.slice(-160), results: s.steps.filter(x => x.status === 'done').map(x => ({ stepId: x.id, toolId: x.toolId, name: x.name, summary: x.result?.summary, data: x.result?.data, artifact: x.result?.artifact })),
      followups: s.followups.slice(-20), report: s.report, stats: s.stats, attachments: s.attachments,
      unresolved: s.unresolved || [], modelPlan: s.ctx.modelPlan || null, checkpoint: s.checkpoint || null
    };
  }
  task(id) { return this.state.steps.find(x => x.id === id) || null; }

  async ask({ message, workDir, attachments = [], autoApprove = false, llm = true, isolated = true }) {
    if (this.state.running) return { ok: false, error: 'Вже виконується інша задача. Використайте follow-up або дочекайтесь завершення.' };
    const rawDir = String(workDir || this.deps.settings()?.workDir || '').trim();
    const resolvedDir = rawDir ? path.resolve(rawDir) : '';
    if (!resolvedDir || !fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      return { ok: false, code: 'NO_WORKDIR', needsWorkDir: true, error: 'Спочатку виберіть папку проєкту (кнопка 📁 у чаті або Налаштування → Робоча папка).' };
    }
    const s = this.state = this.blank();
    s.goal = String(message || '').trim().slice(0, 4000);
    s.workDir = resolvedDir;
    s.attachments = (attachments || []).slice(0, 10);
    s.ctx.task = s.goal; // tools may read goal from shared context
    s.autoIsolate = isolated !== false;
    s.maxHeal = Math.max(0, Math.min(3, Number(this.deps.maxHeal ?? 1)));
    s.signatureHits = {};
    s.startedAt = U.now(); s.running = true;
    if (!s.goal) { s.running = false; return { ok: false, error: 'Порожня задача' }; }
    this.emit('info', `MatirqGPT: ${s.goal.slice(0, 160)}`);
    try {
      const plan = await route(s.goal, { task: s.goal, workDir: s.workDir, attached: s.attachments }, this.deps.registry, { llm: llm && this.deps.llm, autoApprove });
      s.steps = plan.steps.map(st => ({ ...st, workDir: s.workDir, needsApproval: autoApprove ? false : st.needsApproval }));
      // Smart model router: complexity-aware model choice with a safe fallback.
      if (this.deps.cognitive?.modelPlan) {
        const mp = this.deps.cognitive.modelPlan({ task: s.goal, steps: s.steps.length, attachments: s.attachments.length });
        s.ctx.model = mp.model || ''; s.ctx.modelPlan = mp;
        this.emit(mp.blocked ? 'warn' : 'info', mp.blocked ? mp.reason : `Модель: ${mp.model || 'за замовчуванням'} (${mp.reason})`);
      }
      if (this.deps.cognitive?.checkpoint) {
        const cp = await this.deps.cognitive.checkpoint(s.workDir, `before: ${s.goal.slice(0, 50)}`);
        if (cp.ok) { s.checkpoint = cp; this.emit('info', `Checkpoint перед змінами: ${cp.id} (${cp.files} файлів)`); }
      }
      this.emit('info', `План: ${s.steps.map(x => x.name).join(' → ')}`);
      this.save();
      this.process().catch(e => this.emit('error', 'Збій оркестратора: ' + e.message));
      return { ok: true, steps: s.steps.length, plan: s.steps.map(x => x.name) };
    } catch (e) {
      s.running = false; s.finishedAt = U.now();
      this.emit('error', 'Помилка планування: ' + e.message);
      return { ok: false, error: e.message };
    }
  }
  async process() {
    const s = this.state;
    let ticks = 0;
    while (s.running && !s.stopping) {
      if (s.paused) { await new Promise(r => setTimeout(r, 800)); continue; }
      // A pending approval is user-controlled time and must never hit an execution limit.
      if (s.steps.some(x => x.status === 'waiting')) { await new Promise(r => setTimeout(r, 1000)); continue; }
      if (ticks++ > 2000) { this.emit('warn', 'Досягнуто ліміту очікування'); break; }
      const step = s.steps.find(x => x.status === 'queued');
      if (!step) break;
      const params = {
        workDir: s.ctx.workDir || s.workDir, task: s.goal, profile: s.profile,
        file: s.attachments[0], attached: s.attachments,
        autoApprove: !!s.approvals[step.id], name: s.goal.slice(0, 60), model: s.ctx.model || ''
      };
      if (step.needsApproval && !s.approvals[step.id]) {
        if (step.status !== 'waiting') {
          step.status = 'waiting';
          step.preview = this.deps.registry.preview?.(step.toolId, s.ctx, params) || null;
          this.emit('warn', `Потрібен дозвіл: ${step.name}`, { stepId: step.id, preview: step.preview });
        }
        await new Promise(r => setTimeout(r, 350)); continue;
      }
      // Risky operations run on an isolated copy by default; originals stay untouched.
      if (step.risk && step.risk !== 'safe' && s.autoIsolate && !s.ctx.isolated) {
        try {
          const iso = await this.deps.registry.run('workspace.isolate', s.ctx, { workDir: s.workDir });
          if (iso?.ok && iso.data?.copy) {
            s.ctx.workDir = iso.data.copy; s.ctx.isolated = true;
            this.emit('info', `Ізольована копія створена: ${iso.data.copy}`);
          } else this.emit('warn', `Ізоляція недоступна: ${iso?.summary || 'немає даних'} — працюємо в початковій папці`);
        } catch (e) { this.emit('warn', `Ізоляція не вдалася: ${e.message} — працюємо в початковій папці`); }
        params.workDir = s.ctx.workDir || s.workDir;
      }
      step.status = 'running'; step.startedAt = U.now(); step.attempts++;
      this.emit('info', `▶ ${step.name} — запуск реального backends`, { stepId: step.id });
      this.save();
      let res;
      try {
        res = await Promise.race([
          this.deps.registry.run(step.toolId, s.ctx, params),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Tool timeout')), step.timeoutMs || 300000))
        ]);
      } catch (e) { res = { ok: false, summary: e.message }; }
      step.result = res || { ok: false, summary: 'Порожній результат' };
      // OpenCode usage limit -> automatically retry once with the router's fallback model.
      const limited = !res?.ok && (res?.reason === 'USAGE_LIMIT' || /usage limit|free usage|rate limit|quota exceeded|USAGE_LIMIT/i.test(JSON.stringify({ s: res?.summary, o: res?.output, e: res?.error })));
      if (limited && s.ctx.modelPlan?.fallback && s.ctx.model !== s.ctx.modelPlan.fallback && step.attempts <= 1) {
        s.ctx.model = s.ctx.modelPlan.fallback;
        step.status = 'queued'; step.result = null;
        this.emit('warn', `Ліміт моделі — перемикаюсь на резервну ${s.ctx.model}`, { stepId: step.id });
        this.save();
        await new Promise(r => setTimeout(r, 200));
        continue;
      }
      step.status = res?.ok ? 'done' : 'failed';
      step.finishedAt = U.now();
      if (res?.ok) {
        s.stats.ok++; this.emit('info', `✓ ${step.name}: ${String(res.summary || '').slice(0, 220)}`, { stepId: step.id });
        if (res.artifact) s.artifacts = [...(s.artifacts || []), res.artifact];
        try { this.deps.brain?.addDecision?.(s.workDir, { type: 'action', title: step.name, content: String(res.summary || '').slice(0, 1200), files: step.files || [], source: step.toolId }); } catch {}
        if (['mod.create', 'build.apk', 'build.project', 'assets.generate', 'port.adapt'].includes(step.toolId)) await this.heal(step);
      } else {
        s.stats.failed++;
        this.emit('error', `✕ ${step.name}: ${String(res?.summary || '').slice(0, 220)}`, { stepId: step.id });
        if (step.attempts < (s.maxRetries ?? 1)) {
          step.status = 'queued'; s.stats.retries++;
          this.emit('warn', `Повтор ${step.name} (${step.attempts})`, { stepId: step.id });
          await new Promise(r => setTimeout(r, 500)); continue;
        }
      }
      this.save();
      await new Promise(r => setTimeout(r, 120));
    }
    this.finish();
  }
  finish(reason = 'complete') {
    const s = this.state;
    if (!s.startedAt || s.finishedAt) return;
    if (reason !== 'complete') {
      for (const st of s.steps) if (['queued', 'running', 'waiting'].includes(st.status)) { st.status = 'cancelled'; st.error = reason === 'recovered' ? 'Перервано перезапуском' : 'Зупинено користувачем'; }
    }
    s.running = false; s.finishedAt = U.now();
    s.report = {
      goal: s.goal, workDir: s.workDir, startedAt: s.startedAt, finishedAt: s.finishedAt,
      verdict: (s.unresolved?.length || s.steps.some(x => x.status === 'failed')) ? 'Частково виконано' : s.steps.some(x => x.status === 'cancelled') ? 'Перервано' : 'Виконано',
      steps: s.steps.map(x => ({ name: x.name, toolId: x.toolId, status: x.status, summary: x.result?.summary || x.error || '' })),
      artifacts: s.artifacts || [], stats: s.stats, unresolved: s.unresolved || [], checkpoint: s.checkpoint || null, model: s.ctx.modelPlan || null
    };
    this.emit('info', `Звіт: ${s.report.verdict}`);
    this.save(); this.saveHistory();
  }
  approve(id) {
    const s = this.state; const st = s.steps.find(x => x.id === id);
    if (!st) return { ok: false, error: 'Крок не знайдено' };
    s.approvals[id] = true;
    if (st.status === 'waiting') st.status = 'queued';
    this.emit('info', `Дозвіл надано: ${st.name}`, { stepId: id });
    this.save(); return { ok: true };
  }
  pause() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.paused = true; this.emit('warn', 'Пауза'); this.save(); return { ok: true }; }
  resume() {
    if (!this.state.running) return { ok: false, error: 'Немає активної задачі' };
    const waiting = this.state.steps.find(x => x.status === 'waiting');
    if (waiting) return { ok: true, waitingApproval: true, stepId: waiting.id, name: waiting.name };
    this.state.paused = false; this.save(); this.emit('info', 'Продовжено'); return { ok: true };
  }
  stop() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.stopping = true; this.emit('warn', 'Зупинено'); this.finish('stop'); return { ok: true }; }
  cancel() { return this.stop(); }
  retry(id) {
    const s = this.state; const st = s.steps.find(x => x.id === id); if (!st) return { ok: false, error: 'Крок не знайдено' };
    st.status = 'queued'; st.attempts = 0; st.error = null; st.result = null; s.stats.retries++;
    if (!s.running) { s.running = true; s.finishedAt = null; s.report = null; this.process().catch(e => this.emit('error', e.message)); }
    this.save(); return { ok: true };
  }
  async heal(step) {
    const s = this.state;
    if (!this.deps.cognitive?.qa || s.healed >= s.maxHeal) return;
    const qa = await this.deps.registry.run('qa.run', s.ctx, { workDir: s.ctx.workDir || s.workDir, types: ['unit', 'crash'] }).catch(() => null);
    if (!qa?.ok || qa.data?.verdict === 'PASS') return;
    s.healed = (s.healed || 0) + 1;
    const sig = U.sha256(`${step.toolId}:${String(qa.data?.issues || '').slice(0, 300)}`);
    s.signatureHits[sig] = (s.signatureHits[sig] || 0) + 1;
    this.emit('error', `Self-healing: проблеми після ${step.name} — ${qa.summary}`, { stepId: step.id });
    try { this.deps.brain?.addDecision?.(s.workDir, { type: 'error', title: `Помилка після ${step.name}`, content: JSON.stringify(qa.data?.issues || []).slice(0, 2000), source: 'qa' }); } catch {}
    if (s.signatureHits[sig] >= 2 || s.healed >= s.maxHeal) {
      if (this.deps.cognitive?.timeList?.().length) {
        const cp = this.deps.cognitive.timeList()[0];
        const rb = await Promise.resolve(this.deps.cognitive.restore(cp.id, [], true)).catch(() => null);
        if (rb?.ok) { s.checkpoint = cp; this.emit('warn', `Виконано rollback до точки ${cp.id}: відновлено ${rb.restored} файлів`); }
        else this.emit('warn', 'Rollback не вдалося виконати');
      }
      s.unresolved = [...(s.unresolved || []), { stepId: step.id, title: step.name, reason: qa.summary }];
      return;
    }
    const dbg = await this.deps.registry.run('agent.debug', s.ctx, { workDir: s.ctx.workDir || s.workDir, goal: `${qa.summary}; ${JSON.stringify(qa.data?.issues || []).slice(0, 2000)}`, model: s.ctx.model || '' }).catch(() => null);
    if (!dbg?.ok) { s.unresolved = [...(s.unresolved || []), { stepId: step.id, title: step.name, reason: 'Debugger не дав виправлення' }]; return; }
    this.emit('info', `Self-healing: Debugger підготував виправлення — повтор ${step.name}`, { stepId: step.id });
    step.status = 'queued'; step.attempts = 0; step.result = null;
    s.stats.retries++;
    this.save();
  }
  skip(id) {
    const s = this.state; const st = s.steps.find(x => x.id === id); if (!st) return { ok: false, error: 'Крок не знайдено' };
    st.status = 'skipped'; this.emit('warn', `Крок пропущено: ${st.name}`); this.save(); return { ok: true };
  }
  followup(text) {
    const t = String(text || '').trim(); if (!t) return { ok: false, error: 'Порожнє повідомлення' };
    this.state.followups.push({ t: U.now(), text: t });
    // A question about the last result is answered from the real report — no new tool plan.
    if (!this.state.running && this.state.report && /\?|\b(що|як|чому|коли|де|скільки|чи|який|what|why|how|which)\b/i.test(t)) {
      const r = this.state.report;
      const answer = `Вердикт: ${r.verdict}. Кроків: ${r.steps?.filter(x => x.status === 'done').length || 0}/${r.steps?.length || 0}. ` +
        (r.steps || []).filter(x => x.status !== 'done').map(x => `${x.name}: ${x.summary || ''}`).join(' | ') +
        (r.artifacts?.length ? ` Артефакти: ${r.artifacts.length}` : '');
      this.emit('info', `Відповідь на follow-up: ${answer.slice(0, 300)}`);
      return { ok: true, answer };
    }
    if (/^(так|yes|ok|дозвол|дозволь|продовж|continue)/i.test(t)) {
      const waiting = this.state.steps.find(x => x.status === 'waiting');
      if (waiting) return this.approve(waiting.id);
    }
    if (!this.state.running) return this.ask({ message: t, workDir: this.state.workDir, attachments: [] });
    this.emit('info', `Follow-up: ${t.slice(0, 160)}`); this.save();
    return { ok: true, queued: true };
  }
  async saveResult(stepId, dest) {
    const st = this.state.steps.find(x => x.id === stepId); if (!st?.result) return { ok: false, error: 'Немає результату' };
    try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(st.result, null, 2), 'utf8'); return { ok: true, path: dest }; } catch (e) { return { ok: false, error: e.message }; }
  }
}

module.exports = { WorkstationOrchestrator };
