'use strict';
const U = require('./utils');

// Telegram remote control for the unified MatirqGPT workstation.
// All actions call the same WS backend used by the desktop UI — no separate/mock implementation.
function createTelegramController({ ws, registry, cognitive, settings, sendText, sendDocument, answer, getLogs, capture }) {
  const watchers = new Map();
  let lastApproval = null;

  const HELP = [
    '🤖 <b>MatirqHub control</b>',
    '/ask &lt;задача&gt; — запустити MatirqGPT (Tool Router)',
    '/status — поточний прогрес і активний інструмент',
    '/pause · /resume · /stop · /cancel — керування задачею',
    '/approve — дозволити ризиковану дію',
    '/tools — список інструментів',
    '/history — останні задачі',
    '/model &lt;provider/model&gt; — бажана модель',
    '/qa — перевірка якості', '/build — збірка проєкту',
    '/checkpoint — контрольна точка', '/restore — відкат до останньої точки',
    '/screen · /log · /both — скрін і логи застосунку',
    '/help — ця довідка'
  ].join('\n');

  function reportText(st) {
    if (!st.report) return `⏳ ${st.goal || 'задача'} · ${st.progress || 0}%`;
    const r = st.report;
    const lines = [
      `✅ <b>${r.verdict}</b>`,
      `Ціль: ${String(r.goal || '').slice(0, 220)}`,
      `Кроків: ${r.steps?.filter(s => s.status === 'done').length || 0}/${r.steps?.length || 0}`,
      ...(r.steps || []).slice(-8).map(s => `${s.status === 'done' ? '•' : '✕'} ${s.name}: ${String(s.summary || '').slice(0, 120)}`),
      ...(r.unresolved || []).map(u => `⚠ ${u.title}: ${String(u.reason || '').slice(0, 120)}`)
    ];
    return lines.join('\n');
  }
  function watch(chatId) {
    if (watchers.has(chatId)) return;
    const timer = setInterval(async () => {
      try {
        const st = ws.status();
        if (!st.running && !st.goal) { clearInterval(timer); watchers.delete(chatId); return; }
        if (st.approval && st.approval.id !== lastApproval) {
          lastApproval = st.approval.id;
          await sendText(chatId, `⚠️ Потрібен дозвіл: <b>${st.approval.name}</b>\n${st.approval.preview ? st.approval.preview.lines.join('\n') : ''}`, {
            inline_keyboard: [[
              { text: '✅ Дозволити', callback_data: `wsa:${st.approval.id}` },
              { text: '⏭ Пропустити', callback_data: `wss:${st.approval.id}` }
            ]]
          });
        }
        if (st.report) {
          clearInterval(timer); watchers.delete(chatId);
          await sendText(chatId, reportText(st));
          if (st.report.artifacts?.length) await sendText(chatId, `📦 Артефактів: ${st.report.artifacts.length}\n${st.report.artifacts.slice(0, 5).join('\n')}`);
        }
      } catch (e) { clearInterval(timer); watchers.delete(chatId); }
    }, 2500);
    watchers.set(chatId, timer);
    setTimeout(() => { clearInterval(timer); watchers.delete(chatId); }, 15 * 60 * 1000);
  }

  async function handleUpdate(u, ctx = {}) {
    const token = ctx.token;
    if (u.callback_query) {
      const q = u.callback_query, data = String(q.data || '');
      if (data.startsWith('wsa:') || data.startsWith('wss:')) {
        try { await answer(q.id, data.startsWith('wsa:') ? 'Дозволено' : 'Пропущено'); } catch {}
        const id = data.split(':')[1];
        const r = data.startsWith('wsa:') ? ws.approve(id) : ws.skip(id);
        await sendText(String(q.message?.chat?.id || ctx.chatId || ''), r.ok ? (data.startsWith('wsa:') ? '✅ Дозволено — продовжую' : '⏭ Крок пропущено') : (r.error || 'Помилка'));
        return true;
      }
      if (data === 'ws:status') { await sendText(String(q.message?.chat?.id || ctx.chatId || ''), reportText(ws.status())); try { await answer(q.id); } catch {} return true; }
      if (data === 'ws:help') { await sendText(String(q.message?.chat?.id || ctx.chatId || ''), HELP); try { await answer(q.id); } catch {} return true; }
      return false;
    }
    const m = u.message; if (!m) return false;
    const text = String(m.text || '').trim();
    const chatId = String(m.chat?.id || ctx.chatId || '');
    if (!text.startsWith('/')) return false;
    const cmd = text.split(/\s+/)[0].toLowerCase();
    const arg = text.slice(cmd.length).trim();
    const root = settings()?.workDir || '';
    const send = (s) => { try { Promise.resolve(sendText(chatId, s)).catch(() => {}); } catch {} };

    if (cmd === '/ask' || cmd === '/a') {
      if (!arg) return send('Напишіть: /ask <задача>, наприклад /ask оптимізуй гру і зроби APK'), true;
      const r = await ws.ask({ message: arg, workDir: root, attachments: [], llm: false, autoApprove: false });
      if (!r.ok) return send('❌ ' + (r.error || 'помилка')), true;
      await send(`🤖 План (${r.steps}):\n${r.plan.map((x, i) => `${i + 1}. ${x}`).join('\n')}`);
      watch(chatId); return true;
    }
    if (cmd === '/status') return send(reportText(ws.status())), true;
    if (cmd === '/pause') return send((await ws.pause()).ok ? '⏸ Пауза' : 'Немає активної задачі'), true;
    if (cmd === '/resume') return send((await ws.resume()).ok ? '▶ Продовжено' : 'Немає активної задачі'), true;
    if (cmd === '/stop' || cmd === '/cancel') return send((await ws.stop()).ok ? '⏹ Зупинено' : 'Немає активної задачі'), true;
    if (cmd === '/approve') {
      const st = ws.status(); if (!st.approval) return send('Немає дій, що чекають на дозвіл'), true;
      return send((await ws.approve(st.approval.id)).ok ? '✅ Дозволено' : 'Помилка'), true;
    }
    if (cmd === '/tools') {
      const t = registry?.list() || [];
      return send(`🛠 Інструментів: ${t.length}\n${t.map(x => `• ${x.id} — ${x.description}`).join('\n').slice(0, 3000)}`), true;
    }
    if (cmd === '/history') {
      const h = (await ws.history?.()) || [];
      return send(h.length ? h.slice(0, 6).map(x => `[${x.report?.verdict || '—'}] ${String(x.goal || '').slice(0, 90)}`).join('\n') : 'Історії поки немає'), true;
    }
    if (cmd === '/model') {
      if (!arg) return send('Поточний пріоритет: ' + (settings()?.preferredModel || 'авто')), true;
      const s = { ...(settings() || {}), preferredModel: arg.slice(0, 120), autoModel: false };
      // persistence is handled by injected settings setter if provided
      if (ctx.setSettings) ctx.setSettings(s);
      return send(`🧠 Модель призначено: ${s.preferredModel}`), true;
    }
    if (cmd === '/qa') {
      const st = ws.state || {};
      const r = await registry.run('qa.run', st.ctx || {}, { workDir: st.ctx?.workDir || root });
      return send(`🧪 QA: ${r.summary}\n${String(JSON.stringify(r.data?.issues || [])).slice(0, 1200)}`), true;
    }
    if (cmd === '/build') {
      const st = ws.state || {};
      const r = await registry.run('build.project', st.ctx || {}, { workDir: st.ctx?.workDir || root });
      return send(`🔨 ${r.summary}` + (r.data?.artifacts?.length ? `\n${r.data.artifacts.map(a => a.path).join('\n')}` : '')), true;
    }
    if (cmd === '/checkpoint') {
      if (!cognitive) return send('Time Machine недоступна'), true;
      const r = cognitive.checkpoint(root, 'telegram');
      return send(r.ok ? `🛡 Точка ${r.id}: ${r.files} файлів` : '❌ ' + r.error), true;
    }
    if (cmd === '/restore') {
      if (!cognitive) return send('Time Machine недоступна'), true;
      const list = cognitive.timeList(); if (!list.length) return send('Немає контрольних точок'), true;
      const r = cognitive.restore(list[0].id, [], true);
      return send(r.ok ? `↩ Відновлено ${r.restored} файлів з ${list[0].id}` : '❌ ' + r.error), true;
    }
    if (cmd === '/screen' || cmd === '/log' || cmd === '/both') {
      // Existing main-process handlers own these; signal with a special command marker.
      return { __passthrough: cmd };
    }
    if (cmd === '/help') return send(HELP), true;
    return false;
  }

  return { handleUpdate, HELP, reportText, watch };
}

module.exports = { createTelegramController };
