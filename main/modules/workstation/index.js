'use strict';
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');
const U = require('../utils');
const { createToolRegistry } = require('./tool-registry');
const { WorkstationOrchestrator } = require('./orchestrator');
const { createCognitive } = require('./cognitive');
const { byId: roleById } = require('../agents/roles');

function createWorkstation({ userDir, getSettings, getWindow, logger, getLogs, intel, studio }) {
  const storeDir = path.join(userDir(), 'workstation');
  fs.mkdirSync(storeDir, { recursive: true });
  const emit = (e) => { try { getWindow()?.webContents.send('intel:event', e); } catch {} };
  const backend = {
    settings: getSettings, brain: intel?.brain, mods: studio?.mods,
    runtime: intel?.runtime,
    cacheScan: (root, r) => studio?.cache?.set(U.sha256(root), r),
    getLogs: getLogs || (() => ({ ok: true, logs: [] })),
    emit, logger,
    storeDir,
    ghidraDir: () => path.join(userDir(), 'game-studio', 'ghidra'),
    defaultArtifactPath: (name) => path.join(userDir(), 'artifacts', name)
  };
  const cognitive = createCognitive({ storeDir, settings: getSettings, getLogs: backend.getLogs, runtime: intel?.runtime, emit });
  backend.cognitive = cognitive;
  const registry = createToolRegistry(backend);
  const llm = async (prompt) => {
    if (!intel?.runtime?.isAvailable?.()) return null;
    const r = await intel.runtime.run({
      role: roleById()['architect'],
      task: { id: 'router', title: 'Tool routing', description: prompt, criteria: [] },
      workDir: '', context: '', timeoutMs: 60000
    });
    return r;
  };
  const ws = new WorkstationOrchestrator({ ...backend, registry, llm });

  const H = (ch, fn) => ipcMain.handle(ch, async (_e, p) => {
    try { return await fn(p || {}); } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });
  H('ws:tools', () => ({ ok: true, tools: registry.list() }));
  H('ws:perf-report', () => cognitive.perfReport());
  H('ws:perf-record', p => cognitive.perfRecord(p));
  H('ws:time-list', () => ({ ok: true, checkpoints: cognitive.timeList() }));
  H('ws:time-compare', p => cognitive.timeCompare(p.a, p.b));
  H('ws:time-checkpoint', p => cognitive.checkpoint(p.workDir || getSettings()?.workDir, p.label || 'manual', p.files || []));
  H('ws:time-restore', p => cognitive.restore(p.id, p.files || [], !!p.approved));
  H('ws:model-plan', p => ({ ok: true, plan: cognitive.modelPlan(p) }));
  H('ws:qa', p => cognitive.qa(p));
  H('ws:build-project', p => cognitive.buildProject(p));
  H('ws:ask', p => ws.ask({ ...p, llm: p.llm !== false }));
  H('ws:status', () => ({ ok: true, status: ws.status() }));
  H('ws:task', p => ({ ok: true, task: ws.task(p.id) }));
  H('ws:history', () => ({ ok: true, history: ws.history() }));
  H('ws:pause', () => ws.pause());
  H('ws:resume', () => ws.resume());
  H('ws:stop', () => ws.stop());
  H('ws:cancel', () => ws.cancel());
  H('ws:approve', p => ws.approve(p.id));
  H('ws:retry', p => ws.retry(p.id));
  H('ws:skip', p => ws.skip(p.id));
  H('ws:followup', p => ws.followup(p.text));
  H('ws:save-result', p => {
    const dest = String(p.dest || '').trim();
    if (!dest) return { ok: false, error: 'Не вказано шлях' };
    return ws.saveResult(p.stepId, dest);
  });
  H('ws:attach-read', (p) => {
    try {
      const file = String(p.file || ''); if (!file || !fs.existsSync(file)) return { ok: false, error: 'Файл не знайдено' };
      const st = fs.statSync(file); if (!st.isFile() || st.size > 8 * 1024 * 1024) return { ok: false, error: 'Файл занадто великий' };
      const text = U.safeText(file, 4 * 1024 * 1024);
      if (text != null) return { ok: true, name: path.basename(file), size: st.size, text: text.slice(0, 200000) };
      return { ok: true, name: path.basename(file), size: st.size, base64: fs.readFileSync(file).toString('base64') };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  H('ws:export-report', p => {
    try {
      const r = ws.status().report; if (!r) return { ok: false, error: 'Звіту ще немає' };
      const dest = String(p.dest || path.join(userDir(), 'artifacts', `matirqhub-report-${Date.now()}.md`));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const md = `# MatirqGPT Report\n\nGoal: ${r.goal}\nVerdict: ${r.verdict}\n\n${r.steps.map(s => `- ${s.status === 'done' ? '✓' : '✕'} ${s.name} (${s.toolId}): ${s.summary}`).join('\n')}\n`;
      fs.writeFileSync(dest, md, 'utf8'); return { ok: true, path: dest };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  return { registry, ws, backend };
}

module.exports = { createWorkstation };
