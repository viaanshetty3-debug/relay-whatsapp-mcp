// Stickers, link previews (that can't be pointed at private addresses), tapping options in business
// messages, and WhatsApp Business labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.js';
import { Bridge } from '../src/tools.js';
import { WhatsApp } from '../src/whatsapp.js';
import { isPrivateAddress, guardedLookup, safeGet, parsePreview, linkPreview, firstUrl } from '../src/link-preview.js';
import { makeSticker } from '../src/sticker.js';
import { optionsOf, pickOption, replyFor } from '../src/options.js';

const SHOP = '6591110009@s.whatsapp.net';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

async function setup(t, config = {}) {
  const lib = await import('@whiskeysockets/baileys');
  const store = new Store(':memory:'); config = { allowed: new Set(), readOnly: false, demo: false, ...config };
  const wa = new WhatsApp(store, config, lib); wa.BufferJSON = lib.BufferJSON; wa.state = 'connected';
  const calls = [];
  wa.sock = { user: { id: '6589999999:4@s.whatsapp.net' }, authState: { creds: { platform: 'smba' } },
    relayMessage: async (chat, message, opts) => { calls.push({ relay: { chat, message, opts } }); },
    addLabel: async (jid, l) => calls.push({ addLabel: l }), addChatLabel: async (c, id) => calls.push({ addChatLabel: [c, id] }),
    removeChatLabel: async (c, id) => calls.push({ removeChatLabel: [c, id] }), addMessageLabel: async (c, m, id) => calls.push({ addMessageLabel: [c, m, id] }),
    removeMessageLabel: async (c, m, id) => calls.push({ removeMessageLabel: [c, m, id] }) };
  const sent = [];
  wa.send = async (chat, content, options) => { sent.push({ chat, content, options }); return { id: 'sent-' + sent.length, chat }; };
  t.after(() => store.close());
  return { store, wa, sent, calls, lib, bridge: new Bridge(store, wa, config) };
}

test('link previews never reach private or local addresses', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::', 'not-an-ip'])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
  const lookup = answer => guardedLookup((host, opts, cb) => cb(null, answer));
  await assert.rejects(new Promise((ok, fail) => lookup([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }])('x', {}, (e, a) => e ? fail(e) : ok(a))), /private/, 'one private answer is enough to refuse');
  assert.equal(await new Promise((ok, fail) => lookup([{ address: '93.184.216.34', family: 4 }])('x', {}, (e, a) => e ? fail(e) : ok(a))), '93.184.216.34');
  await assert.rejects(safeGet('http://127.0.0.1/'), /private/);
  await assert.rejects(safeGet('http://[::1]/'), /private/);
  await assert.rejects(safeGet('https://example.com:8443/'), /standard web ports/);
  await assert.rejects(safeGet('file:///etc/passwd'), /http and https/);
  await assert.rejects(safeGet('https://user:pw@example.com/'), /passwords/);
  await assert.rejects(safeGet('http://localhost/', { lookup: guardedLookup((h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }])) }), /private/);
});

test('previews read Open Graph, Twitter and plain tags; failures just mean no preview', async () => {
  const html = `<html><head><title>Plain &amp; simple</title><meta property="og:title" content="Pizza &#8211; Menu"><meta name="description" content="Fresh  daily"><meta property="og:image" content="/img/p.jpg"></head></html>`;
  assert.deepEqual(parsePreview(html, 'https://pizza.example/menu'), { title: 'Pizza – Menu', description: 'Fresh daily', image: 'https://pizza.example/img/p.jpg' });
  assert.equal(parsePreview('<title>Only a title</title>', 'https://a.example/').title, 'Only a title');
  assert.equal(firstUrl('see (https://a.example/x?y=1).'), 'https://a.example/x?y=1');
  assert.equal(firstUrl('no link here'), undefined);
  const pages = { 'https://pizza.example/menu': { url: 'https://pizza.example/menu', type: 'text/html; charset=utf-8', body: Buffer.from(html) },
    'https://pizza.example/img/p.jpg': { url: 'https://pizza.example/img/p.jpg', type: 'image/jpeg', body: Buffer.from('JPEGDATA') } };
  const get = async url => { if (!pages[url]) throw new Error('nope'); return pages[url]; };
  const preview = await linkPreview('Menu: https://pizza.example/menu', { get, thumbnail: async b => ({ buffer: Buffer.from('thumb:' + b) }) });
  assert.equal(preview.title, 'Pizza – Menu');
  assert.equal(preview['matched-text'], 'https://pizza.example/menu');
  assert.equal(preview.jpegThumbnail.toString(), 'thumb:JPEGDATA');
  assert.equal(await linkPreview('https://gone.example/', { get }), undefined, 'fetch failure: no preview');
  assert.equal(await linkPreview('https://x.example/', { get: async () => ({ url: 'https://x.example/', type: 'application/pdf', body: Buffer.from('%PDF') }) }), undefined);
  assert.equal(await linkPreview('https://x.example/', { get: async () => ({ url: 'https://x.example/', type: 'text/html', body: Buffer.from('<p>no title</p>') }) }), undefined);
});

test('send_message asks for a preview only when the text has a link, and sends without one when it fails', async t => {
  const { bridge, sent } = await setup(t);
  await bridge.call('send_message', { chat: SHOP, text: 'hello' });
  assert.equal('linkPreview' in sent[0].content, false);
  await bridge.call('send_message', { chat: SHOP, text: 'my router http://192.168.1.1/admin' });
  assert.equal(sent[1].content.linkPreview, null, 'private address: no fetch, sent without a preview');
  await bridge.call('send_message', { chat: SHOP, text: 'https://example.com', linkPreview: false });
  assert.equal(sent[2].content.linkPreview, null, 'turned off: the library is told not to build one either');
});

test('stickers: .webp goes as it is; other pictures need the sticker conversion', async t => {
  const { bridge, sent } = await setup(t);
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 fake');
  await bridge.call('send_media', { chat: SHOP, base64: webp.toString('base64'), mimeType: 'image/webp', kind: 'sticker' });
  assert.deepEqual(sent[0].content, { sticker: webp, mimetype: 'image/webp' });
  await assert.rejects(bridge.call('send_media', { chat: SHOP, base64: 'AAAA', mimeType: 'application/pdf', kind: 'sticker' }), /picture, GIF or short video/);
});

test('a PNG and an animated GIF become 512×512 WebP stickers within WhatsApp\'s limits', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-sticker-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const png = resolve(dir, 'p.png'), gif = resolve(dir, 'a.gif');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=300x150', '-frames:v', '1', '-y', png]).status, 0);
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=200x200:r=10:d=2', '-y', gif]).status, 0);
  const still = await makeSticker(readFileSync(png), { mimeType: 'image/png', dir });
  assert.equal(still.subarray(0, 4).toString(), 'RIFF'); assert.equal(still.subarray(8, 12).toString(), 'WEBP');
  assert.ok(still.length <= 100 * 1024);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-'], { input: still });
  if (probe.status === 0) assert.equal(probe.stdout.toString().trim(), '512,512');
  const animated = await makeSticker(readFileSync(gif), { mimeType: 'image/gif', dir });
  assert.equal(animated.subarray(8, 12).toString(), 'WEBP');
  assert.ok(animated.includes(Buffer.from('ANIM')), 'animation kept');
  assert.ok(animated.length <= 500 * 1024);
  await assert.rejects(makeSticker(Buffer.from('not an image'), { mimeType: 'image/png', dir }), /sticker/);
});

const BUTTONS = { buttonsMessage: { contentText: 'Confirm your booking?', buttons: [{ buttonId: 'yes-1', buttonText: { displayText: 'Yes' } }, { buttonId: 'no-1', buttonText: { displayText: 'No, cancel' } }] } };
const LIST = { listMessage: { title: 'Pizza size', buttonText: 'Choose', sections: [{ title: 'Sizes', rows: [{ title: 'Small', rowId: 's' }, { title: 'Large', rowId: 'l', description: '12 inch' }] }] } };
const TEMPLATE = { templateMessage: { hydratedTemplate: { hydratedContentText: 'Your order shipped', hydratedButtons: [{ index: 0, urlButton: { displayText: 'Track', url: 'https://track.example/1' } }, { index: 1, quickReplyButton: { displayText: 'Thanks', id: 'thx' } }] } } };
const NATIVE = { interactiveMessage: { body: { text: 'Rate us' }, nativeFlowMessage: { buttons: [{ name: 'quick_reply', buttonParamsJson: '{"display_text":"Great","id":"r5"}' }, { name: 'cta_copy', buttonParamsJson: '{"display_text":"Copy code","copy_code":"SAVE10"}' }] } } };

test('options are read from every kind of business message, and picked by number or text', () => {
  assert.deepEqual(optionsOf(BUTTONS).map(o => [o.number, o.label, o.type, o.id]), [[1, 'Yes', 'button', 'yes-1'], [2, 'No, cancel', 'button', 'no-1']]);
  assert.deepEqual(optionsOf(LIST).map(o => [o.label, o.id, o.description]), [['Small', 's', undefined], ['Large', 'l', '12 inch']]);
  assert.deepEqual(optionsOf(TEMPLATE).map(o => [o.label, o.type]), [['Track', 'link'], ['Thanks', 'template']]);
  assert.deepEqual(optionsOf(NATIVE).map(o => [o.label, o.type, o.id ?? o.code]), [['Great', 'quick_reply', 'r5'], ['Copy code', 'copy', 'SAVE10']]);
  const opts = optionsOf(BUTTONS);
  assert.equal(pickOption(opts, '2').id, 'no-1');
  assert.equal(pickOption(opts, ' yes ').id, 'yes-1');
  assert.equal(pickOption(opts, 'cancel').id, 'no-1', 'part of the label');
  assert.equal(pickOption(opts, '9'), undefined);
  assert.deepEqual(replyFor(opts[0]), { content: { buttonReply: { displayText: 'Yes', id: 'yes-1' }, type: 'plain' } });
  assert.equal(replyFor(optionsOf(LIST)[1]).proto.listResponseMessage.singleSelectReply.selectedRowId, 'l');
  assert.equal(JSON.parse(replyFor(optionsOf(NATIVE)[0]).proto.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson).id, 'r5');
  assert.equal(replyFor(optionsOf(TEMPLATE)[0]), null, 'a link button sends nothing');
});

test('choose_option lists the choices, taps a button, answers a list (quoting the message), and only reports links', async t => {
  const { wa, bridge, sent, calls } = await setup(t);
  const ingest = (id, message) => wa.ingest({ key: { remoteJid: SHOP, id, fromMe: false }, messageTimestamp: 100, message });
  ingest('b1', BUTTONS); ingest('l1', LIST); ingest('t1', TEMPLATE);
  const listed = await bridge.call('choose_option', { chat: SHOP, id: 'b1' });
  assert.deepEqual(listed.options.map(o => o.label), ['Yes', 'No, cancel']);
  const tapped = await bridge.call('choose_option', { chat: SHOP, id: 'b1', option: 'Yes' });
  assert.equal(tapped.chosen.id, 'yes-1');
  assert.deepEqual(sent[0].content, { buttonReply: { displayText: 'Yes', id: 'yes-1' }, type: 'plain' });
  assert.equal(sent[0].options.quoted.key.id, 'b1', 'the reply quotes the business message');
  await bridge.call('choose_option', { chat: SHOP, id: 'l1', option: '2' });
  const relayed = calls.find(c => c.relay).relay;
  assert.equal(relayed.message.listResponseMessage.singleSelectReply.selectedRowId, 'l');
  assert.equal(relayed.message.listResponseMessage.contextInfo.stanzaId, 'l1');
  const link = await bridge.call('choose_option', { chat: SHOP, id: 't1', option: 'Track' });
  assert.equal(link.sent, false); assert.equal(link.chosen.url, 'https://track.example/1');
  await assert.rejects(bridge.call('choose_option', { chat: SHOP, id: 'b1', option: 'Maybe' }), /No option matches "Maybe". Options: 1. Yes, 2. No, cancel/);
  wa.ingest({ key: { remoteJid: SHOP, id: 'plain', fromMe: false }, messageTimestamp: 101, message: { conversation: 'hi' } });
  await assert.rejects(bridge.call('choose_option', { chat: SHOP, id: 'plain' }), /no buttons/);
  const ro = await setup(t, { readOnly: true }); ro.wa.ingest({ key: { remoteJid: SHOP, id: 'b1', fromMe: false }, messageTimestamp: 100, message: BUTTONS });
  await assert.rejects(ro.bridge.call('choose_option', { chat: SHOP, id: 'b1', option: '1' }), /read-only/);
});

test('WhatsApp Business labels: synced from WhatsApp, listed, created, renamed, put on chats and messages', async t => {
  const { wa, bridge, calls } = await setup(t);
  wa.noteLabel({ id: '1', name: 'New customer', color: 1 });
  wa.noteLabel({ id: '2', name: 'Paid', color: 4 });
  wa.noteLabel({ id: '3', name: 'Old', color: 2, deleted: true });
  wa.noteLabelAssociation('add', { labelId: '1', chatId: SHOP });
  wa.ingest({ key: { remoteJid: SHOP, id: 'm1', fromMe: false }, messageTimestamp: 100, message: { conversation: 'order' } });
  const list = await bridge.call('labels', { action: 'list' });
  assert.equal(list.business, true);
  assert.deepEqual(list.labels.map(l => [l.name, l.chats]), [['New customer', [SHOP]], ['Paid', []]], 'deleted labels are hidden');
  const created = await bridge.call('labels', { action: 'create', label: 'VIP', color: 7 });
  assert.deepEqual(created.created, { id: '4', name: 'VIP', color: 7, deleted: false });
  assert.deepEqual(calls.at(-1), { addLabel: { id: '4', name: 'VIP', color: 7, deleted: false } });
  await assert.rejects(bridge.call('labels', { action: 'create', label: 'vip' }), /already exists/);
  await bridge.call('labels', { action: 'rename', label: 'Paid', name: 'Paid in full' });
  assert.equal(calls.at(-1).addLabel.name, 'Paid in full');
  await bridge.call('labels', { action: 'add', label: 'VIP', chat: '+65 9111 0009' });
  assert.deepEqual(calls.at(-1), { addChatLabel: [SHOP, '4'] });
  await bridge.call('labels', { action: 'add', label: '2', chat: SHOP, id: 'm1' });
  assert.deepEqual(calls.at(-1), { addMessageLabel: [SHOP, 'm1', '2'] });
  await bridge.call('labels', { action: 'remove', label: 'New customer', chat: SHOP });
  assert.deepEqual(calls.at(-1), { removeChatLabel: [SHOP, '1'] });
  const after = await bridge.call('labels', { action: 'list' });
  assert.deepEqual(after.labels.find(l => l.name === 'VIP').chats, [SHOP]);
  assert.deepEqual(after.labels.find(l => l.name === 'Paid in full').messages, [{ chat: SHOP, id: 'm1' }]);
  assert.deepEqual(after.labels.find(l => l.name === 'New customer').chats, []);
  await bridge.call('labels', { action: 'delete', label: 'VIP' });
  assert.equal((await bridge.call('labels', { action: 'list' })).labels.some(l => l.name === 'VIP'), false);
  await assert.rejects(bridge.call('labels', { action: 'add', label: 'Nope', chat: SHOP }), /Label not found/);

  const personal = await setup(t); personal.wa.sock.authState.creds.platform = 'android';
  assert.match((await personal.bridge.call('labels', { action: 'list' })).note, /only on WhatsApp Business accounts/);
  await assert.rejects(personal.bridge.call('labels', { action: 'create', label: 'X' }), /WhatsApp Business feature/);
  const ro = await setup(t, { readOnly: true });
  await assert.rejects(ro.bridge.call('labels', { action: 'create', label: 'X' }), /read-only/);
});
