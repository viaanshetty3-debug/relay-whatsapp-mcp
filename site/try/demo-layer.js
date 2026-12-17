// Try Relay: the real Relay dashboard (public/app.js, unmodified) running on synthetic data in the browser.
// This file stands in for the Relay server. It answers the dashboard's requests from memory and refuses
// everything else ("fails closed"). There is no network: no WhatsApp, no sign-in, no sending, no accounts.
// Built into the site by scripts/build-try-demo.mjs; fixtures come from Relay's own practice mode (src/demo.js).
(() => {
  'use strict';
  const FX = window.__RELAY_DEMO_FIXTURES__;
  if (!FX) throw new Error('Try Relay: fixtures missing');
  const PREVIEW = what => `Preview only: ${what} isn't available in this demo. Nothing was sent or changed.`;
  const nowS = () => Math.floor(Date.now() / 1000);
  const clone = v => JSON.parse(JSON.stringify(v));
  const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const ME = FX.main.status.account || '15550000000@s.whatsapp.net';
  const log = []; window.__RELAY_DEMO_LOG__ = log; // every request and how it was answered

  // ----- one in-memory world per WhatsApp profile; sample times are moved up to "now" -----
  const PROFILES = [{ id: 'main', name: 'Main', phone: '+15550000000' }, { id: 'work', name: 'Work (sample)', phone: '+15550000009' }];
  const shift = Math.max(0, nowS() - (FX.generatedAt || nowS()));
  const world = {};
  for (const p of PROFILES) {
    const f = clone(FX[p.id]);
    for (const c of f.chats) if (c.conversationTimestamp) c.conversationTimestamp += shift;
    for (const list of Object.values(f.messages)) for (const m of list) if (m.timestamp) m.timestamp += shift;
    world[p.id] = { chats: f.chats, messages: f.messages, drafts: [], scheduled: [], voice: f.voice, events: [], seq: f.cursor || 0, listeners: new Set(), timers: [], n: 0 };
  }
  const TOOLS = FX.tools;
  const SIMULATED = new Set(['list_chats', 'get_messages', 'search_messages', 'list_profiles', 'status', 'voice_settings', 'send_message', 'edit_message',
    'delete_message', 'delete_message_for_me', 'forward_message', 'star_message', 'pin_message', 'react_message', 'message_info', 'mark_read',
    'save_draft', 'list_drafts', 'delete_draft', 'schedule_message', 'list_scheduled', 'cancel_scheduled', 'wait_updates']);

  const fail = (status, error) => Object.assign(new Error(error), { status });
  const W = id => { const w = world[id]; if (!w) throw fail(404, 'No WhatsApp profile with that id'); return w; };
  const chatOf = (w, id) => { const c = w.chats.find(x => x.id === id); if (!c) throw fail(400, 'Chat not found in this demo'); return c; };
  const msgsOf = (w, chat) => (w.messages[chat] ||= []);
  const msgOf = (w, chat, id) => { const m = msgsOf(w, chat).find(x => x.id === id); if (!m) throw fail(400, 'Message not found in synced history'); return m; };
  function event(w, type, chat, data) {
    const e = { seq: ++w.seq, type, chat, time: Date.now(), data };
    w.events.push(e); if (w.events.length > 200) w.events.shift();
    for (const fn of [...w.listeners]) fn(e);
    return e;
  }
  function addMessage(w, chat, { fromMe, text, sender, extra = {} }) {
    const id = `demo-${++w.n}-${Math.random().toString(36).slice(2, 8)}`, ts = nowS();
    const m = { chat, id, key: { remoteJid: chat, id, fromMe }, text, fromMe, timestamp: ts, kind: 'conversation', sender: fromMe ? ME : (sender || chat),
      ...(fromMe ? { status: 'demo (not sent)' } : { pushName: (w.chats.find(c => c.id === chat)?.name || '').split(' ')[0] }), ...extra };
    msgsOf(w, chat).unshift(m);
    const c = w.chats.find(x => x.id === chat);
    if (c) { c.conversationTimestamp = ts; c.preview = text; if (!fromMe) c.unreadCount = (c.unreadCount || 0) + 1; }
    event(w, 'message', chat, m);
    return m;
  }
  function demoReply(w, chat) {
    w.timers.push(setTimeout(() => {
      const group = chat.endsWith('@g.us');
      addMessage(w, chat, { fromMe: false, text: '(demo reply) Thanks! This reply is simulated.', sender: group ? '15550100003@s.whatsapp.net' : chat });
    }, 1800));
  }
  const page = (list, a) => list.slice(a.offset || 0, (a.offset || 0) + (a.limit ?? 100));

  // ----- simulated tools (the same names and result shapes as Relay's) -----
  const tools = {
    status: w => ({ ...FX.main.status, cursor: w.seq }),
    list_profiles: () => profileList(),
    list_chats: (w, a) => page([...w.chats].filter(c => !a.query || fold(c.name).includes(fold(a.query))).sort((x, y) => y.conversationTimestamp - x.conversationTimestamp), a),
    get_messages: (w, a) => {
      chatOf(w, a.chat);
      return page(msgsOf(w, a.chat).filter(m => (a.before === undefined || m.timestamp < a.before) && (a.after === undefined || m.timestamp >= a.after)
        && (a.fromMe === undefined || m.fromMe === a.fromMe) && (!a.query || fold(m.text).includes(fold(a.query)))), a);
    },
    search_messages: (w, a) => {
      if (typeof a.query !== 'string') throw fail(400, 'query is required');
      const all = Object.entries(w.messages).filter(([c]) => !a.chat || c === a.chat).flatMap(([, list]) => list);
      return page(all.filter(m => fold(m.text).includes(fold(a.query))).sort((x, y) => y.timestamp - x.timestamp), a);
    },
    mark_read: (w, a) => { chatOf(w, a.chat).unreadCount = 0; return { chat: a.chat, read: true }; },
    send_message: (w, a) => {
      chatOf(w, a.chat); if (!String(a.text || '').trim()) throw fail(400, 'Message text is required');
      const m = addMessage(w, a.chat, { fromMe: true, text: String(a.text).slice(0, 65000), extra: a.replyTo ? { replyTo: a.replyTo } : {} });
      demoReply(w, a.chat);
      return { id: m.id, chat: a.chat, key: m.key, status: 'demo_submitted' };
    },
    edit_message: (w, a) => { const m = msgOf(w, a.chat, a.id); if (!m.fromMe) throw fail(400, 'You can only edit your own messages'); m.text = String(a.text); m.edited = true; event(w, 'message.edit', a.chat, m); return { id: m.id, edited: true }; },
    delete_message: (w, a) => { const m = msgOf(w, a.chat, a.id); if (!m.fromMe) throw fail(400, 'You can only edit or delete your own messages'); m.deleted = true; m.text = ''; event(w, 'message.delete', a.chat, m); return { id: m.id, deleted: true }; },
    delete_message_for_me: (w, a) => { msgOf(w, a.chat, a.id); w.messages[a.chat] = msgsOf(w, a.chat).filter(m => m.id !== a.id); return { id: a.id, deletedForMe: true }; },
    forward_message: (w, a) => { const m = msgOf(w, a.chat, a.id); chatOf(w, a.to); const f = addMessage(w, a.to, { fromMe: true, text: m.text, extra: { forwarded: true } }); return { id: f.id, chat: a.to, status: 'demo_submitted' }; },
    star_message: (w, a) => { const m = msgOf(w, a.chat, a.id); m.starred = a.starred !== false; return { id: m.id, starred: m.starred }; },
    pin_message: (w, a) => { const m = msgOf(w, a.chat, a.id); m.pinned = a.pinned !== false; m.pinnedUntil = m.pinned ? nowS() + (a.days || 7) * 86400 : undefined; return { id: m.id, pinned: m.pinned, pinnedUntil: m.pinnedUntil }; },
    react_message: (w, a) => { msgOf(w, a.chat, a.id); event(w, 'reaction', a.chat, { text: `Reacted ${a.emoji || ''} (demo)`, fromMe: true }); return { id: a.id, emoji: a.emoji, demo: true }; },
    message_info: (w, a) => { const m = msgOf(w, a.chat, a.id); return { sent: m.timestamp, fromMe: m.fromMe, status: m.fromMe ? 'demo (not sent)' : undefined, edited: !!m.edited, starred: !!m.starred, pinned: !!m.pinned, receipts: [] }; },
    save_draft: (w, a) => {
      chatOf(w, a.chat); const text = String(a.text || ''); if (!text.trim()) throw fail(400, 'Draft text is required');
      const d = (a.id && w.drafts.find(x => x.id === a.id)) || w.drafts.find(x => x.chat === a.chat);
      if (d) { d.text = text; d.updated = Date.now(); return d; }
      const created = { id: 'draft-' + (++w.n), chat: a.chat, text, updated: Date.now() }; w.drafts.push(created); return created;
    },
    list_drafts: (w, a) => w.drafts.filter(d => !a.chat || d.chat === a.chat),
    delete_draft: (w, a) => { const before = w.drafts.length; w.drafts = w.drafts.filter(d => d.id !== a.id); if (before === w.drafts.length) throw fail(400, 'Draft not found'); return { id: a.id, deleted: true }; },
    schedule_message: (w, a) => {
      chatOf(w, a.chat); const due = Date.parse(a.sendAt);
      if (!String(a.text || '').trim()) throw fail(400, 'Message text is required');
      if (!Number.isFinite(due)) throw fail(400, 'sendAt must be an ISO 8601 time');
      if (due <= Date.now()) throw fail(400, 'Choose a time in the future');
      const job = { id: 'job-' + (++w.n), chat: a.chat, text: String(a.text), due, status: 'pending' }; w.scheduled.push(job);
      if (due - Date.now() < 15 * 60 * 1000) w.timers.push(setTimeout(() => { if (job.status !== 'pending') return; job.status = 'sent'; addMessage(w, job.chat, { fromMe: true, text: job.text, extra: { scheduled: true } }); }, due - Date.now()));
      event(w, 'scheduled', a.chat, { text: 'Scheduled (demo): ' + job.text });
      return job;
    },
    list_scheduled: (w, a) => w.scheduled.filter(j => !a.chat || j.chat === a.chat),
    cancel_scheduled: (w, a) => { const j = w.scheduled.find(x => x.id === a.id); if (!j) throw fail(400, 'Scheduled message not found'); if (j.status !== 'pending') throw fail(400, 'Only pending messages can be cancelled'); j.status = 'cancelled'; return j; },
    voice_settings: (w, a) => { for (const k of ['autoTranscribe', 'autoDecline', 'autoDeclineMessage', 'voice', 'pronunciations']) if (k in a) w.voice[k] = a[k]; return w.voice; },
    wait_updates: async (w, a) => {
      const after = a.after || 0, pick = () => w.events.filter(e => e.seq > after).slice(0, a.limit || 100);
      if (!pick().length && a.timeoutSeconds) await new Promise(r => { const fn = () => { w.listeners.delete(fn); clearTimeout(t); r(); }; const t = setTimeout(fn, Math.min(a.timeoutSeconds, 30) * 1000); w.listeners.add(fn); });
      const found = pick(); return { events: found, cursor: found.length ? found.at(-1).seq : Math.max(after, w.seq) };
    },
  };

  function profileList() { return PROFILES.map(p => ({ ...p, state: 'connected', demo: true })); }
  function stateOf(id) {
    const w = W(id);
    return { ...FX[id].status, qr: null, cursor: w.seq, profiles: profileList(), account: { id: 'demo', email: 'demo@example.invalid', first: true, hasPassword: true },
      setup: null, readOnly: false, base: 'https://relay.example.invalid', remote: null,
      localConfig: { mcpServers: { whatsapp: { command: 'npx', args: ['-y', 'relay-whatsapp-mcp', 'mcp'] } } }, localApps: true, tools: TOOLS, allowedChats: [] };
  }
  const AUTH_STATUS = { signedIn: true, hasAccount: true, account: 'demo', accounts: [{ id: 'demo', email: 'demo@example.invalid' }], canAdd: false, providers: [], emailReady: false, cloud: false, locked: false };
  const PREVIEW_ROUTES = [[/^\/api\/local-apps\//, 'Adding Relay to Claude Desktop, Claude Code or Cursor'], [/^\/api\/(pair|connect|disconnect)$/, 'Connecting, pairing or disconnecting WhatsApp'],
    [/^\/api\/profiles/, 'Adding, renaming or removing WhatsApp profiles'], [/^\/api\/sync/, 'Account sync'], [/^\/api\/voices/, 'The voice library'],
    [/^\/api\/clients\//, 'Revoking AI clients'], [/^\/api\/media\//, 'Media files'], [/^\/auth\//, 'Signing in, signing out and locking']];

  // ----- the request router -----
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  function eventStream(w, after, signal) {
    let cleanup = () => {};
    const stream = new ReadableStream({
      start(ctrl) {
        const enc = new TextEncoder(), send = e => { try { ctrl.enqueue(enc.encode(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`)); } catch {} };
        w.events.filter(e => e.seq > after).forEach(send);
        w.listeners.add(send);
        cleanup = () => { w.listeners.delete(send); try { ctrl.close(); } catch {} };
        signal?.addEventListener('abort', cleanup, { once: true });
      },
      cancel() { cleanup(); },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }
  async function route(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const method = (init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
    if (url.origin !== location.origin) { log.push({ method, path: url.href, outcome: 'blocked-external' }); throw new TypeError('Blocked by the Relay demo: no network requests leave this page.'); }
    const path = url.pathname, prof = url.searchParams.get('profile') || 'main';
    let body = {}; if (init.body) { try { body = JSON.parse(init.body); } catch { body = {}; } }
    const note = outcome => log.push({ method, path, profile: prof, outcome });
    try {
      if (path === '/auth/status' && method === 'GET') { note('simulated'); return json(AUTH_STATUS); }
      if (path === '/api/state' && method === 'GET') { note('simulated'); return json(stateOf(prof)); }
      if (path === '/api/profiles' && method === 'GET') { note('simulated'); return json(profileList()); }
      if (path === '/api/sync' && method === 'GET') { note('simulated'); return json({ available: false }); }
      if (path === '/api/clients' && method === 'GET') { note('simulated'); return json([]); }
      if (path === '/api/setup/done' && method === 'POST') { note('simulated'); return json({ done: true }); }
      if (path === '/api/history' && method === 'POST') { note('simulated'); return json({ error: "Older messages can't be loaded in demo mode." }, 400); }
      if (path === '/api/events' && method === 'GET') { note('simulated'); return eventStream(W(prof), Number(url.searchParams.get('after')) || 0, init.signal); }
      const t = path.match(/^\/api\/tools\/([a-z_]+)$/);
      if (t && method === 'POST') {
        const name = t[1];
        if (!TOOLS.some(x => x.name === name)) { note('unknown'); return json({ error: 'Unknown tool' }, 404); }
        if (!SIMULATED.has(name)) { note('preview-only'); return json({ error: PREVIEW(`The ${name} tool`) }, 501); }
        const result = await tools[name](W(prof), body || {});
        note('simulated'); return json({ result });
      }
      note('preview-only');
      return json({ error: PREVIEW(PREVIEW_ROUTES.find(([re]) => re.test(path))?.[1] || `${method} ${path}`) }, 501);
    } catch (e) {
      note('error'); return json({ error: e.message || 'Demo error' }, e.status || 500);
    }
  }

  // ----- install: fetch goes to the router; every other way out is closed -----
  const blocked = name => function () { log.push({ method: name, path: String(arguments[0] || ''), outcome: 'blocked-api' }); throw new Error(`Blocked by the Relay demo: ${name} is disabled (no network).`); };
  window.fetch = (input, init) => route(input, init);
  window.XMLHttpRequest = blocked('XMLHttpRequest'); window.WebSocket = blocked('WebSocket'); window.EventSource = blocked('EventSource');
  if (navigator.sendBeacon) navigator.sendBeacon = () => { log.push({ method: 'sendBeacon', outcome: 'blocked-api' }); return false; };

  // Only links within this page (#…) work; anything else would leave the demo or reach a server route.
  document.addEventListener('click', e => {
    const a = e.target.closest?.('a[href]'); if (!a) return;
    const u = new URL(a.getAttribute('href'), location.href);
    if (u.origin === location.origin && u.pathname === location.pathname) return;
    e.preventDefault(); e.stopPropagation(); log.push({ method: 'link', path: u.href, outcome: 'blocked-link' });
    const toast = document.getElementById('toast'); if (toast) { toast.textContent = PREVIEW('Opening links'); toast.hidden = false; }
  }, true);

  // A permanent label so the demo can't be mistaken for a real Relay.
  document.addEventListener('DOMContentLoaded', () => {
    const strip = document.createElement('div');
    strip.id = 'relay-demo-strip'; strip.setAttribute('role', 'note');
    strip.textContent = 'Relay demo · synthetic chats, nothing is sent · some actions are preview-only';
    Object.assign(strip.style, { position: 'fixed', zIndex: '2147483647', background: '#ffd65a', color: '#3a2a00', pointerEvents: 'none', textAlign: 'center' });
    // Phones: a thin bar across the top, clear of the composer, the toast and the bottom navigation.
    const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : { matches: false, addEventListener() {} };
    const place = () => Object.assign(strip.style, narrow.matches
      ? { top: '0', right: '0', left: '0', bottom: 'auto', borderRadius: '0', maxWidth: 'none', padding: '3px 8px', font: '600 11px/1.3 system-ui, sans-serif', boxShadow: 'none' }
      : { top: 'auto', right: '12px', left: 'auto', bottom: '12px', borderRadius: '999px', maxWidth: 'min(300px, 60vw)', padding: '6px 12px', font: '600 12px/1.3 system-ui, sans-serif', boxShadow: '0 2px 10px rgba(0,0,0,.25)' });
    place(); narrow.addEventListener('change', place);
    document.body.append(strip);
  });
})();
