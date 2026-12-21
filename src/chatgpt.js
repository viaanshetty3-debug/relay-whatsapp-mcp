// "Connect ChatGPT": turns the ChatGPT door and its public address on and off for the dashboard.
// Off by default. The setting is remembered, so the door and tunnel come back after a restart.
import { createServer } from 'node:http';
import { ChatGPTDoor, validPublicUrl } from './chatgpt-door.js';
import { Tunnel } from './tunnel.js';

const KEY = 'chatgpt:settings';

export function createChatGPT(config, spaces, { tunnel, doorPort } = {}) {
  const door = new ChatGPTDoor(spaces);
  const store = () => spaces.default.store;
  const settings = () => store().kv(KEY) || { enabled: false };
  let server = null, port = null, busy = null, failure = null;
  // 0 lets the system choose (tests); otherwise the dashboard port + 1, or CHATGPT_DOOR_PORT.
  const wanted = doorPort ?? (Number(process.env.CHATGPT_DOOR_PORT) || config.port + 1);
  const tunnels = () => tunnel || (tunnel = new Tunnel({ dir: config.dir, port }));

  async function listen() {
    if (server) return port;
    server = createServer(door.app());
    await new Promise((ok, fail) => { server.once('error', fail); server.listen(wanted, '127.0.0.1', () => { server.off('error', fail); ok(); }); })
      .catch(e => { server = null; throw new Error(e.code === 'EADDRINUSE' ? `Port ${wanted} is in use by another program. Set CHATGPT_DOOR_PORT in .env to a free port.` : e.message); });
    port = server.address().port;
    if (tunnel) tunnel.port = port;
    door.localHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    return port;
  }
  async function close() { if (!server) return; const s = server; server = null; port = null; const done = new Promise(ok => s.close(() => ok())); s.closeAllConnections?.(); await done; }

  // Only the first account (which turns the door on and off) sees and approves ChatGPT requests.
  function status(space) {
    const s = settings(), t = s.mode === 'tunnel' && (tunnel || server) ? tunnels().status() : null;
    return {
      available: !config.production,
      enabled: Boolean(s.enabled), mode: s.mode || 'tunnel', customUrl: s.customUrl || null,
      url: door.base, mcpUrl: door.resource, doorPort: port, doorTarget: `http://127.0.0.1:${port || wanted}`,
      tunnel: t, pending: !space || space.id === 'default' ? door.list() : [],
      error: failure || (t?.state === 'error' ? t.error : null),
    };
  }

  async function turnOn({ mode = 'tunnel', customUrl } = {}) {
    if (config.production) throw new Error('This bridge already has a public address. Add its /mcp URL in ChatGPT directly.');
    if (!['tunnel', 'custom'].includes(mode)) throw new Error('Choose the free Cloudflare address or your own address.');
    const own = mode === 'custom' ? validPublicUrl(customUrl) : null;
    if (mode === 'custom' && !own) throw new Error('Enter your public address, starting with https:// (no path), like https://relay.example.com.');
    failure = null;
    try { await listen(); } catch (e) { failure = e.message; throw e; }
    store().kv(KEY, { enabled: true, mode, ...(own ? { customUrl: own } : {}) });
    if (mode === 'custom') { tunnel?.stop(); door.setBase(own, { trustCloudflare: false }); return status(); }
    const t = tunnels(); t.port = port;
    t.removeAllListeners('url'); t.on('url', url => door.setBase(url, { trustCloudflare: true }));
    await t.start();
    return status();
  }

  async function turnOff() {
    store().kv(KEY, { ...settings(), enabled: false }); failure = null;
    tunnel?.stop(); door.setBase(null); await close();
    return status();
  }

  // Wait for a tunnel to report its address (used right after "Turn on").
  async function ready(ms = 60000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const s = status(); if (s.url || s.error || !s.enabled) return s; await new Promise(ok => setTimeout(ok, 250)); }
    return status();
  }

  const serial = fn => async (...args) => { while (busy) await busy.catch(() => {}); busy = fn(...args); try { return await busy; } finally { busy = null; } };
  const api = {
    door, status, ready,
    on: serial(turnOn), off: serial(turnOff),
    approve: (id, space) => door.approve(id, space), deny: id => door.deny(id),
    async resume() { const s = settings(); if (s.enabled && !config.production) await api.on(s).catch(e => console.error('ChatGPT access:', e.message)); },
    async close() { tunnel?.stop(); door.setBase(null); await close(); },
  };
  return api;
}
