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
      attachments: [], followups: [], stats: { ok: 0, failed: 0, retries: 0 }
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
      followups: s.followups.slice(-20), report: s.report, stats: s.stats, attachments: s.attachments
    };
  }
  task(id) { return this.state.steps.find(x => x.id === id) || null; }

  async ask({ message, workDir, attachments = [], autoApprove = false, llm = true, isolated = true }) {
    if (this.state.running) return { ok: false, error: 'Вже виконується інша задача. Використайте follow-up або дочекайтесь завершення.' };
    const s = this.state = this.blank();
    s.goal = String(message || '').trim().slice(0, 4000);
    s.workDir = path.resolve(String(workDir || this.deps.settings()?.workDir || ''));
    s.attachments = (attachments || []).slice(0, 10);
    s.autoIsolate = isolated !== false;
    s.startedAt = U.now(); s.running = true;
    if (!s.goal) { s.running = false; return { ok: false, error: 'Порожня задача' }; }
    this.emit('info', `MatirqGPT: ${s.goal.slice(0, 160)}`);
    try {
      const plan = await route(s.goal, { task: s.goal, workDir: s.workDir, attached: s.attachments }, this.deps.registry, { llm: llm && this.deps.llm, autoApprove });
      s.steps = plan.steps.map(st => ({ ...st, workDir: s.workDir, needsApproval: autoApprove ? false : st.needsApproval }));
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
    let guard = 0;
    while (s.running && !s.stopping) {
      if (s.paused) { await new Promise(r => setTimeout(r, 350)); continue; }
      if (guard++ > 100) { this.emit('warn', 'Досягнуто ліміту кроків'); break; }
      const step = s.steps.find(x => x.status === 'queued' || x.status === 'waiting');
      if (!step) break;
      const params = {
        workDir: s.ctx.workDir || s.workDir, task: s.goal, profile: s.profile,
        file: s.attachments[0], attached: s.attachments,
        autoApprove: !!s.approvals[step.id], name: s.goal.slice(0, 60)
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
        const iso = await this.deps.registry.run('workspace.isolate', s.ctx, { workDir: s.workDir });
        if (iso?.ok) { s.ctx.workDir = iso.data.copy; s.ctx.isolated = true; this.emit('info', `Ізольована копія створена: ${iso.data.copy}`); }
        else this.emit('warn', `Ізоляція не вдалася: ${iso?.summary || ''} — працюємо в оригінальній папці`);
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
      step.status = res?.ok ? 'done' : 'failed';
      step.finishedAt = U.now();
      if (res?.ok) {
        s.stats.ok++; this.emit('info', `✓ ${step.name}: ${String(res.summary || '').slice(0, 220)}`, { stepId: step.id });
        if (res.artifact) s.artifacts = [...(s.artifacts || []), res.artifact];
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
      verdict: s.steps.some(x => x.status === 'failed') ? 'Частково виконано' : s.steps.some(x => x.status === 'cancelled') ? 'Перервано' : 'Виконано',
      steps: s.steps.map(x => ({ name: x.name, toolId: x.toolId, status: x.status, summary: x.result?.summary || x.error || '' })),
      artifacts: s.artifacts || [], stats: s.stats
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
  resume() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.paused = false; this.save(); this.emit('info', 'Продовжено'); return { ok: true }; }
  stop() { if (!this.state.running) return { ok: false, error: 'Немає активної задачі' }; this.state.stopping = true; this.emit('warn', 'Зупинено'); this.finish('stop'); return { ok: true }; }
  cancel() { return this.stop(); }
  retry(id) {
    const s = this.state; const st = s.steps.find(x => x.id === id); if (!st) return { ok: false, error: 'Крок не знайдено' };
    st.status = 'queued'; st.attempts = 0; st.error = null; st.result = null; s.stats.retries++;
    if (!s.running) { s.running = true; s.finishedAt = null; s.report = null; this.process().catch(e => this.emit('error', e.message)); }
    this.save(); return { ok: true };
  }
  skip(id) {
    const s = this.state; const st = s.steps.find(x => x.id === id); if (!st) return { ok: false, error: 'Крок не знайдено' };
    st.status = 'skipped'; this.emit('warn', `Крок пропущено: ${st.name}`); this.save(); return { ok: true };
  }
  followup(text) {
    const t = String(text || '').trim(); if (!t) return { ok: false, error: 'Порожнє повідомлення' };
    this.state.followups.push({ t: U.now(), text: t });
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
