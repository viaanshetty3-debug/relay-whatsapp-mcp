import test from 'node:test';
import assert from 'node:assert/strict';
import { WhatsApp } from '../src/whatsapp.js';

const make = fetchLatestWaWebVersion => new WhatsApp({}, { allowed: new Set() }, { fetchLatestWaWebVersion });

test('connects with the live WhatsApp Web version, remembers it, and falls back when it cannot be fetched', async () => {
  let calls = 0;
  const wa = make(async () => { calls++; return { version: [2, 3000, 2], isLatest: true }; });
  assert.deepEqual(await wa.webVersion(), [2, 3000, 2]);
  assert.deepEqual(await wa.webVersion(), [2, 3000, 2]);
  assert.equal(calls, 1, 'asked once, then remembered');

  let failures = 0;
  const offline = make(async () => { failures++; throw new Error('offline'); });
  assert.equal(await offline.webVersion(), null, 'no version: the library default is used');
  assert.equal(await offline.webVersion(), null);
  assert.equal(failures, 2, 'a failure is not remembered, so the next connect tries again');

  assert.equal(await make(async () => ({ version: [2, 3000, 1], isLatest: false })).webVersion(), null, 'the built-in fallback is not passed on');
  assert.equal(await new WhatsApp({}, { allowed: new Set() }, {}).webVersion(), null, 'older library without the helper');
});
