// Activity alerts (from the incoming-activity preview): the owner picks chats on the dashboard; the AI can then ask
// whether new incoming messages arrived there without receiving any message text, sender or media.
// Alerts wait in a small queue in the profile's own database, so they survive restarts, and stay until acknowledged.
// Chat choice is owner-only (dashboard routes); the MCP tool can only read and acknowledge.
import { jid } from './tools.js';

export const ALERT_CHATS = 10, ALERT_CAPACITY = 16;
const STATE = 'activity:state', CHATS = 'activity:chats';

export function alertChats(store) { return store.kv(CHATS) || []; }

// Owner setting. Turning alerts on starts from now, so old history never turns into alerts.
export function setAlertChats(bridge, chats) {
  if (!Array.isArray(chats) || chats.length > ALERT_CHATS) throw new Error('Choose up to ' + ALERT_CHATS + ' chats');
  const list = [...new Set(chats.map(c => jid(String(c))))];
  for (const c of list) bridge.check(c);
  const s = bridge.store;
  s.transaction(() => {
    const before = alertChats(s), state = s.kv(STATE);
    s.kv(CHATS, list);
    if (!list.length) return s.kv(STATE, null);
    if (!before.length || !state) return s.kv(STATE, { cursor: s.cursor(), pending: [] });
    s.kv(STATE, { cursor: state.cursor, pending: state.pending.filter(p => list.includes(p.chat)) });
  });
  return { chats: list };
}

// Moves new events into the queue. When the queue is full, the cursor stops at the first event that did not fit,
// so it is picked up after an acknowledgement instead of being lost.
function collect(bridge) {
  const s = bridge.store, chats = new Set(alertChats(s));
  if (!chats.size) return null;
  s.transaction(() => {
    const state = s.kv(STATE) || { cursor: s.cursor(), pending: [] };
    for (let page = s.events(state.cursor, 500); page.length; page = s.events(state.cursor, 500)) {
      for (const e of page) {
        if (e.type === 'message' && chats.has(e.chat) && e.data?.fromMe === false && !state.pending.some(p => p.chat === e.chat && p.id === e.data?.id)) {
          if (state.pending.length >= ALERT_CAPACITY) { s.kv(STATE, state); return; }
          state.pending.push({ seq: e.seq, chat: e.chat, id: e.data?.id });
        }
        state.cursor = e.seq;
      }
    }
    s.kv(STATE, state);
  });
  return s.kv(STATE);
}

export function activityAlerts(bridge, { acknowledge } = {}) {
  const s = bridge.store;
  if (!alertChats(s).length) return { alerts: [], chatsWatched: 0, note: 'No chats are chosen for activity alerts. The owner picks them on the dashboard (Activity alerts).' };
  let state = collect(bridge);
  let acknowledged = 0;
  if (acknowledge) {
    const seq = Number(String(acknowledge).split('/').pop());
    if (!Number.isSafeInteger(seq) || !state.pending.some(p => p.seq === seq)) throw new Error('Unknown alert id. Use an eventId from the latest alerts.');
    s.transaction(() => { const now = s.kv(STATE); acknowledged = now.pending.filter(p => p.seq <= seq).length; s.kv(STATE, { ...now, pending: now.pending.filter(p => p.seq > seq) }); });
    state = collect(bridge);
  }
  // Recheck before showing: a chat the owner removed or ALLOWED_CHATS no longer permits shows nothing.
  const chats = new Set(alertChats(s)), names = new Map(s.list('chats').map(c => [c.id, c.name])), contacts = new Map(s.list('contacts').map(c => [c.id, c.name]));
  const alerts = state.pending.filter(p => chats.has(p.chat) && bridge.permitted(p.chat))
    .map(p => ({ eventId: 'activity/' + p.seq, chat: p.chat, chatName: contacts.get(p.chat) || names.get(p.chat) || undefined, activity: 'incoming-message' }));
  return { alerts, chatsWatched: chats.size, ...(acknowledge ? { acknowledged } : {}), full: state.pending.length >= ALERT_CAPACITY,
    note: 'Only that a message arrived. To read it, the owner can ask you to open the chat with get_messages. Acknowledge with the last eventId you handled.' };
}
