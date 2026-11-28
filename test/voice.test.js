// Voice: text-to-speech voice notes, voice-note transcription errors, the call list and declining a ringing call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Bridge } from '../src/tools.js';
import { WhatsApp, isPhotoNoticeForUnknown } from '../src/whatsapp.js';
import { Speech, MAX_SPEECH_CHARS } from '../src/speech.js';

const MUM = '6590000002@s.whatsapp.net';
async function setup(t, options = {}) {
  const lib = await import('@whiskeysockets/baileys');
  const store = new Store(':memory:'), config = { allowed: new Set(), readOnly: false, demo: false, ...options };
  const wa = new WhatsApp(store, config, lib); wa.BufferJSON = lib.BufferJSON;
  const sent = [], rejected = [];
  let n = 0;
  wa.state = 'connected';
  wa.sock = {
    user: { id: '6589999999@s.whatsapp.net' },
    sendMessage: async (chat, content) => { sent.push({ chat, content }); const id = 'S' + ++n; const message = content.audio ? { audioMessage: { ptt: content.ptt, mimetype: content.mimetype, seconds: content.seconds, mediaKey: 'k' } } : { conversation: content.text };
      return { key: { remoteJid: chat, id, fromMe: true }, messageTimestamp: Math.floor(Date.now() / 1000), message }; },
    rejectCall: async (id, from) => { rejected.push([id, from]); },
  };
  t.after(() => store.close());
  const bridge = new Bridge(store, wa, config);
  return { store, wa, bridge, sent, rejected };
}
function fakeSpeech(log = []) {
  return { synthesize: async ({ text, voice }) => { const path = join(mkdtempSync(join(tmpdir(), 'relay-voice-')), 'note.ogg'); writeFileSync(path, 'OggS fake'); log.push({ text, voice, path });
    return { path, seconds: 3, waveform: new Uint8Array([10, 100]), mimetype: 'audio/ogg; codecs=opus', cleanup: () => rmSync(path, { force: true }) }; }, capabilities: async () => ({ ready: true }) };
}

test('send_voice_note sends a disclosure line, then the audio as a voice note, and cleans up', async t => {
  const { bridge, sent } = await setup(t); const log = [];
  bridge.speech = fakeSpeech(log);
  const r = await bridge.call('send_voice_note', { chat: MUM, text: 'Running ten minutes late', voice: 'Samantha' });
  assert.equal(r.voiceNote, true); assert.equal(r.disclosed, true); assert.equal(r.spokenSeconds, 3);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].content.text, '🤖 AI-generated voice note');
  assert.equal(sent[1].content.ptt, true); assert.equal(sent[1].content.mimetype, 'audio/ogg; codecs=opus'); assert.equal(sent[1].content.seconds, 3); assert.deepEqual([...sent[1].content.waveform], [10, 100]);
  assert.deepEqual([log[0].text, log[0].voice], ['Running ten minutes late', 'Samantha']);
  assert.equal(existsSync(log[0].path), false, 'the temporary audio file is removed after sending');
});

test('send_voice_note: disclose:false sends only the audio; requestId stops a duplicate', async t => {
  const { bridge, sent } = await setup(t); bridge.speech = fakeSpeech();
  const a = await bridge.call('send_voice_note', { chat: MUM, text: 'Hi', disclose: false, requestId: 'v1' });
  const b = await bridge.call('send_voice_note', { chat: MUM, text: 'Hi', disclose: false, requestId: 'v1' });
  assert.equal(sent.length, 1); assert.equal(a.id, b.id);
  await assert.rejects(bridge.call('send_voice_note', { chat: MUM, text: 'Different', requestId: 'v1' }), /different content/);
});

test('send_voice_note respects read-only mode and ALLOWED_CHATS', async t => {
  const ro = await setup(t, { readOnly: true }); ro.bridge.speech = fakeSpeech();
  await assert.rejects(ro.bridge.call('send_voice_note', { chat: MUM, text: 'Hi' }), /read-only/);
  const al = await setup(t, { allowed: new Set(['6591111111@s.whatsapp.net']) }); al.bridge.speech = fakeSpeech();
  await assert.rejects(al.bridge.call('send_voice_note', { chat: MUM, text: 'Hi' }), /ALLOWED_CHATS/);
  assert.equal(ro.sent.length + al.sent.length, 0);
});

test('speech checks its input before it needs any voice engine', async () => {
  const speech = new Speech({ dir: mkdtempSync(join(tmpdir(), 'relay-speech-')) });
  await assert.rejects(speech.synthesize({ text: '   ' }), /no text/);
  await assert.rejects(speech.synthesize({ text: 'x'.repeat(MAX_SPEECH_CHARS + 1) }), /limited to/);
  await assert.rejects(speech.synthesize({ text: 'Hi', voice: '../../etc/passwd' }), /Invalid voice/);
  await assert.rejects(speech.synthesize({ text: 'Hi', voice: '-o /tmp/x' }), /Invalid voice/);
});

test('speech makes a real OGG/Opus voice note when a voice engine and ffmpeg are installed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-speech-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const speech = new Speech({ dir }), caps = await speech.capabilities();
  if (!caps.ready) return t.skip('no text-to-speech voice or ffmpeg on this machine');
  const note = await speech.synthesize({ text: 'Hello from Relay. This is a test voice note.' });
  assert.equal(note.mimetype, 'audio/ogg; codecs=opus'); assert.ok(existsSync(note.path));
  assert.equal(note.waveform?.length, 64, 'a 64-bar waveform is attached'); assert.ok(Math.max(...note.waveform) === 100);
  assert.equal(readFileSync(note.path).subarray(0, 4).toString(), 'OggS'); assert.ok(note.seconds >= 1 && note.seconds < 20);
  note.cleanup(); assert.equal(existsSync(note.path), false);
});

test('transcribe_voice_note only takes audio, and says how to set transcription up', async t => {
  const { bridge, wa } = await setup(t);
  wa.ingest({ key: { remoteJid: MUM, id: 'txt1', fromMe: false }, messageTimestamp: 1794470000, message: { conversation: 'hello' } });
  wa.ingest({ key: { remoteJid: MUM, id: 'vn1', fromMe: false }, messageTimestamp: 1794470010, message: { audioMessage: { ptt: true, seconds: 4, mimetype: 'audio/ogg; codecs=opus', mediaKey: 'k' } } });
  await assert.rejects(bridge.call('transcribe_voice_note', { chat: MUM, id: 'txt1' }), /not a voice note/);
  await assert.rejects(bridge.call('transcribe_voice_note', { chat: MUM, id: 'vn1' }), /not configured|not set up/);
});

test('list_calls and decline_call: a ringing call is declined with a text; old or answered calls are not', async t => {
  const { bridge, wa, sent, rejected } = await setup(t);
  const now = new Date();
  wa.onCall({ id: 'ring1', chatId: MUM, from: MUM, status: 'offer', isVideo: false, date: now });
  const ringing = await bridge.call('list_calls', { outcome: 'ringing' });
  assert.equal(ringing.length, 1); assert.equal(ringing[0].callFrom, undefined, 'the caller ID is not exposed');
  const r = await bridge.call('decline_call', { chat: MUM, message: 'Can\'t talk, I will send a voice note.' });
  assert.equal(r.status, 'declined'); assert.deepEqual(rejected, [['ring1', MUM]]);
  assert.equal(sent.at(-1).content.text, 'Can\'t talk, I will send a voice note.');
  assert.equal((await bridge.call('list_calls', { outcome: 'declined' })).length, 1);
  await assert.rejects(bridge.call('decline_call', { chat: MUM }), /No call .* ringing/);
  wa.onCall({ id: 'old1', chatId: MUM, from: MUM, status: 'offer', isVideo: false, date: new Date(Date.now() - 600000) });
  await assert.rejects(bridge.call('decline_call', { chat: MUM, callId: 'old1' }), /No call .* ringing/);
});

test('a profile-photo notice for an unknown ID does not create a contact', () => {
  assert.equal(isPhotoNoticeForUnknown({ id: '59000000000009@lid', imgUrl: 'changed' }, undefined), true);
  assert.equal(isPhotoNoticeForUnknown({ id: MUM, imgUrl: 'changed' }, { id: MUM, name: 'Mum' }), false, 'a known contact is still updated');
  assert.equal(isPhotoNoticeForUnknown({ id: '59000000000009@lid', name: 'New person' }, undefined), false, 'a real contact update is kept');
});

// ---------- voice 2: long text, limits, settings, automatic actions ----------
import { splitForSpeech, SPEEDS } from '../src/speech.js';

test('long text is split at sentence ends into several notes, with no word cut', () => {
  const sentence = 'This is one sentence that keeps going a little. ';
  const text = sentence.repeat(120).trim();
  const parts = splitForSpeech(text, 1500);
  assert.ok(parts.length >= 4); assert.ok(parts.every(p => p.length <= 1500 && p.endsWith('.')));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
  assert.deepEqual(splitForSpeech('short', 1500), ['short']);
  assert.ok(splitForSpeech('x'.repeat(4000), 1500).every(p => p.length <= 1500), 'even with no spaces');
});

test('send_voice_note: long text becomes several voice notes with one disclosure line', async t => {
  const { bridge, sent } = await setup(t); bridge.speech = fakeSpeech();
  const r = await bridge.call('send_voice_note', { chat: MUM, text: ('Sentence number one is here. ').repeat(150), speed: 'slow' });
  assert.ok(r.notes >= 3); assert.equal(r.ids.length, r.notes);
  assert.equal(sent.filter(s => s.content.text === '🤖 AI-generated voice note').length, 1);
  assert.equal(sent.filter(s => s.content.ptt).length, r.notes);
  await assert.rejects(bridge.call('send_voice_note', { chat: MUM, text: 'x', speed: 'warp' }), /./);
});

test('send_voice_note has an hourly limit per chat that voice_settings can change', async t => {
  const { bridge, sent } = await setup(t); bridge.speech = fakeSpeech();
  assert.equal((await bridge.call('voice_settings', {})).maxVoiceNotesPerHour, 10);
  await bridge.call('voice_settings', { maxVoiceNotesPerHour: 2 });
  await bridge.call('send_voice_note', { chat: MUM, text: 'one', disclose: false });
  await bridge.call('send_voice_note', { chat: MUM, text: 'two', disclose: false });
  await assert.rejects(bridge.call('send_voice_note', { chat: MUM, text: 'three', disclose: false }), /Voice note limit: 2 per chat per hour/);
  assert.equal(sent.filter(s => s.content.ptt).length, 2);
  await bridge.call('send_voice_note', { chat: '6591234567@s.whatsapp.net', text: 'another chat is fine', disclose: false });
});

test('voice_settings: off by default, validated, remembered', async t => {
  const { bridge } = await setup(t);
  const d = await bridge.call('voice_settings', {});
  assert.deepEqual([d.autoTranscribe, d.autoDecline], [false, false]);
  const n = await bridge.call('voice_settings', { autoDecline: true, autoDeclineMessage: '  Call back later  ' });
  assert.deepEqual([n.autoDecline, n.autoDeclineMessage, n.autoTranscribe], [true, 'Call back later', false]);
  assert.equal((await bridge.call('voice_settings', {})).autoDecline, true);
  await assert.rejects(bridge.call('voice_settings', { maxVoiceNotesPerHour: 0 }), /./);
  await assert.rejects(bridge.call('voice_settings', { autoDecline: 'yes' }), /./);
});

test('auto-decline (when on): declines a ringing call and texts the caller once per 10 minutes; never groups', async t => {
  const { bridge, wa, sent, rejected, store } = await setup(t);
  const ring = (id, extra = {}) => wa.onCall({ id, chatId: MUM, from: MUM, status: 'offer', isVideo: false, date: new Date(), ...extra });
  ring('a1'); await new Promise(r => setTimeout(r, 30));
  assert.equal(rejected.length, 0, 'off by default');
  await bridge.call('voice_settings', { autoDecline: true, autoDeclineMessage: 'Voice note please' });
  ring('a2'); await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(rejected, [['a2', MUM]]); assert.deepEqual(sent.map(s => s.content.text), ['Voice note please']);
  ring('a3'); await new Promise(r => setTimeout(r, 50));
  assert.equal(rejected.length, 2); assert.equal(sent.length, 1, 'no second text within 10 minutes');
  ring('g1', { isGroup: true, groupJid: '120363000009@g.us' }); await new Promise(r => setTimeout(r, 50));
  assert.equal(rejected.length, 2, 'group calls are left alone');
  assert.equal((await bridge.call('list_calls', { outcome: 'declined' })).length, 2);
});

test('auto-transcribe (when on): a new incoming voice note gets its text stored under it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-auto-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { bridge, wa, store } = await setup(t, { dir });
  let submitted = 0;
  bridge.analysis = { capabilities: async () => ({ transcription: true }), submit: () => { submitted++; return { jobId: 'j1' }; }, get: () => ({ promise: Promise.resolve() }),
    result: async () => ({ status: 'complete', text: ' Hello, I am running late. ', language: 'en' }) };
  const note = (id, ts) => ({ key: { remoteJid: MUM, id, fromMe: false }, messageTimestamp: ts, message: { audioMessage: { ptt: true, seconds: 3, mimetype: 'audio/ogg; codecs=opus', mediaKey: 'k' } } });
  wa.ingest(note('vn-off', 1794470000)); await new Promise(r => setTimeout(r, 50));
  assert.equal(submitted, 0, 'off by default');
  await bridge.call('voice_settings', { autoTranscribe: true });
  wa.ingest(note('vn-on', 1794470100)); await new Promise(r => setTimeout(r, 80));
  assert.equal(submitted, 1);
  const stored = store.getMessage(MUM, 'vn-on');
  assert.equal(stored.transcript.text, 'Hello, I am running late.'); assert.ok(stored.raw, 'the message itself is untouched');
  const shown = (await bridge.call('get_messages', { chat: MUM, limit: 5 })).find(m => m.id === 'vn-on');
  assert.equal(shown.transcript.text, 'Hello, I am running late.');
  assert.ok(store.events(0, 200).some(e => e.type === 'transcript'));
  wa.ingest(note('vn-on', 1794470100)); await new Promise(r => setTimeout(r, 50));
  assert.equal(submitted, 1, 'seeing the same message again does not transcribe it again');
});

test('practice mode has a working voice: capabilities, voices and a sent voice note', async t => {
  const { DemoWhatsApp } = await import('../src/demo.js');
  const dir = mkdtempSync(join(tmpdir(), 'relay-demo-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'), config = { token: 't'.repeat(40), allowed: new Set(), readOnly: false, demo: true, dir, base: 'http://127.0.0.1:0', port: 0 };
  t.after(() => store.close());
  const demo = new DemoWhatsApp(store, config); await demo.start(); await new Promise(r => setTimeout(r, 1500));
  const bridge = new Bridge(store, demo, config);
  const caps = await bridge.call('media_capabilities', {}); assert.equal(caps.speech.ready, true);
  assert.equal((await bridge.call('list_voices', {})).engine, 'practice');
  const r = await bridge.call('send_voice_note', { chat: '15550100001@s.whatsapp.net', text: 'Hello from practice mode' });
  assert.equal(r.voiceNote, true);
  assert.ok(store.messages({ chat: '15550100001@s.whatsapp.net', limit: 5 }).some(m => m.text === '🎙 Voice note'));
});

test('pronunciations: names are respelled for the voice engine (whole words, any capitals), validated, and the text sent to the chat is untouched', async t => {
  const { bridge } = await setup(t); const log = [];
  bridge.speech = fakeSpeech(log);
  const { applyPronunciations } = await import('../src/voice-settings.js');
  assert.equal(applyPronunciations('Hi Viaan, viaan! Viaans and Viaan.', { Viaan: 'Vee-ahn' }), 'Hi Vee-ahn, Vee-ahn! Viaans and Vee-ahn.');
  assert.equal(applyPronunciations('Anna Marie met Anna', { Anna: 'Ah-na', 'Anna Marie': 'Ah-na Ma-ree' }), 'Ah-na Ma-ree met Ah-na', 'longest name first');
  assert.equal((await bridge.call('voice_settings', {})).pronunciations.constructor, Object);
  await assert.rejects(bridge.call('voice_settings', { pronunciations: { 'a;b': 'x' } }), /A name can have letters/);
  await assert.rejects(bridge.call('voice_settings', { pronunciations: { Viaan: '$(rm -rf)' } }), /How to say Viaan/);
  assert.deepEqual((await bridge.call('voice_settings', { pronunciations: { Viaan: 'Vee-ahn' } })).pronunciations, { Viaan: 'Vee-ahn' });
  await bridge.call('send_voice_note', { chat: MUM, text: 'Hello Viaan, welcome back' });
  assert.equal(log[0].text, 'Hello Vee-ahn, welcome back');
});

test('waveformOf: the loudest bar is always exactly 100, however the numbers round', async t => {
  const { waveformOf } = await import('../src/speech.js');
  const dir = mkdtempSync(join(tmpdir(), 'relay-wave-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const amp of [0.1, 0.3, 0.33, 0.7, 0.9]) {                 // 16-bit mono WAVs of varying loudness and shape
    const n = 8000, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(Math.sin(i / (7 + amp * 30)) * amp * (1 + (i % 997) / 1000) * 20000))), 44 + i * 2);
    const file = join(dir, 'w' + amp + '.wav'); writeFileSync(file, b);
    const wave = await waveformOf(file);
    assert.equal(wave.length, 64); assert.equal(Math.max(...wave), 100, 'amp ' + amp);
  }
});
