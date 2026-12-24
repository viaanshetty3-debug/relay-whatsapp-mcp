// Inbox helpers built from the inbox previews (reply from history, follow-up, update drafts, task row).
// The digest itself is Relay's own inbox_digest tool in src/tools.js.
// Everything here reads Relay's local synced history or writes local state only (drafts, follow-up watches).
// Nothing is sent to WhatsApp, nothing is marked read, and chat access follows ALLOWED_CHATS like every other tool.
import { randomUUID } from 'node:crypto';
import { fold } from './store.js';
import { jid } from './tools.js';

const directChat = /^[\w.+:-]+@(s\.whatsapp\.net|lid)$/;
const DAY = 86400000;
export const FOLLOW_UP_LIMIT = 50;
export const UPDATE_LIMIT = 3;

const filler = new Set('a an the about find search for who what when where was is did say said me show my messages message please and in of on'.split(' '));
const words = text => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
export function replyFromHistory(bridge, { query, chats }) {
  const s = bridge.store, list = [...new Set(chats.map(jid))];
  for (const c of list) bridge.check(c);
  const terms = [...new Set(words(query).filter(w => !filler.has(w)))];
  if (!terms.length || terms.length > 8) return { status: 'clarify', history: 'partial', note: 'Use one to eight search words.' };
  const hits = []; let clipped = false;
  for (const chat of list) {
    const rows = s.messages({ chat, notDeleted: true, limit: 41 });
    clipped ||= rows.length > 40;
    for (const row of rows.slice(0, 40)) {
      if (typeof row.text !== 'string') continue;
      const text = row.text.slice(0, 240);
      if (!terms.every(term => words(text).includes(term))) continue;
      if (hits.length === 5) { clipped = true; continue; }
      hits.push({ chat, id: row.id, fromMe: row.fromMe === true, excerpt: text });
    }
  }
  const result = { history: 'partial', searched: 'the 40 most recent messages in each chat', windowClipped: clipped, hits };
  if (!hits.length) return { ...result, status: 'no-local-match' };
  if (hits.length !== 1 || clipped) return { ...result, status: 'clarify', note: 'More than one possible match, or older messages were not searched. Ask which one is meant.' };
  const hit = hits[0], times = hit.excerpt.match(/\b(?:1[0-2]|[1-9]):[0-5]\d\s?(?:am|pm)\b/gi) ?? [];
  if (times.length > 1) return { ...result, status: 'clarify', note: 'The message mentions more than one time.' };
  const topic = terms.join(' ');
  const text = times[0] ? 'Does ' + times[0] + ' still work for ' + topic + '?' : 'Could you confirm the details about ' + topic + '?';
  return { ...result, status: 'review-only', draft: { chat: hit.chat, text, citations: [{ chat: hit.chat, id: hit.id }] }, note: 'A suggestion for the owner to read. Nothing was sent.' };
}

// Follow-up watches live in this profile's own database, so they survive restarts. A check only reads local history.
export function followUp(bridge, a, now = Date.now()) {
  const s = bridge.store, all = () => (s.kv('follow-ups') || []).filter(w => bridge.permitted(w.chat));
  const save = list => s.kv('follow-ups', list);
  const drop = id => save((s.kv('follow-ups') || []).filter(w => w.id !== id));
  if (a.action === 'list') return { watches: all().map(({ id, chat, anchor, due, expires }) => ({ id, chat, message: anchor, due: new Date(due).toISOString(), expires: new Date(expires).toISOString() })) };
  if (a.action === 'cancel') {
    const w = all().find(w => w.id === a.watchId);
    if (!w) throw new Error('Follow-up watch not found. Use action list to see them.');
    drop(w.id); return { status: 'cancelled', id: w.id };
  }
  if (a.action === 'watch') {
    if (!a.chat || !a.id || !a.due) throw new Error('Give chat, id (your message) and due (ISO 8601 with time zone)');
    const chat = jid(a.chat); bridge.check(chat);
    const due = Date.parse(a.due), expires = a.expires ? Date.parse(a.expires) : due + DAY;
    if (!Number.isFinite(due) || due <= now) throw new Error('due must be a future time, for example 2026-12-20T09:00:00+08:00');
    if (!Number.isFinite(expires) || expires <= due || expires > now + 7 * DAY) throw new Error('expires must be after due and at most 7 days from now');
    const m = s.getMessage(chat, a.id);
    if (!m || m.fromMe !== true || m.deleted || m.edited || typeof m.text !== 'string' || !m.text.trim() || m.text.length > 1000)
      throw new Error('Pick one of your own text messages in this chat that is not edited or deleted');
    const list = s.kv('follow-ups') || [];
    if (list.some(w => w.chat === chat && w.anchor === m.id)) return { status: 'already-watching' };
    if (list.length >= FOLLOW_UP_LIMIT) throw new Error('Up to ' + FOLLOW_UP_LIMIT + ' follow-up watches. Cancel one first.');
    const watch = { id: randomUUID(), chat, anchor: m.id, text: m.text, timestamp: m.timestamp, due, expires, created: now };
    save([...list, watch]);
    return { status: 'watching', id: watch.id, due: new Date(due).toISOString(), expires: new Date(expires).toISOString(), note: 'Nothing is sent. Check with action check after the due time.' };
  }
  // check
  const connected = bridge.wa?.status?.().state === 'connected';
  const results = [];
  for (const w of all().filter(w => !a.watchId || w.id === a.watchId)) {
    const base = { id: w.id, chat: w.chat, message: w.anchor };
    if (now >= w.expires) { drop(w.id); results.push({ ...base, status: 'expired' }); continue; }
    if (now < w.due) { results.push({ ...base, status: 'waiting', due: new Date(w.due).toISOString() }); continue; }
    const recent = s.messages({ chat: w.chat, after: w.timestamp, limit: 50 });
    if (recent.some(m => m.fromMe !== true && m.timestamp > w.timestamp)) { drop(w.id); results.push({ ...base, status: 'reply-received' }); continue; }
    const anchor = s.getMessage(w.chat, w.anchor);
    if (!anchor || anchor.deleted || anchor.edited || anchor.text !== w.text) { drop(w.id); results.push({ ...base, status: 'message-changed' }); continue; }
    if (recent.some(m => m.id !== w.anchor && m.fromMe === true && m.timestamp >= w.timestamp)) { drop(w.id); results.push({ ...base, status: 'you-wrote-again' }); continue; }
    if (!connected) { results.push({ ...base, status: 'cannot-tell', note: 'WhatsApp is not connected, so a reply may not be synced yet.' }); continue; }
    results.push({ ...base, status: 'review-only', text: 'Just following up on my earlier message. Do you have an update?', note: 'No reply in synced history. A suggestion only; nothing was sent.' });
  }
  return { history: 'partial', watches: results };
}

export function draftUpdates(bridge, { updates }) {
  const chats = updates.map(u => jid(u.chat));
  if (new Set(chats).size !== chats.length) throw new Error('Each update needs a different person');
  for (const c of chats) {
    if (!directChat.test(c)) throw new Error('Updates go to one person each, not to groups: ' + c);
    bridge.check(c, true);
  }
  const saved = updates.map((u, i) => { const d = bridge.store.draft(chats[i], u.text); bridge.store.event('draft', chats[i], { id: d.id }); return { chat: chats[i], draftId: d.id, text: u.text }; });
  return { status: 'drafts-saved', drafts: saved, note: 'Saved as local drafts only (list_drafts shows them). Nothing was sent.' };
}

// One "Task:" line and an optional "Due: YYYY-MM-DD" line become a spreadsheet row. Formula-like text is made literal.
export function taskRow(bridge, { chat, id }) {
  const m = bridge.message(jid(chat), id);
  if (typeof m.text !== 'string' || m.text.length > 2000) return { status: 'clarify', note: 'The message has no text, or is too long.' };
  const lines = m.text.split(/\r?\n/).map(x => x.trim());
  const tasks = lines.filter(x => /^task:/i.test(x)).map(x => x.slice(5).trim());
  if (tasks.length !== 1 || !tasks[0] || tasks[0].length > 100 || /[\p{Cc}\p{Cf}]/u.test(tasks[0])) return { status: 'clarify', note: 'Expected exactly one line starting with "Task:".' };
  const dates = lines.filter(x => /^due:/i.test(x)).map(x => x.slice(4).trim());
  let due = '';
  if (dates.length) {
    const value = dates[0];
    if (dates.length !== 1 || !/^\d{4}-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
      return { status: 'clarify-date', note: 'Due must be one date written as YYYY-MM-DD.' };
    due = value;
  }
  const task = /^[=+@-]/.test(tasks[0]) ? "'" + tasks[0] : tasks[0];
  return { status: 'preview-only', source: { chat: m.chat, id: m.id }, row: { Task: task, Due: due }, note: 'Relay does not write to Google Sheets. Add the row with a spreadsheet tool after the owner agrees.' };
}
