// The code email: laid out so mail apps (Gmail's "Copy code") can recognise the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeEmailParts } from '../src/code-email.js';
import { codeEmail } from '../accounts-worker/src/index.js';

test('the code is in the subject, alone on its own line, and the only number', () => {
  for (const purpose of ['verify', 'reset', 'sync', undefined]) {
    const { subject, text, html } = codeEmailParts({ code: '048213', purpose });
    assert.equal(subject, 'Your Relay verification code: 048213');
    assert.ok(text.split('\n').includes('048213'), 'code on a line by itself');
    assert.deepEqual(text.replace(/https:\/\/\S+/g, '').match(/\d+/g), ['048213'], 'no other numbers to confuse code detection');
    assert.match(html, />048213</);
  }
  assert.match(codeEmailParts({ code: '111111', purpose: 'reset' }).text, /reset your Relay password/);
  assert.throws(() => codeEmailParts({ code: '12345' }));
  assert.throws(() => codeEmailParts({ code: '<b>1</b>' }), 'never free text in the email');
});

test('the shared service sends plain text and HTML versions', () => {
  const mime = Buffer.from(codeEmail({ from: 's@example.com', to: 'ada@example.com', code: '246801', purpose: 'verify' }), 'base64url').toString();
  const boundary = mime.match(/boundary="([^"]+)"/)[1];
  assert.equal(mime.split(`--${boundary}`).length, 4, 'two parts and a closing boundary');
  assert.match(mime, /Content-Type: text\/plain; charset=UTF-8/);
  assert.match(mime, /Content-Type: text\/html; charset=UTF-8/);
  assert.doesNotMatch(mime.replace(/\r\n/g, ''), /\n/, 'every line ends in CRLF');
});

// Older libsignal printed whole Signal sessions, private keys included, to the console. Relay's
// version has no console logging; fail loudly if an update brings it back.
test('libsignal does not print sessions to the console', () => {
  const root = fileURLToPath(new URL('../node_modules/libsignal/', import.meta.url));
  const files = [];
  const walk = dir => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p); } else if (/\.(c|m)?js$/.test(f)) files.push(p); } };
  walk(root);
  assert.ok(files.length > 0, 'libsignal is installed');
  const loud = files.filter(f => /console\.(log|info|warn|debug)\s*\(/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(loud, [], 'libsignal logs to the console again: hide Signal sessions before releasing');
});
