#!/usr/bin/env node
// Automatic Baileys updates, used by the daily job in .github/workflows/release.yml.
//
//   node scripts/baileys-update.mjs check          prints JSON: {current, latest, update, major}
//   node scripts/baileys-update.mjs apply <ver>    pins Baileys <ver>, bumps Relay's minor version
//                                                  (package.json + server.json) and adds a changelog entry
//
// "update" is true only when npm's `latest` Baileys is newer than the pinned one. "major" is true when
// the major version changes (for example 7 → 8): the workflow then opens an issue instead of releasing.
//
// Release guard: automatic releases stop at the 1.19.x line, the last 1.x line before 2.0.0. From 1.19.x the
// next minor bump would be 1.20.0, so `check` reports "blocked": true and `apply` refuses; a person decides
// what 2.0.0 is and releases it by hand.
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = '@whiskeysockets/baileys';
const readJson = file => JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
const writeJson = (file, data) => writeFileSync(resolve(ROOT, file), JSON.stringify(data, null, 2) + '\n');

// Semver comparison with prereleases: 7.0.0 > 7.0.0-rc14 > 7.0.0-rc9.
export function compare(a, b) {
  const parse = v => { const [main, pre] = String(v).replace(/^[^\d]*/, '').split('-', 2); return { nums: main.split('.').map(Number), pre }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if ((x.nums[i] || 0) !== (y.nums[i] || 0)) return (x.nums[i] || 0) < (y.nums[i] || 0) ? -1 : 1;
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  const px = x.pre.split('.'), py = y.pre.split('.');
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    if (px[i] === undefined) return -1;
    if (py[i] === undefined) return 1;
    const [, ax, an] = px[i].match(/^(\D*)(\d*)$/) || [, px[i], ''], [, bx, bn] = py[i].match(/^(\D*)(\d*)$/) || [, py[i], ''];
    if (ax !== bx) return ax < bx ? -1 : 1;
    if (Number(an || 0) !== Number(bn || 0)) return Number(an || 0) < Number(bn || 0) ? -1 : 1;
  }
  return 0;
}

export const nextMinor = version => { const [major, minor] = version.split('.').map(Number); return `${major}.${minor + 1}.0`; };

// The last minor line automatic releases may reach on each major. Majors not listed are not limited.
export const AUTO_RELEASE_CEILING = { 1: 19 };

// Says whether an automatic minor bump from Relay `current` may be released, and why not.
export function releaseGuard(current, { ceiling = AUTO_RELEASE_CEILING } = {}) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(current));
  if (!match) return { allowed: false, current, next: null, reason: `Relay version "${current}" is not a plain x.y.z release, so no automatic release is made.` };
  const major = Number(match[1]), minor = Number(match[2]), next = nextMinor(current);
  const last = ceiling[major];
  if (last !== undefined && minor + 1 > last) {
    return { allowed: false, current, next, reason: `Relay ${current} is on the last automatic ${major}.x line (${major}.${last}.x). The next automatic bump would be ${next}; the next release after ${major}.${last}.x needs a person.` };
  }
  return { allowed: true, current, next, reason: null };
}

export function check(current, latest) {
  const update = compare(latest, current) > 0;
  return { current, latest, update, major: update && parseInt(latest) !== parseInt(current) };
}

export function apply(version, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const pkg = readJson('package.json');
  const guard = releaseGuard(pkg.version);
  if (!guard.allowed) throw new Error(guard.reason);
  const before = pkg.dependencies[PKG];
  pkg.dependencies[PKG] = version;
  const relay = guard.next;
  pkg.version = relay;
  writeJson('package.json', pkg);
  const server = readJson('server.json');
  server.version = relay;
  for (const p of server.packages || []) if (p.identifier === pkg.name || p.version) p.version = relay;
  writeJson('server.json', server);
  const log = readFileSync(resolve(ROOT, 'CHANGELOG.md'), 'utf8');
  const entry = `## ${relay} — ${today}\n\n### Changed\n- **WhatsApp library updated:** Baileys ${before} → ${version}. Released automatically after all tests passed; nothing else changed.\n\n`;
  writeFileSync(resolve(ROOT, 'CHANGELOG.md'), log.replace(/^(# Changelog\n\n)/, `$1${entry}`));
  return { relay, before, after: version };
}

// Real paths: on macOS /var is a symlink to /private/var, so plain paths can differ for the same file.
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, version] = process.argv.slice(2);
  if (command === 'check') {
    const current = readJson('package.json').dependencies[PKG];
    const latest = execFileSync('npm', ['view', PKG, 'dist-tags.latest'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
    const guard = releaseGuard(readJson('package.json').version);
    console.log(JSON.stringify({ ...check(current, latest), relay: guard.current, relayNext: guard.next, blocked: !guard.allowed, reason: guard.reason }));
  } else if (command === 'apply' && version) {
    console.log(JSON.stringify(apply(version)));
  } else {
    console.error('Usage: node scripts/baileys-update.mjs check | apply <version>');
    process.exitCode = 1;
  }
}
