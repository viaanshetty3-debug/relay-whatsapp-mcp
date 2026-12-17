#!/usr/bin/env node
// Builds "Try Relay": the real dashboard (public/app.js and public/style.css, copied unchanged) running on
// synthetic data, with site/try/demo-layer.js standing in for the server. Static files only; no network.
//   node scripts/build-try-demo.mjs [outDir]     default: _site
// Writes <outDir>/try/ (the demo) and <outDir>/index.html (a short page that points to it).
// The fixtures come from Relay's own practice mode (src/demo.js) and tools (src/tools.js), run offline here:
// no server is started, nothing connects to WhatsApp, and no real data is read.
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { DemoWhatsApp } from '../src/demo.js';
import { Bridge } from '../src/tools.js';
import { ProfileRouter } from '../src/profiles.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] || join(ROOT, '_site'));
const TRY = join(OUT, 'try');

const config = { allowed: new Set(), readOnly: false, demo: true, demoUnlinked: false };
async function profile(seed) {
  const store = new Store(':memory:'), wa = new DemoWhatsApp(store, config), bridge = new Bridge(store, wa, config);
  if (seed) seed(wa, store);
  const call = (name, args = {}) => bridge.call(name, args);
  const chats = await call('list_chats', { limit: 100 });
  const messages = {};
  for (const c of chats) messages[c.id] = await call('get_messages', { chat: c.id, limit: 100 });
  const result = { status: wa.status(), cursor: store.cursor(), chats, messages, voice: await call('voice_settings', {}), bridge };
  store.close();
  return result;
}

export async function buildFixtures() {
  const main = await profile();
  // A second, clearly synthetic WhatsApp profile, so switching profiles shows different chats.
  const work = await profile((wa, store) => {
    store.db.exec('DELETE FROM messages; DELETE FROM chats');
    const now = Math.floor(Date.now() / 1000), team = '120363000002@g.us', dana = '15550100007@s.whatsapp.net';
    store.put('chats', { id: team, name: 'Project Falcon (sample)', unreadCount: 3, conversationTimestamp: now - 200, preview: 'Standup moved to 10:30' });
    store.put('chats', { id: dana, name: 'Dana Ortiz (sample)', unreadCount: 0, conversationTimestamp: now - 4000, preview: 'Invoice attached' });
    wa.insert(team, 'Standup moved to 10:30', false, now - 200);
    wa.insert(team, 'Thanks, noted', true, now - 150);
    wa.insert(dana, 'Invoice attached', false, now - 4000);
  });
  // The tool list exactly as the dashboard sees it from the server (includes list_profiles).
  const router = new ProfileRouter({ main: { bridge: main.bridge } });
  const tools = router.definitions.map(t => ({ name: t.name, description: t.description, write: t.write }));
  const strip = ({ bridge, ...rest }) => rest;
  return { generatedAt: Math.floor(Date.now() / 1000), source: 'relay-whatsapp-mcp ' + JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version, tools, main: strip(main), work: strip(work) };
}

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

export function demoIndex(html) {
  const replace = (from, to) => { if (html.split(from).length !== 2) throw new Error('public/index.html changed: expected exactly one ' + from); html = html.replace(from, to); };
  replace('<link rel="stylesheet" href="/style.css">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="robots" content="noindex">`
    + '<script src="demo/fixtures-data.js"></script><script src="demo/demo-layer.js"></script><link rel="stylesheet" href="style.css">');
  replace('<script type="module" src="/app.js">', '<script type="module" src="app.js">');
  replace('<title>Relay · WhatsApp AI Bridge</title>', '<title>Try Relay: the dashboard with sample chats</title>');
  return html;
}

const LANDING = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">
<title>Try Relay</title></head>
<body><h1>Try Relay</h1><p>Relay's dashboard running in your browser with sample chats: no sign-in, nothing to install, nothing is sent.</p>
<p><a href="try/">Open the demo →</a></p>
<p><a href="https://github.com/viaanshetty3-debug/relay-whatsapp-mcp">Relay on GitHub</a></p></body></html>
`;

export async function build(out = OUT) {
  const tryDir = join(out, 'try');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(tryDir, 'demo'), { recursive: true });
  copyFileSync(join(ROOT, 'public/app.js'), join(tryDir, 'app.js'));
  copyFileSync(join(ROOT, 'public/style.css'), join(tryDir, 'style.css'));
  copyFileSync(join(ROOT, 'site/try/demo-layer.js'), join(tryDir, 'demo/demo-layer.js'));
  const fixtures = await buildFixtures();
  writeFileSync(join(tryDir, 'demo/fixtures-data.js'), 'window.__RELAY_DEMO_FIXTURES__=' + JSON.stringify(fixtures) + ';\n');
  writeFileSync(join(tryDir, 'index.html'), demoIndex(readFileSync(join(ROOT, 'public/index.html'), 'utf8')));
  writeFileSync(join(out, 'index.html'), LANDING);
  writeFileSync(join(out, '.nojekyll'), '');
  return { out, tools: fixtures.tools.length, chats: fixtures.main.chats.length + fixtures.work.chats.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await build();
  console.log(`Built Try Relay in ${r.out}/try (${r.tools} tools, ${r.chats} sample chats)`);
}
