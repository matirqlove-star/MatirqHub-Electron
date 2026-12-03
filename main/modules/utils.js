'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'target', 'bin', 'obj',
  '__pycache__', '.venv', 'venv', 'env', 'cache', '.cache', '.next', '.nuxt', '.gradle',
  '.idea', '.vscode', 'coverage', '.pytest_cache', 'steamapps', 'SteamApps', '.DS_Store',
  'matirqhub-backups', '.matirqhub'
]);
const TEXT_EXT = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'rs', 'go', 'java', 'cs', 'cpp', 'cc', 'c', 'h', 'hpp',
  'json', 'md', 'txt', 'yml', 'yaml', 'toml', 'xml', 'html', 'htm', 'css', 'scss', 'sh', 'ps1', 'bat',
  'sql', 'lua', 'php', 'rb', 'vue', 'svelte', 'gradle', 'ini', 'cfg', 'conf', 'env', 'gitignore', 'dockerfile'
]);

function now() { return new Date().toISOString(); }
function uid(prefix = 'id') { return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`; }
function stripAnsi(s) { return String(s || '').replace(/\x1b\[[0-9;]*m/g, ''); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function fileHash(file) {
  try {
    const st = fs.statSync(file);
    const h = crypto.createHash('sha256');
    h.update(path.basename(file)).update(String(st.size)).update(String(st.mtimeMs));
    return h.digest('hex');
  } catch { return ''; }
}
function contentHash(text) { return sha256(String(text || '')); }
function isInside(root, target) {
  try {
    const r = path.resolve(root).toLowerCase().replace(/[\\/]+$/, '');
    const t = path.resolve(target).toLowerCase();
    return t === r || t.startsWith(r + path.sep.toLowerCase());
  } catch { return false; }
}
function safeText(file, maxBytes = 512 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}
function extOf(file) { return path.extname(file).slice(1).toLowerCase() || path.basename(file).toLowerCase(); }
function langOf(ext) {
  const m = {
    js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
    py: 'Python', rs: 'Rust', go: 'Go', java: 'Java', cs: 'C#', cpp: 'C++', cc: 'C++', c: 'C', h: 'C/C++', hpp: 'C++',
    json: 'JSON', md: 'Markdown', yml: 'YAML', yaml: 'YAML', toml: 'TOML', xml: 'XML', html: 'HTML', css: 'CSS',
    scss: 'SCSS', sh: 'Shell', ps1: 'PowerShell', bat: 'Batch', sql: 'SQL', lua: 'Lua', php: 'PHP', rb: 'Ruby',
    vue: 'Vue', svelte: 'Svelte', gradle: 'Gradle', ini: 'INI'
  };
  return m[ext] || (ext ? ext.toUpperCase() : 'Other');
}

// Async, bounded recursive walk. Never throws on individual entries.
async function walk(root, opts = {}) {
  const { maxFiles = 4000, maxDepth = 9, ignore = IGNORE_DIRS } = opts;
  const out = [];
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && out.length < maxFiles) {
    const { dir, depth } = stack.pop();
    if (depth > maxDepth) continue;
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!ignore.has(e.name) && !e.name.startsWith('.')) stack.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile()) {
        out.push(full);
      }
    }
  }
  return out;
}

// Lightweight, dependency-free symbol/import extraction. Real enough for indexing and impact analysis.
function extractSymbols(text, ext) {
  const imports = [];
  const symbols = [];
  const lines = String(text || '').split(/\r?\n/);
  const importRe = /^\s*(?:import\s+(?:[\w*{},\s$]+from\s+)?['"]([^'"]+)['"]|const\s+[\w{}\s,$]+\s*=\s*require\(['"]([^'"]+)['"]\)|from\s+['"]([^'"]+)['"]\s+import|#include\s+[<"]([^>"]+)[>"]|use\s+[\w:{}]+\s*;)/;
  const symbolRe = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|enum|struct|def|pub\s+fn|fn)\s+([A-Za-z_$][\w$]*)|^\s*(?:public|private|protected|static|final|virtual|override|\s)*[\w<>\[\],\s]+\s+([A-Za-z_$][\w$]*)\s*\(/;
  for (let i = 0; i < lines.length && i < 4000; i++) {
    const line = lines[i];
    const im = line.match(importRe);
    if (im) imports.push(im[1] || im[2] || im[3] || im[4] || '');
    const sm = line.match(symbolRe);
    if (sm) symbols.push({ name: sm[1] || sm[2], line: i + 1 });
    if (symbols.length >= 250) break;
  }
  return { imports: [...new Set(imports.filter(Boolean))].slice(0, 120), symbols: symbols.slice(0, 250) };
}

function detectTests(rel) {
  return /(^|\/)(test|tests|spec|specs|__tests__|unit|e2e)(\/|$)|(^|\/)[^/]*\.(test|spec)\.[^/]+$/i.test(rel);
}
function detectEntry(rel) {
  return /(^|\/)(main|index|app|server)\.(js|mjs|cjs|ts|py|rs|go|cs|java)$/i.test(rel) || /src\/(main|index)\./i.test(rel);
}

module.exports = {
  IGNORE_DIRS, TEXT_EXT, now, uid, stripAnsi, sha256, fileHash, contentHash, isInside,
  safeText, extOf, langOf, walk, extractSymbols, detectTests, detectEntry
};
