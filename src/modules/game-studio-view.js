/* MatirqHub Game Studio — renderer views */
(function () {
  let H = null, api = null;
  const S = { scan: null, profile: 'Mid-Range PC', hw: null, before: null, after: null, mod: null, binA: null, binB: null, port: null, mig: null };
  const esc = s => H.esc(s);
  const mb = b => b > 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(1) + ' MB';
  const tbl = (head, rows) => `<table class="mh-table"><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const empty = t => `<div class="mh-empty">${esc(t)}</div>`;

  function init(helpers) { H = helpers; api = window.matirq; }

  /* ---------- 1. Optimization Studio */
  async function renderOptimization(c) {
    const root = H.state.settings.workDir || '';
    c.innerHTML = `<div class="page-head"><div><h1>Optimization Studio</h1><p>Глибокий аналіз гри та EXTREME OPTIMIZATION — реальні знахідки, без вигаданих FPS.</p></div></div>
      <div class="panel"><div class="mh-controls">
        <input id="optRoot" class="mh-root" value="${esc(root)}" placeholder="Папка ігрового проєкту">
        <button class="btn" id="optScan">🔍 Глибоке сканування</button>
        <select id="optProfile" class="mh-select"></select>
        <button class="btn ghost" id="optHw">🖥 Моє обладнання</button>
      </div><div id="optMsg" class="mh-msg"></div></div>
      <div id="optBody" style="margin-top:14px">${optBody()}</div>`;
    const ps = await api.studioProfiles().catch(() => ({ profiles: [] }));
    c.querySelector('#optProfile').innerHTML = (ps.profiles || []).map(p => `<option ${p === S.profile ? 'selected' : ''}>${esc(p)}</option>`).join('');
    c.querySelector('#optProfile').onchange = e => { S.profile = e.target.value; renderOptimization(c); };
    const msg = t => { c.querySelector('#optMsg').textContent = t; H.toast(t); };
    c.querySelector('#optScan').onclick = async () => {
      const r = await api.studioScan({ root: c.querySelector('#optRoot').value.trim() });
      msg(r.ok ? `Скановано файлів: ${r.fileCount}` : (r.error || 'Помилка'));
      S.scan = r.ok ? r : null; renderOptimization(c);
    };
    c.querySelector('#optHw').onclick = async () => {
      const r = await api.studioHardware({ screenInfo: { resolution: `${window.screen.width}×${window.screen.height}` } });
      S.hw = r.hardware;
      if (r.suggested) { S.profile = r.suggested; }
      msg(`CPU: ${r.hardware.cpu} · RAM: ${r.hardware.ramGB} GB · GPU: ${r.hardware.gpu}`);
      renderOptimization(c);
    };
  }
  function optBody() {
    const s = S.scan;
    if (!s) return empty('Натисніть «Глибоке сканування», щоб побачити реальні дані проєкту.');
    const catRows = Object.entries(s.categoryBytes || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => [esc(k), String(s.counts?.[k] || 0), mb(v)]);
    const heavyRows = (s.heavy || []).slice(0, 15).map(f => [esc(f.rel), esc(f.group), mb(f.size), f.image ? `${f.image.w}×${f.image.h}` : '—']);
    const dupRows = (s.duplicates || []).slice(0, 10).map(d => [esc(d.files[0]), String(d.files.length), mb(d.wasted)]);
    const unusedRows = (s.unused || []).slice(0, 10).map(f => [esc(f.rel), esc(f.group), mb(f.size)]);
    return `<div class="analytics-grid">
      <div class="stat-card"><div class="k">Движок</div><div class="v" style="font-size:16px">${esc(s.engine.engine)}</div><div class="s">up to ${s.engine.confidence}% · ${esc(s.engine.evidence.slice(0, 2).join(', '))}</div></div>
      <div class="stat-card"><div class="k">Файлів</div><div class="v">${s.fileCount}</div><div class="s">${mb(s.totalBytes)}</div></div>
      <div class="stat-card"><div class="k">Текстури >2K</div><div class="v">${(s.bigTextures || []).length}</div><div class="s">потребує перевірки</div></div>
      <div class="stat-card"><div class="k">Дублікати</div><div class="v">${(s.duplicates || []).length}</div><div class="s">груп файлів</div></div>
      <div class="stat-card"><div class="k">Важкі скрипти</div><div class="v">${(s.heavyScripts || []).length}</div><div class="s">${s.scriptTotals?.lines || 0} рядків</div></div>
      <div class="stat-card"><div class="k">Профіль</div><div class="v" style="font-size:16px">${esc(S.profile)}</div><div class="s">${S.hw ? `RAM ${S.hw.ramGB} GB` : 'обладнання не скановано'}</div></div>
    </div>
    <div class="panel-grid">
      <div class="panel"><h3>Категорії资源ів</h3>${tbl(['Тип', 'Файлів', 'Розмір'], catRows)}</div>
      <div class="panel"><h3>Engine Detection</h3><div class="mh-kv wide"><span>Движок</span><b>${esc(s.engine.engine)}</b><span>Впевненість</span><b>${s.engine.confidence}%</b></div><div class="mh-files">${s.engine.evidence.map(e => `<span>${esc(e)}</span>`).join('')}</div><h4>Кандидати</h4><div>${s.engine.candidates.map(x => `<div class="mh-ev">${esc(x.engine)} — ${x.score}</div>`).join('')}</div></div>
    </div>
    <div class="panel" style="margin-top:14px"><h3>EXTREME OPTIMIZATION — знахідки</h3><div id="optFindings"></div>
      <div class="mh-controls" style="margin-top:10px"><button class="btn" id="optAnalyze">⚙ Проаналізувати під профіль</button><button class="btn ghost" id="optBench">⏱ Benchmark (вказати команду)</button></div>
      <div id="optBenchForm"></div></div>
    <div class="panel-grid" style="margin-top:14px">
      <div class="panel"><h3>Найважчі файли</h3>${tbl(['Файл', 'Тип', 'Розмір', 'Зображення'], heavyRows)}</div>
      <div class="panel"><h3>Дублікати</h3>${dupRows.length ? tbl(['Файл', 'Копій', 'Марно'], dupRows) : empty('Не знайдено')}
        <h3 style="margin-top:12px">Можливо невикористані</h3>${unusedRows.length ? tbl(['Файл', 'Тип', 'Розмір'], unusedRows) : empty('Не знайдено')}</div>
    </div>
    <div class="panel" style="margin-top:14px"><h3>Benchmark BEFORE / AFTER</h3><div id="benchCompare">${benchTable()}</div></div>`;
  }
  function benchTable() {
    const rows = [['Average FPS', S.before?.metrics?.avgFps, S.after?.metrics?.avgFps], ['1% Low FPS', S.before?.metrics?.low1Fps, S.after?.metrics?.low1Fps], ['Frame time, ms', S.before?.metrics?.frameTimeMs, S.after?.metrics?.frameTimeMs], ['CPU %', S.before?.metrics?.cpuPct, S.after?.metrics?.cpuPct], ['GPU %', S.before?.metrics?.gpuPct, S.after?.metrics?.gpuPct], ['RAM MB', S.before?.metrics?.ramMB, S.after?.metrics?.ramMB], ['VRAM MB', S.before?.metrics?.vramMB, S.after?.metrics?.vramMB]];
    return tbl(['Метрика', 'BEFORE', 'AFTER'], rows.map(r => [esc(r[0]), r[1] == null ? '<span class="mh-dim">недоступно</span>' : String(r[1]), r[2] == null ? '<span class="mh-dim">недоступно</span>' : String(r[2])]));
  }
  async function bindOptBody(c) {
    const an = c.querySelector('#optAnalyze');
    if (an) an.onclick = async () => {
      const r = await api.studioOptimize({ root: (c.querySelector('#optRoot').value || '').trim(), profile: S.profile, hardware: S.hw });
      const box = c.querySelector('#optFindings');
      if (!r.ok) { box.innerHTML = empty(r.error || 'Помилка'); return; }
      const groups = {};
      for (const f of r.findings) (groups[f.category] ||= []).push(f);
      box.innerHTML = Object.entries(groups).map(([k, arr]) => `<h4>${esc(k)}</h4>${arr.map(f => `<div class="mh-finding ${esc(f.severity)}"><b>${esc(f.title)}</b><div>${esc(f.detail)}</div><div class="mh-dim">Дія: ${esc(f.action)} · вплив: ${esc(f.gain)}</div></div>`).join('')}`).join('') || empty('Проблем не виявлено');
    };
    const bb = c.querySelector('#optBench');
    if (bb) bb.onclick = () => {
      c.querySelector('#optBenchForm').innerHTML = `<div class="mh-controls" style="margin-top:10px"><input id="benchCmd" class="mh-root" placeholder="Команда бенчмарку (наприклад ./bench.exe)"><input id="benchArgs" class="mh-root" placeholder="Аргументи"><button class="btn" id="benchBefore">BEFORE</button><button class="btn ghost" id="benchAfter">AFTER</button></div>`;
      const run = async (which) => {
        const cmd = c.querySelector('#benchCmd').value.trim();
        if (!cmd) return H.toast('Вкажіть команду');
        H.modal('Запустити бенчмарк?', `<div style="font-size:13px;color:#cfd3e6;margin-top:8px">Буде виконано: <b>${esc(cmd)}</b>. Команда запускається лише з вашої явної згоди.</div>`, async () => {
          const r = await api.studioBenchmark({ cmd, args: c.querySelector('#benchArgs').value.trim().split(/\s+/).filter(Boolean), cwd: (c.querySelector('#optRoot').value || '').trim(), approved: true });
          const res = r.parsed || { metrics: {}, available: false };
          if (which === 'before') S.before = res; else S.after = res;
          c.querySelector('#benchCompare').innerHTML = benchTable() + `<div class="mh-dim">${res.available ? 'Метрики розпізнано з виводу команди.' : 'Метрик у виводі не знайдено — значення не вигадуються.'}${r.error ? ' ' + esc(r.error) : ''}</div>`;
          H.toast(res.available ? 'Метрики зчитано' : 'Метрики не знайдено у виводі');
        });
      };
      c.querySelector('#benchBefore').onclick = () => run('before');
      c.querySelector('#benchAfter').onclick = () => run('after');
    };
    await bindFirstFindings(c);
  }
  async function bindFirstFindings(c) {
    const r = await api.studioOptimize({ root: (c.querySelector('#optRoot').value || '').trim(), profile: S.profile, hardware: S.hw }).catch(() => null);
    if (r?.ok && c.querySelector('#optFindings')) {
      const groups = {}; for (const f of r.findings) (groups[f.category] ||= []).push(f);
      c.querySelector('#optFindings').innerHTML = Object.entries(groups).map(([k, arr]) => `<h4>${esc(k)}</h4>${arr.map(f => `<div class="mh-finding ${esc(f.severity)}"><b>${esc(f.title)}</b><div>${esc(f.detail)}</div><div class="mh-dim">Дія: ${esc(f.action)} · вплив: ${esc(f.gain)}</div></div>`).join('')}`).join('');
    }
  }

  /* ---------- 2. Modding Studio */
  async function renderModding(c) {
    const list = await api.modList().catch(() => ({ mods: [] }));
    c.innerHTML = `<div class="page-head"><div><h1>Modding Studio</h1><p>Створення, сумісність, резервні копії та порядок завантаження модифікацій.</p></div></div>
      <div class="panel"><div class="mh-controls">
        <input id="modName" class="mh-root" placeholder="Назва нового моду">
        <input id="modGame" class="mh-root" placeholder="Цільова гра">
        <button class="btn" id="modCreate">+ Створити мод</button>
        <button class="btn ghost" id="modImport">📥 Імпорт з папки</button>
        <button class="btn ghost" id="modCompat">✓ Перевірити сумісність</button>
        <button class="btn ghost" id="modOrder">↕ Порядок завантаження</button>
      </div><div id="modMsg" class="mh-msg"></div></div>
      <div class="panel" style="margin-top:14px"><h3>Модифікації</h3>${(list.mods || []).length ? tbl(['Назва', 'Версія', 'Гра', 'Статус', 'Дії'], list.mods.map(m => [esc(m.name), esc(m.version), esc(m.targetGame || '—'), esc(m.status), `<button class="mh-mini" data-openmod="${esc(m.id)}">Відкрити</button>`])) : empty('Модів поки немає')}</div>
      <div id="modDetail" style="margin-top:14px"></div><div id="modTools" style="margin-top:14px"></div>`;
    const msg = t => { c.querySelector('#modMsg').textContent = t; H.toast(t); };
    c.querySelector('#modCreate').onclick = async () => {
      const r = await api.modCreate({ name: c.querySelector('#modName').value.trim() || 'Новий мод', targetGame: c.querySelector('#modGame').value.trim() });
      msg(r.ok ? 'Мод створено' : r.error); renderModding(c);
    };
    c.querySelector('#modImport').onclick = async () => {
      const src = await api.pickFolder(); if (!src) return;
      const r = await api.modImport({ source: src }); msg(r.ok ? 'Мод імпортовано' : r.error); renderModding(c);
    };
    c.querySelector('#modCompat').onclick = async () => {
      const r = await api.modCompat({}); const box = c.querySelector('#modTools');
      box.innerHTML = `<div class="panel"><h3>Сумісність</h3>${(r.problems || []).length ? r.problems.map(p => `<div class="mh-finding ${esc(p.severity)}"><b>${esc(p.type)}</b> · ${esc(p.msg)}</div>`).join('') : empty('Конфліктів не знайдено')}</div>`;
    };
    c.querySelector('#modOrder').onclick = async () => {
      const r = await api.modOrder({}); const box = c.querySelector('#modTools');
      box.innerHTML = `<div class="panel"><h3>Порядок завантаження</h3>${r.order?.length ? r.order.map((m, i) => `<div class="mh-ev">${i + 1}. ${esc(m.name)}</div>`).join('') : empty('Немає активних модів')}${r.cyclic?.length ? `<div class="mh-finding high">Цикли: ${esc(r.cyclic.join(', '))}</div>` : ''}</div>`;
    };
    c.querySelectorAll('[data-openmod]').forEach(b => b.onclick = () => { S.mod = b.dataset.openmod; renderModding(c); });
    if (S.mod) await renderModDetail(c, S.mod);
  }
  async function renderModDetail(c, id) {
    const r = await api.modGet({ id }); const box = c.querySelector('#modDetail');
    if (!r.ok || !r.mod) { box.innerHTML = empty('Мод не знайдено'); return; }
    const m = r.mod, mf = m.manifest || {};
    const fileRows = Object.keys(m.files || {}).slice(0, 30).map(f => [esc(f), `<button class="mh-mini" data-openfile="${esc(f)}">Відкрити</button>`]);
    box.innerHTML = `<div class="panel"><h3>${esc(mf.name)} <span class="mh-dim">v${esc(mf.version)}</span></h3>
      <div class="mh-controls" style="margin-bottom:10px">
        <button class="btn ghost" id="modSave">💾 Зберегти</button>
        <button class="btn ghost" id="modFiles">📁 Додати файли</button>
        <button class="btn ghost" id="modBackup">🛡 Backup</button>
        <button class="btn ghost" id="modExport">📤 Експорт</button>
        <button class="btn ghost" id="modAi">🤖 AI створити мод</button>
        <button class="btn ghost" id="modDelete">🗑 Видалити</button>
      </div>
      <div class="mh-form"><label>Назва<input id="mfName" value="${esc(mf.name)}"></label><label>Версія<input id="mfVersion" value="${esc(mf.version)}"></label><label>Автор<input id="mfAuthor" value="${esc(mf.author)}"></label><label>Цільова гра<input id="mfGame" value="${esc(mf.targetGame)}"></label><label>Версія гри<input id="mfGameVer" value="${esc(mf.gameVersion)}"></label><label>Опис<textarea id="mfDesc" class="mh-goal">${esc(mf.description)}</textarea></label></div>
      <div class="toggle-row" style="margin-top:8px"><span>Увімкнено</span><div class="switch ${mf.enabled ? 'on' : ''}" id="mfEnabled"></div></div>
      <h4>Файли (${Object.keys(m.files || {}).length})</h4>${fileRows.length ? tbl(['Файл', ''], fileRows) : empty('Файлів немає')}
      <div id="modAiOut" class="mh-pre" style="display:none"></div></div>`;
    let enabled = !!mf.enabled;
    box.querySelector('#mfEnabled').onclick = e => { enabled = !enabled; e.currentTarget.classList.toggle('on', enabled); };
    box.querySelector('#modSave').onclick = async () => {
      const r = await api.modUpdate({ id, patch: { name: box.querySelector('#mfName').value.trim(), version: box.querySelector('#mfVersion').value.trim(), author: box.querySelector('#mfAuthor').value.trim(), targetGame: box.querySelector('#mfGame').value.trim(), gameVersion: box.querySelector('#mfGameVer').value.trim(), description: box.querySelector('#mfDesc').value.trim(), enabled } });
      H.toast(r.ok ? 'Збережено' : r.error); renderModding(c);
    };
    box.querySelector('#modFiles').onclick = async () => { const src = await api.pickFolder(); if (!src) return; const r = await api.modAddFiles({ id, source: src }); H.toast(r.ok ? `Додано файлів: ${r.files}` : r.error); renderModding(c); };
    box.querySelector('#modBackup').onclick = async () => { const r = await api.modBackup({ id }); H.toast(r.ok ? 'Резервну копію створено' : r.error); };
    box.querySelector('#modExport').onclick = async () => { const dest = await api.pickFolder(); if (!dest) return; const r = await api.modExport({ id, dest }); H.toast(r.ok ? `Експортовано: ${r.path}` : r.error); };
    box.querySelector('#modDelete').onclick = () => H.modal('Видалити мод?', '<div style="font-size:13px;margin-top:8px;color:#cfd3e6">Мод буде видалено з локального списку.</div>', async () => { await api.modDelete({ id }); S.mod = null; renderModding(c); });
    box.querySelector('#modAi').onclick = () => {
      H.modal('AI-створення моду', `<div class="field"><label>Що зробити?</label><input id="aiGoal" class="mh-root" placeholder="Наприклад: покращити графіку через офіційний API"></div>`, async (goal) => {
        if (!goal) return;
        const out = box.querySelector('#modAiOut'); out.style.display = 'block'; out.textContent = 'AI працює...';
        const r = await api.modAi({ id, goal, workDir: H.state.settings.workDir });
        out.textContent = r.ok ? String(r.output || '').slice(0, 8000) : ('Помилка: ' + (r.error || ''));
      });
    };
    box.querySelectorAll('[data-openfile]').forEach(b => b.onclick = () => api.openPath(pathJoin(H.state.settings.workDir, b.dataset.openfile)));
  }
  const pathJoin = (a, b) => String(a).replace(/[\\/]+$/, '') + '\\' + b;

  /* ---------- 3. Reverse Engineering Lab */
  async function renderReverse(c) {
    c.innerHTML = `<div class="page-head"><div><h1>Reverse Engineering Lab</h1><p>Аналіз бінарних файлів, інтеграція Ghidra та порівняння версій. Файли лише читаються — жодні бінарники не запускаються.</p></div><span class="mh-pill">SAFE READ-ONLY</span></div>
      <div class="panel"><div class="mh-controls"><input id="binFile" class="mh-root" placeholder="Шлях до файлу (EXE/DLL/SO/ELF/APK/JAR/WASM)"><button class="btn" id="binPick">Обрати файл</button><button class="btn" id="binAnalyze">🔬 Аналізувати</button><button class="btn ghost" id="binGhidra">⚙ Ghidra</button></div><div id="binMsg" class="mh-msg"></div></div>
      <div class="panel-grid" style="margin-top:14px"><div class="panel"><h3>Поточний файл</h3><div id="binCurrent">${S.binA ? binHtml(S.binA) : empty('Файл не проаналізовано')}</div></div>
      <div class="panel"><h3>Порівняння A / B</h3><div class="mh-controls"><button class="btn ghost" id="binSetA">A = поточний</button><button class="btn ghost" id="binSetB">B = поточний</button><button class="btn" id="binDiff">Порівняти</button></div><div id="binDiffOut">${empty('Оберіть два аналізи')}</div></div></div>
      <div class="panel" style="margin-top:14px"><h3>Ghidra</h3><div id="ghidraStatus"></div></div>`;
    const file = () => c.querySelector('#binFile').value.trim();
    c.querySelector('#binPick').onclick = async () => { const p = await api.pickAnyFile(); if (p) { c.querySelector('#binFile').value = p; } };
    c.querySelector('#binAnalyze').onclick = async () => {
      const r = await api.binAnalyze({ file: file() });
      c.querySelector('#binMsg').textContent = r.ok ? `Формат: ${r.format}` : r.error;
      if (r.ok) { S.binA = r; c.querySelector('#binCurrent').innerHTML = binHtml(r); }
    };
    c.querySelector('#binGhidra').onclick = async () => {
      c.querySelector('#binMsg').textContent = 'Перевіряю Ghidra...';
      const st = await api.binGhidraStatus({});
      c.querySelector('#ghidraStatus').innerHTML = `<div class="mh-ev">Встановлено: ${st.installed ? 'так' : 'ні'}</div><div class="mh-ev">Шляхи: ${esc((st.installDirs || []).concat(st.inPath || []).join(', ') || 'не знайдено')}</div>`;
      if (!st.installed) { c.querySelector('#binMsg').textContent = 'Ghidra не знайдено'; return; }
      H.modal('Запустити Ghidra headless?', '<div style="font-size:13px;color:#cfd3e6;margin-top:8px">Буде виконано analyzeHeadless для вибраного файлу.</div>', async () => {
        c.querySelector('#binMsg').textContent = 'Ghidra аналізує...';
        const r = await api.binGhidraRun({ file: file() });
        c.querySelector('#binMsg').textContent = r.ok ? `Ghidra: функцій ${r.data?.functions?.length || 0}` : (r.error || 'Помилка');
        if (r.ok) c.querySelector('#ghidraStatus').innerHTML += `<pre class="mh-pre">${esc(JSON.stringify({ functions: r.data.functions?.slice(0, 15), exports: r.data.exports?.slice(0, 15) }, null, 2))}</pre>`;
      });
    };
    c.querySelector('#binSetA').onclick = () => { S.binB = S.binA; H.toast('A збережено'); };
    c.querySelector('#binSetB').onclick = async () => { const r = await api.binAnalyze({ file: file() }); if (r.ok) S.binB = r; H.toast('B збережено'); };
    c.querySelector('#binDiff').onclick = async () => {
      if (!S.binA || !S.binB) return H.toast('Спочатку проаналізуйте A й B');
      const r = await api.binDiff({ a: S.binA, b: S.binB });
      c.querySelector('#binDiffOut').innerHTML = `<div class="mh-kv wide"><span>Функцій додано</span><b>${r.counts.functionsAdded}</b><span>Видалено</span><b>${r.counts.functionsRemoved}</b></div>
        <h4>Нові рядки</h4><div class="mh-pre">${esc((r.strings.added || []).slice(0, 30).join('\n') || 'немає')}</div>
        <h4>Нові імпорти</h4><div class="mh-pre">${esc((r.imports.added || []).join('\n') || 'немає')}</div>`;
    };
    const gst = await api.binGhidraStatus({}).catch(() => ({}));
    c.querySelector('#ghidraStatus').innerHTML = `<div class="mh-ev">Встановлено: ${gst.installed ? 'так' : 'ні'}</div><div class="mh-ev">${esc((gst.installDirs || []).join(', ') || 'GHIDRA_INSTALL_DIR не задано')}</div>`;
  }
  function binHtml(r) {
    return `<div class="mh-kv wide"><span>Формат</span><b>${esc(r.format)}</b><span>Архітектура</span><b>${esc(r.arch)} · ${r.bitness || '—'} bit</b><span>Розмір</span><b>${mb(r.size)}</b><span>Ентропія</span><b>${r.entropy}</b></div>
      <h4>Секції (${r.sections.length})</h4><div class="mh-pre">${esc(r.sections.slice(0, 20).map(s => s.name).join(', ') || 'немає')}</div>
      <h4>Імпорти (${r.imports.length})</h4><div class="mh-pre">${esc(r.imports.slice(0, 40).join('\n') || 'немає')}</div>
      <h4>Рядки (${r.strings.length})</h4><div class="mh-pre">${esc(r.strings.slice(0, 25).map(s => s.value).join('\n') || 'немає')}</div>
      ${r.apk ? `<h4>APK: ABI ${esc(r.apk.abis.join(', '))} · записів ${r.apk.entries}</h4>` : ''}<div class="mh-dim">${esc(r.note || '')}</div>`;
  }

  /* ---------- 4. Porting Studio */
  async function renderPorting(c) {
    const tools = await api.portTools({}).catch(() => ({ tools: {} }));
    c.innerHTML = `<div class="page-head"><div><h1>Game Porting Studio</h1><p>Аналіз можливості порту, Android-профіль, збірка APK та перевірка інструментів.</p></div></div>
      <div class="panel"><div class="mh-controls"><select id="portFrom" class="mh-select"><option>Windows</option><option>Linux</option><option>Android</option></select><span>→</span><select id="portTo" class="mh-select"><option>Android</option><option>Linux</option><option>Windows</option></select><button class="btn" id="portAnalyze">📋 Porting Report</button><button class="btn ghost" id="portProfile">🤖 Android-профіль</button></div><div id="portMsg" class="mh-msg"></div></div>
      <div id="portBody" style="margin-top:14px">${S.port ? portHtml(S.port) : empty('Натисніть Porting Report')}</div>
      <div class="panel" style="margin-top:14px"><h3>Інструменти системи</h3>${tbl(['Інструмент', 'Шлях'], Object.entries(tools.tools || {}).map(([k, v]) => [esc(k), esc(v || 'не знайдено')]))}</div>`;
    c.querySelector('#portAnalyze').onclick = async () => {
      const r = await api.portAnalyze({ root: H.state.settings.workDir, sourcePlatform: c.querySelector('#portFrom').value, targetPlatform: c.querySelector('#portTo').value });
      S.port = r.ok ? r : null; c.querySelector('#portBody').innerHTML = S.port ? portHtml(S.port) : empty(r.error);
      c.querySelector('#portMsg').textContent = S.port ? `Готовність: ${S.port.readiness}%` : r.error;
    };
    c.querySelector('#portProfile').onclick = async () => {
      const r = await api.portAndroidProfile({ root: H.state.settings.workDir });
      c.querySelector('#portBody').innerHTML += `<div class="panel" style="margin-top:10px"><h3>Android/graphics</h3><pre class="mh-pre">${esc(JSON.stringify(r.profile, null, 2))}</pre></div>`;
    };
  }
  function portHtml(r) {
    return `<div class="analytics-grid"><div class="stat-card"><div class="k">Движок</div><div class="v" style="font-size:15px">${esc(r.engine)}</div><div class="s">підтримка: ${esc(r.support)}</div></div>
      <div class="stat-card"><div class="k">Готовність</div><div class="v">${r.readiness}%</div><div class="s">складність ${r.complexity}/5</div></div>
      <div class="stat-card"><div class="k">Ціль</div><div class="v" style="font-size:15px">${esc(r.targetPlatform)}</div><div class="s">з ${esc(r.sourcePlatform)}</div></div></div>
      <div class="panel"><h3>Перевірки</h3>${r.checks.map(x => `<div class="mh-ev ${x.ok ? 'ok' : 'warn'}">${x.ok ? '✓' : '✕'} ${esc(x.name)} — ${esc(x.detail)}</div>`).join('')}</div>
      ${r.unsupported.length ? `<div class="panel" style="margin-top:10px"><h3>Непідтримуване</h3>${r.unsupported.map(u => `<div class="mh-finding high">${esc(u)}</div>`).join('')}</div>` : ''}
      <div class="panel" style="margin-top:10px"><h3>План агентів</h3>${r.plan.map(p => `<div class="mh-ev">${p.step}. ${esc(p.title)} — ${esc(p.agent)}</div>`).join('')}</div>`;
  }

  /* ---------- 5. Engine Migration */
  async function renderMigration(c) {
    c.innerHTML = `<div class="page-head"><div><h1>Engine Migration</h1><p>Карта відповідності систем, перенос сумісних ресурсів і чесний звіт про несумісності.</p></div></div>
      <div class="panel"><div class="mh-controls"><select id="migFrom" class="mh-select"><option>Unity</option><option>Unreal Engine</option><option>Godot</option></select><span>→</span><select id="migTo" class="mh-select"><option>Godot</option><option>Unity</option></select><button class="btn" id="migAnalyze">🔄 Проаналізувати міграцію</button><button class="btn ghost" id="migAssets">📦 Скопіювати сумісні ресурси</button></div><div id="migMsg" class="mh-msg"></div></div>
      <div id="migBody" style="margin-top:14px">${S.mig ? migHtml(S.mig) : empty('Аналіз ще не проведено')}</div>`;
    c.querySelector('#migAnalyze').onclick = async () => {
      const r = await api.migrateAnalyze({ root: H.state.settings.workDir, from: c.querySelector('#migFrom').value, to: c.querySelector('#migTo').value });
      S.mig = r.ok ? r : null; c.querySelector('#migBody').innerHTML = S.mig ? migHtml(S.mig) : empty(r.error);
      c.querySelector('#migMsg').textContent = r.ok ? `Готовність карт: ${r.progress}%` : r.error;
    };
    c.querySelector('#migAssets').onclick = async () => {
      const dest = await api.pickFolder(); if (!dest) return;
      const r = await api.migrateAssets({ root: H.state.settings.workDir, dest });
      c.querySelector('#migMsg').textContent = r.ok ? `Скопійовано ${r.copied}, пропущено ${r.skipped}` : r.error;
    };
  }
  function migHtml(r) {
    return `<div class="analytics-grid"><div class="stat-card"><div class="k">Напрямок</div><div class="v" style="font-size:15px">${esc(r.key)}</div></div><div class="stat-card"><div class="k">Готовність</div><div class="v">${r.progress}%</div></div></div>
      <div class="panel"><h3>Карта відповідності</h3>${tbl(['Система', 'Сумісність', 'Дія'], r.items.map(i => [esc(i.system), esc(i.confidence), esc(i.action)]))}</div>
      <div class="panel" style="margin-top:10px"><h3>Системи проєкту</h3>${tbl(['Система', 'Об’єктів'], r.systems.map(s => [esc(s.name), String(s.count)]))}</div>
      <div class="mh-dim" style="margin-top:8px">${esc(r.note)}</div>`;
  }

  /* ---------- 6. APK Build Center */
  async function renderApk(c) {
    const tools = await api.portTools({}).catch(() => ({ tools: {} }));
    c.innerHTML = `<div class="page-head"><div><h1>APK Build Center</h1><p>Збірка Debug/Release APK, перевірка ABI та встановлення через ADB за вашим дозволом.</p></div></div>
      <div class="panel"><div class="mh-controls"><button class="btn" id="apkBuildD">🔨 Debug APK</button><button class="btn ghost" id="apkBuildR">🏗 Release APK</button><input id="apkPath" class="mh-root" placeholder="Шлях до готового APK"><button class="btn ghost" id="apkInfoBtn">ℹ Інформація</button><button class="btn ghost" id="apkInstall">📲 Встановити (ADB)</button></div>
      <div class="mh-dim" style="margin-top:8px">Release APK вимагає власного keystore; MatirqHub не зберігає ключі підпису.</div><div id="apkOut" class="mh-msg"></div></div>
      <div class="panel" style="margin-top:14px"><h3>Інструменти</h3>${tbl(['Інструмент', 'Шлях'], Object.entries(tools.tools || {}).map(([k, v]) => [esc(k), esc(v || 'не знайдено')]))}</div>`;
    const build = async mode => {
      c.querySelector('#apkOut').textContent = 'Збірка...';
      const r = await api.portBuild({ root: H.state.settings.workDir, mode });
      c.querySelector('#apkOut').textContent = r.ok ? `APK: ${r.apk}` : (r.error || 'Помилка збірки');
      if (r.ok && r.apk) c.querySelector('#apkPath').value = r.apk;
      if (r.log) c.querySelector('#apkOut').innerHTML += `<pre class="mh-pre">${esc(r.log.slice(-1500))}</pre>`;
    };
    c.querySelector('#apkBuildD').onclick = () => build('Debug');
    c.querySelector('#apkBuildR').onclick = () => build('Release');
    c.querySelector('#apkInfoBtn').onclick = async () => {
      const r = await api.portApkInfo({ file: c.querySelector('#apkPath').value.trim() });
      c.querySelector('#apkOut').innerHTML = r.ok ? `<div class="mh-kv wide"><span>Розмір</span><b>${mb(r.size)}</b><span>ABI</span><b>${esc(r.abis.join(', '))}</b><span>Записів</span><b>${r.entries}</b><span>Manifest</span><b>${r.hasManifest ? 'так' : 'ні'}</b></div>` : empty(r.error);
    };
    c.querySelector('#apkInstall').onclick = () => H.modal('Встановити APK?', '<div style="font-size:13px;color:#cfd3e6;margin-top:8px">Потрібен ADB і явний дозвіл на підключення до пристрою.</div>', async () => {
      const r = await api.portInstall({ apk: c.querySelector('#apkPath').value.trim(), approved: true });
      c.querySelector('#apkOut').textContent = r.ok ? 'Встановлено' : (r.error || r.output || 'Помилка');
    });
  }

  window.MHStudio = { init, renderOptimization, renderModding, renderReverse, renderPorting, renderMigration, renderApk };
})();
