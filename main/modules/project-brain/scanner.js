'use strict';
const fs = require('fs');
const path = require('path');
const U = require('../utils');

const TYPE_MARKERS = [
  ['Node.js / JavaScript', ['package.json']],
  ['Rust', ['Cargo.toml']],
  ['Python', ['pyproject.toml', 'requirements.txt', 'setup.py']],
  ['Go', ['go.mod']],
  ['.NET', ['*.csproj', '*.sln']],
  ['Java / Gradle', ['build.gradle', 'pom.xml']],
  ['Electron', ['electron-builder.json', 'package.json']],
  ['Unity', ['Assets', 'ProjectSettings']],
  ['Unreal', ['*.uproject']]
];

function projectType(files) {
  const names = files.map(f => path.basename(f).toLowerCase());
  const found = [];
  for (const [type, markers] of TYPE_MARKERS) {
    if (markers.some(m => m.includes('*') ? names.some(n => n.endsWith(m.slice(1))) : names.includes(m.toLowerCase()))) found.push(type);
  }
  return found.length ? [...new Set(found)] : ['Загальний проєкт'];
}

async function buildIndex(root, onProgress = () => {}) {
  root = path.resolve(String(root || ''));
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('Некоректна папка проєкту');
  const files = await U.walk(root, { maxFiles: 4000 });
  const records = [];
  const languages = {};
  let scanned = 0;
  for (const full of files) {
    scanned++;
    if (scanned % 150 === 0) onProgress({ scanned, total: files.length });
    let st;
    try { st = await fs.promises.stat(full); } catch { continue; }
    const rel = path.relative(root, full).replace(/\\/g, '/');
    const ext = U.extOf(full);
    if (!U.TEXT_EXT.has(ext)) {
      records.push({ rel, ext, lang: U.langOf(ext), size: st.size, mtime: st.mtimeMs, hash: U.fileHash(full), binary: true, symbols: [], imports: [], lines: 0 });
      continue;
    }
    const text = U.safeText(full);
    if (text == null) {
      records.push({ rel, ext, lang: U.langOf(ext), size: st.size, mtime: st.mtimeMs, hash: U.fileHash(full), binary: false, skipped: true, symbols: [], imports: [], lines: 0 });
      continue;
    }
    const parsed = U.extractSymbols(text, ext);
    const lang = U.langOf(ext);
    languages[lang] = (languages[lang] || 0) + 1;
    records.push({
      rel, ext, lang, size: st.size, mtime: st.mtimeMs, hash: U.contentHash(text),
      binary: false, skipped: false, lines: text.split(/\r?\n/).length,
      symbols: parsed.symbols, imports: parsed.imports
    });
  }
  const configs = records.filter(r => /^(package\.json|Cargo\.toml|pyproject\.toml|go\.mod|tsconfig\.json|vite\.config|webpack\.config|build\.gradle|pom\.xml|requirements\.txt|\.env\.example|dockerfile)$/i.test(path.basename(r.rel))).map(r => r.rel);
  const entrypoints = records.filter(r => U.detectEntry(r.rel)).map(r => r.rel).slice(0, 40);
  const tests = records.filter(r => U.detectTests(r.rel)).map(r => r.rel).slice(0, 200);
  onProgress({ scanned: files.length, total: files.length });
  return {
    root, version: 1, updatedAt: U.now(), fileCount: records.length,
    types: projectType(files), languages, configs, entrypoints, tests,
    files: records
  };
}

// Incremental update: re-read only changed/new files, keep annotations for unchanged, detect renames by hash.
function applyIncremental(oldIndex, newRoot) {
  newRoot = path.resolve(String(newRoot || oldIndex.root));
  if (!fs.existsSync(newRoot)) return oldIndex;
  const byRel = new Map(oldIndex.files.map(f => [f.rel, f]));
  const byHash = new Map(oldIndex.files.filter(f => f.hash).map(f => [f.hash, f]));
  const out = [];
  const current = [];
  const stack = [{ dir: newRoot, depth: 0 }];
  while (stack.length && current.length < 4000) {
    const { dir, depth } = stack.pop();
    if (depth > 9) continue;
    let entries;
    try { entries = fs.promises.readdir ? require('fs').readdirSync(dir, { withFileTypes: true }) : []; } catch { continue; }
    for (const e of entries) {
      if (current.length >= 4000) break;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!U.IGNORE_DIRS.has(e.name) && !e.name.startsWith('.')) stack.push({ dir: full, depth: depth + 1 }); }
      else if (e.isFile()) {
        const rel = path.relative(newRoot, full).replace(/\\/g, '/');
        const st = fs.statSync(full);
        current.push({ full, rel, ext: U.extOf(full), size: st.size, mtime: st.mtimeMs });
      }
    }
  }
  const currentRels = new Set(current.map(c => c.rel));
  for (const c of current) {
    const prev = byRel.get(c.rel);
    const signature = U.contentHash(String(c.size) + ':' + String(c.mtime));
    if (prev && (prev.sig === signature || prev.hash === U.fileHash(c.full))) {
      out.push({ ...prev, sig: signature }); continue;
    }
    const ext = c.ext;
    const text = U.TEXT_EXT.has(ext) ? U.safeText(c.full) : null;
    const parsed = text != null ? U.extractSymbols(text, ext) : { symbols: [], imports: [] };
    const hash = text != null ? U.contentHash(text) : U.fileHash(c.full);
    const renamed = !prev && byHash.get(hash) && !currentRels.has(byHash.get(hash).rel);
    const base = renamed ? { ...byHash.get(hash), rel: c.rel } : {};
    out.push({
      ...base, rel: c.rel, ext, lang: U.langOf(ext), size: c.size, mtime: c.mtime, hash,
      sig: signature, binary: text == null, skipped: text == null && U.TEXT_EXT.has(ext),
      lines: text != null ? text.split(/\r?\n/).length : (base.lines || 0),
      symbols: parsed.symbols, imports: parsed.imports,
      renamedFrom: renamed ? byHash.get(hash).rel : undefined
    });
  }
  const removed = [...byRel.keys()].filter(rel => !currentRels.has(rel));
  const languages = {};
  for (const r of out) if (!r.binary) languages[r.lang] = (languages[r.lang] || 0) + 1;
  return {
    ...oldIndex, root: newRoot, updatedAt: U.now(), fileCount: out.length,
    files: out, languages,
    configs: out.filter(r => /^(package\.json|Cargo\.toml|pyproject\.toml|go\.mod|tsconfig\.json|vite\.config|webpack\.config|build\.gradle|pom\.xml|requirements\.txt)$/i.test(path.basename(r.rel))).map(r => r.rel),
    entrypoints: out.filter(r => U.detectEntry(r.rel)).map(r => r.rel).slice(0, 40),
    tests: out.filter(r => U.detectTests(r.rel)).map(r => r.rel).slice(0, 200),
    lastRemoved: removed
  };
}

module.exports = { buildIndex, applyIncremental, projectType };
