// Big PDFs: pick pages ("1-3") and get them back as pictures plus their text, without moving the whole file
// through read_media_chunk. Runs the real media worker when this computer's Python has pypdf and pypdfium2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../src/store.js';
import { Bridge, mcpServer } from '../src/tools.js';
import { parsePages } from '../src/media.js';

const chat = '15550100004@s.whatsapp.net';
const python = process.env.MEDIA_PYTHON || 'python3';
const ready = spawnSync(python, ['-c', 'import pypdf, pypdfium2, PIL'], { encoding: 'utf8' }).status === 0;
const skip = ready ? false : 'needs a Python with pypdf, pypdfium2 and Pillow';

// A plain PDF with one line of text per page, plus optional padding to make the file large.
function syntheticPdf(pages, paddingBytes = 0) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let n = 1; n <= pages; n++) {
    const text = `BT /F1 28 Tf 72 700 Td (Synthetic page ${n} of ${pages}) Tj ET`;
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`;
  if (paddingBytes) objects.push(`<< /Length ${paddingBytes} >>\nstream\n${'0'.repeat(paddingBytes)}\nendstream`);
  let pdf = '%PDF-1.4\n'; const offsets = [];
  objects.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}

async function fixture(t, files) {
  const saved = process.env.MEDIA_PYTHON; process.env.MEDIA_PYTHON = python;
  t.after(() => { if (saved === undefined) delete process.env.MEDIA_PYTHON; else process.env.MEDIA_PYTHON = saved; });
  const dir = mkdtempSync(join(tmpdir(), 'relay-pdf-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'); t.after(() => store.close());
  for (const [id, file] of Object.entries(files)) store.message({ chat, id, key: { remoteJid: chat, id }, kind: 'documentMessage', text: '', timestamp: 100, hasMedia: true,
    raw: JSON.stringify({ message: { documentMessage: { mimetype: file.mimeType, fileName: file.name, fileLength: file.bytes.length } } }) });
  const wa = { status: () => ({ state: 'connected' }), downloadToFile: async (c, id, path) => { writeFileSync(path, files[id].bytes); return { filename: files[id].name, mimeType: files[id].mimeType, sizeBytes: files[id].bytes.length }; } };
  const bridge = new Bridge(store, wa, { allowed: new Set(), readOnly: false, dir });
  const server = mcpServer(bridge), client = new Client({ name: 'pdf-pages-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const call = (name, args) => client.callTool({ name, arguments: args });
  const analyze = async args => {
    const started = await call('analyze_media', { chat, ...args });
    if (started.isError) return started;
    const { jobId } = JSON.parse(started.content[0].text);
    for (let i = 0; i < 20; i++) { const r = await call('get_media_analysis', { jobId, waitSeconds: 3 }); const meta = JSON.parse(r.content[0].text); if (!['queued', 'running'].includes(meta.status)) return r; }
    throw new Error('analysis did not finish');
  };
  return { analyze, call };
}
const pdf = { name: 'report.pdf', mimeType: 'application/pdf', bytes: syntheticPdf(12) };

test('page lists: ranges, lists, order, repeats and limits', () => {
  assert.deepEqual(parsePages('1-3', 10), [1, 2, 3]);
  assert.deepEqual(parsePages(' 8-9, 2 ,5,2 ', 10), [2, 5, 8, 9]);
  assert.throws(() => parsePages('3-1', 10), /go upward/);
  assert.throws(() => parsePages('0', 10), /count from 1/);
  assert.throws(() => parsePages('1-11', 10), /at most 10 pages/);
  assert.throws(() => parsePages('1-999999999', 50), /at most 50 pages/);
  assert.throws(() => parsePages('one', 10), /look like/);
});

test('pages mode returns pages 1-3 as pictures, labelled, with their text', { skip }, async t => {
  const { analyze } = await fixture(t, { report: pdf });
  const result = await analyze({ id: 'report', mode: 'pages', pages: '1-3' });
  const meta = JSON.parse(result.content[0].text);
  assert.equal(meta.status, 'complete', JSON.stringify(meta));
  assert.equal(meta.pageCount, 12);
  assert.deepEqual(meta.pages, [1, 2, 3]);
  assert.match(meta.text, /\[Page 1\]\nSynthetic page 1 of 12[\s\S]*\[Page 3\]\nSynthetic page 3 of 12/);
  assert.doesNotMatch(meta.text, /page 4 of/);
  const images = result.content.filter(c => c.type === 'image');
  assert.equal(images.length, 3);
  assert.deepEqual(result.content.filter(c => c.type === 'text').slice(1).map(c => c.text), ['PDF page 1 of 12', 'PDF page 2 of 12', 'PDF page 3 of 12']);
  for (const image of images) { assert.equal(image.mimeType, 'image/jpeg'); assert.equal(Buffer.from(image.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8'); }
});

test('pages mode with no pages given shows 1-3; pages past the end are skipped with a note', { skip }, async t => {
  const { analyze } = await fixture(t, { report: pdf });
  const first = JSON.parse((await analyze({ id: 'report', mode: 'pages' })).content[0].text);
  assert.deepEqual(first.pages, [1, 2, 3]);
  const tail = JSON.parse((await analyze({ id: 'report', mode: 'pages', pages: '11-14' })).content[0].text);
  assert.deepEqual(tail.pages, [11, 12]);
  assert.match(tail.warnings.join(' '), /has 12 pages, so page 13, 14 were skipped/);
  const none = JSON.parse((await analyze({ id: 'report', mode: 'pages', pages: '20' })).content[0].text);
  assert.equal(none.status, 'failed');
  assert.match(none.error, /This PDF has 12 pages; choose pages from 1 to 12/);
});

test('extract with pages returns only the text of those pages', { skip }, async t => {
  const { analyze } = await fixture(t, { report: pdf });
  const result = await analyze({ id: 'report', mode: 'extract', pages: '2,5' });
  assert.equal(result.content.filter(c => c.type === 'image').length, 0);
  const meta = JSON.parse(result.content[0].text);
  assert.equal(meta.text, '[Page 2]\nSynthetic page 2 of 12\n\n[Page 5]\nSynthetic page 5 of 12');
});

test('bad page choices are refused before any work starts, and pages mode is for PDFs only', { skip }, async t => {
  const { analyze } = await fixture(t, { report: pdf, note: { name: 'note.txt', mimeType: 'text/plain', bytes: Buffer.from('hello') } });
  for (const pages of ['3-1', '1-11']) {
    const refused = await analyze({ id: 'report', mode: 'pages', pages });
    assert.equal(refused.isError, true, pages);
  }
  const text = JSON.parse((await analyze({ id: 'note', mode: 'pages' })).content[0].text);
  assert.equal(text.status, 'failed');
  assert.match(text.error, /pages mode works on PDF files/);
});
