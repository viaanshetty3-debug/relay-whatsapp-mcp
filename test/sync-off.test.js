// Turning account sync off while a sync is still running must leave it off, here and at the service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createCloud } from '../src/cloud.js';
import worker, { AccountsStore, resetKeys } from '../accounts-worker/src/index.js';

const PASS = 'Tropical-Mango!2026', OWNER = { email: 'ada@example.com', fullName: 'Ada Lovelace', country: 'SG', phone: '+65 9123 4567' };

// The Relay Accounts service and one computer signed in to it. `hold` stops the next step of a
// kind until it is released, so the test decides what is in flight when sync is turned off.
async function setup() {
  const { privateKey } = generateKeyPairSync('ed25519'), objects = new Map(), data = new Map(), inbox = [];
  let held = null;
  const gate = async step => {
    if (held?.step !== step) return;
    const { reached, released } = held; held = null;
    reached(); await released;
  };
  const hold = step => {
    let reached, release;
    const arrived = new Promise(r => { reached = r; }), released = new Promise(r => { release = r; });
    held = { step, reached, released };
    return { arrived, release };
  };
  const STORE = { idFromName: n => n, get: name => {
    if (!objects.has(name)) {
      const d = new Map(); data.set(name, d);
      objects.set(name, new AccountsStore({ storage: { get: async k => d.get(k), put: async (k, v) => { d.set(k, structuredClone(v)); }, delete: async k => d.delete(k), setAlarm: async () => {} } }));
    }
    return { fetch: async (url, init) => {
      if (init?.method === 'PUT' && url.endsWith('/account')) await gate('store');
      return objects.get(name).fetch(new Request(url, init));
    } };
  } };
  resetKeys();
  const env = { STORE, SENDER_EMAIL: 'sender@example.com', GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 's', ACCOUNTS_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'), STATE_KEY: randomBytes(32).toString('base64url') };
  const google = async (url, init) => {
    if (String(url).includes('oauth2.googleapis.com')) return Response.json({ access_token: 'gmail-token' });
    inbox.push(/code is (\d{6})/.exec(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString('utf8'))[1]);
    return Response.json({ id: '1' });
  };
  await STORE.get('vault').fetch('https://store/gmail', { method: 'PUT', body: JSON.stringify({ refresh_token: 'r' }) });
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/account/login')) await gate('login');
    return worker.fetch(new Request(url, { ...init, signal: undefined }), env, {}, google);
  };
  const kv = new Map([['account:owner', OWNER]]);
  const space = {
    id: 'default', store: { kv: (k, v) => v === undefined ? kv.get(k) ?? null : (kv.set(k, v), v) },
    profiles: { all: () => [], main: { name: 'Main' }, on() {}, create() {}, rename() {} },
  };
  const cloud = createCloud({ accountsUrl: 'https://accounts.test', fetch: fetchImpl }, { all: () => [space] });
  await cloud.start(space, OWNER, PASS);
  await cloud.confirm(space, inbox.at(-1), OWNER);
  const serviceHasCopy = () => [...data].some(([name, d]) => name.startsWith('acct:') && d.has('account'));
  return { cloud, space, hold, serviceHasCopy };
}

for (const [step, when] of [['login', 'as a sync starts'], ['store', 'while the service is storing a sync']]) {
  test(`turning sync off ${when} leaves it off and leaves no copy behind`, async () => {
    const { cloud, space, hold, serviceHasCopy } = await setup();
    assert.equal(serviceHasCopy(), true);
    const { arrived, release } = hold(step);
    const syncing = cloud.sync(space);
    await arrived;
    const off = cloud.off(space);
    // Give a sign-off that doesn't wait for the sync time to finish first.
    await Promise.race([off, new Promise(r => setTimeout(r, 100))]);
    release();
    await syncing;
    assert.equal((await off).cloudCopyRemoved, true);
    assert.equal(cloud.status(space).on, false, 'sync stays off on this computer');
    assert.equal(serviceHasCopy(), false, 'the service keeps no copy');
  });
}
