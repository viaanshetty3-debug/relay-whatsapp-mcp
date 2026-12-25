import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { majorUpdatesEnabled } from './paths.js';

const packageName = 'relay-whatsapp-mcp';
const registry = 'https://registry.npmjs.org';
const manifest = root => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const stableVersion = value => typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value);

function canUpdate(current, candidate, majors = majorUpdatesEnabled()) {
  if (!stableVersion(current) || !stableVersion(candidate)) return false;
  const [major, minor, patch] = current.split('.').map(Number);
  const [nextMajor, nextMinor, nextPatch] = candidate.split('.').map(Number);
  if (major !== nextMajor) return majors && nextMajor > major;
  return nextMinor > minor || (nextMinor === minor && nextPatch > patch);
}

function installedRelease(container, version) {
  const root = join(container, 'node_modules', packageName);
  try {
    const pkg = manifest(root);
    if (pkg.name !== packageName || pkg.version !== version || pkg.relayUpdateProtocol !== 1) return null;
    for (const entry of ['src/main.js', 'src/remote-agent.js']) {
      if (!statSync(join(root, entry)).isFile()) return null;
    }
    return { version, root };
  } catch { return null; }
}

export function readActiveUpdate(updateDir, baseRoot, majors) {
  try {
    const version = readFileSync(join(updateDir, 'active-version'), 'utf8').trim();
    if (!canUpdate(manifest(baseRoot).version, version, majors)) return null;
    return installedRelease(join(updateDir, version), version);
  } catch { return null; }
}

// Failed starts in a row of the saved update. One slow start (a Mac waking up, a busy disk) must not
// throw a good update away, so the service forgets it only after several.
const failedStarts = updateDir => join(updateDir, 'failed-starts');
export function clearFailedStarts(updateDir) { rmSync(failedStarts(updateDir), { force: true }); }
export function countFailedStart(updateDir, version) {
  let count = 1;
  try {
    const [saved, times] = readFileSync(failedStarts(updateDir), 'utf8').trim().split(' ');
    if (saved === version && Number(times) > 0) count = Number(times) + 1;
  } catch {}
  writeFileSync(failedStarts(updateDir), `${version} ${count}\n`, { mode: 0o600 });
  return count;
}

export function rememberActiveUpdate(updateDir, version) {
  const marker = join(updateDir, 'active-version');
  clearFailedStarts(updateDir);
  if (version === null) { rmSync(marker, { force: true }); return; }
  if (!stableVersion(version) || !installedRelease(join(updateDir, version), version)) {
    throw new Error('Cannot activate an invalid Relay update.');
  }
  const scratch = mkdtempSync(join(updateDir, '.activate-'));
  try {
    const next = join(scratch, 'active-version');
    writeFileSync(next, version + '\n', { mode: 0o600 });
    renameSync(next, marker);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function npmCommand() {
  const bin = dirname(process.execPath);
  const windows = process.platform === 'win32';
  const relative = windows ? ['node_modules', 'npm', 'bin', 'npm-cli.js'] : ['..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'];
  // Calling the JavaScript entry point avoids executing a .cmd file through a shell on Windows.
  const locations = [bin, ...(process.env.PATH || '').split(delimiter).filter(Boolean)];
  const cli = locations.map(dir => resolve(dir, ...relative)).find(existsSync);
  if (cli) return { command: process.execPath, args: [cli] };
  if (windows) throw new Error('Relay could not locate npm next to Node.js or on PATH.');
  return { command: 'npm', args: [] };
}

function installPackage({ version, directory, userConfig, globalConfig, signal }) {
  const { command, args } = npmCommand();
  // npm needs the normal platform paths but not Relay secrets, npm tokens, or Node preload options.
  const env = {};
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return new Promise((fulfill, reject) => {
    const child = spawn(command, [
      ...args, 'install', `${packageName}@${version}`, `--registry=${registry}`,
      `--userconfig=${userConfig}`, `--globalconfig=${globalConfig}`, '--ignore-scripts', '--engine-strict',
      '--omit=dev', '--no-audit', '--no-fund', '--no-save', '--package-lock=false',
    ], { cwd: directory, env, stdio: 'ignore', windowsHide: true, signal });
    // In particular, wait for an aborted npm to exit before removing its working directory on Windows.
    let launchError;
    child.once('error', error => { launchError = error; });
    child.once('close', code => {
      if (launchError) reject(launchError);
      else if (code !== 0) reject(new Error(`npm could not install Relay ${version} (exit ${code}).`));
      else fulfill();
    });
  });
}

function deadline(signal, millis) {
  const timeout = AbortSignal.timeout(millis);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function stageUpdate({ currentRoot, updateDir, signal, skipVersion, majors, fetchImpl = fetch, runInstall = installPackage }) {
  const { version: current } = manifest(currentRoot);
  if (!stableVersion(current)) return null;
  const response = await fetchImpl(`${registry}/${packageName}/latest`, {
    redirect: 'error', cache: 'no-store', signal: deadline(signal, 15000),
  });
  if (!response.ok) throw new Error(`npm update check failed (HTTP ${response.status}).`);
  const { version, name } = await response.json();
  signal?.throwIfAborted();
  if (name !== packageName || version === skipVersion || !canUpdate(current, version, majors)) return null;

  const destination = join(updateDir, version);
  const staged = installedRelease(destination, version);
  if (staged) return staged;

  mkdirSync(updateDir, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(updateDir, '.stage-'));
  try {
    const directory = join(scratch, 'runtime');
    const userConfig = join(scratch, 'user.npmrc');
    const globalConfig = join(scratch, 'global.npmrc');
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(userConfig, '', { mode: 0o600 });
    writeFileSync(globalConfig, '', { mode: 0o600 });
    writeFileSync(join(directory, 'package.json'), '{"private":true}\n', { mode: 0o600 });
    await runInstall({ version, directory, userConfig, globalConfig, signal: deadline(signal, 240000) });
    signal?.throwIfAborted();
    if (!installedRelease(directory, version)) throw new Error(`The staged Relay ${version} package is incomplete.`);
    try { renameSync(directory, destination); }
    catch (error) {
      // Another running install might have staged the same release in the meantime.
      const other = installedRelease(destination, version);
      if (other) return other;
      throw error;
    }
    return installedRelease(destination, version);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
