// Many media downloads at once: Relay runs a few at a time, in order, and the rest wait their turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { DownloadQueue, downloadLimit } from '../src/media-queue.js';

const chat = '15550100003@s.whatsapp.net';
const wait = ms => new Promise(r => setTimeout(r, ms));

// A fake WhatsApp whose downloads each take a while, recording how many run at the same moment.
async function fixture(t, { failIds = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-queue-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'); t.after(() => store.close());
  for (let n = 0; n < 10; n++) store.message({ chat, id: 'doc' + n, key: { remoteJid: chat, id: 'doc' + n }, kind: 'documentMessage', text: '', timestamp: 100 + n, hasMedia: true,
    raw: JSON.stringify({ message: { documentMessage: { mimetype: 'application/pdf', fileName: 'file' + n + '.pdf', fileLength: 5 } } }) });
  const stats = { now: 0, max: 0, started: [], calls: 0 };
  const wa = { status: () => ({ state: 'connected' }), downloadToFile: async (c, id, path) => {
    stats.calls++; stats.started.push(id); stats.now++; stats.max = Math.max(stats.max, stats.now);
    try { await wait(40); if (failIds.includes(id)) throw new Error('CDN refused ' + id); writeFileSync(path, 'hello'); return { filename: id + '.pdf', mimeType: 'application/pdf', sizeBytes: 5 }; }
    finally { stats.now--; }
  } };
  const bridge = new Bridge(store, wa, { allowed: new Set(), readOnly: false, dir });
  const server = mcpServer(bridge), client = new Client({ name: 'queue-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const download = id => client.callTool({ name: 'download_media', arguments: { chat, id, delivery: 'file' } });
  return { stats, download };
}

test('ten download_media calls at once run three at a time, in the order they arrived, and all finish', async t => {
  const { stats, download } = await fixture(t);
  const ids = Array.from({ length: 10 }, (_, n) => 'doc' + n);
  const results = await Promise.all(ids.map(download));
  assert.ok(results.every(r => !r.isError), results.map(r => r.content[0].text).join('\n'));
  assert.equal(stats.max, 3);
  assert.deepEqual(stats.started, ids);
});

test('the same file asked for five times is downloaded once', async t => {
  const { stats, download } = await fixture(t);
  const results = await Promise.all(Array.from({ length: 5 }, () => download('doc1')));
  assert.ok(results.every(r => !r.isError));
  assert.equal(stats.calls, 1);
});

test('a failed download frees its place and the others still finish', async t => {
  const { stats, download } = await fixture(t, { failIds: ['doc0', 'doc1', 'doc2'] });
  const results = await Promise.all(Array.from({ length: 6 }, (_, n) => download('doc' + n)));
  assert.deepEqual(results.map(r => r.isError === true), [true, true, true, false, false, false]);
  assert.match(results[0].content[0].text, /CDN refused doc0/);
  assert.equal(stats.max, 3);
});

test('MEDIA_DOWNLOAD_CONCURRENCY picks 1 to 6, anything else means 3, and no arrival jumps the line', async () => {
  assert.equal(downloadLimit({ MEDIA_DOWNLOAD_CONCURRENCY: '2' }), 2);
  assert.equal(downloadLimit({}), 3);
  for (const bad of ['0', '7', '2.5', 'many']) assert.equal(downloadLimit({ MEDIA_DOWNLOAD_CONCURRENCY: bad }), 3);
  const queue = new DownloadQueue(2), order = [];
  const job = (name, ms) => queue.run(async () => { order.push(name); await wait(ms); });
  const first = [job('a', 30), job('b', 30), job('c', 5)];
  await wait(35); // a and b finish; c gets a's slot before a newcomer can take it
  const late = job('d', 5);
  await Promise.all([...first, late]);
  assert.deepEqual(order, ['a', 'b', 'c', 'd']);
  assert.deepEqual(queue.status(), { active: 0, waiting: 0, limit: 2 });
});
