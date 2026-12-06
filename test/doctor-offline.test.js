import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('offline doctor checks setup without fetching, printing settings, or changing the Relay home', t => {
  const home = mkdtempSync(join(tmpdir(), 'relay-check-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = fileURLToPath(new URL('../bin/relay-whatsapp-mcp.mjs', import.meta.url));
  const guard = 'data:text/javascript,globalThis.fetch=()=>process.exit(99)';
  const run = (status, message) => {
    const result = spawnSync(process.execPath, [bin, 'doctor', '--offline'], {
      env: { SystemRoot: process.env.SystemRoot, RELAY_HOME: home, NODE_OPTIONS: '--import=' + guard },
      encoding: 'utf8',
    });
    assert.equal(result.status, status);
    assert.equal(result.stdout.trim(), message);
    assert.equal(result.stderr, '');
  };
  run(1, 'Setup file missing. Run npm run setup.');
  assert.deepEqual(readdirSync(home), []);
  const file = join(home, '.env');
  const remoteSettings = [
    'RELAY_REMOTE_URL=https://relay.fixture.invalid',
    'RELAY_AGENT_KEY=' + 'k'.repeat(43),
    'RELAY_AGENT_ID=00000000-0000-4000-8000-000000000001',
    'RELAY_DEVICE_ID=00000000-0000-4000-8000-000000000002',
    'CLAUDE_DOORWAY_URL=https://doorway.fixture.invalid',
    'DATA_DIR=' + join(home, 'fixture-data'),
  ].join('\n');
  for (const [contents, status, message] of [
    ['RELAY_REMOTE_URL=https://fixture.invalid', 1, 'Setup needs attention. Review your configuration or run npm run setup.'],
    [remoteSettings, 0, 'Local settings passed the offline check. Next, run npm start.'],
    ['BRIDGE_TOKEN=' + 'x'.repeat(43), 0, 'Local settings passed the offline check. Next, run npm start.'],
  ]) {
    writeFileSync(file, contents);
    run(status, message);
    assert.equal(readFileSync(file, 'utf8'), contents);
    assert.deepEqual(readdirSync(home), ['.env']);
  }
  rmSync(file);
  mkdirSync(file);
  run(1, 'Cannot read setup file. Check its location and permissions.');
});
