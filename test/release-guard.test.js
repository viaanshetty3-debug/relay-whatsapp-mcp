import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { releaseGuard } from '../scripts/baileys-update.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('release guard: automatic releases only bump the patch number, so 1.17 and 2.0 stay for people', () => {
  for (const [v, next] of [['1.16.0', '1.16.1'], ['1.16.1', '1.16.2'], ['1.19.0', '1.19.1'], ['1.19.9', '1.19.10'], ['2.0.0', '2.0.1']]) {
    const g = releaseGuard(v);
    assert.equal(g.allowed, true, v);
    assert.equal(g.reason, null);
    assert.equal(g.next, next, v);
  }
  for (const v of ['1.19.0-rc1', 'v1.14.0', '1.14', '', undefined]) assert.equal(releaseGuard(v).allowed, false, String(v));
});

// Runs the real CLI (`node scripts/baileys-update.mjs apply <ver>`) on a throwaway copy, never on the checkout.
function sandbox(version) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-guard-'));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(join(ROOT, 'scripts', 'baileys-update.mjs'), join(dir, 'scripts', 'baileys-update.mjs'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'relay-whatsapp-mcp', version, type: 'module', dependencies: { '@whiskeysockets/baileys': '7.2.3' } }, null, 2) + '\n');
  writeFileSync(join(dir, 'server.json'), JSON.stringify({ version, packages: [{ identifier: 'relay-whatsapp-mcp', version }] }, null, 2) + '\n');
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## ' + version + ' — 2026-12-15\n');
  const run = () => spawnSync(process.execPath, [join(dir, 'scripts', 'baileys-update.mjs'), 'apply', '7.2.4'], { encoding: 'utf8' });
  const read = file => readFileSync(join(dir, file), 'utf8');
  return { dir, run, read, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('apply through the CLI: 1.16.0 becomes 1.16.1', () => {
  const box = sandbox('1.16.0');
  try {
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).relay, '1.16.1');
    assert.equal(JSON.parse(box.read('package.json')).version, '1.16.1');
    assert.equal(JSON.parse(box.read('server.json')).packages[0].version, '1.16.1');
    assert.match(box.read('CHANGELOG.md'), /## 1\.16\.1/);
  } finally { box.done(); }
});

test('apply through the CLI: 1.19.0 becomes 1.19.1, never 1.20.0 or 2.0.0', () => {
  const box = sandbox('1.19.0');
  try {
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).relay, '1.19.1');
    assert.equal(JSON.parse(box.read('package.json')).version, '1.19.1');
    assert.equal(JSON.parse(box.read('server.json')).version, '1.19.1');
    assert.match(box.read('CHANGELOG.md'), /## 1\.19\.1/);
  } finally { box.done(); }
});

test('apply through the CLI: notes under Unreleased move under the new version', () => {
  const box = sandbox('1.16.0');
  try {
    writeFileSync(join(box.dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n### Fixed\n- A fix someone merged.\n\n## 1.16.0 — 2026-12-15\n');
    const result = box.run();
    assert.equal(result.status, 0, result.stderr);
    const log = box.read('CHANGELOG.md');
    assert.match(log, /^# Changelog\n\n## 1\.16\.1 — .*\n\n### Changed\n- \*\*WhatsApp library updated:\*\*.*\n\n### Fixed\n- A fix someone merged\.\n\n## 1\.16\.0 /);
    assert.doesNotMatch(log, /Unreleased|nothing else changed/);
  } finally { box.done(); }
});

test('apply through the CLI: an odd Relay version is refused and nothing is written', () => {
  const box = sandbox('1.19.0-rc1');
  try {
    const before = ['package.json', 'server.json', 'CHANGELOG.md'].map(box.read);
    const result = box.run();
    assert.notEqual(result.status, 0, 'the workflow step must fail so nothing is tagged or published');
    assert.match(result.stderr, /not a plain x\.y\.z release/);
    assert.deepEqual(['package.json', 'server.json', 'CHANGELOG.md'].map(box.read), before);
  } finally { box.done(); }
});
