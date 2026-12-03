'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../utils');
const { ROLES, byId } = require('./roles');

class AgentManager {
  constructor(storeDir, settings, emit = () => {}) {
    this.storeDir = storeDir;
    this.getSettings = settings;
    this.emit = emit;
    fs.mkdirSync(storeDir, { recursive: true });
    this.file = path.join(storeDir, 'agents.json');
    this.messagesFile = path.join(storeDir, 'agent-messages.json');
    let data = {};
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.agents = {};
    for (const role of ROLES) {
      this.agents[role.id] = {
        id: role.id, name: role.name, role: role.role || role.purpose, icon: role.icon,
        status: 'Idle', model: data[role.id]?.model || '', taskId: null,
        completed: data[role.id]?.completed || 0, failed: data[role.id]?.failed || 0,
        lastActivity: data[role.id]?.lastActivity || '', lastResult: data[role.id]?.lastResult || '',
        history: data[role.id]?.history || []
      };
    }
    try { this.messages = JSON.parse(fs.readFileSync(this.messagesFile, 'utf8')); } catch { this.messages = []; }
    if (!Array.isArray(this.messages)) this.messages = [];
  }
  save() {
    fs.mkdirSync(this.storeDir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.agents, null, 2), 'utf8');
    fs.writeFileSync(this.messagesFile, JSON.stringify(this.messages.slice(-600), null, 2), 'utf8');
  }
  modelFor(roleId) {
    const role = byId()[roleId];
    const s = this.getSettings() || {};
    return this.agents[roleId]?.model || (role && s[role.modelKey]) || s.opencodeModel || 'opencode/hy4-flash-free';
  }
  setModel(roleId, model) {
    const a = this.agents[roleId]; if (!a) return { ok: false, error: 'Агента не знайдено' };
    a.model = String(model || '').slice(0, 160); this.save();
    this.emit({ type: 'agents', level: 'info', msg: `${a.name}: модель ${a.model || 'за замовчуванням'}` });
    return { ok: true, agent: this.public(a) };
  }
  public(a) {
    return { id: a.id, name: a.name, role: a.role, icon: a.icon, status: a.status, model: a.model || this.modelFor(a.id), taskId: a.taskId, completed: a.completed, failed: a.failed, lastActivity: a.lastActivity, lastResult: String(a.lastResult || '').slice(0, 600), historyCount: a.history.length };
  }
  list() { return ROLES.map(r => this.public(this.agents[r.id])); }
  get(id) { return this.agents[id]; }
  setStatus(id, status, taskId = null, activity = '') {
    const a = this.agents[id]; if (!a) return;
    a.status = status; if (taskId !== null) a.taskId = taskId;
    if (activity) a.lastActivity = String(activity).slice(0, 300);
    this.emit({ type: 'agents', level: 'info', role: id, status, taskId, msg: `${a.name}: ${status}${activity ? ' — ' + activity : ''}` });
    this.save();
  }
  complete(id, result, ok = true) {
    const a = this.agents[id]; if (!a) return;
    a.status = ok ? 'Completed' : 'Failed';
    if (ok) a.completed++; else a.failed++;
    a.lastResult = String(result || '').slice(0, 3000);
    a.lastActivity = U.now();
    a.history.push({ t: U.now(), status: a.status, taskId: a.taskId, result: String(result || '').slice(0, 1500) });
    if (a.history.length > 120) a.history.shift();
    a.taskId = null;
    this.save();
  }
  history(id) { return this.agents[id]?.history || []; }

  // Required message format: sender, receiver, task_id, message_type, content, files, status, timestamp
  send({ from, to, task_id, message_type = 'info', content = '', files = [], status = 'ok' }) {
    const m = { sender: from, receiver: to, task_id: task_id || null, message_type, content: String(content).slice(0, 6000), files: (files || []).slice(0, 40), status, timestamp: U.now() };
    this.messages.push(m);
    if (this.messages.length > 600) this.messages.shift();
    this.save();
    this.emit({ type: 'agents', level: 'info', msg: `${from} → ${to}: ${message_type}` });
    return m;
  }
  messagesFor(role = null, taskId = null, limit = 100) {
    return this.messages.filter(m => (!role || m.sender === role || m.receiver === role) && (!taskId || m.task_id === taskId)).slice(-limit);
  }
  resetAll() {
    for (const a of Object.values(this.agents)) { a.status = 'Idle'; a.taskId = null; }
    this.save();
  }
}

module.exports = { AgentManager, ROLES };
