import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const publicDir = new URL('../public/', import.meta.url);

test('every symbol-only button in public/*.html has an aria-label', () => {
  const htmlFiles = readdirSync(publicDir).filter(name => name.endsWith('.html'));
  assert.ok(htmlFiles.length > 0, 'expected at least one HTML file in public/');

  const missing = [];
  for (const file of htmlFiles) {
    const html = readFileSync(new URL(file, publicDir), 'utf8');
    const dom = new JSDOM(html);
    for (const button of dom.window.document.querySelectorAll('button')) {
      const text = button.textContent || '';
      if (button.hidden && !text.trim()) {
        continue; // Populated dynamically before being shown (e.g. #vl-all).
      }
      const hasWordChar = /[\p{L}\p{N}]/u.test(text);
      const ariaLabel = (button.getAttribute('aria-label') || '').trim();
      if (!hasWordChar && !ariaLabel) {
        const id = button.id ? `#${button.id}` : button.outerHTML;
        missing.push(`${file}: ${id}`);
      }
    }
    dom.window.close();
  }

  assert.deepEqual(missing, [], `buttons missing aria-label:\n${missing.join('\n')}`);
});
