'use strict';
const { spawn } = require('child_process');
const path = require('path');
const U = require('../utils');

// Real OpenCode CLI runner. Injected dependencies keep this module free of Electron imports.
class AgentRuntime {
  constructor(deps) {
    this.deps = deps; // { exe(), configDir(), settings(), modelFor(role), onEvent(evt), logger(msg) }
    this.children = new Map();
    this.generation = 0;
  }
  isAvailable() { return !!this.deps.exe(); }
  modelFor(role) {
    const s = this.deps.settings() || {};
    return this.deps.modelFor ? this.deps.modelFor(role, s) : (s.opencodeModel || 'opencode/hy4-flash-free');
  }
  run({ role, task, workDir = '', context = '', timeoutMs = 180000, runId = null, model = null }) {
    const exe = this.deps.exe();
    if (!exe) return Promise.resolve({ ok: false, error: 'OpenCode CLI не знайдено', output: '' });
    const chosenModel = model || this.modelFor(role);
    const prompt = `${role.system}\n\n${role.taskPrompt(task, context || '')}\n\nВідповідай українською. Будь стислим і конкретним.`;
    const target = workDir && require('fs').existsSync(workDir) ? workDir : null;
    const args = ['run', '--model', chosenModel];
    if (target) args.push(target);
    args.push(prompt);
    this.deps.onEvent?.({ type: 'agent', level: 'info', role: role.id, taskId: task.id, msg: `▶ ${role.name} · ${task.title}` });
    return new Promise(resolve => {
      const c = spawn(exe, args, {
        cwd: this.deps.configDir(), env: { ...process.env }, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const key = runId || U.uid('run');
      this.children.set(key, c);
      let out = '', err = '', done = false, timer = null;
      const finish = (data) => {
        if (done) return; done = true;
        if (timer) clearTimeout(timer);
        this.children.delete(key);
        this.deps.onEvent?.({ type: 'agent', level: data.ok ? 'info' : 'error', role: role.id, taskId: task.id, msg: `${data.ok ? '✓' : '✕'} ${role.name}: ${String(data.output || data.error || '').slice(0, 160)}` });
        resolve(data);
      };
      timer = setTimeout(() => {
        try { c.kill(); } catch {}
        finish({ ok: false, error: `Таймаут ${Math.round(timeoutMs / 1000)}s`, output: U.stripAnsi(out).slice(-4000), timedOut: true });
      }, timeoutMs);
      c.stdout.on('data', d => { const s = d.toString(); out += s; });
      c.stderr.on('data', d => { const s = d.toString(); err += s; });
      c.on('close', code => {
        const text = (U.stripAnsi(out) + '\n' + U.stripAnsi(err));
        const limited = /free usage limit|usage limit reached|rate limit|quota exceeded|subscribe to opencode|connect a provider/i.test(text);
        finish({ ok: code === 0 && !limited, code, reason: limited ? 'USAGE_LIMIT' : null,
          output: U.stripAnsi(out).trim().slice(-12000),
          error: limited ? 'Ліміт OpenCode вичерпано — змініть модель або підключіть провайдера.' : U.stripAnsi(err).trim().slice(-2000) });
      });
      c.on('error', e => finish({ ok: false, error: e.message, output: U.stripAnsi(out).trim().slice(-12000) }));
    });
  }
  cancel(runId) {
    const c = this.children.get(runId);
    if (!c) return false;
    try { c.kill(); } catch {}
    this.children.delete(runId);
    return true;
  }
  cancelAll() {
    for (const [id, c] of this.children) { try { c.kill(); } catch {} this.children.delete(id); }
  }
}

module.exports = { AgentRuntime };
