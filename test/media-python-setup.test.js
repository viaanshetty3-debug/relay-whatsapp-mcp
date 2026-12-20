import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { mediaPythonStatus, mediaSetupHint, mediaPythonPath, isTermux } from '../src/media-analysis.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chat = '15550100001@s.whatsapp.net';
const scratch = t => { const dir = mkdtempSync(join(tmpdir(), 'relay-media-py-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

// The real MCP server over an in-memory transport, with a synthetic voice note and MEDIA_PYTHON pointing at `python`.
async function mcp(t, python) {
  const saved = process.env.MEDIA_PYTHON; process.env.MEDIA_PYTHON = python;
  t.after(() => { if (saved === undefined) delete process.env.MEDIA_PYTHON; else process.env.MEDIA_PYTHON = saved; });
  const dir = scratch(t), store = new Store(':memory:');
  store.message({ chat, id: 'voice1', key: { remoteJid: chat, id: 'voice1' }, kind: 'audioMessage', text: '', timestamp: 100, hasMedia: true, raw: JSON.stringify({ message: { audioMessage: { mimetype: 'audio/ogg', ptt: true, seconds: 3 } } }) });
  const bridge = new Bridge(store, { status: () => ({ state: 'connected' }), download: async () => { throw new Error('no network in tests'); }, downloadToFile: async (c, id, path) => { writeFileSync(path, 'OggS'); return { filename: 'voice.ogg', mimeType: 'audio/ogg', sizeBytes: 4 }; } }, { allowed: new Set(), readOnly: false, dir });
  const server = mcpServer(bridge), client = new Client({ name: 'media-python-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); store.close(); });
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { error: r.isError === true, text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) }; };
  return { call, bridge };
}

test('missing engine, empty .media-venv and a dangling Python link are told apart', t => {
  const dir = scratch(t);
  assert.equal(mediaPythonStatus(join(dir, 'nothing', 'bin', 'python')).reason, 'not-installed');
  mkdirSync(join(dir, '.media-venv', 'bin'), { recursive: true });
  const python = join(dir, '.media-venv', 'bin', 'python');
  const empty = mediaPythonStatus(python);
  assert.equal(empty.reason, 'missing-python');
  assert.match(empty.detail, /setup did not finish/);
  symlinkSync(join(dir, 'gone', 'python3.12'), python);
  const broken = mediaPythonStatus(python);
  assert.equal(broken.reason, 'broken-python-link');
  assert.match(broken.detail, /python3\.12/);
  assert.equal(mediaPythonStatus(process.execPath).ok, true);
  assert.equal(mediaPythonStatus('node').ok, true, 'a bare command is looked up on PATH');
  assert.match(mediaPythonStatus('no-such-python-9').detail, /not on PATH/);
});

test('setup advice fits the computer: Termux, macOS, Linux, Windows', () => {
  const termux = { PREFIX: '/data/data/com.termux/files/usr' };
  assert.equal(isTermux(termux, 'linux'), true);
  assert.equal(isTermux({ TERMUX_VERSION: '0.118.1' }, 'linux'), true);
  assert.equal(isTermux({}, 'linux'), false);
  assert.match(mediaSetupHint({ env: termux, platform: 'linux' }), /pkg install python.*setup-media-analysis\.py/);
  assert.doesNotMatch(mediaSetupHint({ env: termux, platform: 'linux' }), /\.command/);
  assert.match(mediaSetupHint({ env: {}, platform: 'darwin' }), /Enable Media Analysis\.command/);
  assert.match(mediaSetupHint({ env: {}, platform: 'linux' }), /python3 scripts\/setup-media-analysis\.py/);
  assert.match(mediaPythonPath({ env: {}, platform: 'win32', root: 'C:\\relay' }), /Scripts[\\/]python\.exe$/);
  assert.match(mediaPythonPath({ env: {}, platform: 'linux', root: '/relay' }), /\.media-venv[\\/]bin[\\/]python$/, 'path separators follow the computer running the test');
});

test('media_capabilities reports the missing Python, and an analysis job fails with that reason', async t => {
  const dir = scratch(t);
  mkdirSync(join(dir, '.media-venv', 'bin'), { recursive: true });
  const { call } = await mcp(t, join(dir, '.media-venv', 'bin', 'python'));
  const caps = await call('media_capabilities');
  assert.equal(caps.json.ready, false);
  assert.equal(caps.json.reason, 'missing-python');
  assert.ok(caps.json.setup.length > 10);
  const job = await call('analyze_media', { chat, id: 'voice1', mode: 'transcribe' });
  assert.equal(job.error, false, job.text);
  let state;
  for (let i = 0; i < 50; i++) { state = (await call('get_media_analysis', { jobId: job.json.jobId })).json; if (state.status !== 'queued' && state.status !== 'running') break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(state.status, 'failed');
  assert.match(state.error, /not ready.*no Python in it/);
  assert.doesNotMatch(state.error, /ENOENT|spawn/);
});

test('a Python that starts but fails is reported as python-failed, not as ready', async t => {
  const dir = scratch(t), fake = join(dir, 'python');
  writeFileSync(fake, '#!/bin/sh\necho "ModuleNotFoundError: No module named pypdf" >&2\nexit 1\n', { mode: 0o755 });
  if (process.platform === 'win32') return t.skip('shell script stand-in');
  const { call } = await mcp(t, fake);
  const caps = await call('media_capabilities');
  assert.equal(caps.json.ready, false);
  assert.equal(caps.json.reason, 'python-failed');
  assert.match(caps.json.detail, /pypdf/);
});

// Runs the real setup script on a throwaway copy: offline, empty requirement list, no model files.
function setupCopy(t) {
  const dir = scratch(t);
  for (const sub of ['scripts', 'deploy']) mkdirSync(join(dir, sub));
  copyFileSync(join(ROOT, 'scripts', 'setup-media-analysis.py'), join(dir, 'scripts', 'setup-media-analysis.py'));
  writeFileSync(join(dir, 'scripts', 'media-worker.py'), 'import json\nprint(json.dumps({"ready": True}))\n');
  writeFileSync(join(dir, 'deploy', 'media-requirements.txt'), '');
  writeFileSync(join(dir, 'deploy', 'whisper-model.json'), JSON.stringify({ repository: 'none', revision: 'none', files: {} }));
  const run = (env = {}) => spawnSync('python3', ['-I', join(dir, 'scripts', 'setup-media-analysis.py')], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, PIP_NO_INDEX: '1', ...env }, timeout: 240000 });
  return { dir, run, python: join(dir, '.media-venv', 'bin', 'python') };
}
const hasPython = spawnSync('python3', ['-c', 'import venv, ensurepip'], { encoding: 'utf8' }).status === 0;

test('setup creates .media-venv with a working Python and says where it is', { skip: !hasPython || process.platform === 'win32' ? 'needs python3 with venv' : false }, t => {
  const { run, python } = setupCopy(t);
  const result = run({ PREFIX: '/data/data/com.termux/files/usr' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(python));
  assert.match(result.stdout, /Media engine Python: .*\.media-venv/);
  assert.equal(mediaPythonStatus(python).ok, true);
});

test('setup rebuilds a .media-venv whose Python is a dangling link', { skip: !hasPython || process.platform === 'win32' ? 'needs python3 with venv' : false }, t => {
  const { run, python } = setupCopy(t);
  assert.equal(run().status, 0);
  rmSync(python); symlinkSync('/nonexistent/python3.11', python);
  assert.equal(mediaPythonStatus(python).reason, 'broken-python-link');
  const again = run();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /Rebuilding \.media-venv/);
  assert.equal(mediaPythonStatus(python).ok, true);
  assert.ok(readFileSync(join(python, '..', '..', 'pyvenv.cfg'), 'utf8').includes('home'));
});
