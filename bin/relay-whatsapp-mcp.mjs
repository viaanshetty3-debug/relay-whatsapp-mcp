#!/usr/bin/env node
// `npx relay-whatsapp-mcp <command>`: one entry point for the npm package.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { autoUpdatesEnabled, defaultDataDir, home, loadEnv, packageDir } from '../src/paths.js';
import { readActiveUpdate } from '../src/managed-updates.js';

const COMMANDS = {
  setup: ['setup.mjs', 'create .env with fresh keys and print your AI client configs'],
  start: ['src/main.js', 'run Relay and open its dashboard (http://127.0.0.1:8787): sign in, then link WhatsApp'],
  demo: ['src/main.js --demo', 'run with sample chats (no WhatsApp account needed)'],
  service: ['scripts/relay-service.mjs', 'run the bridge (and relay agent, if configured) with automatic restarts'],
  autostart: ['scripts/install-autostart.mjs', 'start Relay at login (--dry-run, --uninstall)'],
  connect: ['scripts/connect.mjs', 'add Relay to Claude Desktop, Claude Code and Cursor on this computer'],
  doctor: ['scripts/doctor.mjs', 'check the install (--offline checks local setup only)'],
  agent: ['src/remote-agent.js', 'run only the relay agent'],
  mcp: ['src/stdio.js', 'stdio MCP server for Claude Desktop / Claude Code (starts the bridge if it isn\'t running)'],
};

// With no command, start Relay and open it in the browser.
const [name = 'start', ...rest] = process.argv.slice(2);
const version = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).version;

if (name === 'help' || name === '--help' || name === '-h') {
  console.log(`relay-whatsapp-mcp ${version}: WhatsApp as MCP tools for Claude and ChatGPT\n\nUsage: npx relay-whatsapp-mcp [command]   (no command: start Relay and open it in your browser)\n`);
  for (const [cmd, [, text]] of Object.entries(COMMANDS)) console.log(`  ${cmd.padEnd(10)} ${text}`);
  console.log(`\nPrivate files (.env, WhatsApp session, data): ${home}\nSet RELAY_HOME to use another folder. Docs: https://github.com/viaanshetty3-debug/relay-whatsapp-mcp`);
  process.exit(0);
}
if (name === '--version' || name === '-v') { console.log(version); process.exit(0); }
if (!Object.hasOwn(COMMANDS, name)) { console.error(`Unknown command "${name}". Run: npx relay-whatsapp-mcp help`); process.exit(2); }

if (name === 'start' || name === 'mcp') loadEnv();
const target = name === 'start' && autoUpdatesEnabled() && !rest.includes('--demo')
  ? 'scripts/relay-service.mjs --bridge-only --' : COMMANDS[name][0];
const [script, ...fixedArgs] = target.split(' ');
if (name === 'mcp') {
  // Run in this process: MCP clients talk to it over stdin/stdout and stop it by closing them.
  const active = autoUpdatesEnabled() && readActiveUpdate(resolve(process.env.DATA_DIR || defaultDataDir(), '.relay-updates'), packageDir);
  if (active) {
    process.env.RELAY_HOME ||= home;
    process.env.RELAY_RUNTIME_ROOT ||= packageDir;
  }
  const entry = join(active ? active.root : packageDir, script);
  process.argv = [process.argv[0], entry, ...rest];
  await import(pathToFileURL(entry).href);
} else {
  const child = spawn(process.execPath, [join(packageDir, script), ...fixedArgs, ...rest], { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}
