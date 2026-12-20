// Older files whose stored download link has expired. Runs Baileys' real download and decryption code
// against a fake WhatsApp CDN (a stubbed fetch), with a fake phone answering updateMediaMessage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { WhatsApp } from '../src/whatsapp.js';

const chat = '15550100002@s.whatsapp.net';
const lib = await import('@whiskeysockets/baileys');
const bytes = Buffer.from('Synthetic invoice for a test. '.repeat(400));
const enc = await lib.encryptedStream(bytes, 'document', { logger: { trace() {}, debug() {}, info() {}, warn() {}, error() {} } });
const ciphertext = readFileSync(enc.encFilePath); rmSync(enc.encFilePath, { force: true });

// paths: directPath -> HTTP status the fake CDN answers (200 serves the encrypted file).
async function fixture(t, { paths, phone = 'ok', connected = true }) {
  const realFetch = globalThis.fetch, fetched = [];
  globalThis.fetch = async (url, options) => {
    const { hostname, pathname } = new URL(url); fetched.push(pathname);
    assert.equal(hostname, 'mmg.whatsapp.net');
    const status = paths[pathname] ?? 404;
    return new Response(status === 200 ? ciphertext : 'gone', { status });
  };
  const savedTimeout = process.env.MEDIA_REFRESH_TIMEOUT_MS; process.env.MEDIA_REFRESH_TIMEOUT_MS = '300';
  t.after(() => { globalThis.fetch = realFetch; if (savedTimeout === undefined) delete process.env.MEDIA_REFRESH_TIMEOUT_MS; else process.env.MEDIA_REFRESH_TIMEOUT_MS = savedTimeout; });
  const dir = mkdtempSync(join(tmpdir(), 'relay-reupload-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'); t.after(() => store.close());
  const config = { allowed: new Set(), readOnly: false, demo: false, dir };
  const wa = new WhatsApp(store, config, lib); wa.BufferJSON = lib.BufferJSON;
  const refreshes = [];
  wa.sock = { user: { id: '15550100001@s.whatsapp.net' }, updateMediaMessage: async message => {
    refreshes.push(message.key.id);
    if (phone === 'silent') return new Promise(() => {}); // Baileys itself would wait forever here.
    if (phone === 'gone') throw Object.assign(new Error('Media not available'), { output: { statusCode: 404 } });
    message.message.documentMessage.directPath = '/v/new-link'; return message;
  } };
  wa.state = connected ? 'connected' : 'disconnected';
  wa.ingest({ key: { remoteJid: chat, id: 'old-pdf', fromMe: false }, messageTimestamp: 1700000000, message: { documentMessage: {
    url: 'https://mmg.whatsapp.net/v/old-link?ccb=11', directPath: '/v/old-link', mediaKey: enc.mediaKey, mimetype: 'application/pdf',
    fileName: 'invoice.pdf', fileLength: bytes.length, fileSha256: enc.fileSha256, fileEncSha256: enc.fileEncSha256 } } }, false);
  return { wa, store, config, fetched, refreshes };
}
const decoded = result => Buffer.from(result.base64, 'base64');
const storedPath = store => store.getMessage(chat, 'old-pdf').raw.match(/"directPath":"([^"]+)"/)[1];

test('a 403 from the CDN asks the phone for a new link once, keeps it, and the next download skips the refresh', async t => {
  const f = await fixture(t, { paths: { '/v/old-link': 403, '/v/new-link': 200 } });
  assert.deepEqual(decoded(await f.wa.download(chat, 'old-pdf')), bytes);
  assert.deepEqual(f.refreshes, ['old-pdf']);
  assert.equal(storedPath(f.store), '/v/new-link');
  assert.deepEqual(decoded(await f.wa.download(chat, 'old-pdf')), bytes);
  assert.deepEqual(f.refreshes, ['old-pdf'], 'second download used the saved link');
  assert.deepEqual(f.fetched, ['/v/old-link', '/v/new-link', '/v/new-link']);
});

test('a 410 goes through Baileys\' own reupload path, with one refresh, not two', async t => {
  const f = await fixture(t, { paths: { '/v/old-link': 410, '/v/new-link': 200 } });
  assert.deepEqual(decoded(await f.wa.download(chat, 'old-pdf')), bytes);
  assert.equal(f.refreshes.length, 1);
});

test('a phone that never answers is given up on after the time limit, with a plain reason', async t => {
  const f = await fixture(t, { paths: { '/v/old-link': 403 }, phone: 'silent' });
  const started = Date.now();
  await assert.rejects(f.wa.download(chat, 'old-pdf'), /did not send a new one within 1 second\./);
  assert.ok(Date.now() - started < 5000);
});

test('a phone that no longer has the file, a new link that also fails, and an offline bridge each say so', async t => {
  await assert.rejects((await fixture(t, { paths: { '/v/old-link': 404 }, phone: 'gone' })).wa.download(chat, 'old-pdf'), /no longer has the file/);
  const twice = await fixture(t, { paths: { '/v/old-link': 410, '/v/new-link': 410 } });
  await assert.rejects(twice.wa.download(chat, 'old-pdf'), /still could not be downloaded after WhatsApp sent a new link \(the server answered 410\)/);
  assert.equal(twice.refreshes.length, 1);
  const offline = await fixture(t, { paths: { '/v/old-link': 403 }, connected: false });
  await assert.rejects(offline.wa.download(chat, 'old-pdf'), /Connect WhatsApp so Relay can ask your phone for a new link/);
});

test('a file whose link still works downloads while WhatsApp is disconnected', async t => {
  const f = await fixture(t, { paths: { '/v/old-link': 200 }, connected: false });
  assert.deepEqual(decoded(await f.wa.download(chat, 'old-pdf')), bytes);
  assert.equal(f.refreshes.length, 0);
});

test('download_media through the MCP server refreshes an expired link and returns the file', async t => {
  const f = await fixture(t, { paths: { '/v/old-link': 403, '/v/new-link': 200 } });
  const bridge = new Bridge(f.store, f.wa, f.config), server = mcpServer(bridge), client = new Client({ name: 'reupload-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const result = await client.callTool({ name: 'download_media', arguments: { chat, id: 'old-pdf' } });
  assert.equal(result.isError, undefined, result.content[0].text);
  const meta = JSON.parse(result.content[0].text);
  assert.equal(meta.sizeBytes, bytes.length);
  const chunk = JSON.parse((await client.callTool({ name: 'read_media_chunk', arguments: { fileId: meta.fileId, offset: 0, length: 64 } })).content[0].text);
  assert.deepEqual(Buffer.from(chunk.base64, 'base64'), bytes.subarray(0, 64));
  assert.deepEqual(f.refreshes, ['old-pdf']);
});
