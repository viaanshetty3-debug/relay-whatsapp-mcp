// Relay 2.0: inbox_digest ("what came in since I last checked") and word/topic search.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, queryWords, wordHits } from '../src/store.js';
import { Bridge } from '../src/tools.js';
import { WhatsApp } from '../src/whatsapp.js';

const ALEX = '6591110001@s.whatsapp.net', SAM = '6591110002@s.whatsapp.net', GROUP = '120363000000000009@g.us', ME = '6589999999@s.whatsapp.net';
const now = () => Math.floor(Date.now() / 1000);

async function setup(t, config = {}) {
  const lib = await import('@whiskeysockets/baileys');
  const store = new Store(':memory:'); config = { allowed: new Set(), readOnly: false, demo: false, ...config };
  const wa = new WhatsApp(store, config, lib); wa.BufferJSON = lib.BufferJSON; wa.sock = { user: { id: ME } }; wa.state = 'connected';
  t.after(() => store.close());
  store.put('chats', { id: GROUP, name: 'Class 3B' });
  store.put('contacts', { id: ALEX, name: 'Alex' });
  let n = 0;
  const say = (chat, text, { ago = 60, from, fromMe = false, kind } = {}) => wa.ingest({
    key: { remoteJid: chat, id: 'm' + (++n), fromMe, ...(chat.endsWith('@g.us') && !fromMe ? { participant: from || SAM } : {}) },
    messageTimestamp: now() - ago, pushName: 'Sam',
    message: kind === 'reaction' ? { reactionMessage: { key: { remoteJid: chat, id: 'm1', fromMe: true }, text: '👍' } } : { conversation: text },
  });
  return { store, wa, say, bridge: new Bridge(store, wa, config) };
}

test('word search: every word in any order, or a ranked topic search; the default is unchanged', async t => {
  const { bridge, say } = await setup(t);
  say(ALEX, 'Café pickup at 6 tomorrow?', { ago: 300 });
  say(SAM, 'I can do the pickup', { ago: 200 });
  say(SAM, 'The cafe on Main St is closed', { ago: 100 });
  say(ALEX, 'Homework is page 42', { ago: 50 });
  const texts = r => r.map(m => m.text);
  assert.deepEqual(texts(await bridge.call('search_messages', { query: 'pickup cafe' })), [], 'default: exact phrase, as before');
  assert.deepEqual(texts(await bridge.call('search_messages', { query: 'pickup cafe', match: 'all' })), ['Café pickup at 6 tomorrow?']);
  assert.deepEqual(texts(await bridge.call('search_messages', { query: 'pickup cafe', match: 'any' })),
    ['Café pickup at 6 tomorrow?', 'The cafe on Main St is closed', 'I can do the pickup'], 'both words first, then newest');
  assert.deepEqual(texts(await bridge.call('search_messages', { query: '?!', match: 'any' })), [], 'no real words: nothing');
  assert.deepEqual(queryWords('Pick-up, CAFÉ café a'), ['pick', 'up', 'cafe']);
  assert.equal(wordHits('café PICKUP', ['cafe', 'pickup', 'tea']), 2);
});

test('inbox digest: new messages from others, grouped by chat, busiest first, and it remembers the last check', async t => {
  const { bridge, say, store } = await setup(t);
  say(ALEX, 'old news', { ago: 3 * 86400 });
  say(GROUP, 'Test moved to Friday', { ago: 900, from: SAM });
  say(GROUP, 'Bring a calculator', { ago: 800, from: SAM });
  say(GROUP, 'And a ruler', { ago: 700, from: SAM });
  say(ALEX, 'Are you free later?', { ago: 600 });
  say(ALEX, 'I said yes', { ago: 500, fromMe: true });
  say(ALEX, '', { ago: 400, kind: 'reaction' });
  const first = await bridge.call('inbox_digest', { perChat: 2 });
  assert.equal(first.totalMessages, 4, 'own messages, reactions and anything older than a day are left out');
  assert.deepEqual(first.chats.map(c => [c.name, c.newMessages, c.group]), [['Class 3B', 3, true], ['Alex', 1, false]]);
  assert.deepEqual(first.chats[0].messages.map(m => m.text), ['Bring a calculator', 'And a ruler'], 'latest few, oldest first');
  assert.ok(first.chats[0].latestAt);
  assert.ok(Number.isFinite(store.kv('digest:last-check')));

  const empty = await bridge.call('inbox_digest', {});
  assert.equal(empty.totalMessages, 0, 'the next digest starts where the last one ended');
  assert.match(empty.note, /Nothing new/);
  say(ALEX, 'Still on?', { ago: 0 });
  assert.equal((await bridge.call('inbox_digest', {})).totalMessages, 1);

  const custom = await bridge.call('inbox_digest', { since: new Date((now() - 4 * 86400) * 1000).toISOString(), includeGroups: false });
  assert.deepEqual(custom.chats.map(c => [c.name, c.newMessages]), [['Alex', 3]], 'since and includeGroups');
  await assert.rejects(bridge.call('inbox_digest', { since: 'last tuesday' }), /ISO 8601/);
});

test('inbox digest respects ALLOWED_CHATS and can leave the last check alone', async t => {
  const { bridge, say, store } = await setup(t, { allowed: new Set([ALEX]) });
  say(ALEX, 'hi', { ago: 100 });
  say(SAM, 'secret', { ago: 100 });
  const d = await bridge.call('inbox_digest', { remember: false });
  assert.deepEqual(d.chats.map(c => c.chat), [ALEX]);
  assert.doesNotMatch(JSON.stringify(d), /secret/);
  assert.equal(store.kv('digest:last-check'), undefined, 'remember:false keeps the previous check');
});
