// Gaps found in other WhatsApp MCP servers' issue trackers: messages from one person, the conversation around a
// hit, accent-insensitive search, business (button/list/template) message text, forwarded messages, @-mentions,
// audio files as voice notes, and the daily presence that keeps a linked device from being logged out.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.js';
import { Bridge } from '../src/tools.js';
import { WhatsApp, interactiveText } from '../src/whatsapp.js';
import { Speech } from '../src/speech.js';

// Windows won't delete an open SQLite file: remove the folder after the database is closed, and tolerate
// a lingering lock (the folder is in the system temp directory).
const removeDir = dir => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; } };

const GROUP = '120363000000000001@g.us', RAJ = '6591110001@s.whatsapp.net', ANA = '6591110002@s.whatsapp.net', ME = '6589999999@s.whatsapp.net';

async function setup(t, { store = new Store(':memory:'), send } = {}) {
  const lib = await import('@whiskeysockets/baileys');
  const config = { allowed: new Set(), readOnly: false, demo: false };
  const wa = new WhatsApp(store, config, lib); wa.BufferJSON = lib.BufferJSON; wa.sock = { user: { id: '6589999999:4@s.whatsapp.net' } };
  wa.state = 'connected';
  const sent = [];
  wa.send = send || (async (chat, content, options) => { sent.push({ chat, content, options }); return { id: 'sent-' + sent.length }; });
  t.after(() => store.close());
  return { store, wa, sent, bridge: new Bridge(store, wa, config) };
}
const say = (wa, id, t, from, text, extra = {}) => wa.ingest({ key: { remoteJid: GROUP, id, fromMe: from === ME, ...(from === ME ? {} : { participant: from }) }, messageTimestamp: t, pushName: from === RAJ ? 'Raj' : 'Ana', message: { extendedTextMessage: { text, ...extra } } });

test('messages from one person in a group, by phone number or JID, including your own', async t => {
  const { wa, bridge } = await setup(t);
  say(wa, 'a', 100, RAJ, 'Homework is page 42');
  say(wa, 'b', 101, ANA, 'Thanks!');
  say(wa, 'c', 102, RAJ, 'Test on Friday');
  say(wa, 'd', 103, ME, 'Got it');
  assert.deepEqual((await bridge.call('get_messages', { chat: GROUP, sender: '+65 9111 0001' })).map(m => m.id), ['c', 'a']);
  assert.deepEqual((await bridge.call('get_messages', { chat: GROUP, sender: ANA })).map(m => m.id), ['b']);
  assert.deepEqual((await bridge.call('search_messages', { query: 'friday', sender: RAJ })).map(m => m.id), ['c']);
  assert.deepEqual((await bridge.call('get_messages', { chat: GROUP, sender: '+6589999999' })).map(m => m.id), ['d'], 'own messages are filed under your number, without the device suffix');
});

test('older databases get the sender column filled in once', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-sender-'));
  const file = resolve(dir, 'bridge.sqlite');
  let store = new Store(file);
  const { wa } = await setup({ after() {} }, { store });
  say(wa, 'a', 100, RAJ, 'one'); say(wa, 'b', 101, ANA, 'two');
  store.db.exec('DROP INDEX message_sender; ALTER TABLE messages DROP COLUMN sender');
  store.close();
  store = new Store(file); t.after(() => { store.close(); removeDir(dir); });
  assert.deepEqual(store.messages({ chat: GROUP, sender: RAJ }).map(m => m.id), ['a']);
});

test('search ignores accents and case, and can return the conversation around each hit', async t => {
  const { wa, bridge } = await setup(t);
  say(wa, '1', 100, ANA, 'Where shall we meet?');
  say(wa, '2', 101, RAJ, 'The CAFÉ near school');
  say(wa, '3', 102, ANA, 'Ok, 4pm');
  say(wa, '4', 103, RAJ, 'See you');
  const hits = await bridge.call('search_messages', { query: 'cafe', context: 1 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, '2');
  assert.deepEqual(hits[0].context.before.map(m => m.id), ['1']);
  assert.deepEqual(hits[0].context.after.map(m => m.id), ['3']);
  assert.equal((await bridge.call('search_messages', { query: 'café' })).length, 1, 'accented query finds it too');
  assert.equal((await bridge.call('search_messages', { query: 'cafe' }))[0].context, undefined, 'no context unless asked');
  const around = await bridge.call('get_messages', { chat: GROUP, around: '2', limit: 4 });
  assert.deepEqual(around.map(m => m.id), ['1', '2', '3', '4'], 'oldest first, split before and after');
  await assert.rejects(bridge.call('get_messages', { chat: GROUP, around: 'nope' }), /not found/);
});

test('accent-insensitive search works on an encrypted database too', async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-fold-'));
  const { openVault } = await import('../src/vault.js');
  const store = new Store(resolve(dir, 'bridge.sqlite'), { vault: openVault(dir, { env: { RELAY_VAULT: 'file' }, platform: 'linux' }) });
  const { wa, bridge } = await setup({ after() {} }, { store });
  t.after(() => { store.close(); removeDir(dir); });
  say(wa, 'x', 100, RAJ, 'José is coming');
  assert.equal((await bridge.call('search_messages', { query: 'jose' })).length, 1);
  assert.deepEqual((await bridge.call('get_messages', { chat: GROUP, sender: RAJ })).map(m => m.id), ['x']);
});

test('business messages with buttons, lists and templates keep their text and options; forwarded messages are marked', async t => {
  assert.equal(interactiveText({ contentText: 'Your order is ready', footerText: 'Pizza Co', buttons: [{ buttonText: { displayText: 'Track' } }, { buttonText: { displayText: 'Cancel' } }] }),
    'Your order is ready\nPizza Co\n[Options: Track | Cancel]');
  assert.equal(interactiveText({ title: 'Menu', description: 'Pick a size', sections: [{ rows: [{ title: 'Small' }, { title: 'Large' }] }] }), 'Pick a size\nMenu\n[Options: Small | Large]');
  assert.equal(interactiveText({ hydratedTemplate: { hydratedContentText: 'Code 123456', hydratedButtons: [{ urlButton: { displayText: 'Open' } }] } }), 'Code 123456\n[Options: Open]');
  assert.equal(interactiveText({ selectedDisplayText: 'Large' }), 'Large');
  assert.equal(interactiveText({ body: { text: 'Choose' }, nativeFlowMessage: { buttons: [{ buttonParamsJson: '{"display_text":"Yes"}' }, { buttonParamsJson: 'broken' }] } }), 'Choose\n[Options: Yes]');
  assert.equal(interactiveText(undefined), '');

  const { wa, store } = await setup(t);
  wa.ingest({ key: { remoteJid: RAJ, id: 'btn', fromMe: false }, messageTimestamp: 100, message: { buttonsMessage: { contentText: 'Confirm booking?', buttons: [{ buttonText: { displayText: 'Yes' } }] } } });
  wa.ingest({ key: { remoteJid: RAJ, id: 'fwd', fromMe: false }, messageTimestamp: 101, message: { extendedTextMessage: { text: 'look at this', contextInfo: { isForwarded: true, forwardingScore: 2 } } } });
  assert.equal(store.getMessage(RAJ, 'btn').text, 'Confirm booking?\n[Options: Yes]');
  assert.equal(store.getMessage(RAJ, 'fwd').forwarded, true);
  assert.equal(store.getMessage(RAJ, 'btn').forwarded, undefined);
});

test('send_message @-mentions people, adding the tag to the text when it is missing', async t => {
  const { bridge, sent } = await setup(t);
  await bridge.call('send_message', { chat: GROUP, text: 'Hi @6591110001, can you bring the ball?', mentions: ['+65 9111 0001'] });
  assert.deepEqual(sent[0].content, { text: 'Hi @6591110001, can you bring the ball?', mentions: [RAJ] });
  await bridge.call('send_message', { chat: GROUP, text: 'meeting at 5', mentions: [RAJ, ANA, RAJ] });
  assert.deepEqual(sent[1].content, { text: '@6591110001 @6591110002 meeting at 5', mentions: [RAJ, ANA] });
  await bridge.call('send_message', { chat: GROUP, text: 'plain' });
  assert.deepEqual(sent[2].content, { text: 'plain' });
});

test('send_media sends an audio file as a playable voice note when asked', async t => {
  const { bridge, sent } = await setup(t);
  let cleaned = false, given;
  bridge.speech = { voiceNote: async input => { given = input; return { path: '/tmp/note.ogg', seconds: 3, waveform: new Uint8Array([1, 2]), mimetype: 'audio/ogg; codecs=opus', cleanup: () => { cleaned = true; } }; } };
  const base64 = Buffer.from('ID3 fake mp3').toString('base64');
  await bridge.call('send_media', { chat: RAJ, base64, mimeType: 'audio/mpeg', kind: 'audio', voiceNote: true });
  assert.equal(given.toString(), 'ID3 fake mp3');
  assert.equal(sent[0].content.ptt, true);
  assert.equal(sent[0].content.seconds, 3);
  assert.deepEqual(sent[0].content.audio, { url: '/tmp/note.ogg' });
  assert.ok(cleaned, 'temporary voice note removed after sending');
  await bridge.call('send_media', { chat: RAJ, base64, mimeType: 'audio/mpeg', kind: 'audio' });
  assert.equal(sent[1].content.ptt, undefined, 'plain audio stays plain');
  await assert.rejects(bridge.call('send_media', { chat: RAJ, base64, mimeType: 'image/png', kind: 'image', voiceNote: true }), /only works with kind audio/);
});

test('a real audio file becomes an OGG/Opus voice note with a waveform', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 && 'ffmpeg not installed' }, async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-voice-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const wav = resolve(dir, 'tone.wav');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-y', wav]).status, 0);
  const speech = new Speech({ dir });
  const { readFileSync } = await import('node:fs');
  const note = await speech.voiceNote(readFileSync(wav));
  assert.match(note.mimetype, /opus/);
  assert.equal(note.seconds, 2);
  assert.equal(note.waveform.length, 64);
  assert.equal(readFileSync(note.path).subarray(0, 4).toString(), 'OggS');
  note.cleanup();
  assert.equal(existsSync(note.path), false);
  await assert.rejects(speech.voiceNote(Buffer.from('not audio at all')), /audio|ffmpeg|Invalid/i);
});

test('Relay shows itself online for a few seconds once a day, so WhatsApp does not log the linked device out', async t => {
  mock.timers.enable({ apis: ['setTimeout'] }); t.after(() => mock.timers.reset());
  const { wa } = await setup(t);
  const updates = [];
  const sock = { sendPresenceUpdate: async state => { updates.push(state); } };
  wa.sock = sock; wa.stopped = false;
  wa.keepAlive(sock);
  assert.deepEqual(updates, []);
  mock.timers.tick(60 * 1000); await Promise.resolve();
  assert.deepEqual(updates, ['available']);
  mock.timers.tick(3000); for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.deepEqual(updates, ['available', 'unavailable']);
  mock.timers.tick(24 * 3600 * 1000); await Promise.resolve();
  assert.deepEqual(updates, ['available', 'unavailable', 'available']);
  mock.timers.tick(3000); for (let i = 0; i < 5; i++) await Promise.resolve();
  wa.sock = { other: true };
  mock.timers.tick(24 * 3600 * 1000); await Promise.resolve();
  assert.equal(updates.length, 4, 'a replaced connection stops the old timer');
  process.env.RELAY_PRESENCE_KEEPALIVE = 'false'; t.after(() => { delete process.env.RELAY_PRESENCE_KEEPALIVE; });
  wa.sock = sock; wa.keepAlive(sock);
  mock.timers.tick(25 * 3600 * 1000); await Promise.resolve();
  assert.equal(updates.length, 4, 'can be turned off');
});
