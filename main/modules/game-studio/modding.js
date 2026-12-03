'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const U = require('../utils');

const hashFile = (p) => { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch { return ''; } };
function hashDir(dir, cap = 400) {
  const out = {};
  const walk = (d, depth = 0) => {
    if (depth > 8 || Object.keys(out).length >= cap) return;
    let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile() && fs.statSync(p).size < 8 * 1024 * 1024) out[path.relative(dir, p).replace(/\\/g, '/')] = hashFile(p);
    }
  };
  walk(dir); return out;
}
function copyDir(src, dst, cap = 800) {
  let n = 0;
  const walk = (d, rel = '') => {
    if (n >= cap) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (n >= cap) break;
      const s = path.join(d, e.name); const r = rel ? path.join(rel, e.name) : e.name; const t = path.join(dst, r);
      if (e.isDirectory()) { fs.mkdirSync(t, { recursive: true }); walk(s, r); }
      else if (e.isFile()) { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(s, t); n++; }
    }
  };
  fs.mkdirSync(dst, { recursive: true }); walk(src); return n;
}

class ModdingStudio {
  constructor(storeDir) {
    this.root = path.join(storeDir, 'mods');
    this.indexFile = path.join(storeDir, 'mods.json');
    fs.mkdirSync(this.root, { recursive: true });
  }
  load() { try { return JSON.parse(fs.readFileSync(this.indexFile, 'utf8')); } catch { return { mods: [] }; } }
  save(data) { fs.writeFileSync(this.indexFile, JSON.stringify(data, null, 2), 'utf8'); }
  modDir(id) { return path.join(this.root, id); }
  filesDir(id) { return path.join(this.modDir(id), 'files'); }
  manifestPath(id) { return path.join(this.modDir(id), 'manifest.json'); }
  readManifest(id) { try { return JSON.parse(fs.readFileSync(this.manifestPath(id), 'utf8')); } catch { return null; } }
  list() { return this.load().mods.map(m => ({ ...m, manifest: this.readManifest(m.id) })); }
  get(id) { const m = this.load().mods.find(x => x.id === id); return m ? { ...m, manifest: this.readManifest(id), files: hashDir(this.filesDir(id)) } : null; }

  create(payload = {}) {
    const id = U.uid('mod');
    const manifest = {
      id, name: String(payload.name || 'Новий мод').slice(0, 120),
      description: String(payload.description || '').slice(0, 4000),
      version: String(payload.version || '1.0.0').slice(0, 40),
      author: String(payload.author || '').slice(0, 120),
      targetGame: String(payload.targetGame || '').slice(0, 160),
      gameVersion: String(payload.gameVersion || '').slice(0, 60),
      dependencies: (payload.dependencies || []).map(String).slice(0, 30),
      status: 'draft', enabled: false, createdAt: U.now(), updatedAt: U.now(),
      history: []
    };
    fs.mkdirSync(this.filesDir(id), { recursive: true });
    fs.writeFileSync(this.manifestPath(id), JSON.stringify(manifest, null, 2), 'utf8');
    const db = this.load(); db.mods.unshift({ id, name: manifest.name, version: manifest.version, targetGame: manifest.targetGame, enabled: false, status: 'draft' }); this.save(db);
    return { ok: true, mod: this.get(id) };
  }
  update(id, patch) {
    const m = this.readManifest(id); if (!m) return { ok: false, error: 'Мод не знайдено' };
    const next = { ...m, ...patch, id, updatedAt: U.now() };
    fs.writeFileSync(this.manifestPath(id), JSON.stringify(next, null, 2), 'utf8');
    const db = this.load(); const i = db.mods.findIndex(x => x.id === id);
    if (i >= 0) db.mods[i] = { ...db.mods[i], name: next.name, version: next.version, targetGame: next.targetGame, enabled: !!next.enabled, status: next.status };
    this.save(db); return { ok: true, mod: this.get(id) };
  }
  addFiles(id, sourceDir) {
    if (!fs.existsSync(sourceDir)) return { ok: false, error: 'Папку не знайдено' };
    const n = copyDir(sourceDir, this.filesDir(id));
    return { ok: true, files: n, mod: this.get(id) };
  }
  importMod(sourceDir) {
    if (!fs.existsSync(sourceDir)) return { ok: false, error: 'Папку не знайдено' };
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(sourceDir, 'manifest.json'), 'utf8')); } catch {}
    const created = this.create(manifest || { name: path.basename(sourceDir) });
    if (!created.ok) return created;
    const srcFiles = path.join(sourceDir, 'files');
    if (fs.existsSync(srcFiles)) copyDir(srcFiles, this.filesDir(created.mod.id));
    else copyDir(sourceDir, this.filesDir(created.mod.id));
    if (manifest?.history) this.update(created.mod.id, { history: manifest.history, importedFrom: sourceDir });
    return { ok: true, mod: this.get(created.mod.id) };
  }
  exportMod(id, destDir) {
    const m = this.get(id); if (!m) return { ok: false, error: 'Мод не знайдено' };
    try {
      const target = path.join(destDir, `${String(m.manifest.name).replace(/[^\w\u0400-\u04ff\-]+/g, '_')}-${m.manifest.version}`);
      fs.mkdirSync(target, { recursive: true });
      fs.copyFileSync(this.manifestPath(id), path.join(target, 'manifest.json'));
      const n = copyDir(this.filesDir(id), path.join(target, 'files'));
      return { ok: true, path: target, files: n };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  backup(id) {
    const dir = path.join(this.root, id);
    if (!fs.existsSync(dir)) return { ok: false, error: 'Мод не знайдено' };
    const dest = path.join(this.root, '..', 'backups', `${id}-${Date.now()}`);
    try { copyDir(dir, dest); return { ok: true, path: dest }; } catch (e) { return { ok: false, error: e.message }; }
  }
  compare(a, b) {
    const fa = hashDir(this.filesDir(a)), fb = hashDir(this.filesDir(b));
    const added = Object.keys(fb).filter(k => !(k in fa));
    const removed = Object.keys(fa).filter(k => !(k in fb));
    const changed = Object.keys(fa).filter(k => k in fb && fa[k] !== fb[k]);
    return { ok: true, a, b, added, removed, changed, counts: { added: added.length, removed: removed.length, changed: changed.length } };
  }
  delete(id) {
    if (!fs.existsSync(this.modDir(id))) return { ok: false, error: 'Мод не знайдено' };
    try { fs.rmSync(this.modDir(id), { recursive: true, force: true }); } catch (e) { return { ok: false, error: e.message }; }
    const db = this.load(); this.save({ ...db, mods: db.mods.filter(m => m.id !== id) }); return { ok: true };
  }
  toggle(id, enabled) { return this.update(id, { enabled: !!enabled }); }

  compatibility(ids = null) {
    const all = this.list().filter(m => !ids || ids.includes(m.id));
    const enabled = all.filter(m => m.manifest?.enabled);
    const problems = [];
    for (const m of enabled) {
      if (!m.manifest.name || !m.manifest.version || !m.manifest.targetGame) problems.push({ mod: m.id, type: 'config', severity: 'high', msg: 'Не заповнено назву/версію/цільову гру' });
      for (const dep of m.manifest.dependencies || []) {
        if (!all.some(x => x.id === dep || x.manifest?.name === dep)) problems.push({ mod: m.id, type: 'missing_dependency', severity: 'high', msg: `Відсутня залежність: ${dep}` });
        else if (!enabled.some(x => x.id === dep || x.manifest?.name === dep)) problems.push({ mod: m.id, type: 'disabled_dependency', severity: 'medium', msg: `Залежність вимкнено: ${dep}` });
      }
    }
    const owners = new Map();
    for (const m of enabled) for (const f of Object.keys(hashDir(this.filesDir(m.id)))) {
      if (owners.has(f)) problems.push({ mod: m.id, type: 'file_conflict', severity: 'high', msg: `Файл ${f} вже змінює ${owners.get(f)}` });
      else owners.set(f, m.id);
    }
    const games = [...new Set(enabled.map(m => m.manifest?.targetGame))];
    if (games.length > 1) problems.push({ mod: null, type: 'game_mismatch', severity: 'medium', msg: `Активні моди для різних ігор: ${games.join(', ')}` });
    return { ok: true, problems, mods: enabled.map(m => ({ id: m.id, name: m.manifest.name, version: m.manifest.version })) };
  }
  loadOrder(ids = null) {
    const all = this.list().filter(m => !ids || ids.includes(m.id)).filter(m => m.manifest?.enabled);
    const byId = new Map(all.map(m => [m.id, m]));
    const byName = new Map(all.map(m => [String(m.manifest.name).toLowerCase(), m.id]));
    const resolve = d => byId.has(d) ? d : byName.get(String(d).toLowerCase());
    const indeg = new Map(all.map(m => [m.id, 0]));
    const edges = new Map(all.map(m => [m.id, []]));
    for (const m of all) for (const d of m.manifest.dependencies || []) {
      const dep = resolve(d);
      if (dep && dep !== m.id) { edges.get(dep).push(m.id); indeg.set(m.id, indeg.get(m.id) + 1); }
    }
    const q = [...indeg].filter(([, v]) => v === 0).map(([k]) => k);
    const order = [];
    while (q.length) { const id = q.shift(); order.push(id); for (const nxt of edges.get(id) || []) { indeg.set(nxt, indeg.get(nxt) - 1); if (indeg.get(nxt) === 0) q.push(nxt); } }
    const cyclic = all.filter(m => !order.includes(m.id)).map(m => m.id);
    return { ok: true, order: order.map(id => ({ id, name: byId.get(id)?.manifest?.name })), cyclic, note: cyclic.length ? 'Виявлено циклічні залежності — порядок не повний' : 'Порядок коректний' };
  }
}

module.exports = { ModdingStudio, hashDir, copyDir };
