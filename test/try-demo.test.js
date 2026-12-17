// "Try Relay": the real dashboard on synthetic data (scripts/build-try-demo.mjs, site/try/demo-layer.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { build, demoIndex } from '../scripts/build-try-demo.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)); // a real path on Windows too (not /D:/...)

async function built(t) {
  const out = mkdtempSync(join(tmpdir(), 'try-relay-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  await build(out);
  return { out, read: f => readFileSync(join(out, f), 'utf8') };
}

// The demo layer and fixtures in a page at GitHub Pages' address (not localhost, so the dashboard polls).
async function demoWindow(read) {
  const dom = new JSDOM('<!DOCTYPE html><body><div id="toast" hidden></div><a id="out" href="https://example.com/">x</a><a id="in" href="#top">y</a></body>',
    { url: 'https://example.github.io/relay-whatsapp-mcp/try/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.assign(w, { Response, ReadableStream, TextEncoder, TextDecoder });
  w.eval(read('try/demo/fixtures-data.js'));
  w.eval(read('try/demo/demo-layer.js'));
  const call = async (path, body) => { const r = await w.fetch(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { dom, w, call };
}

test('the demo uses the real dashboard files unchanged, with a strict page policy and relative paths', async t => {
  const { read } = await built(t);
  assert.equal(read('try/app.js'), readFileSync(join(ROOT, 'public/app.js'), 'utf8'));
  assert.equal(read('try/style.css'), readFileSync(join(ROOT, 'public/style.css'), 'utf8'));
  const html = read('try/index.html');
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /form-action 'none'/);
  assert.ok(html.indexOf('demo/demo-layer.js') < html.indexOf('src="app.js"'), 'the stand-in server loads before the dashboard');
  assert.doesNotMatch(html, /href="\/style\.css"|src="\/app\.js"/, 'paths work under /relay-whatsapp-mcp/try/');
  assert.match(html, /<title>Try Relay/);
  assert.throws(() => demoIndex('<html></html>'), /public\/index\.html changed/, 'a changed dashboard page breaks the build instead of shipping a half-wired demo');
});

test('fixtures are synthetic: only fictional 555 numbers and sample groups', async t => {
  const { read } = await built(t);
  const data = read('try/demo/fixtures-data.js');
  const ids = [...new Set(data.match(/\b\d{5,}@(s\.whatsapp\.net|g\.us|lid)\b/g))];
  assert.ok(ids.length >= 4);
  for (const id of ids) assert.match(id, /^(1555\d{7}@s\.whatsapp\.net|1203630\d+@g\.us)$/, id);
});

test('the stand-in server simulates the dashboard and fails closed on everything else', async t => {
  const { read } = await built(t);
  const { w, dom, call } = await demoWindow(read);
  t.after(() => dom.window.close());

  assert.equal((await call('/auth/status')).json.signedIn, true);
  const state = (await call('/api/state?profile=main')).json;
  assert.equal(state.demo, true);
  assert.equal(state.state, 'connected');
  assert.equal(state.tools.length, JSON.parse(read('try/demo/fixtures-data.js').replace(/^window\.__RELAY_DEMO_FIXTURES__=/, '').replace(/;\s*$/, '')).tools.length);
  assert.ok(state.tools.some(x => x.name === 'list_profiles'));

  const chats = (await call('/api/tools/list_chats?profile=main', {})).json.result;
  assert.deepEqual(chats.map(c => c.name), ['Alex Morgan', 'Weekend crew', 'Jamie Chen']);
  assert.ok(chats[0].conversationTimestamp > Date.now() / 1000 - 86400, 'sample times are moved up to now');
  const work = (await call('/api/tools/list_chats?profile=work', {})).json.result;
  assert.ok(work.every(c => c.name.includes('(sample)')), 'the Work profile has its own sample chats');

  const sent = (await call('/api/tools/send_message?profile=main', { chat: chats[0].id, text: 'hello demo' })).json.result;
  assert.equal(sent.status, 'demo_submitted');
  const updates = (await call('/api/tools/wait_updates?profile=main', { after: 0, timeoutSeconds: 0 })).json.result;
  assert.ok(updates.events.some(e => e.type === 'message' && e.data.text === 'hello demo'), 'the activity feed sees it');
  const info = (await call('/api/tools/message_info?profile=main', { chat: chats[0].id, id: sent.id })).json.result;
  assert.equal(info.status, 'demo (not sent)');

  const draft = (await call('/api/tools/save_draft?profile=main', { chat: chats[0].id, text: 'later' })).json.result;
  assert.equal((await call('/api/tools/list_drafts?profile=main', {})).json.result.length, 1);
  await call('/api/tools/delete_draft?profile=main', { id: draft.id });
  const job = (await call('/api/tools/schedule_message?profile=main', { chat: chats[0].id, text: 'tomorrow', sendAt: new Date(Date.now() + 86400e3).toISOString() })).json.result;
  assert.equal(job.status, 'pending');
  assert.equal((await call('/api/tools/cancel_scheduled?profile=main', { id: job.id })).json.result.status, 'cancelled');
  assert.equal((await call('/api/tools/schedule_message?profile=main', { chat: chats[0].id, text: 'past', sendAt: new Date(Date.now() - 1000).toISOString() })).status, 400);

  // Fails closed: unsimulated tools and routes are refused with a plain explanation.
  for (const [path, body] of [['/api/tools/send_media?profile=main', { chat: chats[0].id }], ['/api/pair', { phone: '1' }], ['/api/connect', {}],
    ['/api/local-apps/claude-desktop', {}], ['/api/profiles', { name: 'x' }], ['/auth/logout', {}], ['/auth/signin', { email: 'a@b.c', password: 'x' }], ['/api/anything-new', {}]]) {
    const r = await call(path, body);
    assert.equal(r.status, 501, path);
    assert.match(r.json.error, /^Preview only: .* Nothing was sent or changed\.$/, path);
  }
  assert.equal((await call('/api/tools/not_a_tool', {})).status, 404);

  // No way out to the network.
  await assert.rejects(w.fetch('https://example.com/x'), /no network/);
  for (const api of ['XMLHttpRequest', 'WebSocket', 'EventSource']) assert.throws(() => new w[api]('https://example.com'), /disabled/, api);
  const outside = w.document.getElementById('out'), inside = w.document.getElementById('in');
  const clickOut = new w.MouseEvent('click', { bubbles: true, cancelable: true }); outside.dispatchEvent(clickOut);
  assert.equal(clickOut.defaultPrevented, true, 'links to other sites are stopped');
  const clickIn = new w.MouseEvent('click', { bubbles: true, cancelable: true }); inside.dispatchEvent(clickIn);
  assert.equal(clickIn.defaultPrevented, false, 'in-page links still work');

  const outcomes = new Set(w.__RELAY_DEMO_LOG__.map(e => e.outcome));
  assert.ok([...outcomes].every(o => ['simulated', 'preview-only', 'error', 'unknown', 'blocked-external', 'blocked-api', 'blocked-link'].includes(o)), [...outcomes].join());
});
