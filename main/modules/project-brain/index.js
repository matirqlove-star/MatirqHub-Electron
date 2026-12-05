'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../utils');
const Scanner = require('./scanner');

class ProjectBrain {
  constructor(storeDir, emit = () => {}) {
    this.storeDir = storeDir;
    this.emit = emit;
    fs.mkdirSync(storeDir, { recursive: true });
    this.cache = new Map();
    this.indexing = new Set();
  }
  key(root) { return U.sha256(path.resolve(String(root || ''))).slice(0, 16); }
  indexFile(root) { return path.join(this.storeDir, `index-${this.key(root)}.json`); }
  memoryFile(root) { return path.join(this.storeDir, `memory-${this.key(root)}.json`); }
  decisionsFile(root) { return path.join(this.storeDir, `decisions-${this.key(root)}.json`); }
  analysisFile(root) { return path.join(this.storeDir, `analysis-${this.key(root)}.json`); }
  decisions(root) { try { return JSON.parse(fs.readFileSync(this.decisionsFile(root), 'utf8')); } catch { return { items: [] }; } }
  addDecision(root, item) {
    const d = this.decisions(root);
    const rec = { id: U.uid('dec'), type: String(item.type || 'decision'), title: String(item.title || '').slice(0, 160), content: String(item.content || '').slice(0, 4000), files: (item.files || []).slice(0, 40), source: item.source || 'MatirqGPT', createdAt: U.now() };
    d.items.unshift(rec);
    if (d.items.length > 300) d.items.length = 300;
    this._write(this.decisionsFile(root), d);
    return { ok: true, item: rec };
  }
  cacheAnalysis(root, key, data) {
    const all = this._read(this.analysisFile(root)) || {};
    all[String(key).slice(0, 200)] = { at: U.now(), data };
    const keys = Object.keys(all); if (keys.length > 80) delete all[keys[0]];
    this._write(this.analysisFile(root), all);
    return { ok: true };
  }
  getAnalysis(root, key, maxAgeMs = 3600000) {
    const all = this._read(this.analysisFile(root)) || {};
    const hit = all[String(key).slice(0, 200)];
    if (!hit || Date.now() - new Date(hit.at).getTime() > maxAgeMs) return { ok: false, error: 'Немає свіжого кешу' };
    return { ok: true, at: hit.at, data: hit.data };
  }
  isFresh(root) {
    const idx = this.load(root);
    if (!idx?.files?.length) return false;
    let changed = 0;
    for (const f of idx.files.slice(0, 1500)) {
      try { const st = fs.statSync(path.join(idx.root, f.rel)); if (st.size !== f.size || Math.abs(st.mtimeMs - (f.mtime || 0)) > 2) changed++; } catch { changed++; }
    }
    return changed === 0;
  }
  changes(root) {
    const idx = this.load(root);
    if (!idx) return { ok: false, error: 'Проєкт не проіндексовано' };
    const added = [], modified = [], removed = [];
    const seen = new Set();
    for (const f of idx.files) {
      const p = path.join(idx.root, f.rel); seen.add(f.rel);
      try { const st = fs.statSync(p); if (st.size !== f.size || Math.abs(st.mtimeMs - (f.mtime || 0)) > 2) modified.push(f.rel); }
      catch { removed.push(f.rel); }
    }
    const walk = (d, depth = 0) => {
      if (depth > 8) return;
      let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (e.isDirectory()) { if (!U.IGNORE_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(d, e.name), depth + 1); }
        else if (e.isFile()) { const rel = path.relative(idx.root, path.join(d, e.name)).replace(/\\/g, '/'); if (!seen.has(rel)) added.push(rel); }
      }
    };
    walk(idx.root);
    return { ok: true, added: added.slice(0, 200), modified: modified.slice(0, 200), removed: removed.slice(0, 200), counts: { added: added.length, modified: modified.length, removed: removed.length } };
  }
  load(root) {
    const k = this.key(root);
    if (!this.cache.has(k)) this.cache.set(k, U.safeJson ? U.safeJson(this.indexFile(root), null) : this._read(this.indexFile(root)));
    return this.cache.get(k);
  }
  _read(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
  _write(p, data) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8'); }

  async index(root, incremental = true) {
    root = path.resolve(String(root || ''));
    if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) return { ok: false, error: 'Папку проєкту не знайдено' };
    if (this.indexing.has(root)) return { ok: false, error: 'Індексація вже виконується' };
    this.indexing.add(root);
    try {
      this.emit({ type: 'brain', level: 'info', msg: `Індексація: ${path.basename(root)}` });
      const old = incremental ? this.load(root) : null;
      const idx = old && old.files?.length ? Scanner.applyIncremental(old, root) : await Scanner.buildIndex(root, p => this.emit({ type: 'brain', level: 'info', msg: `Скановано ${p.scanned}/${p.total}` }));
      idx.root = root; idx.updatedAt = U.now();
      this._write(this.indexFile(root), idx);
      this.cache.set(this.key(root), idx);
      this.emit({ type: 'brain', level: 'info', msg: `Індекс готовий: ${idx.fileCount} файлів` });
      return { ok: true, index: this.summary(root) };
    } catch (e) {
      this.emit({ type: 'brain', level: 'error', msg: 'Помилка індексації: ' + e.message });
      return { ok: false, error: e.message };
    } finally { this.indexing.delete(root); }
  }
  summary(root) {
    const idx = this.load(root);
    if (!idx) return null;
    return { root: idx.root, updatedAt: idx.updatedAt, fileCount: idx.fileCount, types: idx.types, languages: idx.languages, configs: idx.configs, entrypoints: idx.entrypoints, tests: idx.tests.length };
  }
  map(root, limit = 600) {
    const idx = this.load(root);
    if (!idx) return { ok: false, error: 'Проєкт ще не проіндексовано' };
    return { ok: true, root: idx.root, summary: this.summary(root), files: idx.files.slice(0, limit).map(f => ({ rel: f.rel, lang: f.lang, size: f.size, lines: f.lines, symbols: f.symbols?.slice(0, 8) || [], imports: f.imports?.slice(0, 6) || [], test: U.detectTests(f.rel) })) };
  }
  file(root, rel) {
    const idx = this.load(root); const f = idx?.files.find(x => x.rel === rel);
    return f || null;
  }

  // ---------- memory
  memory(root) { try { return JSON.parse(fs.readFileSync(this.memoryFile(root), 'utf8')); } catch { return { items: [] }; } }
  saveMemory(root, mem) { this._write(this.memoryFile(root), mem); }
  addMemory(root, item) {
    const mem = this.memory(root);
    const key = U.sha256(`${item.type || 'note'}:${item.title || ''}`.toLowerCase());
    const existing = mem.items.find(i => i.key === key);
    if (existing) {
      existing.content = String(item.content || existing.content).slice(0, 4000);
      existing.priority = Number(item.priority ?? existing.priority ?? 3);
      existing.updatedAt = U.now(); existing.hits = (existing.hits || 0) + 1;
      this.saveMemory(root, mem); return { ok: true, updated: true, item: existing };
    }
    const rec = {
      id: U.uid('mem'), key, type: item.type || 'note', title: String(item.title || 'Запис').slice(0, 160),
      content: String(item.content || '').slice(0, 4000), priority: Number(item.priority ?? 3),
      source: item.source || 'system', tags: item.tags || [], createdAt: U.now(), updatedAt: U.now(), hits: 0
    };
    mem.items.push(rec);
    mem.items.sort((a, b) => (b.priority - a.priority) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    if (mem.items.length > 400) mem.items.length = 400;
    this.saveMemory(root, mem); return { ok: true, updated: false, item: rec };
  }
  updateMemory(root, id, patch) {
    const mem = this.memory(root); const i = mem.items.findIndex(x => x.id === id);
    if (i < 0) return { ok: false, error: 'Запис не знайдено' };
    mem.items[i] = { ...mem.items[i], ...patch, updatedAt: U.now() }; this.saveMemory(root, mem);
    return { ok: true, item: mem.items[i] };
  }
  deleteMemory(root, id) {
    const mem = this.memory(root); const next = mem.items.filter(x => x.id !== id);
    if (next.length === mem.items.length) return { ok: false, error: 'Запис не знайдено' };
    this.saveMemory(root, { ...mem, items: next }); return { ok: true };
  }

  // ---------- hybrid search (text + symbols + optional embedding hook)
  search(root, query, limit = 12) {
    const idx = this.load(root);
    if (!idx) return { ok: false, error: 'Проєкт ще не проіндексовано' };
    const q = String(query || '').toLowerCase().trim();
    if (!q) return { ok: true, results: [], engine: 'empty' };
    const terms = [...new Set(q.split(/[^\p{L}\p{N}_]+/u).filter(t => t.length > 1))].slice(0, 12);
    const results = [];
    for (const f of idx.files) {
      let score = 0; const reasons = [];
      const rel = f.rel.toLowerCase();
      for (const t of terms) {
        if (rel.includes(t)) { score += 6; reasons.push(`шлях:${t}`); }
        const syms = (f.symbols || []).map(s => String(s.name).toLowerCase());
        if (syms.some(s => s.includes(t))) { score += 8; reasons.push(`символ:${t}`); }
        const imps = (f.imports || []).map(s => s.toLowerCase());
        if (imps.some(s => s.includes(t))) { score += 3; reasons.push(`імпорт:${t}`); }
        if (f.lang?.toLowerCase().includes(t)) { score += 2; reasons.push('мова'); }
      }
      if (!score) continue;
      const text = U.safeText(path.join(idx.root, f.rel), 200000);
      if (text) {
        const lower = text.toLowerCase();
        for (const t of terms) {
          const at = lower.indexOf(t);
          if (at >= 0) { score += 2; }
        }
      }
      // Semantic hook: providers can inject window/global mhEmbed(text) -> number[]; cosine against query vector.
      if (typeof globalThis.mhEmbed === 'function') {
        try {
          const qv = globalThis.mhEmbed(q), fv = globalThis.mhEmbed(rel + ' ' + (f.symbols || []).map(s => s.name).join(' '));
          const dot = qv.reduce((a, v, i) => a + v * (fv[i] || 0), 0);
          score += Math.max(0, dot) * 10; reasons.push('semantic');
        } catch {}
      }
      results.push({ rel: f.rel, lang: f.lang, score: Math.round(score), reasons: [...new Set(reasons)].slice(0, 5), symbols: (f.symbols || []).filter(s => terms.some(t => s.name.toLowerCase().includes(t))).slice(0, 5) });
    }
    results.sort((a, b) => b.score - a.score);
    const memHits = this.memory(root).items.filter(m => terms.some(t => (m.title + m.content).toLowerCase().includes(t))).slice(0, 5);
    return { ok: true, engine: typeof globalThis.mhEmbed === 'function' ? 'hybrid' : 'text+symbols', results: results.slice(0, limit), memory: memHits, query: q };
  }

  // ---------- dependency intelligence
  dependencies(root) {
    const idx = this.load(root);
    if (!idx) return { ok: false, error: 'Проєкт ще не проіндексовано' };
    const graph = {};
    const byName = new Map();
    for (const f of idx.files) {
      byName.set(path.basename(f.rel).toLowerCase(), f.rel);
      byName.set(f.rel.replace(/\.[^.]+$/, '').toLowerCase(), f.rel);
    }
    for (const f of idx.files) {
      const deps = new Set();
      for (const imp of f.imports || []) {
        const clean = imp.replace(/^\.\.?\//, '').replace(/\.[^.]+$/, '').toLowerCase();
        for (const [name, rel] of byName) {
          if (rel === f.rel) continue;
          if (name === clean || name.endsWith('/' + clean) || clean.endsWith('/' + name)) deps.add(rel);
        }
      }
      graph[f.rel] = [...deps].slice(0, 60);
    }
    return { ok: true, graph };
  }
  impact(root, rel) {
    const dep = this.dependencies(root);
    if (!dep.ok) return dep;
    const reverse = {};
    for (const [file, deps] of Object.entries(dep.graph)) for (const d of deps) (reverse[d] ||= []).push(file);
    const queue = [rel], seen = new Set([rel]), levels = [];
    for (let depth = 0; depth < 3 && queue.length; depth++) {
      const next = [];
      for (const f of queue) for (const r of reverse[f] || []) if (!seen.has(r)) { seen.add(r); next.push(r); }
      if (next.length) levels.push(next);
      queue.push(...next);
    }
    const idx = this.load(root);
    const tests = (idx?.tests || []).filter(t => levels.flat().some(f => t.toLowerCase().includes(path.basename(f).toLowerCase().replace(/\.[^.]+$/, ''))));
    return { ok: true, file: rel, affected: levels, direct: levels[0] || [], tests: [...new Set(tests)].slice(0, 20), dependentsCount: seen.size - 1 };
  }
  context(root, files = [], query = '') {
    const parts = [];
    const summary = this.summary(root);
    if (summary) parts.push(`Project: ${summary.root}\nType: ${summary.types.join(', ')}\nLanguages: ${Object.keys(summary.languages).slice(0, 8).join(', ')}\nFiles: ${summary.fileCount}`);
    const mem = this.memory(root).items.slice(0, 12);
    if (mem.length) parts.push('Project memory:\n' + mem.map(m => `- [${m.type}] ${m.title}: ${m.content.slice(0, 300)}`).join('\n'));
    for (const rel of files.slice(0, 10)) {
      const rec = this.file(root, rel);
      if (rec) parts.push(`File ${rel} (${rec.lang}): symbols: ${(rec.symbols || []).map(s => s.name).slice(0, 25).join(', ')}; imports: ${(rec.imports || []).slice(0, 15).join(', ')}`);
      const imp = this.impact(root, rel);
      if (imp.ok && imp.direct.length) parts.push(`Affected by ${rel}: ${imp.direct.slice(0, 10).join(', ')}`);
    }
    if (query) { const s = this.search(root, query, 6); if (s.ok && s.results.length) parts.push('Relevant code:\n' + s.results.map(r => `- ${r.rel} (${r.score}): ${r.reasons.join(', ')}`).join('\n')); }
    return parts.join('\n\n').slice(0, 12000);
  }
}

module.exports = { ProjectBrain };
