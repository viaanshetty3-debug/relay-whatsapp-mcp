// Inbox tools (from the inbox previews): reply from history, follow-up watches, update drafts and task rows.
// Synthetic chats only. None of these tools may send, mark read or reach WhatsApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { followUp } from '../src/inbox.js';

const ana = '15550100021@s.whatsapp.net', ben = '15550100022@s.whatsapp.net', kai = '15550100023@s.whatsapp.net', team = '120363000000000021@g.us';
const t0 = Date.UTC(2026, 11, 18, 1, 0) / 1000; // 09:00 Singapore

function setup(t, { allowed = [], readOnly = false, state = 'connected' } = {}) {
  const store = new Store(':memory:'); t.after(() => store.close());
  const sent = [], read = [];
  store.put('contacts', { id: ana, name: 'Ana Sample' }); store.put('contacts', { id: ben, name: 'Ben Sample' });
  store.put('chats', { id: ana, unreadCount: 3, conversationTimestamp: t0 + 500 });
  store.put('chats', { id: ben, unreadCount: 1, conversationTimestamp: t0 + 400 });
  store.put('chats', { id: kai, unreadCount: 0, conversationTimestamp: t0 + 300 });
  store.put('chats', { id: team, name: 'Sample team', unreadCount: 2, conversationTimestamp: t0 + 450 });
  const add = (chat, id, text, fields = {}) => store.message({ chat, id, key: { remoteJid: chat, id, fromMe: !!fields.fromMe }, kind: 'conversation', timestamp: t0, text, sender: fields.fromMe ? undefined : chat, ...fields });
  add(ana, 'a0', 'Old question before my reply?', { timestamp: t0 - 100 });
  add(ana, 'a1', 'Here is the plan', { fromMe: true, timestamp: t0 });
  add(ana, 'a2', 'Can you send the sample slides by Friday?', { timestamp: t0 + 60 });
  add(ana, 'a3', 'Please book the sample room', { timestamp: t0 + 120 });
  add(ana, 'a4', 'Cancel the book the sample room request', { timestamp: t0 + 180 });
  add(ana, 'a5', 'Lovely, thanks', { timestamp: t0 + 240 });
  add(ben, 'b1', 'Pickup is at 4:30 pm by the sample gate', { timestamp: t0 + 30 });
  add(ben, 'b2', 'Task: Order sample chairs\nDue: 2026-12-24\nThanks', { timestamp: t0 + 90 });
  add(ben, 'b3', 'Task: =SUM(A1:A9)', { timestamp: t0 + 95 });
  add(kai, 'k1', 'Did the sample parcel arrive?', { fromMe: true, timestamp: t0 + 10 });
  add(team, 'g1', 'Could you share the sample agenda?', { timestamp: t0 + 20, sender: ben });
  const wa = { status: () => ({ state }), send: async (...x) => { sent.push(x); return { id: 'x' }; }, markRead: async (...x) => read.push(x), connected() { throw new Error('no WhatsApp in tests'); } };
  const bridge = new Bridge(store, wa, { allowed: new Set(allowed), readOnly });
  return { store, bridge, sent, read };
}
async function connect(t, bridge) {
  const server = mcpServer(bridge), client = new Client({ name: 'inbox-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  return async (name, args, error) => {
    const r = await client.callTool({ name, arguments: args });
    if (error) { assert.ok(r.isError, 'expected an error'); assert.match(r.content[0].text, error); return; }
    assert.ok(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text);
  };
}

test('inbox tools are offered, and as their own toolset group', async t => {
  const { bridge } = setup(t); const server = mcpServer(bridge), client = new Client({ name: 'x', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b); t.after(() => client.close());
  const names = (await client.listTools()).tools.map(x => x.name);
  for (const n of ['suggest_reply_from_history', 'follow_up', 'draft_updates', 'task_row_from_message']) assert.ok(names.includes(n), n);
  const { offeredTools } = await import('../src/toolsets.js');
  assert.deepEqual(offeredTools(bridge.definitions, 'inbox').map(x => x.name).sort(), ['activity_alerts', 'draft_updates', 'follow_up', 'list_profiles', 'status', 'suggest_reply_from_history', 'task_row_from_message'].filter(n => n !== 'list_profiles').sort());
});

test('inbox tools respect ALLOWED_CHATS', async t => {
  const { bridge } = setup(t, { allowed: [ben] }), call = await connect(t, bridge);
  await call('suggest_reply_from_history', { query: 'pickup', chats: [ana] }, /outside ALLOWED_CHATS/);
  await call('draft_updates', { updates: [{ chat: ana, text: 'hi' }] }, /outside ALLOWED_CHATS/);
  await call('task_row_from_message', { chat: ana, id: 'a2' }, /outside ALLOWED_CHATS/);
  await call('follow_up', { action: 'watch', chat: ana, id: 'a1', due: new Date(Date.now() + 3600e3).toISOString() }, /outside ALLOWED_CHATS/);
});

test('suggest_reply_from_history cites one clear match and asks to clarify otherwise', async t => {
  const { bridge, sent } = setup(t), call = await connect(t, bridge);
  const one = await call('suggest_reply_from_history', { query: 'Find messages about pickup', chats: [ben, ana] });
  assert.equal(one.status, 'review-only'); assert.equal(one.draft.text, 'Does 4:30 pm still work for pickup?');
  assert.deepEqual(one.draft.citations, [{ chat: ben, id: 'b1' }]);
  assert.equal((await call('suggest_reply_from_history', { query: 'sample', chats: [ben, ana] })).status, 'clarify');
  assert.equal((await call('suggest_reply_from_history', { query: 'unicorn', chats: [ana] })).status, 'no-local-match');
  assert.equal((await call('suggest_reply_from_history', { query: 'about the', chats: [ana] })).status, 'clarify');
  assert.equal(sent.length, 0);
});

test('follow_up watches my message and suggests a line only when no reply came', t => {
  const { bridge, store, sent } = setup(t);
  const now = (t0 + 20) * 1000, due = new Date(now + 3600e3).toISOString();
  assert.throws(() => followUp(bridge, { action: 'watch', chat: ana, id: 'a2', due }, now), /your own text messages/);
  assert.throws(() => followUp(bridge, { action: 'watch', chat: kai, id: 'k1', due: new Date(now - 1).toISOString() }, now), /future time/);
  assert.throws(() => followUp(bridge, { action: 'watch', chat: kai, id: 'k1', due, expires: new Date(now + 8 * 86400e3).toISOString() }, now), /at most 7 days/);
  const w = followUp(bridge, { action: 'watch', chat: kai, id: 'k1', due }, now);
  assert.equal(w.status, 'watching');
  assert.equal(followUp(bridge, { action: 'watch', chat: kai, id: 'k1', due }, now).status, 'already-watching');
  assert.equal(followUp(bridge, { action: 'check' }, now).watches[0].status, 'waiting');
  const later = now + 2 * 3600e3;
  const check = followUp(bridge, { action: 'check' }, later).watches[0];
  assert.equal(check.status, 'review-only'); assert.match(check.text, /following up/);
  // A reply arrives: the watch closes.
  store.message({ chat: kai, id: 'k2', key: { remoteJid: kai, id: 'k2', fromMe: false }, kind: 'conversation', timestamp: t0 + 30, text: 'Yes it did', sender: kai });
  assert.equal(followUp(bridge, { action: 'check' }, later).watches[0].status, 'reply-received');
  assert.deepEqual(followUp(bridge, { action: 'list' }, later).watches, []);
  // Expiry, cancel, and a disconnected bridge.
  const w2 = followUp(bridge, { action: 'watch', chat: ana, id: 'a1', due: new Date(now + 60e3).toISOString(), expires: new Date(now + 120e3).toISOString() }, now);
  assert.equal(followUp(bridge, { action: 'check', watchId: w2.id }, now + 200e3).watches[0].status, 'expired');
  const w3 = followUp(bridge, { action: 'watch', chat: ana, id: 'a1', due }, now);
  assert.equal(followUp(bridge, { action: 'cancel', watchId: w3.id }, now).status, 'cancelled');
  assert.throws(() => followUp(bridge, { action: 'cancel', watchId: w3.id }, now), /not found/);
  assert.equal(sent.length, 0);
});

test('follow_up cannot tell while WhatsApp is disconnected, and survives a new Bridge on the same store', t => {
  const { bridge, store } = setup(t, { state: 'disconnected' });
  const now = (t0 + 20) * 1000;
  followUp(bridge, { action: 'watch', chat: kai, id: 'k1', due: new Date(now + 60e3).toISOString() }, now);
  const again = new Bridge(store, { status: () => ({ state: 'disconnected' }) }, { allowed: new Set(), readOnly: false });
  assert.equal(followUp(again, { action: 'check' }, now + 120e3).watches[0].status, 'cannot-tell');
});

test('draft_updates saves one local draft per person and refuses groups, repeats and read-only mode', async t => {
  const { bridge, store, sent } = setup(t), call = await connect(t, bridge);
  const out = await call('draft_updates', { updates: [{ chat: ana, text: 'Board at four.' }, { chat: '+1 555 010 0022', text: 'Bring a clock.' }] });
  assert.equal(out.drafts.length, 2); assert.equal(out.drafts[1].chat, ben);
  assert.deepEqual(store.drafts().map(d => d.text).sort(), ['Board at four.', 'Bring a clock.']);
  await call('draft_updates', { updates: [{ chat: team, text: 'x' }] }, /not to groups/);
  await call('draft_updates', { updates: [{ chat: ana, text: 'x' }, { chat: ana, text: 'y' }] }, /different person/);
  await call('draft_updates', { updates: [1, 2, 3, 4].map(n => ({ chat: '1555010010' + n, text: 'x' })) }, /3/);
  assert.equal(sent.length, 0);
  const ro = setup(t, { readOnly: true }), roCall = await connect(t, ro.bridge);
  await roCall('draft_updates', { updates: [{ chat: ana, text: 'x' }] }, /read-only/);
});

test('task_row_from_message makes a literal row or asks to clarify', async t => {
  const { bridge } = setup(t), call = await connect(t, bridge);
  assert.deepEqual((await call('task_row_from_message', { chat: ben, id: 'b2' })).row, { Task: 'Order sample chairs', Due: '2026-12-24' });
  assert.equal((await call('task_row_from_message', { chat: ben, id: 'b3' })).row.Task, "'=SUM(A1:A9)");
  assert.equal((await call('task_row_from_message', { chat: ana, id: 'a2' })).status, 'clarify');
  await call('task_row_from_message', { chat: ana, id: 'missing' }, /not found/);
});
