#!/usr/bin/env node
// Cross-platform runner used by the auto-start templates (launchd, systemd,
// Windows Task Scheduler). It runs the WhatsApp bridge and, when a relay is
// configured, the remote agent, restarting either if it exits.
//
//   node scripts/relay-service.mjs [--log <file>]
//
// Only standard Node APIs are used, so it behaves the same on macOS, Linux
// and Windows.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, writeSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { autoUpdatesEnabled, defaultDataDir, home, loadEnv, majorUpdatesEnabled, runtimeRoot } from '../src/paths.js';
import { clearFailedStarts, countFailedStart, readActiveUpdate, rememberActiveUpdate, stageUpdate } from '../src/managed-updates.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv();

export function relayConfigured(env = process.env, dataDir = env.DATA_DIR || defaultDataDir()) {
  if (env.RELAY_REMOTE_URL && env.RELAY_AGENT_KEY && env.RELAY_AGENT_ID) return true;
  try { return JSON.parse(readFileSync(resolve(dataDir, 'remote-link.json'), 'utf8')).published === true; }
  catch { return false; }
}

// Restart delay: quick at first, backing off to 30 s while a process keeps
// crashing; reset once it has stayed up for a minute.
export function nextDelay(previous, uptimeMs) {
  if (uptimeMs >= 60000) return 2000;
  return Math.min(30000, previous ? previous * 2 : 2000);
}

export function runService({ baseRoot = root, args = process.argv.slice(2), env = process.env,
  stage = stageUpdate, initialWait = 60000, checkInterval = 6 * 3600000, retryInterval = 15 * 60000,
  startTimeout = 90000, maxFailedStarts = 3 } = {}) {
  const separator = args.indexOf('--');
  const serviceArgs = separator === -1 ? args : args.slice(0, separator);
  const bridgeArgs = separator === -1 ? [] : args.slice(separator + 1);
  const bridgeOnly = serviceArgs.includes('--bridge-only');
  const workingDirectory = bridgeOnly && baseRoot === root ? process.cwd() : baseRoot;
  const dataDir = resolve(workingDirectory, env.DATA_DIR || defaultDataDir());
  const updateDir = resolve(dataDir, '.relay-updates');
  const enabled = autoUpdatesEnabled(env);
  const majors = majorUpdatesEnabled(env);
  const logIndex = serviceArgs.indexOf('--log');
  let output = 'inherit';
  if (logIndex !== -1 && serviceArgs[logIndex + 1]) {
    const file = resolve(home, serviceArgs[logIndex + 1]); // relative paths are relative to the Relay home
    mkdirSync(dirname(file), { recursive: true });
    output = openSync(file, 'a', 0o600);
  }
  const log = message => {
    const line = new Date().toISOString() + ' [service] ' + message + '\n';
    if (output === 'inherit') process.stderr.write(line); else writeSync(output, line);
  };
  const bridge = { name: 'bridge', script: 'src/main.js', args: bridgeArgs,
    env: bridgeOnly ? {} : { AUTO_CONNECT: env.AUTO_CONNECT || 'true' } };
  const agent = { name: 'agent', script: 'src/remote-agent.js', args: [], env: {} };
  const entries = [bridge];
  if (!bridgeOnly && relayConfigured(env, dataDir)) entries.push(agent);
  else if (!bridgeOnly) log('No relay configured (RELAY_REMOTE_URL); running the local bridge only.');
  const control = new AbortController();
  let stopping = false;
  let switching = false;
  let runningRoot = baseRoot;
  let failedVersion;
  let slowUpdate; // a saved update that was only too slow to start: tried again once Relay is running
  let checkTimer;

  function start(entry, resumeProfiles, waitForActivation = false) {
    if (stopping || entry.child) return;
    clearTimeout(entry.retry);
    const began = Date.now();
    const watchdog = pathToFileURL(resolve(baseRoot, 'scripts', 'child-watchdog.mjs')).href;
    const sharedEnv = enabled ? { RELAY_HOME: home, RELAY_RUNTIME_ROOT: runtimeRoot, DATA_DIR: dataDir } : {};
    const resume = entry === bridge && resumeProfiles !== undefined
      ? { RELAY_RESUME_PROFILES: JSON.stringify(resumeProfiles), RELAY_NO_BROWSER: '1' } : {};
    const child = spawn(process.execPath, ['--import', watchdog, resolve(runningRoot, entry.script), ...entry.args], {
      cwd: workingDirectory, env: { ...env, ...entry.env, ...sharedEnv, ...resume, RELAY_WAIT_FOR_ACTIVATION: waitForActivation ? '1' : '0' },
      stdio: ['ignore', output, output, 'ipc'], windowsHide: true,
    });
    const state = { child, ready: false };
    entry.child = state;
    child.on('message', message => { if (message?.type === 'relay-ready') state.ready = true; });
    state.exited = new Promise(fulfill => {
      function ended(code, signal) {
        if (entry.child !== state) return;
        entry.child = null;
        fulfill();
        if (stopping || switching) return;
        if (bridgeOnly) { process.exitCode = code ?? 1; stop(); return; }
        entry.delay = nextDelay(entry.delay, Date.now() - began);
        log(`${entry.name} exited (${signal || code}); restarting in ${entry.delay / 1000} s`);
        entry.retry = setTimeout(() => start(entry), entry.delay);
      }
      child.once('exit', ended);
      child.once('error', error => { log(`${entry.name} launch failed: ${error.message}`); ended(1); });
    });
    log(`${entry.name} started (pid ${child.pid})`);
    return state;
  }

  // 'ready', 'exited' (it crashed: known at once) or 'slow' (still starting when the time ran out).
  async function startRelease(releaseRoot, profiles) {
    runningRoot = releaseRoot;
    const states = entries.map(entry => start(entry, profiles, true));
    const deadline = Date.now() + startTimeout;
    while (!stopping && Date.now() < deadline) {
      if (states.some((state, index) => !state || entries[index].child !== state)) return 'exited';
      if (states.every(state => state.ready)) {
        const activate = ({ child }) => new Promise(fulfill => {
          child.send({ type: 'relay-activate' }, error => fulfill(!error));
        });
        return (await Promise.all(states.map(activate))).every(Boolean) ? 'ready' : 'exited';
      }
      await pause(100);
    }
    return 'slow';
  }

  // Ask the old process to stop only after it finishes work. A busy process can decline the update.
  async function drain(entry) {
    const state = entry.child;
    if (!state?.ready || !state.child.connected) return null;
    let accepted;
    const onMessage = message => {
      if (message?.type === 'relay-update-stopping') accepted = message;
      if (message?.type === 'relay-update-deferred') accepted = false;
    };
    state.child.on('message', onMessage);
    try {
      state.child.send({ type: 'relay-update-stop' }, error => { if (error) accepted = false; });
      for (const deadline = Date.now() + 35000; !stopping && Date.now() < deadline;) {
        if (accepted === false) return null;
        if (entry.child !== state) return accepted || null;
        await pause(100);
      }
      return null;
    } finally { state.child.off('message', onMessage); }
  }

  async function discardCandidate() {
    const children = entries.map(entry => entry.child).filter(Boolean);
    for (const { child } of children) child.kill();
    const force = setTimeout(() => {
      for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5000);
    await Promise.all(children.map(state => state.exited));
    clearTimeout(force);
  }

  function schedule(wait) { if (!stopping) checkTimer = setTimeout(check, wait); }

  async function check() {
    let next = checkInterval;
    try {
      if (entries.some(entry => !entry.child?.ready)) { next = retryInterval; return; }
      const candidate = await stage({ currentRoot: runningRoot, updateDir, signal: control.signal, skipVersion: failedVersion, majors }) || slowUpdate;
      if (!candidate || stopping) return;
      switching = true;
      const previous = runningRoot;
      // Take the remote agent out of the queue first, so it finishes any claimed work before the bridge stops.
      const agentDrained = !entries.includes(agent) || await drain(agent);
      const bridgeDrained = agentDrained && await drain(bridge);
      if (!bridgeDrained || stopping) {
        next = retryInterval;
        if (!stopping) log(`Update ${candidate.version} is ready; waiting for Relay to become idle.`);
        return;
      }
      slowUpdate = undefined;
      if (await startRelease(candidate.root, bridgeDrained.profiles) === 'ready') {
        try { rememberActiveUpdate(updateDir, candidate.version); }
        catch (error) { log(`Running ${candidate.version}, but could not save the active version: ${error.message}`); }
        log(`Activated Relay ${candidate.version}.`);
      } else if (!stopping) {
        failedVersion = candidate.version;
        log(`Relay ${candidate.version} did not start; restoring the previous release.`);
        await discardCandidate();
        runningRoot = previous;
        for (const entry of entries) start(entry, bridgeDrained.profiles);
      }
    } catch (error) {
      next = retryInterval; // usually the network, or the computer went to sleep during the download
      if (!stopping) log(`Update check failed: ${error.message}`);
    } finally {
      if (switching && !stopping) for (const entry of entries) start(entry);
      switching = false;
      schedule(next);
    }
  }

  async function launch() {
    const active = enabled && readActiveUpdate(updateDir, baseRoot, majors);
    if (active) {
      switching = true;
      const result = await startRelease(active.root);
      if (result !== 'ready' && !stopping) {
        if (result === 'slow') slowUpdate = active; else failedVersion = active.version;
        log(`Saved Relay ${active.version} ${result === 'slow' ? 'was too slow to start' : 'did not start'}; using the installed release for now.`);
        await discardCandidate();
        try {
          if (countFailedStart(updateDir, active.version) >= maxFailedStarts) {
            rememberActiveUpdate(updateDir, null);
            log(`Relay ${active.version} failed to start ${maxFailedStarts} times in a row, so it is no longer selected.`);
          }
        } catch (error) { log(`Could not record the failed start: ${error.message}`); }
        runningRoot = baseRoot;
      } else if (result === 'ready') {
        try { clearFailedStarts(updateDir); } catch {}
      }
      switching = false;
    }
    for (const entry of entries) start(entry);
    if (enabled) schedule(initialWait);
  }

  function stop() {
    if (stopping) return;
    stopping = true;
    control.abort();
    clearTimeout(checkTimer);
    log('stopping');
    for (const entry of entries) {
      clearTimeout(entry.retry);
      const child = entry.child?.child;
      if (child?.connected) child.send({ type: 'relay-stop' }, error => { if (error) child.kill(); });
      else child?.kill();
    }
    setTimeout(() => {
      for (const entry of entries) entry.child?.child.kill();
    }, 5000).unref();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (process.platform === 'win32') process.on('SIGBREAK', stop);
  return launch();
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) runService();
