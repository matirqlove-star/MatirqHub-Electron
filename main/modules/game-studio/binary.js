'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const u16 = (b, o, le = true) => o + 2 <= b.length ? (le ? b.readUInt16LE(o) : b.readUInt16BE(o)) : 0;
const u32 = (b, o, le = true) => o + 4 <= b.length ? (le ? b.readUInt32LE(o) : b.readUInt32BE(o)) : 0;
const cstr = (b, o, max = 200) => {
  if (o < 0 || o >= b.length) return '';
  let s = '';
  for (let i = o; i < Math.min(b.length, o + max); i++) { if (b[i] === 0) break; s += String.fromCharCode(b[i]); }
  return s;
};

function entropy(sample) {
  if (!sample.length) return 0;
  const counts = new Array(256).fill(0);
  for (const v of sample) counts[v]++;
  let h = 0;
  for (const c of counts) if (c) { const p = c / sample.length; h -= p * Math.log2(p); }
  return Math.round(h * 100) / 100;
}
function stringsOf(buf, min = 5, cap = 250) {
  const text = buf.subarray(0, Math.min(buf.length, 2 * 1024 * 1024)).toString('latin1');
  const out = [];
  const re = /[\x20-\x7e]{5,}/g; let m;
  while ((m = re.exec(text)) && out.length < cap) out.push({ offset: m.index, value: m[0].slice(0, 300) });
  return out;
}

function parsePE(b) {
  if (b.length < 64 || b.toString('ascii', 0, 2) !== 'MZ') return null;
  const pe = u32(b, 0x3c);
  if (pe + 24 > b.length || b.toString('ascii', pe, pe + 4) !== 'PE\0\0') return null;
  const machine = u16(b, pe + 4), nsec = u16(b, pe + 6), stamp = u32(b, pe + 8);
  const optSize = u16(b, pe + 20), opt = pe + 24, magic = u16(b, opt);
  const is64 = magic === 0x20b;
  const arch = machine === 0x8664 ? 'x86-64' : machine === 0x14c ? 'x86' : machine === 0xaa64 ? 'ARM64' : machine === 0x1c4 ? 'ARM' : `0x${machine.toString(16)}`;
  const dd = opt + (is64 ? 112 : 96);
  const nrva = u32(b, opt + (is64 ? 108 : 92));
  const sections = [];
  let so = opt + optSize;
  for (let i = 0; i < Math.min(nsec, 96) && so + 40 <= b.length; i++, so += 40) {
    sections.push({ name: cstr(b, so, 8), virtualSize: u32(b, so + 8), virtualAddress: u32(b, so + 12), rawSize: u32(b, so + 16), rawOffset: u32(b, so + 20) });
  }
  const rva2off = (rva) => {
    for (const s of sections) if (rva >= s.virtualAddress && rva < s.virtualAddress + Math.max(s.virtualSize, s.rawSize)) return s.rawOffset + (rva - s.virtualAddress);
    return null;
  };
  const imports = [];
  if (nrva > 1) {
    const iRva = u32(b, dd + 8), iSize = u32(b, dd + 12);
    let o = rva2off(iRva);
    for (let n = 0; o != null && o + 20 <= b.length && n < 80 && (!iSize || n * 20 < iSize); n++, o += 20) {
      const nameRva = u32(b, o + 12); if (!nameRva) break;
      const no = rva2off(nameRva);
      if (no != null) imports.push(cstr(b, no, 160));
    }
  }
  const exports = [];
  if (nrva > 0) {
    const eRva = u32(b, dd), eSize = u32(b, dd + 4);
    const o = rva2off(eRva);
    if (o != null && o + 40 <= b.length) {
      const nfunc = u32(b, o + 20), nnames = u32(b, o + 24);
      const namesRva = u32(b, o + 32); const no = rva2off(namesRva);
      if (no != null) for (let i = 0; i < Math.min(nnames, nfunc, 100); i++) {
        const r = u32(b, no + i * 4); const s = rva2off(r);
        if (s != null) exports.push(cstr(b, s, 160));
      }
      if (!eSize) {}
    }
  }
  return { format: 'PE', arch, bitness: is64 ? 64 : 32, sections, imports: [...new Set(imports)].filter(Boolean), exports: [...new Set(exports)].filter(Boolean), timestamp: new Date(stamp * 1000).toISOString(), subsystem: u16(b, opt + (is64 ? 68 : 68)) };
}
function parseELF(b) {
  if (b.length < 20 || b.toString('hex', 0, 4) !== '7f454c46') return null;
  const cls = b[4] === 2 ? 64 : 32, le = b[5] !== 2;
  const type = u16(b, 16, le), machine = u16(b, 18, le);
  const arch = machine === 62 ? 'x86-64' : machine === 3 ? 'x86' : machine === 183 ? 'AArch64' : machine === 40 ? 'ARM' : `0x${machine.toString(16)}`;
  return { format: 'ELF', arch, bitness: cls, type, sections: [], imports: [], exports: [], note: 'IMPORT/EXPORT table parsing requires full ELF section headers (not included in lightweight mode)' };
}
function parseMachO(b) {
  const m = b.toString('hex', 0, 4);
  if (!['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe'].includes(m)) return null;
  const is64 = m === 'feedfacf' || m === 'cffaedfe';
  return { format: 'Mach-O', arch: is64 ? '64-bit' : '32-bit', bitness: is64 ? 64 : 32, sections: [], imports: [], exports: [] };
}
function parseZip(b) {
  if (b.length < 4 || b.toString('ascii', 0, 2) !== 'PK') return null;
  let eocd = -1;
  const start = Math.max(0, b.length - 66000);
  for (let i = b.length - 22; i >= start; i--) { if (b.toString('ascii', i, i + 4) === 'PK\x05\x06') { eocd = i; break; } }
  if (eocd < 0) return null;
  const count = u16(b, eocd + 10, true), cdOff = u32(b, eocd + 16, true);
  const entries = []; let o = cdOff;
  for (let i = 0; i < Math.min(count, 3000) && o + 46 <= b.length; i++) {
    if (b.toString('ascii', o, o + 4) !== 'PK\x01\x02') break;
    const nl = u16(b, o + 28, true), el = u16(b, o + 30, true), cl = u16(b, o + 32, true);
    const name = b.toString('utf8', o + 46, o + 46 + nl);
    entries.push({ name, size: u32(b, o + 24, true), compressed: u32(b, o + 20, true) });
    o += 46 + nl + el + cl;
  }
  const abis = [...new Set(entries.filter(e => e.name.startsWith('lib/')).map(e => e.name.split('/')[1]).filter(Boolean))];
  return { format: b.toString('ascii', 0, 4) === 'PK\x03\x04' ? 'ZIP/APK/JAR' : 'ZIP', entries: entries.slice(0, 3000), count, abis, hasManifest: entries.some(e => /AndroidManifest\.xml$/i.test(e.name)), totalUncompressed: entries.reduce((a, e) => a + e.size, 0) };
}
function parseWasm(b) { return b.length >= 8 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d ? { format: 'WASM', version: u32(b, 4, true), sections: [], imports: [], exports: [] } : null; }

function analyzeBinary(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, error: 'Не є файлом' };
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(Math.min(st.size, 4 * 1024 * 1024));
    fs.readSync(fd, head, 0, head.length, 0); fs.closeSync(fd);
    const parsed = parsePE(head) || parseELF(head) || parseMachO(head) || parseZip(head) || parseWasm(head);
    return {
      ok: true, file, size: st.size, modified: st.mtimeMs,
      format: parsed?.format || 'Unknown', arch: parsed?.arch || 'unknown', bitness: parsed?.bitness || null,
      sections: parsed?.sections || [], imports: parsed?.imports || [], exports: parsed?.exports || [],
      apk: parsed?.entries ? { entries: parsed.entries, abis: parsed.abis, hasManifest: parsed.hasManifest, totalUncompressed: parsed.totalUncompressed } : null,
      strings: stringsOf(head), entropy: entropy(head.subarray(0, Math.min(head.length, 256 * 1024))),
      note: 'Файл лише читається. Жодні бінарні файли не запускаються.'
    };
  } catch (e) { return { ok: false, error: e.message }; }
}

// Ghidra integration via documented headless analyzer + generated post-script.
function ghidraPaths() {
  const found = [];
  const env = process.env.GHIDRA_INSTALL_DIR;
  if (env && fs.existsSync(env)) found.push(env);
  const candidates = ['C:\\ghidra', 'C:\\Program Files\\ghidra', 'D:\\ghidra', '/opt/ghidra', '/usr/local/ghidra'];
  for (const c of candidates) if (fs.existsSync(c)) found.push(c);
  const where = process.platform === 'win32' ? spawnSync('where', ['analyzeHeadless'], { encoding: 'utf8', timeout: 3000, windowsHide: true }) : spawnSync('which', ['analyzeHeadless'], { encoding: 'utf8', timeout: 3000 });
  const inPath = (where.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { installed: found.length > 0 || inPath.length > 0, installDirs: found, inPath };
}
async function ghidraAnalyze({ file, outputDir, timeoutMs = 240000 }) {
  const paths = ghidraPaths();
  if (!paths.installed) return { ok: false, error: 'Ghidra / analyzeHeadless не знайдено. Вкажіть GHIDRA_INSTALL_DIR або додайте analyzeHeadless у PATH.' };
  fs.mkdirSync(outputDir, { recursive: true });
  const scriptDir = path.join(outputDir, 'scripts'); fs.mkdirSync(scriptDir, { recursive: true });
  const outFile = path.join(outputDir, 'functions.json').replace(/\\/g, '/');
  const script = `# MatirqHub export script (Jython)\nimport json\nfrom ghidra.app.script import GhidraScript\nfm = currentProgram.getFunctionManager()\nfuncs = []\nfor f in fm.getFunctions(True):\n    funcs.append({'name': f.getName(), 'address': str(f.getEntryPoint()), 'size': int(f.getBody().getNumAddresses())})\n    if len(funcs) >= 5000: break\nstrs = []\ntry:\n    sm = currentProgram.getReferenceManager()\n    it = currentProgram.getMemory().getInitializedBlocks()\n    while it.hasNext() and len(strs) < 3000:\n        block = it.next()\n        try:\n            for s in getStrings(block.getStart(), block.getEnd(), 5):\n                strs.append(str(s))\n                if len(strs) >= 3000: break\n        except Exception: pass\nexcept Exception: pass\nexports = []\ntry:\n    em = currentProgram.getExternalManager()\n    names = em.getExternalNames()\n    while names.hasNext() and len(exports) < 2000:\n        exports.append(str(names.next()))\nexcept Exception: pass\nwith open(r'${outFile}', 'w') as fp:\n    json.dump({'functions': funcs, 'strings': strs, 'exports': exports}, fp)\nprintln('MatirqHub export done')\n`;
  const scriptPath = path.join(scriptDir, 'ExportMatirqInfo.py');
  fs.writeFileSync(scriptPath, script, 'utf8');
  const exe = paths.inPath[0] || path.join(paths.installDirs[0] || '', 'support', 'analyzeHeadless' + (process.platform === 'win32' ? '.bat' : ''));
  if (!fs.existsSync(exe) && !paths.inPath.length) return { ok: false, error: `analyzeHeadless не знайдено за шляхом ${exe}` };
  const projectDir = path.join(outputDir, 'ghidra-project'); fs.mkdirSync(projectDir, { recursive: true });
  const args = [projectDir, 'MatirqHub', '-import', file, '-scriptPath', scriptDir, '-postScript', 'ExportMatirqInfo.py', '-analysisTimeoutPerFile', String(Math.round(timeoutMs / 1000)), '-deleteProject'];
  return new Promise(resolve => {
    const c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    const timer = setTimeout(() => { try { c.kill(); } catch {} finish({ ok: false, error: 'Ghidra timeout', log: out.slice(-2000) }); }, timeoutMs);
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    c.stdout.on('data', d => out += d.toString());
    c.stderr.on('data', d => err += d.toString());
    c.on('error', e => finish({ ok: false, error: e.message }));
    c.on('close', code => {
      let data = null;
      try { data = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {}
      finish(data ? { ok: true, data, log: out.slice(-2000) } : { ok: false, error: err.slice(-800) || out.slice(-800) || `exit ${code}` });
    });
  });
}
function diffAnalyses(a, b) {
  const arr = (x) => Array.isArray(x) ? x : [];
  const set = (x) => new Set(arr(x).map(v => typeof v === 'string' ? v : JSON.stringify(v)));
  const sa = set(a?.functions), sb = set(b?.functions);
  const stringsA = set(a?.strings), stringsB = set(b?.strings);
  const impA = set(a?.imports), impB = set(b?.imports);
  const diff = (x, y) => ({ added: [...y].filter(v => !x.has(v)).slice(0, 300), removed: [...x].filter(v => !y.has(v)).slice(0, 300) });
  return {
    ok: true,
    functions: diff(sa, sb), strings: diff(stringsA, stringsB), imports: diff(impA, impB),
    counts: { functionsAdded: [...sb].filter(v => !sa.has(v)).length, functionsRemoved: [...sa].filter(v => !sb.has(v)).length }
  };
}

module.exports = { analyzeBinary, ghidraPaths, ghidraAnalyze, diffAnalyses, parsePE, parseELF, parseZip, entropy };
