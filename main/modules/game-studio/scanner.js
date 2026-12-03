'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const U = require('../utils');
const { detectEngine, detectPlatforms } = require('./engine-detect');

const GROUPS = {
  texture: ['png', 'jpg', 'jpeg', 'dds', 'tga', 'psd', 'bmp', 'exr', 'hdr', 'webp', 'ktx', 'astc'],
  model: ['fbx', 'obj', 'gltf', 'glb', 'blend', 'dae', '3ds', 'stl'],
  audio: ['wav', 'ogg', 'mp3', 'flac', 'aiff', 'wma'],
  video: ['mp4', 'mkv', 'avi', 'webm'],
  shader: ['shader', 'hlsl', 'glsl', 'cginc', 'wgsl', 'ush', 'usf', 'gdshader'],
  script: ['cs', 'js', 'ts', 'py', 'gd', 'lua', 'cpp', 'h', 'rs', 'go', 'java', 'gml'],
  scene: ['unity', 'prefab', 'tscn', 'umap', 'uasset', 'scene', 'yy'],
  archive: ['zip', 'pak', 'bundle', 'assetbundle', 'apk', 'tar', 'gz', '7z'],
  binary: ['exe', 'dll', 'so', 'dylib', 'bin', 'wasm']
};
const groupOf = (ext) => Object.keys(GROUPS).find(g => GROUPS[g].includes(ext)) || 'other';

function hashFile(file, cap = 8 * 1024 * 1024) {
  try {
    const st = fs.statSync(file);
    if (st.size > cap) return '';
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r'); const buf = Buffer.allocUnsafe(1024 * 1024); let read;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, read));
    fs.closeSync(fd); return h.digest('hex');
  } catch { return ''; }
}
function imageInfo(file, ext) {
  try {
    const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(64);
    const n = fs.readSync(fd, buf, 0, 64, 0); fs.closeSync(fd);
    if (n < 20) return null;
    if (ext === 'png' && buf.toString('ascii', 1, 4) === 'PNG') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if ((ext === 'jpg' || ext === 'jpeg') && buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 9 < n) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) return { w: buf.readUInt16BE(off + 7), h: buf.readUInt16BE(off + 5) };
        const len = buf.readUInt16BE(off + 2); if (len < 2) break; off += 2 + len;
      }
    }
    if (ext === 'dds' && buf.toString('ascii', 0, 4) === 'DDS ') return { w: buf.readUInt32LE(16), h: buf.readUInt32LE(12) };
    if (ext === 'tga' && n >= 18) return { w: buf.readUInt16LE(12), h: buf.readUInt16LE(14) };
  } catch {}
  return null;
}
function analyzeScript(text) {
  const lines = String(text || '').split(/\r?\n/);
  let todos = 0, loops = 0, longLines = 0, comments = 0;
  for (const line of lines) {
    if (/\b(TODO|FIXME|HACK|XXX)\b/i.test(line)) todos++;
    if (/^\s*(for|while|foreach|do)\s*[({]/.test(line)) loops++;
    if (line.length > 180) longLines++;
    if (/^\s*(\/\/|#|\/\*|\*)/.test(line)) comments++;
  }
  return { lines: lines.length, todos, loops, longLines, commentRatio: lines.length ? Math.round(comments / lines.length * 100) : 0 };
}

async function deepScan(root, opts = {}) {
  root = path.resolve(String(root || ''));
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) return { ok: false, error: 'Папку проєкту не знайдено' };
  const maxFiles = Math.max(200, Math.min(12000, Number(opts.maxFiles) || 6000));
  const onProgress = opts.onProgress || (() => {});
  const paths = await U.walk(root, { maxFiles, maxDepth: 12 });
  const files = [];
  const categoryBytes = {}; let totalBytes = 0; let scanned = 0;
  const textSamples = [];
  let sampleBytes = 0;
  for (const full of paths) {
    scanned++;
    if (scanned % 250 === 0) onProgress({ scanned, total: paths.length });
    let st; try { st = await fs.promises.stat(full); } catch { continue; }
    const rel = path.relative(root, full).replace(/\\/g, '/');
    const ext = U.extOf(full); const group = groupOf(ext);
    totalBytes += st.size; categoryBytes[group] = (categoryBytes[group] || 0) + st.size;
    const rec = { rel, ext, group, size: st.size, mtime: st.mtimeMs };
    if (['texture', 'model', 'audio', 'binary', 'archive'].includes(group)) {
      const hash = hashFile(full);
      rec.hash = hash;
      if (group === 'texture') rec.image = imageInfo(full, ext);
    }
    if (['script', 'shader', 'scene'].includes(group) && sampleBytes < 6 * 1024 * 1024) {
      const txt = U.safeText(full, 400 * 1024);
      if (txt != null) {
        sampleBytes += txt.length;
        rec.script = analyzeScript(txt);
        if (textSamples.length < 400) textSamples.push({ rel, text: txt });
      }
    }
    files.push(rec);
  }
  onProgress({ scanned: paths.length, total: paths.length });

  const heavy = [...files].sort((a, b) => b.size - a.size).slice(0, 40).map(f => ({ rel: f.rel, size: f.size, group: f.group, image: f.image || null }));
  const dupMap = new Map();
  for (const f of files) if (f.hash) { const arr = dupMap.get(f.hash) || []; arr.push(f.rel); dupMap.set(f.hash, arr); }
  const duplicates = [...dupMap.values()].filter(a => a.length > 1).slice(0, 60).map(a => ({ files: a, wasted: (files.find(f => f.rel === a[0])?.size || 0) * (a.length - 1) }))
    .sort((a, b) => b.wasted - a.wasted).slice(0, 30);

  const referenceBlob = textSamples.map(x => x.text).join('\n').toLowerCase();
  const unused = files.filter(f => ['texture', 'model', 'audio', 'shader'].includes(f.group))
    .filter(f => {
      const base = path.basename(f.rel, path.extname(f.rel)).toLowerCase();
      return base.length > 3 && !referenceBlob.includes(base);
    })
    .slice(0, 120).map(f => ({ rel: f.rel, size: f.size, group: f.group }));

  const bigTextures = files.filter(f => f.group === 'texture' && f.image && (f.image.w > 2048 || f.image.h > 2048)).slice(0, 60)
    .map(f => ({ rel: f.rel, w: f.image.w, h: f.image.h, size: f.size }));
  const heavyScripts = files.filter(f => f.script && (f.script.lines > 600 || f.script.loops > 25)).slice(0, 40)
    .map(f => ({ rel: f.rel, ...f.script }));
  const scriptTotals = files.reduce((a, f) => {
    if (f.script) { a.files++; a.lines += f.script.lines; a.todos += f.script.todos; a.loops += f.script.loops; }
    return a;
  }, { files: 0, lines: 0, todos: 0, loops: 0 });

  const deps = [];
  const pkg = files.find(f => f.rel.toLowerCase() === 'package.json');
  if (pkg) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(root, pkg.rel), 'utf8'));
      deps.push({ kind: 'npm', count: Object.keys(j.dependencies || {}).length + Object.keys(j.devDependencies || {}).length, items: Object.keys({ ...(j.dependencies || {}), ...(j.devDependencies || {}) }).slice(0, 40) });
    } catch {}
  }
  const cargo = files.find(f => f.rel.toLowerCase() === 'cargo.toml');
  if (cargo) deps.push({ kind: 'cargo', count: 0, items: (U.safeText(path.join(root, cargo.rel), 100000) || '').split(/\r?\n/).filter(l => /^\s*[\w-]+\s*=/.test(l)).slice(0, 40) });
  const req = files.find(f => f.rel.toLowerCase() === 'requirements.txt');
  if (req) deps.push({ kind: 'python', count: 0, items: (U.safeText(path.join(root, req.rel), 100000) || '').split(/\r?\n/).filter(Boolean).slice(0, 40) });

  const buildConfigs = files.filter(f => /(^|\/)(CMakeLists\.txt|Makefile|gradle\.properties|build\.gradle|tsconfig\.json|vite\.config|webpack\.config|AndroidManifest\.xml|ProjectVersion\.txt|project\.godot)(\.|$)/i.test(f.rel)).slice(0, 40).map(f => f.rel);
  const engine = detectEngine(root, files.map(f => f.rel));
  const platforms = detectPlatforms(files.map(f => f.rel));

  const counts = {}; for (const f of files) counts[f.group] = (counts[f.group] || 0) + 1;
  return {
    ok: true, root, scannedAt: new Date().toISOString(), fileCount: files.length, totalBytes,
    categoryBytes, counts, engine, platforms, deps, buildConfigs,
    heavy, duplicates, unused, bigTextures, heavyScripts, scriptTotals,
    files: files.slice(0, 3000)
  };
}

module.exports = { deepScan, imageInfo, groupOf, analyzeScript };
