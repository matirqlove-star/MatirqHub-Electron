'use strict';
const path = require('path');

const SIGNATURES = [
  { engine: 'Unity', markers: ['ProjectSettings/ProjectVersion.txt', 'ProjectSettings/ProjectSettings.asset', 'Assets'], exts: ['.unity', '.prefab', '.meta', '.asset'] },
  { engine: 'Unreal Engine', markers: ['Config/DefaultEngine.ini', 'Binaries'], exts: ['.uproject', '.uasset', '.umap'] },
  { engine: 'Godot', markers: ['project.godot'], exts: ['.tscn', '.tres', '.gd'] },
  { engine: 'GameMaker', markers: ['gameproject.yyp'], exts: ['.yy', '.gml', '.yyp'] },
  { engine: 'Source / Valve', markers: ['gameinfo.txt'], exts: ['.vmt', '.vmf', '.bsp'] },
  { engine: 'Construct', markers: ['*.c3p'], exts: ['.c3p'] },
  { engine: 'RPG Maker', markers: ['Game.ini', 'System.json'], exts: ['.rpgproject'] },
  { engine: 'CryEngine', markers: ['*.cryproject'], exts: ['.cryproject'] },
  { engine: 'Bevy / Rust', markers: ['Cargo.toml'], exts: ['.rs'] },
  { engine: 'Custom / C++', markers: ['CMakeLists.txt', 'Makefile'], exts: ['.cpp', '.h'] }
];

function detectEngine(root, relFiles = []) {
  const rel = relFiles.map(f => String(f).replace(/\\/g, '/'));
  const lower = rel.map(f => f.toLowerCase());
  const results = [];
  for (const sig of SIGNATURES) {
    let score = 0; const evidence = [];
    for (const m of sig.markers) {
      if (m.startsWith('*')) {
        const hit = lower.find(f => path.basename(f).endsWith(m.slice(1).toLowerCase()));
        if (hit) { score += 4; evidence.push(hit); }
      } else if (lower.includes(m.toLowerCase()) || lower.some(f => f.startsWith(m.toLowerCase() + '/'))) { score += 5; evidence.push(m); }
    }
    let extHits = 0;
    for (const f of lower) if (sig.exts.some(e => f.endsWith(e))) extHits++;
    if (extHits) { score += Math.min(6, Math.ceil(extHits / 4)); evidence.push(`${extHits} × ${sig.exts.slice(0, 3).join('/')}`); }
    if (score) results.push({ engine: sig.engine, score, evidence: [...new Set(evidence)].slice(0, 8) });
  }
  results.sort((a, b) => b.score - a.score);
  const best = results[0];
  return {
    engine: best ? best.engine : 'Unknown / custom',
    confidence: best ? Math.min(95, 40 + best.score * 5) : 10,
    candidates: results.slice(0, 4),
    evidence: best ? best.evidence : []
  };
}

const PLATFORM_HINTS = [
  ['Android', ['AndroidManifest.xml', 'gradlew', 'build.gradle', 'jni/']],
  ['Windows', ['*.exe', '*.dll', 'win32/']],
  ['Linux', ['*.so', 'Makefile', 'CMakeLists.txt']],
  ['Web', ['index.html', 'wasm', 'js/']],
  ['iOS', ['*.xcodeproj', 'Info.plist']]
];
function detectPlatforms(relFiles = []) {
  const lower = relFiles.map(f => String(f).toLowerCase().replace(/\\/g, '/'));
  return PLATFORM_HINTS.map(([name, marks]) => {
    const hits = marks.filter(m => m.startsWith('*') ? lower.some(f => f.endsWith(m.slice(1))) : lower.some(f => f.includes(m)));
    return { name, detected: hits.length > 0, evidence: hits.slice(0, 4) };
  });
}

module.exports = { detectEngine, detectPlatforms };
