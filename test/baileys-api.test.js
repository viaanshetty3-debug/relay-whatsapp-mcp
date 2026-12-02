import test from 'node:test';
import assert from 'node:assert/strict';

// Everything Relay takes from Baileys. When Baileys is updated (by hand or by the automatic
// daily check in .github/workflows/release.yml), this fails if any of it was renamed or removed.
test('Baileys still provides everything Relay uses', async () => {
  const lib = await import('@whiskeysockets/baileys');
  for (const name of ['useMultiFileAuthState', 'makeCacheableSignalKeyStore', 'initAuthCreds', 'normalizeMessageContent',
    'downloadMediaMessage', 'hmacSign', 'aesDecryptGCM', 'fetchLatestWaWebVersion'])
    assert.equal(typeof lib[name], 'function', name);
  assert.equal(typeof lib.default, 'function', 'makeWASocket (default export)');
  assert.equal(typeof lib.Browsers?.ubuntu, 'function', 'Browsers.ubuntu');
  assert.ok(Array.isArray(lib.Browsers.ubuntu('Chrome')), 'Browsers.ubuntu() returns a browser description');
  assert.equal(typeof lib.DisconnectReason?.loggedOut, 'number', 'DisconnectReason.loggedOut');
  assert.equal(typeof lib.BufferJSON?.replacer, 'function', 'BufferJSON.replacer');
  assert.equal(typeof lib.BufferJSON?.reviver, 'function', 'BufferJSON.reviver');
  assert.equal(typeof lib.proto?.Message?.decode, 'function', 'proto.Message.decode');
  assert.equal(typeof lib.proto?.Message?.AppStateSyncKeyData?.fromObject, 'function', 'proto.Message.AppStateSyncKeyData.fromObject');
  // Fresh credentials survive the JSON round trip Relay uses to store them.
  const creds = lib.initAuthCreds();
  const back = JSON.parse(JSON.stringify(creds, lib.BufferJSON.replacer), lib.BufferJSON.reviver);
  assert.deepEqual(Buffer.from(back.noiseKey.private), Buffer.from(creds.noiseKey.private));
});
