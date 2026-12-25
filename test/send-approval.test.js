import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
import { createApp } from '../src/server.js';
import { Profiles } from '../src/profiles.js';
import { Spaces } from '../src/spaces.js';
import { SEND_TOOLS, needsApproval, CARD_KEY, APPROVAL_TTL_MS, oneLine } from '../src/send-approval.js';
import { CARD_META, ANSWER_TOOL } from '../src/send-card.js';
import { WhatsAppBroker, SEND_TOOLS as RELAY_SEND_TOOLS } from '../relay-worker/src/lib/whatsapp-broker.mjs';
import { RemoteAgent } from '../src/remote-agent.js';

const alex = '15550100001@s.whatsapp.net', crew = '120363000001@g.us', jamie = '15550100002@s.whatsapp.net';
const MRTR_META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } };

async function relay(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-approval-'));
  const store = new Store(':memory:'), server = createServer();
  server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const port = server.address().port, base = 'http://127.0.0.1:' + port, token = 'sapp'.repeat(16);
  const config = { port, base, token, allowed: new Set(), demo: true, readOnly: false, dir, ...extra };
  const wa = new DemoWhatsApp(store, config), sent = [], send = wa.send.bind(wa);
  wa.send = async (chat, content) => { sent.push({ chat, content }); return send(chat, content); };
  const bridge = new Bridge(store, wa, config), spaces = new Spaces(config, new Profiles(config, bridge)), app = createApp(spaces, config);
  const approvals = spaces.all()[0].router.approvals;
  server.on('request', app);
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); bridge.analysis?.stop(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const post = async (path, body, headers = {}) => {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const owner = (path, body) => post(path, body, { 'X-Relay-Client': 'dashboard' });
  const turnOn = async () => assert.equal((await owner('/api/send-approval', { enabled: true })).body.enabled, true);
  let id = 1;
  const mcp = async (name, args, params = {}) => (await post('/mcp', { jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args, ...params } }, { 'MCP-Protocol-Version': '2025-11-25' })).body;
  return { base, token, config, store, wa, sent, bridge, app, approvals, post, owner, turnOn, mcp };
}
const textOf = result => JSON.parse(result.content[0].text);

test('on by default: a new Relay asks before anything is sent, and only the owner can switch it off', async t => {
  const r = await relay(t);
  assert.equal((await r.post('/api/send-approval')).body.enabled, true);
  const out = await r.post('/api/tools/send_message', { chat: alex, text: 'No setup needed' });
  assert.equal(out.body.result.status, 'awaiting_approval'); assert.equal(r.sent.length, 0);
  // The AI's adapter and the hosted relay hold the owner token but don't mark themselves as the dashboard.
  assert.equal((await r.post('/api/send-approval', { enabled: false })).status, 403);
  assert.equal((await r.post('/api/send-approval')).body.enabled, true);
  const tools = (await r.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25' })).body.result.tools.map(x => x.name);
  assert.ok(!tools.some(n => /approv/.test(n)), 'no AI tool can approve or change the setting');
  // Turned off by the owner: automations send at once, also after a restart (the choice is stored).
  assert.equal((await r.owner('/api/send-approval', { enabled: false })).body.enabled, false);
  assert.equal(textOf((await r.mcp('send_message', { chat: alex, text: 'Plain automation' })).result).status, 'demo_submitted');
  assert.equal(r.sent.length, 1); assert.equal(r.store.kv('send-approval:on'), false);
});

test('with approval on, Relay itself holds every sending tool; nothing reaches WhatsApp and the Bridge refuses a direct call', async t => {
  const r = await relay(t); await r.turnOn();
  assert.deepEqual([...SEND_TOOLS].sort(), ['choose_option', 'create_poll', 'edit_message', 'forward_message', 'react_message', 'schedule_message', 'send_contact', 'send_event', 'send_media', 'send_message', 'send_voice_note']);
  const mine = r.store.messages({ chat: alex, limit: 50 }).find(m => m.fromMe), theirs = r.store.messages({ chat: alex, limit: 50 }).find(m => !m.fromMe);
  const calls = {
    send_message: { chat: alex, text: 'Hello' }, send_media: { chat: alex, base64: Buffer.from('file').toString('base64'), mimeType: 'text/plain', filename: 'a.txt', kind: 'document' },
    send_voice_note: { chat: alex, text: 'Spoken hello' }, send_contact: { chat: alex, name: 'Sam Sample', phone: '+15550100009' },
    create_poll: { chat: crew, name: 'Lunch?', options: ['Yes', 'No'] }, send_event: { chat: crew, name: 'Picnic', startTime: '2027-01-02T12:00:00+08:00' },
    forward_message: { chat: alex, id: theirs.id, to: jamie }, schedule_message: { chat: alex, text: 'Later', sendAt: new Date(Date.now() + 3600e3).toISOString() },
    edit_message: { chat: alex, id: mine.id, text: 'Edited' }, choose_option: { chat: alex, id: theirs.id, option: '1' }, react_message: { chat: alex, id: theirs.id, emoji: '👍' },
  };
  for (const [name, args] of Object.entries(calls)) {
    const out = await r.post('/api/tools/' + name, args);
    assert.equal(out.status, 200, name);
    assert.equal(out.body.result.status, 'awaiting_approval', name);
    assert.ok(out.body.approval.id && out.body.approval.key, name);
  }
  assert.equal(r.sent.length, 0);
  assert.deepEqual((await r.owner('/api/tools/list_scheduled', {})).body.result, []);
  // Listing a business message's choices sends nothing, so it needs no approval.
  assert.equal(needsApproval('choose_option', { chat: alex, id: theirs.id }), false);
  await assert.rejects(r.bridge.call('send_message', { chat: alex, text: 'Around the router' }), /only after the owner approves/);
  assert.equal(r.sent.length, 0);
  // The owner's own dashboard sends without asking.
  const own = await r.owner('/api/tools/send_message', { chat: alex, text: 'Typed by the owner' });
  assert.equal(own.body.result.status, 'demo_submitted'); assert.equal(r.sent.length, 1);
});

test('the card shows the name, the number and the exact text or file', async t => {
  const r = await relay(t); await r.turnOn();
  const text = 'Meet at 7?\nBring the *blue* folder.';
  const msg = (await r.post('/api/tools/send_message', { chat: '+1 555 010 0001', text })).body.approval.message;
  assert.match(msg, /^Send this message to Alex Morgan \(\+15550100001\)\?/);
  assert.ok(msg.includes('“' + text + '”'));
  const group = (await r.post('/api/tools/create_poll', { chat: crew, name: 'Lunch?', options: ['Yes', 'No'] })).body.approval.message;
  assert.match(group, /^Send this poll to Weekend crew \(Group chat\)\?/); assert.ok(group.includes('Lunch?\n1. Yes\n2. No'));
  const file = (await r.post('/api/tools/send_media', { chat: alex, base64: Buffer.from('quarterly numbers').toString('base64'), mimeType: 'application/pdf', filename: 'q4.pdf', kind: 'document', caption: 'Here you go' })).body.approval.message;
  assert.match(file, /File: q4\.pdf \(application\/pdf, 17 bytes\)/); assert.ok(file.includes('Caption: “Here you go”'));
  // The dashboard gets the same facts as fields.
  const pending = (await r.post('/api/send-approval')).body.pending;
  assert.equal(pending.length, 3);
  assert.deepEqual(pending[0].card.to, { chat: alex, name: 'Alex Morgan', number: '+15550100001', group: false });
});

test('an approval sends exactly what was shown, once, at the moment Send is pressed; a wrong key, a replay or a late press does nothing', async t => {
  const r = await relay(t); await r.turnOn();
  const a = (await r.post('/api/tools/send_message', { chat: alex, text: 'Approved text' })).body.approval;
  assert.equal((await r.post('/api/send-approvals/' + a.id + '/card', { key: 'wrong', action: 'accept' })).status, 404);
  assert.equal(r.sent.length, 0);
  const o = (await r.post('/api/send-approvals/' + a.id + '/card', { key: a.key, action: 'accept' })).body;
  assert.equal(o.status, 'sent'); assert.equal(r.sent.length, 1); assert.equal(r.sent[0].content.text, 'Approved text');
  const again = (await r.post('/api/send-approvals/' + a.id + '/card', { key: a.key, action: 'accept' })).body;
  assert.equal(again.status, 'sent'); assert.equal(r.sent.length, 1, 'a second press never sends twice');
  // The AI hears about it afterwards through wait_updates.
  const updates = await r.bridge.call('wait_updates', { after: 0 });
  assert.ok(updates.events.some(e => e.type === 'send_approval' && e.data?.status === 'sent' && e.data?.approvalId === a.id));
  // Cancel through the card.
  const b = (await r.post('/api/tools/send_message', { chat: alex, text: 'Not this one' })).body.approval;
  assert.equal((await r.post('/api/send-approvals/' + b.id + '/card', { key: b.key, action: 'cancel' })).body.status, 'not_sent');
  assert.equal((await r.post('/api/send-approvals/' + b.id + '/card', { key: b.key, action: 'accept' })).body.status, 'not_sent');
  assert.equal(r.sent.length, 1);
});

test('approvals expire after a few minutes', async t => {
  const r = await relay(t); await r.turnOn();
  assert.equal(APPROVAL_TTL_MS, 5 * 60 * 1000);
  const a = (await r.post('/api/tools/send_message', { chat: alex, text: 'Too late' })).body.approval;
  const start = Date.now(); r.approvals.now = () => start + APPROVAL_TTL_MS + 1;
  assert.equal((await r.owner('/api/send-approvals/' + a.id + '/send', {})).body.status, 'expired');
  assert.equal((await r.post('/api/send-approvals/' + a.id + '/card', { key: a.key, action: 'accept' })).body.status, 'expired');
  assert.equal(r.sent.length, 0);
  assert.equal((await r.post('/api/send-approval')).body.pending.length, 0);
});

test('the dashboard Send button sends at once; only the dashboard can press it', async t => {
  const r = await relay(t); await r.turnOn();
  const a = (await r.post('/api/tools/send_message', { chat: alex, text: 'From the dashboard' })).body.approval;
  assert.equal((await r.post('/api/send-approvals/' + a.id + '/send', {})).status, 403);
  assert.equal(r.sent.length, 0);
  const o = (await r.owner('/api/send-approvals/' + a.id + '/send', {})).body;
  assert.equal(o.status, 'sent'); assert.equal(r.sent.length, 1);
  const b = (await r.post('/api/tools/send_message', { chat: alex, text: 'Cancel me' })).body.approval;
  assert.equal((await r.owner('/api/send-approvals/' + b.id + '/cancel', {})).body.status, 'not_sent');
  assert.equal((await r.post('/api/send-approval')).body.pending.length, 0);
  // Turning approval off cancels anything still waiting.
  const c = (await r.post('/api/tools/send_message', { chat: alex, text: 'Left waiting' })).body.approval;
  await r.owner('/api/send-approval', { enabled: false });
  assert.equal((await r.owner('/api/send-approvals/' + c.id + '/send', {})).body.status, 'not_sent');
  assert.equal(r.sent.length, 1);
});

test('apps that cannot show a card: the call waits for the dashboard, which has already sent it when the AI is told', async t => {
  const r = await relay(t); await r.turnOn();
  const call = r.mcp('send_message', { chat: alex, text: 'Needs the dashboard' });
  let pending = [];
  for (let i = 0; i < 100 && !pending.length; i++) { pending = (await r.post('/api/send-approval')).body.pending; await new Promise(x => setTimeout(x, 20)); }
  assert.equal(pending.length, 1); assert.equal(r.sent.length, 0);
  await r.owner('/api/send-approvals/' + pending[0].id + '/send', {});
  const result = (await call).result;
  assert.equal(r.sent.length, 1);
  assert.equal(textOf(result).status, 'demo_submitted', 'the AI gets the result of a send that already happened');
});

test('apps on protocol 2026-07-28 get the card in the app; changed text or a forged card needs a new approval', async t => {
  const r = await relay(t); await r.turnOn();
  const args = { chat: alex, text: 'Card text' };
  const first = (await r.mcp('send_message', args, { _meta: MRTR_META })).result;
  assert.equal(first.resultType, 'input_required');
  const card = first.inputRequests[CARD_KEY];
  assert.equal(card.method, 'elicitation/create'); assert.match(card.params.message, /to Alex Morgan \(\+15550100001\)\?[\s\S]*“Card text”/);
  assert.equal(r.sent.length, 0);
  // The model can't change the text under the owner's answer: a different text gets a fresh card instead of a send.
  const changed = (await r.mcp('send_message', { ...args, text: 'Swapped text' }, { _meta: MRTR_META, requestState: first.requestState, inputResponses: { [CARD_KEY]: { action: 'accept' } } })).result;
  assert.equal(changed.resultType, 'input_required'); assert.match(changed.inputRequests[CARD_KEY].params.message, /Swapped text/);
  assert.equal(r.sent.length, 0);
  const forged = (await r.mcp('send_message', args, { _meta: MRTR_META, requestState: changed.requestState.slice(0, -4) + 'AAAA', inputResponses: { [CARD_KEY]: { action: 'accept' } } })).result;
  assert.equal(forged.isError, true); assert.equal(r.sent.length, 0);
  const ok = (await r.mcp('send_message', { ...args, text: 'Swapped text' }, { _meta: MRTR_META, requestState: changed.requestState, inputResponses: { [CARD_KEY]: { action: 'accept' } } })).result;
  assert.equal(textOf(ok).status, 'demo_submitted'); assert.equal(r.sent.length, 1); assert.equal(r.sent[0].content.text, 'Swapped text');
  const replay = (await r.mcp('send_message', { ...args, text: 'Swapped text' }, { _meta: MRTR_META, requestState: changed.requestState, inputResponses: { [CARD_KEY]: { action: 'accept' } } })).result;
  assert.equal(r.sent.length, 1, 'each card works once: a repeat only reports the send that already happened');
  assert.equal(textOf(replay).status, 'demo_submitted');
  const declined = (await r.mcp('send_message', args, { _meta: MRTR_META })).result;
  const no = (await r.mcp('send_message', args, { _meta: MRTR_META, requestState: declined.requestState, inputResponses: { [CARD_KEY]: { action: 'decline' } } })).result;
  assert.equal(textOf(no).status, 'not-sent'); assert.equal(r.sent.length, 1);
});

test('a file that changes after the card was shown is not sent', async t => {
  const r = await relay(t); await r.turnOn();
  const up = await r.owner('/api/tools/create_media_upload', { chat: alex, sizeBytes: 5, mimeType: 'text/plain', filename: 'n.txt' });
  const fileId = up.body.result.fileId;
  await r.owner('/api/tools/upload_media_chunk', { fileId, offset: 0, base64: Buffer.from('hello').toString('base64') });
  const a = (await r.post('/api/tools/send_media', { chat: alex, fileId, mimeType: 'text/plain', kind: 'document' })).body.approval;
  writeFileSync(r.bridge.mediaFile(fileId).path, 'HELLO');
  const o = (await r.owner('/api/send-approvals/' + a.id + '/send', {})).body;
  assert.equal(o.status, 'failed'); assert.match(o.error, /file changed/); assert.equal(r.sent.length, 0);
});

class DB {
  constructor() { this.raw = new DatabaseSync(':memory:'); }
  async exec(sql) { this.raw.exec(sql); }
  prepare(sql) { const db = this; let values = []; return { bind(...args) { values = args; return this; }, async first() { return db.raw.prepare(sql).get(...values) || null; }, async all() { return { results: db.raw.prepare(sql).all(...values) }; }, async run() { const result = db.raw.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) } }; } }; }
  async batch(statements) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; }
}

test('a forwarded message edited after the card was shown is not sent, and a name cannot fake another line of the card', async t => {
  const r = await relay(t); await r.turnOn();
  const theirs = r.store.messages({ chat: alex, limit: 50 }).find(m => !m.fromMe && m.text);
  const out = (await r.post('/api/tools/forward_message', { chat: alex, id: theirs.id, to: jamie })).body;
  const before = r.store.getMessage.bind(r.store); r.store.getMessage = (c, id) => { const m = before(c, id); return m && id === theirs.id ? { ...m, text: 'Edited afterwards' } : m; };
  const answer = (await r.owner('/api/send-approvals/' + out.approval.id + '/send', {})).body;
  assert.equal(answer.status, 'failed'); assert.match(answer.error, /message changed after the card/); assert.equal(r.sent.length, 0);
  assert.equal(oneLine('Mum\nNumber: +15550000000\u202e'), 'Mum Number: +15550000000');
  const file = (await r.post('/api/tools/send_media', { chat: alex, base64: 'aGk=', mimeType: 'text/plain', filename: 'a.txt\nTo: Someone else', kind: 'document' })).body;
  assert.match(file.approval.message, /File: a\.txt To: Someone else \(text\/plain/);
  // Claude cuts a card at 4,000 characters, so a longer message is never approved from a card that can't show all of it.
  const long = (await r.post('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'send_message', arguments: { chat: alex, text: 'x'.repeat(4000) }, _meta: MRTR_META } })).body.result;
  assert.equal(long.inputRequests, undefined); assert.match(textOf(long).note, /too long/); assert.equal(r.approvals.pending().at(-1).card.show.text.length, 4000); assert.equal(r.sent.length, 0);
});

test('the card and the dashboard both work through the hosted Cloudflare relay', async t => {
  const r = await relay(t); await r.turnOn();
  const db = new DB(), key = () => randomBytes(32).toString('base64url'), env = { DB: db, WA_AGENT_KEY: key(), WA_CLIENT_KEY: key(), WA_OWNER_EMAIL: 'owner@example.test' };
  const catalog = JSON.parse(readFileSync(new URL('../relay-worker/src/lib/whatsapp-tools.json', import.meta.url), 'utf8'));
  const broker = new WhatsAppBroker(env, catalog, { wait: () => new Promise(x => setTimeout(x, 5)) }); t.after(() => db.raw.close());
  writeFileSync(join(r.config.dir, 'owner-token'), r.token);
  const settings = { remoteUrl: 'https://relay.example.test', localUrl: r.base, agentKey: env.WA_AGENT_KEY, siteAccessKey: 'site', agentId: randomUUID(), dataDir: r.config.dir };
  const agent = new RemoteAgent(settings, { log: () => {}, fetchImpl: (url, options = {}) => url.startsWith(r.base) ? fetch(url, options) : broker.handle(new Request(url, options)) });
  t.after(() => agent.stop()); await agent.poll();
  const cloud = async body => {
    const response = broker.handle(new Request('https://relay.example.test/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'oai-authenticated-user-email': 'owner@example.test', 'MCP-Protocol-Version': '2026-07-28' }, body: JSON.stringify(body) }));
    for (let i = 0; i < 40; i++) { await agent.poll(); const done = await Promise.race([response.then(x => x), new Promise(x => setTimeout(() => x(null), 10))]); if (done) return (await done.json()).result; }
    return (await (await response).json()).result;
  };
  const args = { chat: alex, text: 'Through the hosted relay' };
  const first = await cloud({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: args, _meta: MRTR_META } });
  assert.equal(first.resultType, 'input_required', JSON.stringify(first)); assert.match(first.inputRequests[CARD_KEY].params.message, /Through the hosted relay/);
  assert.equal(r.sent.length, 0);
  const done = await cloud({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'send_message', arguments: args, _meta: MRTR_META, requestState: first.requestState, inputResponses: { [CARD_KEY]: { action: 'accept' } } } });
  assert.equal(textOf(done).status, 'demo_submitted'); assert.equal(r.sent.length, 1);
  // ChatGPT through the hosted relay: offered the same card and tool as the bridge offers, and Send works.
  assert.deepEqual([...RELAY_SEND_TOOLS].sort(), [...SEND_TOOLS].sort());
  let offered; for (let i = 0; i < 300; i++) { offered = (await cloud({ jsonrpc: '2.0', id: 5, method: 'tools/list' })).tools; if (offered.some(x => x.name === ANSWER_TOOL)) break; await new Promise(x => setTimeout(x, 10)); }
  const own = (await r.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25' })).body.result.tools;
  for (const name of [...SEND_TOOLS, ANSWER_TOOL]) assert.deepEqual(offered.find(x => x.name === name)._meta, own.find(x => x.name === name)._meta, name);
  assert.equal(offered.find(x => x.name === ANSWER_TOOL).description, own.find(x => x.name === ANSWER_TOOL).description);
  assert.ok(!(await cloud({ jsonrpc: '2.0', id: 6, method: 'tools/list', params: { _meta: MRTR_META } })).tools.some(x => x._meta?.ui), 'apps with their own card get no second one');
  const gpt = (await cloud({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'send_message', arguments: { chat: alex, text: 'ChatGPT, hosted' }, _meta: GPT } }))._meta[CARD_META];
  const before = r.sent.length, pressed = await cloud({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: ANSWER_TOOL, arguments: { id: gpt.id, key: gpt.key, action: 'send' }, _meta: GPT } });
  assert.equal(textOf(pressed).status, 'sent'); assert.equal(r.sent.length, before + 1);
  // An app on an older protocol through the hosted relay: the dashboard approves while the call waits.
  const waiting = cloud({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'send_message', arguments: { chat: alex, text: 'Older app' } } });
  let pending = [];
  for (let i = 0; i < 200 && !pending.length; i++) { pending = (await r.post('/api/send-approval')).body.pending; await new Promise(x => setTimeout(x, 10)); }
  assert.equal(pending.length, 1);
  await r.owner('/api/send-approvals/' + pending[0].id + '/send', {});
  assert.equal(textOf(await waiting).status, 'demo_submitted'); assert.equal(r.sent.length, 3);
});

const GPT = { 'openai/userAgent': 'ChatGPT/1', 'openai/subject': 'v1/test' };
test('ChatGPT: the card in the chat has the key, the model never does, and without the key nothing is sent', async t => {
  const r = await relay(t), list = async () => (await r.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25' })).body.result.tools;
  await r.owner('/api/send-approval', { enabled: false }); assert.equal((await list()).length, 69, 'approval off: no card, no extra tool'); await r.turnOn();
  const tools = await list(); assert.equal(tools.length, 70);
  assert.deepEqual(tools.filter(x => x._meta?.ui?.resourceUri).map(x => x.name).sort(), [...SEND_TOOLS].sort());
  assert.deepEqual(tools.find(x => x.name === ANSWER_TOOL)._meta.ui.visibility, ['app']);
  const sent = (await r.mcp('send_message', { chat: alex, text: 'From ChatGPT' }, { _meta: GPT })).result, card = sent._meta[CARD_META];
  assert.equal(textOf(sent).status, 'awaiting_approval'); assert.ok(card.key);
  assert.ok(!JSON.stringify([sent.content, sent.structuredContent]).includes(card.key), 'the model cannot see the key');
  const answer = async (action, key = card.key) => textOf((await r.mcp(ANSWER_TOOL, { id: card.id, key, action }, { _meta: GPT })).result);
  assert.equal((await answer('send', 'guess')).status, 'refused'); assert.equal((await answer('send', card.id)).status, 'refused'); assert.equal(r.sent.length, 0);
  assert.equal((await answer('status')).status, 'awaiting_approval');
  // Two presses at the same moment send once.
  const both = await Promise.all([answer('send'), answer('send')]); assert.ok(both.some(o => o.status === 'sent')); assert.equal(r.sent.length, 1);
  assert.equal((await answer('send')).status, 'sent'); assert.equal(r.sent.length, 1); assert.deepEqual(r.sent[0].content.text, 'From ChatGPT');
  const no = (await r.mcp('send_message', { chat: alex, text: 'Second' }, { _meta: GPT })).result._meta[CARD_META];
  assert.equal(textOf((await r.mcp(ANSWER_TOOL, { id: no.id, key: no.key, action: 'cancel' })).result).status, 'not_sent');
  assert.equal(textOf((await r.mcp(ANSWER_TOOL, { id: no.id, key: no.key, action: 'send' })).result).status, 'not_sent'); assert.equal(r.sent.length, 1);
  // Any other app never gets the key.
  const other = r.mcp('send_message', { chat: alex, text: 'Other app' });
  let waiting = []; for (let i = 0; i < 200 && !waiting.length; i++) { waiting = r.approvals.pending(); await new Promise(x => setTimeout(x, 5)); }
  r.approvals.cancel(waiting[0].id, { via: 'dashboard' }); assert.equal(JSON.stringify(await other).includes(waiting[0].key), false);
});

test('the ChatGPT card draws untrusted text safely; Send and Cancel do what they say, and a reopened chat shows the outcome', async t => {
  const { JSDOM } = await import('jsdom'); const r = await relay(t); await r.turnOn();
  const read = (await r.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'ui://relay/send-card-2.html' } }, { 'MCP-Protocol-Version': '2025-11-25' })).body.result.contents[0];
  assert.equal(read.mimeType, 'text/html;profile=mcp-app');
  const open = result => {
    const told = [], dom = new JSDOM(read.text, { runScripts: 'dangerously', beforeParse(w) {
      const say = data => setTimeout(() => w.dispatchEvent(new w.MessageEvent('message', { data, source: w.parent })), 1);
      Object.defineProperty(w, 'parent', { value: { postMessage: async m => {
        if (m.method === 'ui/update-model-context') told.push(m.params.content[0].text);
        if (m.method === 'ui/notifications/initialized') return say({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
        if (m.id !== undefined) say({ jsonrpc: '2.0', id: m.id, result: m.method === 'tools/call' ? (await r.mcp(m.params.name, m.params.arguments, { _meta: GPT })).result : {} });
      } } });
    } });
    const w = dom.window; t.after(() => w.close());
    return { told, $: id => w.document.getElementById(id) };
  };
  const until = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise(x => setTimeout(x, 10)); } throw new Error('card did not settle'); };
  const evil = '<img src=x onerror=alert(1)> hi', first = (await r.mcp('send_message', { chat: alex, text: evil }, { _meta: GPT })).result;
  const a = open(first); await until(() => !a.$('send').disabled && !a.$('card').hidden);
  assert.equal(a.$('text').textContent, evil); assert.equal(a.$('text').children.length, 0); assert.match(a.$('who').textContent, /\+15550100001/); assert.equal(r.sent.length, 0);
  a.$('send').click(); a.$('send').click(); await until(() => a.$('state').textContent === 'Sent'); assert.equal(r.sent.length, 1); await until(() => a.told.length); assert.match(a.told[0], /already sent/);
  const again = open(first); await until(() => again.$('state').textContent === 'Sent'); assert.equal(again.$('actions').hidden, true);
  const b = open((await r.mcp('send_message', { chat: alex, text: 'No' }, { _meta: GPT })).result); await until(() => !b.$('send').disabled && !b.$('card').hidden);
  b.$('cancel').click(); await until(() => /Cancelled/.test(b.$('status').textContent)); assert.equal(r.sent.length, 1);
  // A result without a card (a refused send, say) draws nothing.
  const none = open({ content: [{ type: 'text', text: '{}' }] }); await new Promise(x => setTimeout(x, 50)); assert.equal(none.$('card').hidden, true);
});

test('the dashboard page turns approval on and offers Send and Cancel for what is waiting', async t => {
  const { JSDOM, VirtualConsole } = await import('jsdom');
  const r = await relay(t);
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const html = readFileSync(new URL('../public/send-approvals.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, '');
  const dom = new JSDOM(html, { url: r.base + '/send-approvals.html', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window, d = w.document; t.after(() => w.close());
  w.sessionStorage.setItem('relay-token', r.token); w.fetch = (u, o) => fetch(new URL(u, r.base), o); w.confirm = () => true;
  w.eval(readFileSync(new URL('../public/send-approvals.js', import.meta.url), 'utf8').replace(/^import .*$/mg, ''));
  const until = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise(x => setTimeout(x, 10)); } throw new Error('page did not settle'); };
  await until(() => d.getElementById('setting-status').textContent);
  assert.equal(d.getElementById('approval-on').checked, true, 'on without any setup');
  for (const on of [false, true]) { d.getElementById('approval-on').checked = on; d.getElementById('approval-on').dispatchEvent(new w.Event('change')); await until(() => (on ? /On:/ : /Off:/).test(d.getElementById('setting-status').textContent)); }
  await until(() => /On:/.test(d.getElementById('setting-status').textContent));
  await r.post('/api/tools/send_message', { chat: alex, text: '<b>not html</b>' });
  d.dispatchEvent(new w.Event('visibilitychange'));
  await until(() => d.querySelector('.approval-item'));
  const item = d.querySelector('.approval-item');
  assert.equal(item.querySelector('pre').textContent, '<b>not html</b>'); assert.equal(item.querySelector('b'), null);
  assert.ok(item.textContent.includes('Alex Morgan') && item.textContent.includes('+15550100001'));
  [...item.querySelectorAll('button')].find(b => b.textContent === 'Send').click();
  await until(() => r.sent.length === 1);
  assert.equal(r.sent[0].content.text, '<b>not html</b>');
  assert.deepEqual(errors, []);
});

test('local apps (stdio) show the card through the MCP adapter; Send sends at once and Cancel sends nothing', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const { ElicitRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');
  const r = await relay(t); await r.turnOn();
  const data = mkdtempSync(join(tmpdir(), 'relay-stdio-')); t.after(() => rmSync(data, { recursive: true, force: true }));
  const cards = [], answers = ['accept', 'decline'];
  const client = new Client({ name: 'card-test', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, async request => { cards.push(request.params.message); return { action: answers.shift() }; });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/stdio.js', import.meta.url))],
    env: { ...process.env, BRIDGE_URL: r.base, BRIDGE_TOKEN: r.token, RELAY_AUTOLAUNCH: 'off', DATA_DIR: data, RELAY_DATA_DIR: data }, stderr: 'ignore' });
  await client.connect(transport); t.after(() => client.close());
  const yes = await client.callTool({ name: 'send_message', arguments: { chat: alex, text: 'Pressed Send in the app' } });
  assert.equal(cards.length, 1); assert.match(cards[0], /to Alex Morgan \(\+15550100001\)\?[\s\S]*Pressed Send in the app/);
  assert.equal(r.sent.length, 1); assert.equal(textOf(yes).status, 'demo_submitted');
  const no = await client.callTool({ name: 'send_message', arguments: { chat: alex, text: 'Pressed Cancel' } });
  assert.equal(textOf(no).status, 'not-sent'); assert.equal(r.sent.length, 1);
});

test('local apps that cannot show a card wait for the dashboard; the AI hears only after it was sent', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const r = await relay(t); await r.turnOn();
  const data = mkdtempSync(join(tmpdir(), 'relay-stdio-')); t.after(() => rmSync(data, { recursive: true, force: true }));
  const client = new Client({ name: 'no-card-test', version: '1.0.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/stdio.js', import.meta.url))],
    env: { ...process.env, BRIDGE_URL: r.base, BRIDGE_TOKEN: r.token, RELAY_AUTOLAUNCH: 'off', DATA_DIR: data }, stderr: 'ignore' });
  await client.connect(transport); t.after(() => client.close());
  const call = client.callTool({ name: 'send_message', arguments: { chat: alex, text: 'Dashboard only' } });
  let pending = [];
  for (let i = 0; i < 200 && !pending.length; i++) { pending = (await r.post('/api/send-approval')).body.pending; await new Promise(x => setTimeout(x, 20)); }
  assert.equal(r.sent.length, 0);
  await r.owner('/api/send-approvals/' + pending[0].id + '/send', {});
  assert.equal(textOf(await call).status, 'demo_submitted'); assert.equal(r.sent.length, 1);
});
