#!/usr/bin/env node
// Automatic Node.js updates, used by the daily job in .github/workflows/release.yml.
//
//   node scripts/node-update.mjs check   prints JSON: {update, default, changes, newLine, versions}
//   node scripts/node-update.mjs apply   [--stay] writes the new versions, bumps Relay's patch version and adds a changelog entry
//
// Relay is tested with every long-term-support (LTS) line of Node.js from 22 that still gets fixes. The default is the
// newest version of one of those lines; .node-version and src/node-versions.json hold it, and builds and releases use it.
// A whole new LTS line (26 to 27, for example) becomes the default by itself too, once all tests pass on it. If they
// don't, the workflow opens an issue and runs `apply --stay`, so the line in use still gets its own fixes.
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, bumpRelay } from './baileys-update.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = resolve(ROOT, 'src/node-versions.json');
const FIRST_LINE = 22;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/, DATE = /^\d{4}-\d\d-\d\d$/;

// `index` is https://nodejs.org/dist/index.json; `schedule` is schedule.json of github.com/nodejs/Release.
export function check(current, index, schedule, { today = new Date().toISOString().slice(0, 10), stay = false } = {}) {
  const lines = {};
  for (const [name, s] of Object.entries(schedule)) {
    const major = Number(name.replace(/^v/, ''));
    if (!Number.isInteger(major) || major < FIRST_LINE || !DATE.test(s.lts || '') || !DATE.test(s.end || '') || s.lts > today || s.end <= today) continue;
    const latest = index.filter(r => r.lts && VERSION.test(r.version) && Number(r.version.match(VERSION)[1]) === major).map(r => r.version.replace(/^v/, '')).sort(compare).pop();
    const had = current.lines[major];
    // Never backwards, for example when a mirror answers with an old list.
    if (latest) lines[major] = { latest: had && compare(had.latest, latest) > 0 ? had.latest : latest, end: s.end };
  }
  const majors = Object.keys(lines).map(Number), newest = Math.max(...majors), now = Number(current.default.split('.')[0]);
  if (!majors.length) throw new Error('nodejs.org listed no supported Node.js version.');
  if (stay && !lines[now]) throw new Error(`Node.js ${now}, Relay's default, no longer gets fixes, so Relay cannot stay on it.`);
  const chosen = stay || newest < now ? now : newest;
  if (!lines[chosen]) throw new Error(`Node.js ${chosen}, Relay's default, is not on nodejs.org's list of supported versions.`);
  const versions = { default: lines[chosen].latest, lines };
  const changes = majors.filter(m => m <= chosen).filter(m => current.lines[m]?.latest !== lines[m].latest).map(m => ({ line: m, from: current.lines[m]?.latest || null, to: lines[m].latest }));
  const newLine = chosen > now ? chosen : null;
  for (const m of majors) if (m > chosen) delete lines[m]; // its tests failed, so it is not listed as supported
  return { update: changes.length > 0 || versions.default !== current.default, default: versions.default, changes, newLine, versions };
}

export function apply(result) {
  const text = result.changes.map(c => c.from ? `${c.from} → ${c.to}` : c.to).join(', ');
  const relay = bumpRelay(`- **Node.js updated:** ${text}. Builds, tests and releases now use ${result.default} by default, and Relay recommends it when it finds an older one. Released automatically after all tests passed.`);
  writeFileSync(FILE, JSON.stringify(result.versions, null, 2) + '\n');
  writeFileSync(resolve(ROOT, '.node-version'), result.default + '\n');
  for (const file of ['Dockerfile', 'Dockerfile.glama'].map(f => resolve(ROOT, f))) writeFileSync(file, readFileSync(file, 'utf8').replace(/^FROM node:\d+-/gm, `FROM node:${result.default.split('.')[0]}-`));
  return { relay, default: result.default, summary: text };
}

async function load(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(url + ' answered ' + response.status);
  return response.json();
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const [command, flag] = process.argv.slice(2);
  if (command !== 'check' && command !== 'apply') { console.error('Usage: node scripts/node-update.mjs check | apply [--stay]'); process.exit(1); }
  const [index, schedule] = await Promise.all([load('https://nodejs.org/dist/index.json'), load('https://raw.githubusercontent.com/nodejs/Release/main/schedule.json')]);
  const result = check(JSON.parse(readFileSync(FILE, 'utf8')), index, schedule, { stay: flag === '--stay' });
  if (command === 'check') console.log(JSON.stringify(result));
  else if (!result.update) { console.error('Node.js is already up to date.'); process.exitCode = 1; }
  else console.log(JSON.stringify(apply(result)));
}
