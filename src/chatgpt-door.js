// The ChatGPT door: a second, locked-down web server that a tunnel (or your own HTTPS address)
// points at, so ChatGPT can reach Relay from the internet.
//
// Why a separate server: through a tunnel every visitor arrives from 127.0.0.1, and the dashboard
// trusts "this computer" for things like creating accounts. This server never runs the dashboard.
// It only answers what ChatGPT needs: OAuth discovery, client registration, the approval wait page,
// tokens and /mcp. Everything else is 404.
//
// Approval happens in your own dashboard (Connections → ChatGPT), never on the public page:
// nobody types a password or token on the internet-facing side.
import { randomBytes, randomInt, createHash } from 'node:crypto';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpServer } from './tools.js';
import { mediaToolResult } from './media.js';
import { mrtrCards } from './send-approval.js';
import { digest, equal } from './oauth.js';

const secret = () => randomBytes(32).toString('base64url');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validRedirect = s => {
  try { const u = new URL(s); return !u.hash && !u.username && !u.password && u.protocol === 'https:'; } catch { return false; }
};
export const PENDING_TTL = 10 * 60000;
const MAX_PENDING = 20;

// A short code shown on both the public wait page and the dashboard, so you approve the request you started.
export const matchCode = () => `${randomInt(100, 1000)}-${randomInt(100, 1000)}`;

export function validPublicUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
    return u.origin;
  } catch { return null; }
}

export class ChatGPTDoor {
  constructor(spaces, { now = () => Date.now() } = {}) {
    this.spaces = spaces; this.now = now; this.base = null; this.pending = new Map(); this.codes = new Map(); this.rates = new Map();
    this.listeners = new Set();
    // Registrations through the door stay in memory until you approve one, so strangers can't fill
    // the bridge's saved client list. trustCloudflare: only a Cloudflare tunnel sets CF-Connecting-IP.
    this.clients = new Map(); this.trustCloudflare = false; this.localHosts = new Set();
  }
  get resource() { return this.base ? this.base + '/mcp' : null; }
  setBase(base, { trustCloudflare = false } = {}) { this.base = base ? validPublicUrl(base) : null; this.trustCloudflare = trustCloudflare; this.pending.clear(); this.codes.clear(); this.emit(); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) try { fn(); } catch {} }
  sweep() {
    const t = this.now();
    for (const [k, v] of this.pending) if (v.expires < t) this.pending.delete(k);
    for (const [k, v] of this.codes) if (v.expires < t) this.codes.delete(k);
    for (const [k, v] of this.rates) if (v.reset < t) this.rates.delete(k);
  }
  registry() { return this.spaces.default.store.kv('oauth:clients') || {}; }
  client(id) { return this.clients.get(id) || this.registry()[id] || null; }

  // ----- dashboard side (called from authenticated /api routes) -----
  list() {
    this.sweep();
    return [...this.pending.values()].filter(p => p.status === 'waiting').map(p => ({ id: p.id, client: p.clientName, code: p.match, expiresAt: new Date(p.expires).toISOString() }));
  }
  approve(id, space) {
    this.sweep(); const p = this.pending.get(id);
    if (!p || p.status !== 'waiting') throw new Error('That request has expired. Start again in ChatGPT.');
    // An approved client is saved with the bridge's other AI clients, so it shows in the dashboard and can be revoked.
    const c = this.client(p.clientId);
    if (c && !this.registry()[c.client_id]) { const all = this.registry(); all[c.client_id] = c; this.spaces.default.store.kv('oauth:clients', all); }
    const code = secret();
    this.codes.set(code, { clientId: p.clientId, redirect: p.redirect, challenge: p.challenge, space: space.id, expires: this.now() + 120000 });
    Object.assign(p, { status: 'approved', code }); this.emit();
    return { approved: true };
  }
  deny(id) {
    const p = this.pending.get(id);
    if (p && p.status === 'waiting') { p.status = 'denied'; this.emit(); }
    return { denied: true };
  }

  // Tokens live with the account that approved them, like the dashboard's own OAuth, but they are tied
  // to the door's address (resource), so they never work on the local /mcp and stop working if the
  // address changes.
  find(token) {
    const key = digest(token);
    for (const space of this.spaces.all()) { const t = (space.store.kv('oauth:tokens') || {})[key]; if (t) return { space, t }; }
    return null;
  }
  issue(clientId, space, previousRefresh) {
    const access = secret(), refresh = secret(), now = this.now();
    const tokens = space.store.kv('oauth:tokens') || {};
    for (const [k, v] of Object.entries(tokens)) if (v.expires < now) delete tokens[k];
    if (previousRefresh) { const prior = tokens[digest(previousRefresh)]; if (prior?.accessHash) delete tokens[prior.accessHash]; delete tokens[digest(previousRefresh)]; }
    tokens[digest(access)] = { clientId, resource: this.resource, expires: now + 3600000, kind: 'access', via: 'chatgpt-door' };
    tokens[digest(refresh)] = { clientId, resource: this.resource, expires: now + 30 * 86400000, kind: 'refresh', accessHash: digest(access), via: 'chatgpt-door' };
    space.store.kv('oauth:tokens', tokens);
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600, scope: 'whatsapp' };
  }

  // ----- the public server -----
  app() {
    const app = express(); app.disable('x-powered-by');
    const page = (r, status, title, body, refresh) => r.status(status).set('Cache-Control', 'no-store').type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}<title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#f6f8f5;color:#17211d;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}main{background:#fff;border:1px solid #dce4de;border-radius:14px;padding:28px;max-width:440px}h1{font-size:1.4rem;margin:0 0 12px}.code{font:700 2rem ui-monospace,monospace;letter-spacing:.08em;margin:12px 0}.muted{color:#556860;font-size:.92rem}</style><main>${body}</main></html>`);
    app.use((q, r, next) => {
      r.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'", 'X-Frame-Options': 'DENY' });
      if (!this.base) return r.status(503).json({ error: 'ChatGPT access is turned off in Relay.' });
      if (q.headers.host !== new URL(this.base).host && !(!this.trustCloudflare && this.localHosts.has(q.headers.host))) return r.status(403).json({ error: 'Invalid Host' });
      // The tunnel gives every visitor the same socket address; Cloudflare tells us the real one.
      this.sweep();
      const key = q.visitor = String((this.trustCloudflare && q.headers['cf-connecting-ip']) || q.socket.remoteAddress || 'unknown').slice(0, 64);
      if (this.rates.size > 10000) this.rates.clear();
      let entry = this.rates.get(key); if (!entry || entry.reset < this.now()) { entry = { count: 0, reset: this.now() + 60000 }; this.rates.set(key, entry); }
      if (++entry.count > 240) return r.status(429).json({ error: 'Too many requests. Retry in a minute.' });
      next();
    });
    const metadata = () => ({ issuer: this.base, authorization_endpoint: this.base + '/oauth/authorize', token_endpoint: this.base + '/oauth/token', registration_endpoint: this.base + '/oauth/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['whatsapp'] });
    app.get(['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'], (_q, r) => r.json(metadata()));
    app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_q, r) => r.json({ resource: this.resource, authorization_servers: [this.base], scopes_supported: ['whatsapp'], bearer_methods_supported: ['header'] }));
    app.post('/oauth/register', express.json({ limit: '16kb' }), (q, r) => {
      const body = q.body;
      if (!Array.isArray(body?.redirect_uris) || !body.redirect_uris.length || body.redirect_uris.length > 10 || !body.redirect_uris.every(validRedirect)) return r.status(400).json({ error: 'invalid_redirect_uri' });
      if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') return r.status(400).json({ error: 'invalid_client_metadata', error_description: 'Public clients with PKCE and token_endpoint_auth_method=none are supported' });
      if (this.clients.size >= 100) this.clients.delete(this.clients.keys().next().value); // oldest unapproved goes first
      const client = { client_id: secret(), client_name: String(body.client_name || 'ChatGPT').slice(0, 100), redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
      this.clients.set(client.client_id, client); r.status(201).json(client);
    });
    app.get('/oauth/authorize', (q, r) => {
      const a = q.query, c = this.client(a.client_id);
      if (!c || !c.redirect_uris.includes(a.redirect_uri) || a.response_type !== 'code' || a.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(a.code_challenge || '') || (a.resource && a.resource !== this.resource) || (a.scope && a.scope !== 'whatsapp'))
        return page(r, 400, 'Invalid request', '<h1>This request is not valid</h1><p class="muted">Start again from ChatGPT.</p>');
      const waiting = [...this.pending.values()].filter(p => p.status === 'waiting');
      // One waiting request per client (a retry replaces it) and at most 3 per visitor.
      for (const p of waiting) if (p.clientId === c.client_id) this.pending.delete(p.id);
      if (waiting.filter(p => p.visitor === q.visitor && p.clientId !== c.client_id).length >= 3) return page(r, 429, 'Busy', '<h1>Too many waiting requests</h1><p class="muted">Approve or deny the requests in your Relay dashboard, or wait 10 minutes.</p>');
      if ([...this.pending.values()].filter(p => p.status === 'waiting').length >= MAX_PENDING) return page(r, 429, 'Busy', '<h1>Too many waiting requests</h1><p class="muted">Approve or deny the requests in your Relay dashboard, or wait 10 minutes.</p>');
      const id = secret();
      this.pending.set(id, { id, visitor: q.visitor, clientId: c.client_id, clientName: c.client_name, redirect: a.redirect_uri, challenge: a.code_challenge, state: typeof a.state === 'string' ? a.state.slice(0, 512) : undefined, match: matchCode(), status: 'waiting', expires: this.now() + PENDING_TTL });
      this.emit();
      r.redirect(303, '/oauth/wait/' + id);
    });
    app.get('/oauth/wait/:id', (q, r) => {
      this.sweep(); const p = this.pending.get(q.params.id);
      if (!p) return page(r, 410, 'Expired', '<h1>This request expired</h1><p class="muted">Start again from ChatGPT.</p>');
      if (p.status === 'denied') { this.pending.delete(p.id); return page(r, 403, 'Denied', '<h1>Connection denied</h1><p class="muted">It was denied in the Relay dashboard. You can close this window.</p>'); }
      if (p.status === 'approved') {
        this.pending.delete(p.id);
        const to = new URL(p.redirect); to.searchParams.set('code', p.code); if (p.state) to.searchParams.set('state', p.state);
        return r.set('Cache-Control', 'no-store').redirect(303, to.href);
      }
      page(r, 200, 'Approve in Relay', `<h1>Approve ${esc(p.clientName)} in Relay</h1><p>On the computer running Relay, open the dashboard → <strong>Connections</strong> and click <strong>Approve</strong> next to this code:</p><p class="code">${esc(p.match)}</p><p class="muted">This page continues by itself once you approve. If you didn't start this, close this window and click Deny.</p>`, 3);
    });
    app.post('/oauth/token', express.urlencoded({ extended: false, limit: '16kb' }), (q, r) => {
      r.set('Cache-Control', 'no-store'); const a = q.body || {};
      if (a.resource && a.resource !== this.resource) return r.status(400).json({ error: 'invalid_target' });
      if (a.grant_type === 'authorization_code') {
        const c = this.codes.get(a.code);
        if (!c || c.expires < this.now() || c.clientId !== a.client_id || c.redirect !== a.redirect_uri || !/^[\w.~-]{43,128}$/.test(a.code_verifier || '') || !equal(digest(a.code_verifier), c.challenge)) return r.status(400).json({ error: 'invalid_grant' });
        this.codes.delete(a.code); const space = this.spaces.get(c.space); if (!space) return r.status(400).json({ error: 'invalid_grant' });
        return r.json(this.issue(c.clientId, space));
      }
      if (a.grant_type === 'refresh_token') {
        const found = this.find(a.refresh_token || ''), t = found?.t;
        if (!t || t.kind !== 'refresh' || t.via !== 'chatgpt-door' || t.resource !== this.resource || t.expires < this.now() || t.clientId !== a.client_id) return r.status(400).json({ error: 'invalid_grant' });
        return r.json(this.issue(t.clientId, found.space, a.refresh_token));
      }
      r.status(400).json({ error: 'unsupported_grant_type' });
    });
    const auth = (q, r, next) => {
      const supplied = q.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
      const found = supplied && this.find(supplied), t = found?.t;
      if (t?.kind === 'access' && t.via === 'chatgpt-door' && t.expires > this.now() && t.resource === this.resource) { q.space = found.space; return next(); }
      r.set('WWW-Authenticate', `Bearer resource_metadata="${this.base}/.well-known/oauth-protected-resource/mcp"`).status(401).json({ error: 'unauthorized' });
    };
    const cards = mrtrCards();
    app.post('/mcp', auth, express.json({ limit: '24mb' }), async (q, r) => {
      // Send approval: the same card round trip as the main /mcp endpoint (src/send-approval.js).
      const principal = q.space.id + ':chatgpt:' + createHash('sha256').update(String(q.headers.authorization || '')).digest('base64url');
      const card = await cards.handle({ body: q.body, principal, router: q.space.router, toolResult: x => mediaToolResult(q.body?.params?.name, x) });
      if (card) return r.json(card);
      const server = mcpServer(q.space.router);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      r.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
      await server.connect(transport); await transport.handleRequest(q, r, q.body);
    });
    app.all('/mcp', auth, (_q, r) => r.status(405).set('Allow', 'POST').json({ error: 'Use Streamable HTTP POST' }));
    app.use((_q, r) => r.status(404).json({ error: 'Not found' }));
    app.use((e, _q, r, _next) => { if (!r.headersSent) r.status(e.status || 400).json({ error: 'Request failed' }); });
    return app;
  }
}
