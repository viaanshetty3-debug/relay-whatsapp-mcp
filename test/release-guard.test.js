import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { releaseGuard, AUTO_RELEASE_CEILING } from '../scripts/baileys-update.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('release guard: automatic minor bumps run up to 1.19.0 and stop there', () => {
  assert.deepEqual(AUTO_RELEASE_CEILING, { 1: 19 });
  for (const v of ['1.14.0', '1.17.0', '1.18.0', '1.18.3']) {
    const g = releaseGuard(v);
    assert.equal(g.allowed, true, v);
    assert.equal(g.reason, null);
  }
  assert.equal(releaseGuard('1.18.0').next, '1.19.0', '1.18 → 1.19 is the last automatic bump');
  for (const v of ['1.19.0', '1.19.4', '1.20.0', '1.25.1']) {
    const g = releaseGuard(v);
    assert.equal(g.allowed, false, v);
    assert.match(g.reason, /needs a person/);
  }
  assert.equal(releaseGuard('1.19.0').next, '1.20.0', 'reports what it refused to make');
});

test('release guard: majors without a ceiling are not limited; odd versions are refused', () => {
  assert.equal(releaseGuard('2.0.0').allowed, true, 'after a hand-made 2.0.0, automatic 2.x bumps work again');
  assert.equal(releaseGuard('2.40.0').allowed, true);
  assert.equal(releaseGuard('2.3.0', { ceiling: { 2: 3 } }).allowed, false, 'a ceiling can be set per major');
  for (const v of ['1.19.0-rc1', 'v1.14.0', '1.14', '', undefined]) assert.equal(releaseGuard(v).allowed, false, String(v));
});

// Runs the real CLI (`node scripts/baileys-update.mjs apply <ver>`) on a throwaway copy, never on the checkout.
function sandbox(version) {
  // Real path: on macOS the temp folder is a symlink, and the script only runs as a CLI when its own path matches.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-guard-')));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(join(ROOT, 'scripts', 'baileys-update.mjs'), join(dir, 'scripts', 'baileys-update.mjs'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'relay-whatsapp-mcp', version, type: 'module', dependencies: { '@whiskeysockets/baileys': '7.2.3' } }, null, 2) + '\n');
  writeFileSync(join(dir, 'server.json'), JSON.stringify({ version, packages: [{ identifier: 'relay-whatsapp-mcp', version }] }, null, 2) + '\n');
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## ' + version + ' — 2026-12-15\n');
  const run = () => spawnSync(process.execPath, [join(dir, 'scripts', 'baileys-update.mjs'), 'apply', '7.2.4'], { encoding: 'utf8' });
  const read = file => readFileSync(join(dir, file), 'utf8');
  return { dir, run, read, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('apply through the CLI: 1.18.0 still becomes 1.19.0', () => {
  const box = sandbox('1.18.0');
  try {
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).relay, '1.19.0');
    assert.equal(JSON.parse(box.read('package.json')).version, '1.19.0');
    assert.equal(JSON.parse(box.read('server.json')).packages[0].version, '1.19.0');
    assert.match(box.read('CHANGELOG.md'), /## 1\.19\.0/);
  } finally { box.done(); }
});

test('apply through the CLI: 1.19.0 is refused and nothing is written', () => {
  const box = sandbox('1.19.0');
  try {
    const before = ['package.json', 'server.json', 'CHANGELOG.md'].map(box.read);
    const result = box.run();
    assert.notEqual(result.status, 0, 'the workflow step must fail so nothing is tagged or published');
    assert.match(result.stderr, /needs a person/);
    assert.deepEqual(['package.json', 'server.json', 'CHANGELOG.md'].map(box.read), before);
  } finally { box.done(); }
});
