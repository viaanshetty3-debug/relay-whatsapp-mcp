// The voice library: the full catalog in the package, and downloading voices with a progress report and a checksum check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceLibrary } from '../src/voice-library.js';
import { Speech, piperCatalog } from '../src/speech.js';
import { createApp } from '../src/server.js';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, message) { for (let i = 0; i < 300; i++) { if (await fn()) return; await sleep(20); } throw new Error(message); }
const md5 = b => createHash('md5').update(b).digest('hex');

test('catalog: every Piper voice, every language, with pinned checksums', () => {
  const c = piperCatalog();
  assert.match(c.revision, /^[0-9a-f]{40}$/);
  assert.ok(c.voices.length >= 180, 'all voices are listed');
  assert.ok(new Set(c.voices.map(v => v.languageName)).size >= 50, 'over 50 languages');
  assert.ok(c.voices.reduce((n, v) => n + Math.max(1, v.speakers), 0) >= 2000, 'over 2,000 speakers');
  assert.equal(new Set(c.voices.map(v => v.id)).size, c.voices.length, 'ids are unique');
  for (const v of c.voices) {
    assert.match(v.id, /^[\p{L}\p{N}_-]{1,60}$/u, v.id);
    assert.equal(v.files.length, 2);
    for (const f of v.files) { assert.match(f.md5, /^[0-9a-f]{32}$/, v.id); assert.ok(f.size > 0); assert.ok(f.path.endsWith(v.id + '.onnx') || f.path.endsWith(v.id + '.onnx.json'), f.path); }
  }
});

// A tiny catalog served by a local server that stands in for the download host.
async function setup(t, { corrupt = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vl-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = { 'a/one.onnx': Buffer.alloc(300000, 7), 'a/one.onnx.json': Buffer.from('{"a":1}'), 'b/two.onnx': Buffer.alloc(200000, 9), 'b/two.onnx.json': Buffer.from('{"b":2}') };
  const server = createServer((q, r) => { const f = files[q.url.slice(1)]; if (!f) { r.statusCode = 404; return r.end(); } r.end(corrupt ? Buffer.alloc(f.length, 1) : f); });
  server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => server.close());
  const entry = (id, lang, a, b) => ({ id, name: id, quality: 'low', speakers: 1, language: lang, languageName: lang, country: lang, family: lang, speakerNames: [],
    files: [{ path: a, size: files[a].length, md5: md5(files[a]) }, { path: b, size: files[b].length, md5: md5(files[b]) }] });
  const catalog = { repository: 'x/y', revision: 'r', voices: [entry('one', 'aa', 'a/one.onnx', 'a/one.onnx.json'), entry('two', 'bb', 'b/two.onnx', 'b/two.onnx.json')] };
  const library = new VoiceLibrary({ dir, production: false }, { catalog, dir: join(dir, 'models'), mirror: 'http://127.0.0.1:' + server.address().port, engineReady: true });
  return { dir, library, models: join(dir, 'models') };
}
const finish = async library => { await until(() => library.job.state !== 'running', 'The download did not finish'); return library.job; };

test('library: downloads a language with progress, checks every file, and reports done', async t => {
  const { library, models } = await setup(t);
  assert.equal(library.status().installedCount, 0);
  library.start({ language: 'aa' });
  assert.equal((await finish(library)).state, 'done');
  assert.deepEqual(readdirSync(models).sort(), ['one.onnx', 'one.onnx.json']);
  assert.equal(library.status().installedCount, 1);
  assert.equal(library.job.done, library.job.total);
  assert.throws(() => library.start({ ids: ['one'] }), /already downloaded/);
  library.start({ all: true }); assert.equal((await finish(library)).state, 'done');
  assert.equal(library.status().installedCount, 2);
  library.remove('two'); assert.equal(library.status().installedCount, 1); assert.ok(!existsSync(join(models, 'two.onnx')));
});

test('library: a file that fails its checksum is discarded and never counts as installed', async t => {
  const { library, models } = await setup(t, { corrupt: true });
  library.start({ ids: ['one'] });
  const job = await finish(library);
  assert.equal(job.state, 'error'); assert.match(job.error, /checksum/);
  assert.equal(library.status().installedCount, 0);
  assert.deepEqual(existsSync(models) ? readdirSync(models) : [], [], 'no partial or bad file left behind');
});

test('library: one download at a time, can be cancelled, rejects unknown voices and needs the engine', async t => {
  const { library } = await setup(t);
  assert.throws(() => library.start({ ids: ['nope'] }), /Unknown voice/);
  assert.throws(() => library.start({}), /Choose/);
  assert.throws(() => library.start({ language: 'zz' }), /No voices/);
  library.start({ all: true });
  assert.throws(() => library.start({ ids: ['one'] }), /already running/);
  library.cancel(); await until(() => library.job.state !== 'running', 'not cancelled');
  assert.ok(['cancelled', 'done'].includes(library.job.state));
  const noEngine = new VoiceLibrary({ dir: '.' }, { catalog: library.catalog, dir: library.dir, mirror: library.mirror, engineReady: false });
  assert.throws(() => noEngine.start({ all: true }), /voice engine/);
});

test('speech: a catalog voice that is not downloaded gives a clear message; ids and speakers are validated', async t => {
  const s = new Speech({ dir: mkdtempSync(join(tmpdir(), 'relay-sp-')) });
  assert.throws(() => s.piperVoice('fr_FR-siwis-medium'), /not downloaded yet.*dashboard/i);
  assert.throws(() => s.piperVoice('nonsense-voice'), /Unknown Piper voice/);
  assert.throws(() => s.piperVoice('en_GB-vctk-medium@999'), /not downloaded|speakers 0 to/);
});

test('dashboard routes: practice mode download, test sample, owner only, refused on a hosted Relay', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vr-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = async production => {
    const store = new Store(':memory:'), server = createServer(); server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    const port = server.address().port, config = { port, base: 'http://127.0.0.1:' + port, token: 'test'.repeat(16), allowed: new Set(), demo: true, readOnly: false, dir, production };
    server.on('request', createApp(new Bridge(store, new DemoWhatsApp(store, config), config), config));
    t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
    const call = (path, body) => fetch(config.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { call, base: config.base };
  };
  const { call, base } = await make(false);
  assert.equal((await fetch(base + '/api/voices')).status, 401, 'needs the owner token');
  const status = await (await call('/api/voices')).json();
  assert.equal(status.voices.length, 183); assert.equal(status.installedCount, 0);
  assert.equal((await call('/api/voices/test', { voice: 'fr_FR-siwis-medium' })).status, 400);
  assert.equal((await call('/api/voices/download', { language: 'fr_FR' })).status, 200);
  await until(async () => (await (await call('/api/voices')).json()).job.state === 'done', 'practice download did not finish');
  const sample = await call('/api/voices/test', { voice: status.voices.find(v => v.id.startsWith('fr_FR')).id });
  assert.equal(sample.headers.get('content-type'), 'audio/wav'); assert.equal(Buffer.from(await sample.arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
  assert.equal((await call('/api/voices/test', { voice: 'x', text: 'y'.repeat(400) })).status, 400);
  const hosted = await make(true);
  const refused = await hosted.call('/api/voices'); assert.equal(refused.status, 403); assert.match((await refused.json()).error, /own computer/);
});
