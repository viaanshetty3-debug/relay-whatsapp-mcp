import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function slugifyHeading(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

test('README Contents links match top-level ## headings in order', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const contentsMatch = readme.match(/^## Contents\r?\n([\s\S]*?)(?=^## )/m);
  assert.ok(contentsMatch, 'expected a ## Contents section in README.md');

  const links = [...contentsMatch[1].matchAll(/\[[^\]]+\]\(#([^)]+)\)/g)].map(m => m[1]);
  assert.ok(links.length > 0, 'expected at least one anchor link in ## Contents');

  const headings = [...readme.matchAll(/^## (?!Contents\b)(.+)$/gm)].map(m => slugifyHeading(m[1]));
  assert.deepEqual(links, headings, '## Contents links must match top-level ## headings in order');
});
