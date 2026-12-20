// Brief message results: name, local time, text and the id to act on, so a chat's history takes little room.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer, localTime, timeZoneName } from '../src/tools.js';

const alice = '15550100011@s.whatsapp.net', bob = '15550100012@s.whatsapp.net', group = '120363000000000011@g.us';
const noon = Date.UTC(2026, 11, 16, 4, 5) / 1000; // 12:05 in Singapore, 04:05 UTC

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-brief-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'); t.after(() => store.close());
  store.put('contacts', { id: alice, name: 'Alice Sample' });
  const add = (chat, id, fields) => store.message({ chat, id, key: { remoteJid: chat, id, fromMe: !!fields.fromMe }, kind: 'conversation', timestamp: noon, ...fields });
  add(alice, 'a1', { text: 'Lunch at the usual place?', sender: alice, starred: true });
  add(alice, 'a2', { text: 'Yes, see you there', fromMe: true, timestamp: noon + 60, status: 3 });
  add(alice, 'a3', { text: '', sender: alice, timestamp: noon + 120, kind: 'documentMessage', hasMedia: true,
    raw: JSON.stringify({ message: { documentMessage: { mimetype: 'application/pdf', fileName: 'menu.pdf', fileLength: 52000 } } }) });
  add(alice, 'a4', { text: '', sender: alice, timestamp: noon + 180, kind: 'audioMessage', hasMedia: true, transcript: 'Running five minutes late',
    raw: JSON.stringify({ message: { audioMessage: { mimetype: 'audio/ogg', ptt: true, seconds: 7 } } }) });
  add(alice, 'a5', { text: 'x'.repeat(1200), sender: alice, timestamp: noon + 240 });
  add(group, 'g1', { text: 'Lunch poll results are in', sender: bob, pushName: 'Bob from work', timestamp: noon + 30 });
  const lines = ['On my way', 'Can you send the slides?', 'Sure, give me ten minutes', 'Thanks!', 'Meeting moved to 3', 'ok 👍', 'Did you see the email from the landlord?', 'Running late, sorry'];
  for (let n = 0; n < 100; n++) add(bob, 'b' + n, { text: lines[n % lines.length], sender: n % 3 ? bob : undefined, fromMe: n % 3 === 0, pushName: 'Bob from work', timestamp: noon + n * 90, status: n % 3 === 0 ? 4 : undefined });
  add(group, 'g3', { text: 'lunch: no sender recorded', timestamp: noon + 32 });
  add(group, 'g2', { text: 'see the sheet', sender: '15550100013@s.whatsapp.net', timestamp: noon + 31, deleted: true });
  const bridge = new Bridge(store, { status: () => ({ state: 'connected' }) }, { allowed: new Set(), readOnly: false, dir });
  const server = mcpServer(bridge), client = new Client({ name: 'brief-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  return async (name, args) => { const r = await client.callTool({ name, arguments: args }); assert.ok(!r.isError, r.content[0].text); return { json: JSON.parse(r.content[0].text), size: r.content[0].text.length }; };
}

test('local times use the chosen zone, and unknown zones are refused plainly', () => {
  assert.equal(localTime(noon, 'Asia/Singapore'), '2026-12-16 12:05');
  assert.equal(localTime(noon, 'UTC'), '2026-12-16 04:05');
  assert.equal(localTime(noon, 'America/New_York'), '2026-12-15 23:05');
  assert.throws(() => timeZoneName('Mars/Olympus'), /Unknown time zone Mars\/Olympus/);
});

test('brief get_messages: name, local time, text, media label and id, nothing else', async t => {
  const call = await fixture(t);
  const { json } = await call('get_messages', { chat: alice, format: 'brief', timeZone: 'Asia/Singapore' });
  assert.equal(json.timeZone, 'Asia/Singapore');
  const byId = Object.fromEntries(json.messages.map(m => [m.id, m]));
  assert.deepEqual(byId.a1, { id: 'a1', name: 'Alice Sample', time: '2026-12-16 12:05', text: 'Lunch at the usual place?' });
  assert.deepEqual(byId.a2, { id: 'a2', name: 'You', time: '2026-12-16 12:06', text: 'Yes, see you there' });
  assert.deepEqual(byId.a3, { id: 'a3', name: 'Alice Sample', time: '2026-12-16 12:07', media: 'document menu.pdf' });
  assert.deepEqual(byId.a4, { id: 'a4', name: 'Alice Sample', time: '2026-12-16 12:08', text: 'Running five minutes late', media: 'voice note 0:07, transcribed' });
  assert.equal(byId.a5.text.length < 560, true);
  assert.match(byId.a5.text, /… \(700 more characters\)$/);
  const whole = await call('get_messages', { chat: alice, format: 'brief', textLimit: 0 });
  assert.equal(whole.json.messages.find(m => m.id === 'a5').text.length, 1200);
});

test('brief is much smaller than compact and full for 100 everyday messages', async t => {
  const call = await fixture(t);
  const sizes = {};
  for (const format of ['brief', 'compact', 'full']) sizes[format] = (await call('get_messages', { chat: bob, format, limit: 100 })).size;
  assert.ok(sizes.brief < sizes.compact * 0.7, JSON.stringify(sizes));
  assert.ok(sizes.compact < sizes.full, JSON.stringify(sizes));
  t.diagnostic('result sizes in characters: ' + JSON.stringify(sizes));
});

test('brief search across chats names the chat, the WhatsApp name or number, and deleted messages', async t => {
  const call = await fixture(t);
  const { json } = await call('search_messages', { query: 'lunch', format: 'brief', timeZone: 'UTC' });
  const g1 = json.messages.find(m => m.id === 'g1');
  assert.deepEqual(g1, { id: 'g1', chat: group, name: 'Bob from work', time: '2026-12-16 04:05', text: 'Lunch poll results are in' });
  assert.ok(json.messages.some(m => m.id === 'a1' && m.chat === alice));
  assert.equal(json.messages.find(m => m.id === 'g3').name, 'Someone in the group', 'a group message with no sender is not named after the group');
  const withContext = await call('search_messages', { chat: group, query: 'poll', format: 'brief', context: 1, timeZone: 'UTC' });
  const hit = withContext.json.messages[0];
  assert.equal(hit.chat, undefined, 'one chat: no chat field');
  assert.deepEqual(hit.after, [{ id: 'g2', name: '+15550100013', time: '2026-12-16 04:05', text: '(deleted)' }]);
});

test('compact search and starred lists, raw still wins, and RELAY_MESSAGE_FORMAT sets the default', async t => {
  const call = await fixture(t);
  const compact = (await call('search_messages', { chat: alice, query: 'lunch', format: 'compact' })).json[0];
  assert.equal(compact.id, 'a1'); assert.equal(compact.key, undefined);
  const full = (await call('search_messages', { chat: alice, query: 'lunch' })).json[0];
  assert.ok(full.key, 'search stays full by default');
  const starred = (await call('list_starred', { format: 'brief', timeZone: 'UTC' })).json;
  assert.deepEqual(starred.messages.map(m => [m.id, m.chat]), [['a1', alice]]);
  assert.ok(Array.isArray((await call('get_messages', { chat: alice, format: 'brief', raw: true })).json), 'raw:true still returns full messages');
  const saved = process.env.RELAY_MESSAGE_FORMAT; process.env.RELAY_MESSAGE_FORMAT = 'brief';
  t.after(() => { if (saved === undefined) delete process.env.RELAY_MESSAGE_FORMAT; else process.env.RELAY_MESSAGE_FORMAT = saved; });
  assert.ok((await call('get_messages', { chat: alice })).json.messages, 'default follows RELAY_MESSAGE_FORMAT');
  assert.ok(Array.isArray((await call('get_messages', { chat: alice, format: 'compact' })).json), 'an explicit format still wins');
});
