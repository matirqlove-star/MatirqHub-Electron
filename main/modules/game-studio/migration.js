'use strict';
const fs = require('fs');
const path = require('path');

const MAPS = {
  'Unity→Godot': [
    { system: 'Сцени (.unity → .tscn)', confidence: 'manual', action: 'Потрібна реконструкція вузлів у Godot' },
    { system: 'Матеріали (.mat → .tres)', confidence: 'partial', action: 'Перенести текстури, перестворити ShaderMaterial' },
    { system: 'C# скрипти (.cs → .gd)', confidence: 'manual', action: 'Переписати логіку GDScript/C# через Godot Mono' },
    { system: 'Фізика', confidence: 'partial', action: 'Rigidbody/Collider → RigidBody2D/3D + CollisionShape' },
    { system: 'Анімації (.anim → .tres)', confidence: 'partial', action: 'Імпорт через AnimationPlayer' },
    { system: 'Текстури/Моделі/Аудіо', confidence: 'auto', action: 'Копіювання сумісних форматів (PNG/JPG/FBX/GLTF/WAV/OGG)' }
  ],
  'Unreal→Godot': [
    { system: 'Blueprints → GDScript', confidence: 'manual', action: 'Логіку потрібно переписати вручну' },
    { system: 'uasset/umap', confidence: 'unsupported', action: 'Прямий імпорт не підтримується; експорт через Unreal' },
    { system: 'Матеріали/шейдери', confidence: 'manual', action: 'Перестворити Godot ShaderMaterial' },
    { system: 'Текстури/Моделі/Аудіо', confidence: 'partial', action: 'Після експорту в FBX/GLTF/PNG/OGG' }
  ],
  'Godot→Unity': [
    { system: 'Сцени (.tscn → .unity)', confidence: 'manual', action: 'Реконструкція префабів' },
    { system: 'GDScript → C#', confidence: 'manual', action: 'Переписати логіку' },
    { system: 'Ресурси (.tres)', confidence: 'partial', action: 'Створити ScriptableObject/Material' },
    { system: 'Текстури/Моделі/Аудіо', confidence: 'auto', action: 'Копіювання сумісних файлів' }
  ]
};
const COPY_EXTS = new Set(['png', 'jpg', 'jpeg', 'dds', 'tga', 'fbx', 'obj', 'gltf', 'glb', 'wav', 'ogg', 'mp3']);

function analyzeMigration(scan, from, to) {
  if (!scan?.ok) return { ok: false, error: 'Спочатку проскануйте проєкт' };
  const key = `${from}→${to}`;
  const mapping = MAPS[key];
  const extCount = {};
  for (const f of scan.files || []) extCount[f.ext] = (extCount[f.ext] || 0) + 1;
  const systems = [
    { name: 'Сцени', count: (extCount.unity || 0) + (extCount.tscn || 0) + (extCount.umap || 0) + (extCount.yy || 0) },
    { name: 'Матеріали', count: (extCount.mat || 0) + (extCount.tres || 0) },
    { name: 'Скрипти', count: scan.counts?.script || 0 },
    { name: 'Фізика', count: (extCount.physicsmat || 0) + (extCount.tres || 0) },
    { name: 'Анімації', count: (extCount.anim || 0) + (extCount.tres || 0) },
    { name: 'Ресурси для копіювання', count: [...COPY_EXTS].reduce((a, e) => a + (extCount[e] || 0), 0) }
  ];
  const items = (mapping || []).map(m => ({ ...m, status: m.confidence === 'auto' ? 'ready' : m.confidence === 'unsupported' ? 'blocked' : 'manual' }));
  const ready = items.filter(i => i.status === 'ready').length;
  return {
    ok: true, from, to, key, knownPair: !!mapping, systems, items,
    progress: items.length ? Math.round(ready / items.length * 100) : 0,
    note: mapping ? 'Карта відповідності для цього напрямку існує. Автоматично переносяться тільки сумісні ресурси.' : 'Немає перевіреної карти для цього напрямку — потрібна ручна оцінка.'
  };
}
function migrationPlan(analysis) {
  if (!analysis?.ok) return { ok: false, error: 'Немає аналізу' };
  return {
    ok: true,
    tasks: analysis.items.map((it, i) => ({
      id: `mig_${i}`, title: it.system, description: it.action,
      role: it.status === 'ready' ? 'developer' : it.status === 'blocked' ? 'architect' : 'developer',
      status: it.status === 'ready' ? 'ready' : 'manual',
      confidence: it.confidence
    }))
  };
}
function copyCompatibleAssets(root, dest, cap = 1000) {
  if (!fs.existsSync(root)) return { ok: false, error: 'Папку не знайдено' };
  fs.mkdirSync(dest, { recursive: true });
  let n = 0; const skipped = [];
  const walk = (d, rel = '') => {
    if (n >= cap) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (n >= cap) return;
      const p = path.join(d, e.name); const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) { if (!/node_modules|\.git|build|dist/i.test(e.name)) walk(p, r); }
      else if (e.isFile()) {
        const ext = path.extname(e.name).slice(1).toLowerCase();
        if (!COPY_EXTS.has(ext)) { skipped.push(r); continue; }
        try { fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true }); fs.copyFileSync(p, path.join(dest, r)); n++; } catch {}
      }
    }
  };
  walk(root);
  return { ok: true, copied: n, skipped: skipped.length, dest };
}

module.exports = { MAPS, analyzeMigration, migrationPlan, copyCompatibleAssets };
