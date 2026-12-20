import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, check, nextMinor, nextPatch } from '../scripts/baileys-update.mjs';

test('Baileys update check: versions compare like npm, minor bump, majors held back', () => {
  assert.equal(compare('7.0.0', '7.0.0-rc14'), 1);
  assert.equal(compare('7.0.0-rc14', '7.0.0-rc9'), 1);
  assert.equal(compare('7.0.1', '7.0.0'), 1);
  assert.equal(compare('7.0.0', '7.0.0'), 0);
  assert.equal(compare('6.7.24', '7.0.0-rc14'), -1);
  assert.deepEqual(check('7.0.0-rc14', '7.0.0'), { current: '7.0.0-rc14', latest: '7.0.0', update: true, major: false });
  assert.deepEqual(check('7.0.0', '7.0.0'), { current: '7.0.0', latest: '7.0.0', update: false, major: false });
  assert.equal(check('7.0.0', '6.7.24').update, false, 'never downgrades');
  assert.equal(check('7.2.0', '8.0.0').major, true);
  assert.equal(nextMinor('1.5.0'), '1.6.0');
  assert.equal(nextMinor('2.10.3'), '2.11.0');
  assert.equal(nextPatch('1.16.0'), '1.16.1');
  assert.equal(nextPatch('1.19.9'), '1.19.10');
});
