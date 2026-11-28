// The dashboard side of voice: the 🎙 voice-note dialog and settings, Transcribe on incoming voice notes,
// transcripts under them, and Decline on a ringing call. Runs on practice mode, so nothing real is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
import { createApp } from '../src/server.js';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, message) { for (let i = 0; i < 150; i++) { if (fn()) return; await sleep(20); } throw new Error(message); }
const ALEX = '15550100001@s.whatsapp.net';

test('dashboard: send a voice note, change voice settings, transcribe a voice note, decline a ringing call', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vd-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'), server = createServer();
  server.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const port = server.address().port, base = 'http://127.0.0.1:' + port;
  const config = { port, base, token: 'test'.repeat(16), allowed: new Set(), demo: true, readOnly: false, dir };
  const wa = new DemoWhatsApp(store, config), bridge = new Bridge(store, wa, config); server.on('request', createApp(bridge, config));
  // A finished transcription, as the local Whisper engine would produce it.
  bridge.analysis = { capabilities: async () => ({ transcription: true }), submit: () => ({ jobId: 'j1' }), get: () => ({ promise: Promise.resolve() }),
    result: async () => ({ status: 'complete', text: 'See you at six', language: 'en' }) };
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), { url: base, runScripts: 'outside-only', virtualConsole: vc });
  const w = dom.window, d = w.document;
  w.fetch = (url, opts) => fetch(base + url, opts); w.TextDecoder = TextDecoder; w.AbortController = AbortController; w.confirm = () => true; w.Audio = class { play() { w.played = (w.played || 0) + 1; return Promise.resolve(); } pause() {} }; w.URL.createObjectURL = () => 'blob:test'; w.URL.revokeObjectURL = () => {}; w.prompt = () => null;
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; }; w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  Object.defineProperty(w.crypto, 'randomUUID', { value: randomUUID });
  t.after(async () => { d.querySelector('#logout').click(); await sleep(20); w.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); store.close(); });
  w.eval(readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'));
  const $ = s => d.querySelector(s), click = s => $(s).click();
  $('#token').value = config.token; $('#login-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => !$('#workspace').hidden && d.querySelectorAll('.chat-item').length === 3, 'Login failed');
  click('.chat-item'); await until(() => d.querySelectorAll('.message').length === 3, 'Chat failed to render');

  // Send a voice note from the dialog.
  assert.ok($('[data-attach="voice"]'), 'the attach menu has a voice note entry');
  $('[data-attach="voice"]').click(); await until(() => $('#voice-dialog').open && $('#voice-engine').textContent.includes('Practice mode'), 'Voice dialog did not open and check the voice');
  assert.equal($('#vs-transcribe').checked, false); assert.equal($('#vs-decline').checked, false);
  $('#voice-text').value = 'See you in ten minutes'; $('#voice-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => $('#messages').textContent.includes('🎙 Voice note'), 'The voice note was not sent');
  assert.ok(store.messages({ chat: ALEX, limit: 10 }).some(m => m.text === '🤖 AI-generated voice note'), 'the disclosure line was sent too');

  // Voice settings.
  $('[data-attach="voice"]').click(); await until(() => $('#vs-limit').value === '10', 'Settings did not load');
  $('#vs-transcribe').checked = true; $('#vs-decline').checked = true; $('#vs-message').value = 'Voice note please'; $('#vs-limit').value = '4';
  click('#voice-save'); await until(() => store.kv('settings:voice')?.autoDecline === true, 'Settings were not saved');
  assert.deepEqual([store.kv('settings:voice').autoTranscribe, store.kv('settings:voice').autoDeclineMessage, store.kv('settings:voice').maxVoiceNotesPerHour], [true, 'Voice note please', 4]);

  // An incoming voice note can be transcribed; the text then shows under it.
  const now = Math.floor(Date.now() / 1000);
  store.message({ chat: ALEX, id: 'vn9', text: '', kind: 'audioMessage', hasMedia: true, media: { kind: 'audio', voiceNote: true, durationSeconds: 3 }, timestamp: now, fromMe: false, key: { remoteJid: ALEX, id: 'vn9', fromMe: false } });
  store.message({ chat: ALEX, id: 'call9', text: '📞 Incoming voice call…', kind: 'call', call: { outcome: 'ringing', direction: 'incoming', callFrom: ALEX }, timestamp: now, fromMe: false, key: { remoteJid: ALEX, id: 'call9' } });
  $('#refresh')?.click(); click('.chat-item'); await until(() => d.querySelector('[data-message="vn9"] [data-action="transcribe"]'), 'No Transcribe button on the voice note');
  d.querySelector('[data-message="vn9"] [data-action="transcribe"]').click();
  await until(() => d.querySelector('[data-message="vn9"] .transcript')?.textContent.includes('See you at six'), 'The transcript did not appear');
  assert.equal(d.querySelector('[data-message="vn9"] [data-action="transcribe"]'), null, 'no Transcribe button once it has text');

  // A ringing call can be declined.
  await until(() => d.querySelector('[data-message="call9"] [data-action="decline"]'), 'No Decline button on the ringing call');
  d.querySelector('[data-message="call9"] [data-action="decline"]').click();
  await until(() => store.getMessage(ALEX, 'call9').call.outcome === 'declined', 'The call was not declined');
  await until(() => !d.querySelector('[data-message="call9"] [data-action="decline"]'), 'Decline button stayed');

  // The voice library: search a language, download a voice with one click, test it, choose it, remove it.
  $('[data-attach="voice"]').click(); await until(() => $('#vl-open'), 'No voice library button');
  click('#vl-open'); await until(() => $('#voices-dialog').open && $('#vl-summary').textContent.includes('voices in'), 'The voice library did not open');
  assert.match($('#vl-summary').textContent, /183 voices in 5\d languages · 0 downloaded/);
  $('#vl-search').value = 'french'; $('#vl-search').dispatchEvent(new w.Event('input', { bubbles: true }));
  const french = () => [...d.querySelectorAll('#vl-list .vl-row')].find(r => r.dataset.id.startsWith('fr_FR'));
  await until(french, 'French voices are not listed');
  assert.ok(!d.querySelector('#vl-list [data-id^="de_DE"]'), 'the search hid other languages');
  const id = french().dataset.id; french().querySelector('[data-vl="get"]').click();
  await until(() => french()?.querySelector('[data-vl="test"]'), 'The voice was not downloaded');
  french().querySelector('[data-vl="test"]').click(); await until(() => w.played === 1, 'Test did not play a sample');
  french().querySelector('[data-vl="use"]').click(); await until(() => store.kv('settings:voice')?.voice === id, 'The voice was not chosen');
  await until(() => french()?.querySelector('[data-vl="use"]')?.textContent.includes('In use'), 'The chosen voice is not marked');
  french().querySelector('[data-vl="remove"]').click(); await until(() => french()?.querySelector('[data-vl="get"]'), 'The voice was not removed');
  // The page's security policy blocks inline styles and handlers, so the markup must not use them, and × must still close a dialog.
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /minlength="1[1-9]"/, 'password fields must not demand more than the 10 characters the server asks for');
  assert.doesNotMatch(html, /\son\w+="|\sstyle="/, 'no inline handlers or styles (the CSP would block them)');
  $('#voices-dialog .dialog-close').click(); assert.equal($('#voices-dialog').open, false, 'the × closes the voice library');
  assert.deepEqual(errors, []);
});
