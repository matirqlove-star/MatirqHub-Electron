'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ipcMain } = require('electron');
const U = require('./utils');
const { ProjectBrain } = require('./project-brain');
const { AgentManager } = require('./agents/manager');
const { AgentRuntime } = require('./agents/runtime');
const { AutonomousEngine } = require('./autonomous/engine');

function createIntelligence({ userDir, getSettings, exe, configDir, getWindow, logger }) {
  const storeDir = path.join(userDir(), 'intelligence');
  fs.mkdirSync(storeDir, { recursive: true });
  const emit = (evt) => {
    try { getWindow()?.webContents.send('intel:event', evt); } catch {}
  };

  const brain = new ProjectBrain(path.join(storeDir, 'project-brain'), emit);
  const agents = new AgentManager(path.join(storeDir, 'agents'), getSettings, emit);
  const runtime = new AgentRuntime({
    exe, configDir, settings: getSettings,
    modelFor: (roleId, settings) => agents.modelFor(roleId) || settings.opencodeModel || 'opencode/hy4-flash-free',
    onEvent: emit, logger
  });

  // Planner uses a bounded OpenCode CLI call; falls back to a deterministic plan if unavailable.
  const plannerRunPrompt = (prompt, timeoutMs) => new Promise(resolve => {
    const binary = exe();
    if (!binary) return resolve(null);
    const c = spawn(binary, ['run', '--model', (getSettings() || {}).opencodeModel || 'opencode/hy4-flash-free', prompt], {
      cwd: configDir(), env: { ...process.env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '', err = '', done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(t); resolve(v); };
    const t = setTimeout(() => { try { c.kill(); } catch {} finish({ ok: false, output: out, error: 'planner timeout' }); }, timeoutMs || 120000);
    c.stdout.on('data', d => { out += d.toString(); });
    c.stderr.on('data', d => { err += d.toString(); });
    c.on('close', code => finish({ ok: code === 0, output: U.stripAnsi(out), error: U.stripAnsi(err) }));
    c.on('error', e => finish({ ok: false, error: e.message, output: out }));
  });

  // Runs only allowlisted test commands, with timeout and bounded output.
  const runCommand = ({ cmd, args, cwd, timeoutMs }) => new Promise(resolve => {
    let done = false; let out = '';
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    let c;
    try { c = spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } }); }
    catch (e) { return resolve({ attempted: false, ok: false, error: e.message }); }
    const timer = setTimeout(() => { try { c.kill(); } catch {} finish({ attempted: true, ok: false, output: out.slice(-4000), error: 'timeout' }); }, timeoutMs || 120000);
    c.stdout.on('data', d => { out += d.toString(); if (out.length > 20000) out = out.slice(-20000); });
    c.stderr.on('data', d => { out += d.toString(); if (out.length > 20000) out = out.slice(-20000); });
    c.on('close', code => finish({ attempted: true, ok: code === 0, output: U.stripAnsi(out).slice(-4000) }));
    c.on('error', e => finish({ attempted: false, ok: false, error: e.message }));
  });

  const engine = new AutonomousEngine({
    brain: {
      index: (root, inc) => brain.index(root, inc),
      load: (root) => brain.load(root),
      summary: (root) => brain.summary(root),
      map: (root) => brain.map(root),
      context: (root, files, query) => brain.context(root, files, query),
      addMemory: (root, item) => brain.addMemory(root, item)
    },
    agents, runtime, storeDir, emit, logger,
    settings: getSettings, plannerRunPrompt, runCommand
  });

  const H = (channel, fn) => ipcMain.handle(channel, async (_e, payload) => {
    try { return await fn(payload || {}); }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  // ---------------- Project Brain
  H('brain:index', async (p) => brain.index(p.root || getSettings()?.workDir, p.incremental !== false));
  H('brain:status', (p) => ({ ok: true, status: brain.summary(p.root || getSettings()?.workDir), indexing: brain.indexing.size > 0 }));
  H('brain:map', (p) => brain.map(p.root || getSettings()?.workDir, p.limit || 600));
  H('brain:file', (p) => ({ ok: true, file: brain.file(p.root || getSettings()?.workDir, p.rel) }));
  H('brain:memory', (p) => {
    const root = p.root || getSettings()?.workDir;
    if (p.action === 'add') return brain.addMemory(root, p.item || {});
    if (p.action === 'update') return brain.updateMemory(root, p.id, p.patch || {});
    if (p.action === 'delete') return brain.deleteMemory(root, p.id);
    return { ok: true, items: brain.memory(root).items };
  });
  H('brain:search', (p) => brain.search(p.root || getSettings()?.workDir, p.query, p.limit || 12));
  H('brain:impact', (p) => brain.impact(p.root || getSettings()?.workDir, p.rel));
  H('brain:context', (p) => ({ ok: true, context: brain.context(p.root || getSettings()?.workDir, p.files || [], p.query || '') }));
  H('brain:fresh', (p) => ({ ok: true, fresh: brain.isFresh(p.root || getSettings()?.workDir) }));
  H('brain:changes', (p) => brain.changes(p.root || getSettings()?.workDir));
  H('brain:decisions', (p) => ({ ok: true, items: brain.decisions(p.root || getSettings()?.workDir).items }));
  H('brain:decision-add', (p) => brain.addDecision(p.root || getSettings()?.workDir, p.item || {}));
  H('brain:analysis-cache', (p) => p.save ? brain.cacheAnalysis(p.root || getSettings()?.workDir, p.key, p.data) : brain.getAnalysis(p.root || getSettings()?.workDir, p.key, p.maxAgeMs));

  // ---------------- Agents
  H('agents:list', () => ({ ok: true, agents: agents.list() }));
  H('agents:set-model', (p) => agents.setModel(p.role, p.model));
  H('agents:history', (p) => ({ ok: true, history: agents.history(p.role).slice(-120) }));
  H('agents:messages', (p) => ({ ok: true, messages: agents.messagesFor(p.role, p.taskId, p.limit || 100) }));
  H('agents:send', (p) => ({ ok: true, message: agents.send(p) }));

  // ---------------- Autonomous
  H('auto:start', (p) => engine.start({ goal: p.goal, workDir: p.workDir || getSettings()?.workDir, options: p.options || {} }));
  H('auto:status', () => ({ ok: true, status: engine.status() }));
  H('auto:task', (p) => ({ ok: true, task: engine.taskDetails(p.id) }));
  H('auto:pause', () => engine.pause());
  H('auto:resume', () => engine.resume());
  H('auto:stop', () => engine.stop());
  H('auto:skip', (p) => engine.skipTask(p.id));
  H('auto:retry', (p) => engine.retryTask(p.id));
  H('auto:approve', (p) => engine.approve(p.id));
  H('auto:cancel', () => engine.cancel());
  H('auto:rollback', () => engine.rollback());
  H('auto:report', () => ({ ok: true, report: engine.status().report }));

  return { brain, agents, runtime, engine, emit };
}

module.exports = { createIntelligence };
