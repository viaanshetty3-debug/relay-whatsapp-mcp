// Relay 2.1: "Connect ChatGPT". A locked-down door behind a public address, approved from the dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
import { createApp } from '../src/server.js';
import { digest } from '../src/oauth.js';
import { validPublicUrl } from '../src/chatgpt-door.js';
import { Tunnel, releaseAsset, TUNNEL_URL } from '../src/tunnel.js';

const PUBLIC = 'https://quiet-river-test.trycloudflare.com', HOST = new URL(PUBLIC).host;

class FakeTunnel extends EventEmitter {
  constructor() { super(); this.state = 'off'; this.url = null; this.started = 0; }
  status() { return { state: this.state, url: this.url, error: null, installed: true, canInstall: true }; }
  async start() { this.started++; this.state = 'on'; this.url = PUBLIC; this.emit('url', PUBLIC); return this.status(); }
  stop() { this.state = 'off'; this.url = null; this.emit('url', null); return this.status(); }
  move(url) { this.url = url; this.emit('url', url); }
}

function raw(port, { method = 'GET', path = '/', host = HOST, headers = {}, body } = {}) {
  return new Promise((ok, fail) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const q = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host, ...(data ? { 'content-length': Buffer.byteLength(data) } : {}), ...headers } }, r => {
      let text = ''; r.on('data', c => text += c); r.on('end', () => { let json; try { json = JSON.parse(text); } catch {} ok({ status: r.statusCode, headers: r.headers, text, json }); });
    });
    q.on('error', fail); if (data) q.write(data); q.end();
  });
}

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-door-'));
  const store = new Store(':memory:');
  const config = { token: 'owner-token-'.repeat(4), allowed: new Set(), readOnly: false, demo: true, base: 'http://127.0.0.1:0', port: 0, dir };
  const wa = new DemoWhatsApp(store, config), bridge = new Bridge(store, wa, config);
  const tunnel = new FakeTunnel();
  const server = createServer(); server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const port = server.address().port; config.port = port; config.base = 'http://127.0.0.1:' + port;
  const app = createApp(bridge, config, { chatgpt: { tunnel, doorPort: 0 } });
  server.on('request', app);
  t.after(async () => { await app.locals.chatgpt.close(); server.close(); server.closeAllConnections(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const api = async (path, body) => {
    const r = await fetch(config.base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + config.token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json() };
  };
  return { api, app, store, config, tunnel, doorPort: () => app.locals.chatgpt.status().doorPort };
}

// Plays ChatGPT: register, authorize, wait for approval, exchange the code.
async function connect(door, { approve, api }) {
  const reg = await door({ method: 'POST', path: '/oauth/register', headers: { 'content-type': 'application/json' }, body: { client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'] } });
  assert.equal(reg.status, 201);
  const client = reg.json, verifier = 'v'.repeat(43);
  const params = new URLSearchParams({ client_id: client.client_id, redirect_uri: client.redirect_uris[0], response_type: 'code', code_challenge: digest(verifier), code_challenge_method: 'S256', state: 'st-1', resource: PUBLIC + '/mcp', scope: 'whatsapp' });
  const auth = await door({ path: '/oauth/authorize?' + params });
  assert.equal(auth.status, 303);
  const waitPath = auth.headers.location;
  const waiting = await door({ path: waitPath });
  assert.equal(waiting.status, 200);
  assert.match(waiting.text, /Approve ChatGPT in Relay/);
  const code = waiting.text.match(/class="code">(\d{3}-\d{3})</)[1];
  const pending = (await api('/api/chatgpt')).json.pending;
  assert.deepEqual(pending.map(p => [p.client, p.code]), [['ChatGPT', code]], 'the dashboard shows the same code');
  if (!approve) return { pending, waitPath };
  assert.equal((await api('/api/chatgpt/approve/' + pending[0].id, {})).status, 200);
  const done = await door({ path: waitPath });
  assert.equal(done.status, 303);
  const back = new URL(done.headers.location);
  assert.equal(back.origin + back.pathname, client.redirect_uris[0]);
  assert.equal(back.searchParams.get('state'), 'st-1');
  const tok = await door({ method: 'POST', path: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code'), client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier, resource: PUBLIC + '/mcp' }).toString() });
  assert.equal(tok.status, 200);
  return { client, tokens: tok.json };
}
const listTools = (door, token) => door({ method: 'POST', path: '/mcp', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });

test('off by default; turning on starts the door behind the public address', async t => {
  const { api, tunnel } = await setup(t);
  const before = (await api('/api/chatgpt')).json;
  assert.equal(before.enabled, false); assert.equal(before.url, null); assert.equal(before.doorPort, null);
  const on = (await api('/api/chatgpt/on', { mode: 'tunnel' })).json;
  assert.equal(on.enabled, true); assert.equal(on.url, PUBLIC); assert.equal(on.mcpUrl, PUBLIC + '/mcp'); assert.ok(on.doorPort > 0);
  assert.equal(tunnel.started, 1);
});

test('the door serves only what ChatGPT needs: no dashboard, no sign-up, no other hosts', async t => {
  const { api, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  for (const path of ['/', '/index.html', '/app.js', '/api/state', '/api/chatgpt', '/auth/signup', '/auth/oauth/google', '/oauth/approve', '/healthz'])
    assert.equal((await door({ path })).status, 404, path);
  assert.equal((await door({ method: 'POST', path: '/auth/signup', headers: { 'content-type': 'application/json' }, body: { email: 'x@example.com' } })).status, 404);
  assert.equal((await door({ method: 'POST', path: '/api/chatgpt/approve/x', body: {} })).status, 404);
  assert.equal((await door({ path: '/.well-known/oauth-authorization-server', host: '127.0.0.1:' + doorPort() })).status, 403, 'wrong Host is refused');
  const meta = (await door({ path: '/.well-known/oauth-authorization-server' })).json;
  assert.equal(meta.issuer, PUBLIC); assert.equal(meta.token_endpoint, PUBLIC + '/oauth/token');
  assert.equal((await door({ path: '/.well-known/oauth-protected-resource/mcp' })).json.resource, PUBLIC + '/mcp');
  const unauth = await listTools(door, 'nope');
  assert.equal(unauth.status, 401); assert.match(unauth.headers['www-authenticate'], /resource_metadata="https:\/\/quiet-river-test/);
  assert.equal((await door({ method: 'POST', path: '/oauth/register', headers: { 'content-type': 'application/json' }, body: { redirect_uris: ['http://evil.example/cb'] } })).status, 400, 'https redirects only');
});

test('ChatGPT connects only after you approve in the dashboard, then sees the tools', async t => {
  const { api, store, config, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  const { tokens } = await connect(door, { approve: true, api });
  const tools = await listTools(door, tokens.access_token);
  assert.equal(tools.status, 200);
  assert.equal(tools.json.result.tools.length, 70);
  // Door tokens never work on the local /mcp, and local tokens never work on the door.
  const local = await fetch(config.base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + tokens.access_token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(local.status, 401);
  assert.equal((await listTools(door, config.token)).status, 401, 'the owner token is not accepted on the public door');
  store.kv('oauth:tokens', { ...store.kv('oauth:tokens'), [digest('local-ai')]: { clientId: 'x', kind: 'access', resource: config.base + '/mcp', expires: Date.now() + 60000 } });
  assert.equal((await listTools(door, 'local-ai')).status, 401);
  // Refresh works and rotates.
  const client = Object.values(store.kv('oauth:clients'))[0];
  const refreshed = await door({ method: 'POST', path: '/oauth/token', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id }).toString() });
  assert.equal(refreshed.status, 200);
  assert.equal((await listTools(door, tokens.access_token)).status, 401, 'old access token retired');
  assert.equal((await listTools(door, refreshed.json.access_token)).status, 200);
  // Revoking the client in the dashboard cuts it off.
  await api('/api/clients/' + client.client_id + '/revoke', {});
  assert.equal((await listTools(door, refreshed.json.access_token)).status, 401);
});

test('deny, expiry of the address, and turning off all cut access', async t => {
  const { api, tunnel, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  let door = o => raw(doorPort(), o);
  const { pending, waitPath } = await connect(door, { approve: false, api });
  await api('/api/chatgpt/deny/' + pending[0].id, {});
  const denied = await door({ path: waitPath });
  assert.equal(denied.status, 403); assert.match(denied.text, /denied/);
  assert.equal((await api('/api/chatgpt')).json.pending.length, 0);
  assert.equal((await api('/api/chatgpt/approve/' + pending[0].id, {})).status, 400, 'a denied request cannot be approved later');

  const { tokens } = await connect(door, { approve: true, api });
  assert.equal((await listTools(door, tokens.access_token)).status, 200);
  tunnel.move('https://new-address-test.trycloudflare.com');
  const moved = o => raw(doorPort(), { host: 'new-address-test.trycloudflare.com', ...o });
  assert.equal((await listTools(moved, tokens.access_token)).status, 401, 'a new address needs a new connection');

  const port = doorPort();
  const off = (await api('/api/chatgpt/off', {})).json;
  assert.equal(off.enabled, false); assert.equal(off.url, null); assert.equal(off.doorPort, null);
  await assert.rejects(raw(port, { path: '/.well-known/oauth-authorization-server' }), /ECONNREFUSED/);
});

test('your own https address works instead of the tunnel; bad ones are refused', async t => {
  const { api, tunnel, doorPort } = await setup(t);
  for (const bad of ['http://relay.example.com', 'https://relay.example.com/path', 'https://localhost', 'not a url', ''])
    assert.equal((await api('/api/chatgpt/on', { mode: 'custom', customUrl: bad })).status, 400, bad);
  const on = (await api('/api/chatgpt/on', { mode: 'custom', customUrl: 'https://relay.example.com/' })).json;
  assert.equal(on.url, 'https://relay.example.com'); assert.equal(tunnel.started, 0);
  assert.equal((await raw(doorPort(), { host: 'relay.example.com', path: '/.well-known/oauth-authorization-server' })).json.issuer, 'https://relay.example.com');
  assert.equal(validPublicUrl('https://a.b.c:8443'), 'https://a.b.c:8443');
});

test('a hosted bridge does not offer the door', async t => {
  const { api, config } = await setup(t);
  config.production = true;
  assert.equal((await api('/api/chatgpt')).json.available, false);
  assert.equal((await api('/api/chatgpt/on', { mode: 'tunnel' })).status, 400);
});

test('the setting is remembered and resumes after a restart', async t => {
  const { api, app, tunnel } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  await app.locals.chatgpt.close();
  assert.equal(app.locals.chatgpt.status().url, null);
  await app.locals.chatgpt.resume();
  assert.equal(app.locals.chatgpt.status().url, PUBLIC); assert.equal(tunnel.started, 2);
});

test('tunnel: finds the address in cloudflared output, reports exits, and picks the right download', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-tunnel-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(releaseAsset('darwin', 'arm64'), 'cloudflared-darwin-arm64.tgz');
  assert.equal(releaseAsset('win32', 'x64'), 'cloudflared-windows-amd64.exe');
  assert.equal(releaseAsset('android', 'arm64'), null);
  assert.ok(TUNNEL_URL.test('|  https://a-b-c.trycloudflare.com  |'));
  let child;
  const spawnImpl = (bin, args) => { child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => child.emit('exit', 0); child.args = args; child.bin = bin; return child; };
  const tunnel = new Tunnel({ dir, port: 9999, env: { RELAY_CLOUDFLARED: process.execPath, PATH: '' }, spawnImpl });
  const started = tunnel.start();
  await started;
  assert.equal(tunnel.status().state, 'starting');
  assert.deepEqual(child.args, ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:9999']);
  child.stderr.emit('data', 'INF |  https://calm-sea-1.trycloudflare.com  |\n');
  assert.equal(tunnel.status().state, 'on'); assert.equal(tunnel.status().url, 'https://calm-sea-1.trycloudflare.com');
  child.emit('exit', 1);
  assert.equal(tunnel.status().state, 'error'); assert.match(tunnel.status().error, /stopped/);
  await tunnel.start(); tunnel.stop(); assert.equal(tunnel.status().state, 'off');
});

test('tunnel download: only from GitHub, and refused when the signature check fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-tunnel-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const big = new Uint8Array(2_000_000);
  const fake = url => async () => ({ ok: true, status: 200, url, arrayBuffer: async () => big.buffer });
  const offSite = new Tunnel({ dir, port: 1, platform: 'linux', arch: 'x64', env: { PATH: '' }, fetchImpl: fake('https://evil.example/cloudflared'), verify: async () => {} });
  await assert.rejects(offSite.install(), /Couldn't download/);
  const unsigned = new Tunnel({ dir, port: 1, platform: 'linux', arch: 'x64', env: { PATH: '' }, fetchImpl: fake('https://release-assets.githubusercontent.com/x'), verify: async () => { throw new Error('not signed by Cloudflare'); } });
  await assert.rejects(unsigned.install(), /not signed/);
  assert.equal(existsSync(unsigned.ownCopy()), false); assert.equal(existsSync(unsigned.ownCopy() + '.download'), false);
  const good = new Tunnel({ dir, port: 1, platform: 'linux', arch: 'x64', env: { PATH: '' }, fetchImpl: fake('https://release-assets.githubusercontent.com/x'), verify: async () => {} });
  assert.equal(await good.install(), good.ownCopy()); assert.equal(good.find(), good.ownCopy());
  const failing = new Tunnel({ dir: mkdtempSync(join(tmpdir(), 'relay-tunnel-')), port: 1, platform: 'android', arch: 'arm64', env: { PATH: '' } });
  const s = await failing.start();
  assert.equal(s.state, 'error'); assert.match(s.error, /own public address/);
});

// ----- fixes from the 2.1 code review -----
test('review: strangers cannot fill the saved client list; approval saves the client', async t => {
  const { api, store, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  for (let i = 0; i < 150; i++) await door({ method: 'POST', path: '/oauth/register', headers: { 'content-type': 'application/json' }, body: { client_name: 'spam', redirect_uris: ['https://evil.example/cb'] } });
  assert.equal(Object.keys(store.kv('oauth:clients') || {}).length, 0, 'unapproved registrations are not saved');
  assert.equal((await api('/api/clients')).json.length, 0);
  await connect(door, { approve: true, api });
  assert.deepEqual((await api('/api/clients')).json.map(c => c.name), ['ChatGPT'], 'the approved client is saved and can be revoked');
});

test('review: one waiting request per client, at most 3 per visitor', async t => {
  const { api, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  const authorize = async (name, ip) => {
    const c = (await door({ method: 'POST', path: '/oauth/register', headers: { 'content-type': 'application/json' }, body: { client_name: name, redirect_uris: ['https://chatgpt.com/cb'] } })).json;
    const params = new URLSearchParams({ client_id: c.client_id, redirect_uri: 'https://chatgpt.com/cb', response_type: 'code', code_challenge: digest('v'.repeat(43)), code_challenge_method: 'S256' });
    return { c, params, go: () => door({ path: '/oauth/authorize?' + params, headers: { 'cf-connecting-ip': ip } }) };
  };
  const one = await authorize('ChatGPT', '203.0.113.1');
  await one.go(); await one.go(); await one.go();
  assert.equal((await api('/api/chatgpt')).json.pending.length, 1, 'retries replace the waiting request');
  for (let i = 0; i < 3; i++) await (await authorize('fake' + i, '198.51.100.7')).go();
  assert.equal((await (await authorize('fake4', '198.51.100.7')).go()).status, 429, 'a 4th from the same visitor is refused');
  assert.equal((await api('/api/chatgpt')).json.pending.length, 4);
});

test('review: only the first account sees and approves ChatGPT requests', async t => {
  const { api, app, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  const { pending } = await connect(door, { approve: false, api });
  const other = { id: 'second-account' };
  assert.deepEqual(app.locals.chatgpt.status(other).pending, []);
  assert.equal(app.locals.chatgpt.status({ id: 'default' }).pending.length, 1);
  assert.ok(pending[0].id);
});

test('review: door refresh tokens cannot be traded for dashboard tokens', async t => {
  const { api, config, doorPort, store } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  const door = o => raw(doorPort(), o);
  const { tokens } = await connect(door, { approve: true, api });
  const client = Object.values(store.kv('oauth:clients'))[0];
  const r = await fetch(config.base + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id }) });
  assert.equal(r.status, 400);
});

test('review: CF-Connecting-IP is trusted only behind the Cloudflare tunnel; own address allows a proxy Host', async t => {
  const { api, app, doorPort } = await setup(t);
  await api('/api/chatgpt/on', { mode: 'custom', customUrl: 'https://relay.example.com' });
  assert.equal(app.locals.chatgpt.door.trustCloudflare, false);
  const viaProxy = await raw(doorPort(), { host: '127.0.0.1:' + doorPort(), path: '/.well-known/oauth-authorization-server' });
  assert.equal(viaProxy.status, 200, 'a reverse proxy that sends the local Host still works');
  assert.equal(viaProxy.json.issuer, 'https://relay.example.com');
  await api('/api/chatgpt/on', { mode: 'tunnel' });
  assert.equal(app.locals.chatgpt.door.trustCloudflare, true);
  assert.equal((await raw(doorPort(), { host: '127.0.0.1:' + doorPort(), path: '/.well-known/oauth-authorization-server' })).status, 403, 'not in tunnel mode');
});

test('review: a door that cannot start reports the error instead of spinning', async t => {
  const { api, app } = await setup(t);
  const blocker = createServer(); await new Promise(r => blocker.listen(0, '127.0.0.1', r)); t.after(() => blocker.close());
  await app.locals.chatgpt.close();
  // Point a fresh controller at a busy port.
  const { createChatGPT } = await import('../src/chatgpt.js');
  const busy = createChatGPT({ port: 0, dir: '/tmp', production: false }, { default: { store: { kv: (() => { let v; return (k, x) => x === undefined ? v : (v = x); })() } }, all: () => [], get: () => null }, { tunnel: new FakeTunnel(), doorPort: blocker.address().port });
  await assert.rejects(busy.on({ mode: 'tunnel' }), /in use/);
  const s = busy.status();
  assert.match(s.error, /in use/); assert.equal(s.url, null);
  await busy.off(); assert.equal(busy.status().error, null);
  assert.equal((await api('/api/chatgpt')).json.error, null);
});

test('review: the api.trycloudflare.com host in error messages is never taken as the address', () => {
  assert.equal('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": EOF'.match(TUNNEL_URL), null);
  assert.equal('|  https://calm-sea-1.trycloudflare.com  |'.match(TUNNEL_URL)[0], 'https://calm-sea-1.trycloudflare.com');
});
