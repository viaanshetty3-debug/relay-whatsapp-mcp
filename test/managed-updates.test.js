import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readActiveUpdate, rememberActiveUpdate, stageUpdate } from '../src/managed-updates.js';

const name = 'relay-whatsapp-mcp';
const release = version => async () => Response.json({ name, version });

function fixture(t) {
  const currentRoot = mkdtempSync(join(tmpdir(), 'relay-staging-'));
  t.after(() => rmSync(currentRoot, { recursive: true, force: true }));
  writeFileSync(join(currentRoot, 'package.json'), JSON.stringify({ name, version: '1.5.1' }));
  return { currentRoot, updateDir: join(currentRoot, 'updates') };
}

function writePackage({ directory, version }, { protocol = 1 } = {}) {
  const root = join(directory, 'node_modules', name);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, version, relayUpdateProtocol: protocol }));
  writeFileSync(join(root, 'src', 'main.js'), '');
  writeFileSync(join(root, 'src', 'remote-agent.js'), '');
}

test('stages the exact update separately and activates it only after readiness', async t => {
  const options = fixture(t);
  let installs = 0;
  const stage = () => stageUpdate({
    ...options,
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://registry.npmjs.org/relay-whatsapp-mcp/latest');
      assert.equal(request.redirect, 'error');
      return release('1.6.0')();
    },
    runInstall: input => {
      assert.equal(input.version, '1.6.0');
      assert.ok(existsSync(input.userConfig) && existsSync(input.globalConfig));
      assert.notEqual(input.userConfig, input.globalConfig);
      installs++;
      writePackage(input);
    },
  });
  const staged = await stage();
  assert.deepEqual(staged, { version: '1.6.0', root: join(options.updateDir, '1.6.0', 'node_modules', name) });
  assert.deepEqual(await stage(), staged);
  assert.equal(installs, 1);
  assert.deepEqual(readdirSync(options.updateDir), ['1.6.0']);
  assert.equal(readActiveUpdate(options.updateDir, options.currentRoot), null);

  rememberActiveUpdate(options.updateDir, staged.version);
  assert.deepEqual(readActiveUpdate(options.updateDir, options.currentRoot), staged);
  rememberActiveUpdate(options.updateDir, null);
  assert.equal(readActiveUpdate(options.updateDir, options.currentRoot), null);
});

test('does not stage older, incompatible, prerelease, or previously failed versions', async t => {
  const options = fixture(t);
  for (const version of ['1.5.0', '1.5.1', '1.5.2-beta.1', '1.6.0', '2.0.0']) {
    assert.equal(await stageUpdate({
      ...options, fetchImpl: release(version), skipVersion: '1.6.0',
      runInstall: () => assert.fail(`unexpected ${version} install`),
    }), null);
  }
  assert.equal(existsSync(options.updateDir), false);
});

test('cleans up failed and incompatible installs without publishing them', async t => {
  const options = fixture(t);
  await assert.rejects(stageUpdate({
    ...options, fetchImpl: release('1.5.2'), runInstall: () => { throw new Error('offline'); },
  }), /offline/);
  assert.deepEqual(readdirSync(options.updateDir), []);
  await assert.rejects(stageUpdate({
    ...options, fetchImpl: release('1.5.2'), runInstall: input => writePackage(input, { protocol: 2 }),
  }), /incomplete/);
  assert.deepEqual(readdirSync(options.updateDir), []);
});

test('cancels staging cleanly if the service stops during installation', async t => {
  const options = fixture(t);
  const controller = new AbortController();
  await assert.rejects(stageUpdate({
    ...options, signal: controller.signal, fetchImpl: release('1.5.2'),
    runInstall: input => {
      writePackage(input);
      controller.abort();
      assert.equal(input.signal.aborted, true);
    },
  }), { name: 'AbortError' });
  assert.deepEqual(readdirSync(options.updateDir), []);
});
