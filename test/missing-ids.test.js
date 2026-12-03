import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Store } from '../src/store.js';
import { Vault } from '../src/vault.js';
import { WhatsApp } from '../src/whatsapp.js';

const chat = '15550000001@s.whatsapp.net';
const key = { remoteJid: chat, id: 'M1' };

for (const vault of [null, new Vault(randomBytes(32))]) {
  test(`missing IDs leave the ${vault ? 'encrypted' : 'plain'} store intact`, t => {
    const store = new Store(':memory:', { vault });
    t.after(() => store.close());
    store.put('chats', { id: chat, name: 'Test chat' });
    store.message({ chat, id: key.id, text: 'hi', timestamp: 1 });

    for (const missing of [undefined, null, '']) {
      assert.equal(store.getRow('contacts', missing), undefined);
      assert.equal(store.getChat(missing), undefined);
      assert.equal(store.getMessage(chat, missing), undefined);
      assert.equal(store.getMessage(missing, key.id), undefined);
      store.deleteChat(missing);
      store.deleteMessage(chat, missing);
      store.deleteMessage(missing, key.id);
      assert.equal(store.message({ chat, id: missing }), false);
      assert.equal(store.message({ chat: missing, id: key.id }), false);
    }

    assert.equal(store.getChat(chat).name, 'Test chat');
    assert.deepEqual(store.messages().map(m => m.id), [key.id]);
  });
}

test('WhatsApp batches keep processing entries after a missing ID', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-missing-ids-'));
  const store = new Store(':memory:');
  const ev = new EventEmitter();
  const library = {
    default: () => ({ ev, end() {} }),
    useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} } }),
    makeCacheableSignalKeyStore: keys => keys,
    Browsers: { ubuntu: () => ['Ubuntu', 'Chrome', '1'] },
    BufferJSON: {},
    normalizeMessageContent: message => message,
  };
  const wa = new WhatsApp(store, { dir, allowed: new Set() }, library);
  t.after(async () => {
    await wa.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await wa.start();

  const message = { key, messageTimestamp: 1, message: { conversation: 'hi' } };
  ev.emit('messaging-history.set', { chats: [null, { id: chat }], messages: [{ key: {} }, message] });
  ev.emit('contacts.update', [{ imgUrl: 'changed' }, { id: chat, name: 'Test contact' }]);
  ev.emit('messages.upsert', { type: 'notify', messages: [
    { key: { remoteJid: chat, id: 'edit-control' }, message: { protocolMessage: { editedMessage: {} } } },
    { ...message, key: { ...key, id: 'M2' } },
  ] });
  ev.emit('messages.update', [
    { key: { remoteJid: chat }, update: { status: 1 } },
    { key: { id: key.id }, update: { status: 1 } },
    { key, update: { status: 2 } },
  ]);
  ev.emit('messages.delete', { keys: [null, { remoteJid: chat }, key] });
  ev.emit('call', [{ from: chat, status: 'timeout' }, { id: 'C1', from: chat, status: 'timeout' }]);
  ev.emit('chats.delete', [undefined, chat]);
  await setImmediate();

  assert.equal(wa.status().error, null);
  assert.equal(store.getRow('contacts', chat).name, 'Test contact');
  assert.equal(store.getMessage(chat, key.id).status, 2);
  assert.equal(store.getMessage(chat, key.id).deleted, true);
  assert.equal(store.getMessage(chat, 'M2').text, 'hi');
  assert.equal(store.getMessage(chat, 'C1').call.outcome, 'missed');
  assert.equal(store.getChat(chat), undefined);
  assert.deepEqual(store.events().map(event => event.type), [
    'history', 'contacts.update', 'message', 'message.update', 'message.delete', 'call', 'chat.delete',
  ]);
});
