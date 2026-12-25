import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const packageName = 'relay-whatsapp-mcp';
const currentVersion = '1.5.1';
const nextVersion = '1.5.2';
const resumeProfiles = [['default', 'main']];
const service = new URL('../scripts/relay-service.mjs', import.meta.url);
const watchdog = new URL('../scripts/child-watchdog.mjs', import.meta.url);

function fakeRelease(root, version, { fail = false, slowFile } = {}) {
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: packageName, version, type: 'module', relayUpdateProtocol: 1 }));
  writeFileSync(join(root, 'src', 'remote-agent.js'), '');
  writeFileSync(join(root, 'src', 'main.js'), `
    import { appendFileSync, existsSync } from 'node:fs';
    const version = ${JSON.stringify(version)};
    function record(event) {
      appendFileSync(process.env.FIXTURE_EVENTS, JSON.stringify({
        event, version, pid: process.pid,
        profiles: JSON.parse(process.env.RELAY_RESUME_PROFILES || 'null'),
        dataDir: process.env.DATA_DIR,
        waitsForActivation: process.env.RELAY_WAIT_FOR_ACTIVATION === '1',
        args: process.argv.slice(2),
      }) + '\\n');
    }
    record('starting');
    if (${fail}) process.exit(1);
    const hang = ${JSON.stringify(slowFile ?? null)};
    if (hang && existsSync(hang)) await new Promise(() => setInterval(() => {}, 1000)); // never gets ready
    process.send({ type: 'relay-ready' });
    setInterval(() => {}, 1000);
    process.on('message', message => {
      if (message.type === 'relay-stop') process.exit(0);
      if (message.type === 'relay-activate') record('activated');
      if (message.type !== 'relay-update-stop') return;
      if (existsSync(process.env.FIXTURE_BUSY)) {
        record('deferred');
        process.send({ type: 'relay-update-deferred' });
        return;
      }
      record('stopping');
      process.send({ type: 'relay-update-stopping', profiles: ${JSON.stringify(resumeProfiles)} }, () => process.exit(0));
    });
  `);
}

function fixture(t, { busy = false, badUpdate = false, saved = false, failChecks = 0, checkInterval = 200, startTimeout = 10000 } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'relay-service-update-'));
  const baseRoot = join(home, 'base');
  const dataDir = join(home, 'data');
  const updateDir = join(dataDir, '.relay-updates');
  const candidate = { version: nextVersion, root: join(updateDir, nextVersion, 'node_modules', packageName) };
  const activeVersion = join(updateDir, 'active-version');
  const busyFile = join(home, 'busy');
  const slowFile = join(home, 'slow');
  const eventsFile = join(home, 'events.jsonl');
  const harness = join(home, 'harness.mjs');
  fakeRelease(baseRoot, currentVersion);
  fakeRelease(candidate.root, candidate.version, { fail: badUpdate, slowFile });
  if (saved) writeFileSync(activeVersion, nextVersion + '\n');
  mkdirSync(join(baseRoot, 'scripts'));
  copyFileSync(watchdog, join(baseRoot, 'scripts', 'child-watchdog.mjs'));
  if (busy) writeFileSync(busyFile, '');
  writeFileSync(eventsFile, '');
  writeFileSync(harness, `
    import { appendFileSync } from 'node:fs';
    import { runService } from ${JSON.stringify(service.href)};
    const baseRoot = ${JSON.stringify(baseRoot)};
    const candidate = ${JSON.stringify(candidate)};
    process.on('message', message => {
      if (message.type !== 'test-stop') return;
      process.emit('SIGTERM');
      process.disconnect();
    });
    let failures = ${failChecks};
    await runService({ baseRoot, args: ['--bridge-only', '--', '--test-bridge-argument'],
      stage: ({ currentRoot, skipVersion }) => {
        appendFileSync(process.env.FIXTURE_EVENTS, JSON.stringify({ event: 'check', skipVersion }) + '\\n');
        if (failures-- > 0) throw new Error('The operation was aborted');
        if (currentRoot !== candidate.root && skipVersion !== candidate.version) return candidate;
      }, initialWait: 150, checkInterval: ${checkInterval}, retryInterval: 100, startTimeout: ${startTimeout},
    });
  `);

  const children = new Set();
  function start() {
    const child = spawn(process.execPath, [harness], {
      env: { ...process.env, DATA_DIR: dataDir, RELAY_HOME: home, RELAY_RUNTIME_ROOT: baseRoot,
        RELAY_AUTO_UPDATE: 'true', FIXTURE_EVENTS: eventsFile, FIXTURE_BUSY: busyFile },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
    });
    children.add(child);
    let output = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => { output += data; });
    const exited = once(child, 'exit');
    return {
      output: () => output,
      async stop() {
        if (child.connected) child.send({ type: 'test-stop' });
        await exited;
        children.delete(child);
      },
    };
  }

  const events = () => readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  async function waitFor(predicate, runner) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const entries = events();
      if (predicate(entries)) return entries;
      await pause(25);
    }
    assert.fail(`timed out waiting for update: ${JSON.stringify(events())}\n${runner.output()}`);
  }

  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    rmSync(home, { recursive: true, force: true });
  });
  return { start, waitFor, dataDir, activeVersion, stopBeingBusy: () => rmSync(busyFile),
    beSlow: () => writeFileSync(slowFile, ''), stopBeingSlow: () => rmSync(slowFile) };
}

const started = (events, version) => events.filter(entry => entry.event === 'starting' && entry.version === version);
const activated = (events, version) => events.filter(entry => entry.event === 'activated' && entry.version === version);

test('running service waits for a busy bridge and starts the staged update with the same data and profiles', async t => {
  const example = fixture(t, { busy: true });
  const runner = example.start();
  const before = await example.waitFor(entries => entries.some(entry => entry.event === 'deferred'), runner);
  assert.equal(started(before, currentVersion).length, 1);
  assert.equal(started(before, nextVersion).length, 0);
  assert.equal(existsSync(example.activeVersion), false);

  example.stopBeingBusy();
  const after = await example.waitFor(entries => activated(entries, nextVersion).length === 1 && existsSync(example.activeVersion), runner);
  assert.equal(started(after, currentVersion).length, 1);
  assert.equal(started(after, nextVersion).length, 1);
  const updated = started(after, nextVersion)[0];
  assert.notEqual(updated.pid, started(after, currentVersion)[0].pid);
  assert.equal(updated.pid, activated(after, nextVersion)[0].pid);
  assert.equal(updated.waitsForActivation, true);
  assert.deepEqual(updated.profiles, resumeProfiles);
  assert.equal(updated.dataDir, example.dataDir);
  assert.deepEqual(updated.args, ['--test-bridge-argument']);
  assert.equal(readFileSync(example.activeVersion, 'utf8').trim(), nextVersion);
  await runner.stop();

  const restarted = example.start();
  const persisted = await example.waitFor(entries => activated(entries, nextVersion).length === 2, restarted);
  assert.equal(started(persisted, currentVersion).length, 1);
  await restarted.stop();
});

test('running service restores the previous release when the candidate exits before readiness', async t => {
  const example = fixture(t, { badUpdate: true });
  const runner = example.start();
  const entries = await example.waitFor(events =>
    started(events, currentVersion).length === 2 && events.some(entry => entry.skipVersion === nextVersion), runner);
  assert.equal(started(entries, nextVersion).length, 1);
  assert.equal(activated(entries, nextVersion).length, 0);
  assert.deepEqual(started(entries, currentVersion)[1].profiles, resumeProfiles);
  assert.equal(existsSync(example.activeVersion), false);
  assert.match(runner.output(), /did not start; restoring the previous release/);
  await runner.stop();
});

test('a saved update that is only slow to start stays selected and is tried again', async t => {
  const example = fixture(t, { saved: true, startTimeout: 1500 });
  example.beSlow();
  const runner = example.start();
  await example.waitFor(entries => started(entries, currentVersion).length === 1, runner);
  assert.equal(readFileSync(example.activeVersion, 'utf8').trim(), nextVersion, 'still selected');
  assert.match(runner.output(), /too slow to start; using the installed release for now/);
  example.stopBeingSlow();
  await example.waitFor(entries => activated(entries, nextVersion).length === 1, runner);
  assert.equal(readFileSync(example.activeVersion, 'utf8').trim(), nextVersion);
  await runner.stop();
});

test('a saved update that keeps crashing is dropped only after three starts in a row', async t => {
  const example = fixture(t, { saved: true, badUpdate: true });
  for (let start = 1; start <= 3; start++) {
    const runner = example.start();
    await example.waitFor(entries => started(entries, currentVersion).length === start, runner);
    await runner.stop();
    assert.equal(existsSync(example.activeVersion), start < 3, `after start ${start}`);
  }
});

test('a failed update check is tried again soon, not after the long normal interval', async t => {
  const example = fixture(t, { failChecks: 1, checkInterval: 3600000 });
  const runner = example.start();
  await example.waitFor(entries => activated(entries, nextVersion).length === 1, runner);
  assert.match(runner.output(), /Update check failed: The operation was aborted/);
  await runner.stop();
});
