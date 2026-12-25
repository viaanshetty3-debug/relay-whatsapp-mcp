// Activity alerts (from the incoming-activity preview): owner-chosen chats, alerts without message content,
// acknowledgement, a bounded queue that loses nothing when full, and alerts that survive a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { setAlertChats, activityAlerts, ALERT_CAPACITY } from '../src/activity.js';

const ana = '15550100041@s.whatsapp.net', ben = '15550100042@s.whatsapp.net';
let n = 0;
function incoming(store, chat, text = 'Secret sample text', fromMe = false) {
  const id = 'm' + (++n), m = { chat, id, key: { remoteJid: chat, id, fromMe }, text, fromMe, timestamp: 1766000000 + n, kind: 'conversation', sender: fromMe ? undefined : chat, pushName: 'Sample Person' };
  store.message(m); store.event('message', chat, m); return m;
}
function setup(t, filename = ':memory:', config = {}) {
  const store = new Store(filename); t.after(() => store.close());
  store.put('contacts', { id: ana, name: 'Ana Sample' });
  return { store, bridge: new Bridge(store, { status: () => ({ state: 'connected' }) }, { allowed: new Set(), readOnly: false, ...config }) };
}

test('alerts name only the chat, for chats the owner chose, starting from when alerts were turned on', async t => {
  const { store, bridge } = setup(t);
  assert.equal(activityAlerts(bridge).alerts.length, 0);
  incoming(store, ana, 'from before alerts were on');
  setAlertChats(bridge, [ana]);
  incoming(store, ana); incoming(store, ben); incoming(store, ana, 'my own', true);
  const server = mcpServer(bridge), client = new Client({ name: 'alerts', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b); t.after(() => client.close());
  const r = await client.callTool({ name: 'activity_alerts', arguments: {} });
  const text = r.content[0].text, out = JSON.parse(text);
  assert.equal(out.alerts.length, 1);
  assert.deepEqual(Object.keys(out.alerts[0]).sort(), ['activity', 'chat', 'chatName', 'eventId']);
  assert.equal(out.alerts[0].chatName, 'Ana Sample');
  assert.ok(!text.includes('Secret sample text') && !text.includes('Sample Person') && !text.includes('m2'));
  // The tool has no way to choose chats.
  const tool = (await client.listTools()).tools.find(x => x.name === 'activity_alerts');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['acknowledge']);
  assert.equal(tool.annotations.readOnlyHint, true);
});

test('acknowledge clears handled alerts; a full queue keeps the rest for later', t => {
  const { store, bridge } = setup(t);
  setAlertChats(bridge, [ana]);
  for (let i = 0; i < ALERT_CAPACITY + 4; i++) incoming(store, ana);
  let out = activityAlerts(bridge);
  assert.equal(out.alerts.length, ALERT_CAPACITY); assert.equal(out.full, true);
  out = activityAlerts(bridge, { acknowledge: out.alerts[9].eventId });
  assert.equal(out.acknowledged, 10);
  assert.equal(out.alerts.length, 10); // the 6 left plus the 4 that did not fit before: nothing lost
  out = activityAlerts(bridge, { acknowledge: out.alerts.at(-1).eventId });
  assert.equal(out.alerts.length, 0);
  assert.throws(() => activityAlerts(bridge, { acknowledge: 'activity/999999' }), /Unknown alert id/);
});

test('removing a chat or ALLOWED_CHATS hides its alerts; alerts survive a restart', t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-alerts-')), file = join(dir, 'bridge.sqlite');
  {
    const store = new Store(file), bridge = new Bridge(store, {}, { allowed: new Set(), readOnly: false });
    setAlertChats(bridge, [ana, ben]); incoming(store, ana); incoming(store, ben);
    assert.equal(activityAlerts(bridge).alerts.length, 2);
    store.close();
  }
  const { store, bridge } = setup(t, file);
  // after() hooks run in the order they are added, so remove the folder only after setup's hook closes the
  // database: Windows cannot delete an open SQLite file.
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  assert.equal(activityAlerts(bridge).alerts.length, 2);
  setAlertChats(bridge, [ben]);
  assert.deepEqual(activityAlerts(bridge).alerts.map(x => x.chat), [ben]);
  const limited = new Bridge(store, {}, { allowed: new Set([ana]), readOnly: false });
  assert.deepEqual(activityAlerts(limited).alerts, []);
  assert.throws(() => setAlertChats(limited, [ben]), /outside ALLOWED_CHATS/);
  assert.throws(() => setAlertChats(bridge, Array.from({ length: 11 }, (_, i) => '1555010099' + String(i).padStart(2, '0'))), /up to 10/);
  setAlertChats(bridge, []);
  assert.match(activityAlerts(bridge).note, /No chats are chosen/);
});

test('activity alerts page: the owner ticks chats through owner-only routes', async t => {
  const { readFileSync, mkdtempSync: mk, rmSync: rm } = await import('node:fs');
  const { createServer } = await import('node:http');
  const { JSDOM, VirtualConsole } = await import('jsdom');
  const { DemoWhatsApp } = await import('../src/demo.js');
  const { createApp } = await import('../src/server.js');
  const dir = mk(join(tmpdir(), 'relay-alerts-page-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'), server = createServer();
  server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const port = server.address().port, base = 'http://127.0.0.1:' + port;
  const config = { port, base, token: 'alrt'.repeat(16), allowed: new Set(), demo: true, readOnly: false, dir };
  const wa = new DemoWhatsApp(store, config), bridge = new Bridge(store, wa, config); server.on('request', createApp(bridge, config));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); store.close(); });
  assert.equal((await fetch(base + '/api/activity-alerts')).status, 401);
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const html = readFileSync(new URL('../public/activity-alerts.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, '');
  const dom = new JSDOM(html, { url: base + '/activity-alerts.html', runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window, d = w.document; t.after(() => w.close());
  w.sessionStorage.setItem('relay-token', config.token); w.fetch = (url, opts) => fetch(base + url, opts);
  w.eval(readFileSync(new URL('../public/activity-alerts.js', import.meta.url), 'utf8'));
  for (let i = 0; i < 150 && d.querySelectorAll('#alert-chats input').length < 3; i++) await new Promise(r => setTimeout(r, 20));
  const box = [...d.querySelectorAll('#alert-chats input')].find(i => i.value === wa.ids[0]); box.checked = true;
  d.querySelector('#alerts-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 150 && !/on for 1 chat/.test(d.querySelector('#alerts-status').textContent); i++) await new Promise(r => setTimeout(r, 20));
  assert.match(d.querySelector('#alerts-status').textContent, /on for 1 chat/);
  assert.deepEqual(store.kv('activity:chats'), [wa.ids[0]]);
  assert.deepEqual(errors, []);
});
