// Send approval: on unless the owner turns it off in the dashboard. While it is on, nothing an AI asks Relay to send goes out until the
// owner presses Send, either on a card in the AI app or on the Relay dashboard.
//
// The gate is in Relay, not in the AI app: a sending tool called by an AI only creates a pending approval here. The
// message goes out only when that approval is answered through a channel the model can't reach (the card that the AI
// app shows the owner, or the owner's dashboard), and Relay then sends the exact content that was shown, at once, and
// tells the AI afterwards. Each approval works once, is bound to one profile, tool, chat and content, and expires.
//
// What Relay can't do: tell a person from a program that holds the owner token. Anything with the owner token (the
// dashboard, the local stdio adapter, the hosted relay's agent) is trusted as the owner, as it is for every other
// owner-only setting. The AI's own tools never reach the approval routes or the setting.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const PASS = Symbol('relay-send-approved');
// Marks a call from the owner's own dashboard: it is the owner sending, so it needs no approval.
export const OWNER = Symbol('relay-owner-dashboard');
export const APPROVAL_TTL_MS = 5 * 60 * 1000;
export const SETTING_KEY = 'send-approval:on';
export const CARD_KEY = 'relay_send';
export const MRTR_PROTOCOL = '2026-07-28';
// Every tool that puts something in a chat that other people see.
export const SEND_TOOLS = new Set(['send_message', 'send_media', 'send_voice_note', 'send_contact', 'create_poll', 'send_event',
  'forward_message', 'schedule_message', 'edit_message', 'choose_option', 'react_message']);
// choose_option without an option only lists the choices; it sends nothing.
export const needsApproval = (name, args) => SEND_TOOLS.has(name) && !(name === 'choose_option' && (args?.option === undefined || args?.option === null));

// Names, file names and other one-line facts come from other people or the AI. Keep each on one line and drop
// invisible direction marks, so none of them can fake another line of the card (for example a different number).
export const oneLine = value => String(value ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\p{Cc}\u2028\u2029\s]+/gu, ' ').trim().slice(0, 200);

const TITLES = {
  send_message: 'Send this message?', send_media: 'Send this file?', send_voice_note: 'Send this voice note?', send_contact: 'Send this contact card?',
  create_poll: 'Send this poll?', send_event: 'Send this event invitation?', forward_message: 'Forward this message?', schedule_message: 'Schedule this message?',
  edit_message: 'Change your sent message to this?', choose_option: 'Send this choice?', react_message: 'Send this reaction?',
};

// Who a chat is, as the card shows it: a name and a number (or "Group").
export function recipient(store, chat) {
  if (!chat) return null;
  const contacts = new Map(store.list('contacts').map(c => [c.id, c])), chats = new Map(store.list('chats').map(c => [c.id, c]));
  const lids = store.kv('lid:map') || {}, phoneJid = chat.endsWith('@lid') ? lids[chat] : chat;
  if (chat.endsWith('@g.us')) return { chat, name: oneLine(chats.get(chat)?.name) || 'Unnamed group', number: 'Group chat', group: true };
  const c = contacts.get(chat) || (phoneJid && contacts.get(phoneJid)) || {};
  const number = phoneJid?.endsWith('@s.whatsapp.net') ? '+' + phoneJid.split('@')[0] : 'Number not known (WhatsApp hides it)';
  return { chat, name: oneLine(c.name || c.notify || c.verifiedName || chats.get(chat)?.name) || 'No saved name', number, group: false };
}

async function fileDigest(path) {
  const h = createHash('sha256');
  await new Promise((resolve, reject) => createReadStream(path).on('data', d => h.update(d)).on('end', resolve).on('error', reject));
  return h.digest('hex');
}

// What the card shows for each tool: the exact text, or the file and its fingerprint.
async function describe(bridge, name, a) {
  const show = {};
  if (name === 'send_message' || name === 'schedule_message' || name === 'edit_message' || name === 'send_voice_note') show.text = a.text;
  if (name === 'schedule_message') show.when = a.sendAt;
  if (name === 'edit_message') show.message = a.id;
  if (name === 'send_voice_note') show.note = 'Spoken by a computer voice' + (a.disclose === false ? '' : ', after a short "AI-generated voice note" line');
  if (name === 'send_contact') show.text = a.name + ' ' + a.phone;
  if (name === 'create_poll') show.text = a.name + '\n' + a.options.map((o, i) => (i + 1) + '. ' + o).join('\n');
  if (name === 'send_event') show.text = [a.name, a.description, 'Starts ' + a.startTime, a.endTime && 'Ends ' + a.endTime].filter(Boolean).join('\n');
  if (name === 'react_message') show.text = a.emoji ? 'Reaction ' + a.emoji : 'Remove your reaction';
  if (name === 'choose_option') show.text = 'Option: ' + a.option;
  if (name === 'forward_message') {
    const m = bridge.store.getMessage(a.chat, a.id);
    show.text = m?.text || '(a message with no text, ' + (m?.kind || 'unknown kind') + ')';
    show.from = recipient(bridge.store, a.chat);
  }
  if (name === 'send_media') {
    let bytes, sha256, filename = a.filename, type = a.mimeType;
    if (a.fileId) {
      const entry = bridge.mediaFile?.(a.fileId);
      if (!entry?.path) throw new Error('Unknown fileId');
      sha256 = await fileDigest(entry.path); bytes = entry.sizeBytes; filename = entry.filename || filename;
    } else if (a.base64) {
      const raw = Buffer.from(a.base64, 'base64'); bytes = raw.length; sha256 = createHash('sha256').update(raw).digest('hex');
    }
    show.file = { name: filename, type, kind: a.kind, bytes, sha256 };
    if (a.caption) show.text = a.caption;
  }
  return show;
}

// The AI app draws this one itself. Claude shows it as one paragraph of plain text, at most 4,000 characters, so it is
// short, reads well without its line breaks, and names the recipient before any text that someone else wrote.
export const CARD_TEXT_MAX = 4000;
const VERBS = { send_message: 'Send this message', send_media: 'Send this file', send_voice_note: 'Send this voice note', send_contact: 'Send this contact card', create_poll: 'Send this poll',
  send_event: 'Send this event invitation', forward_message: 'Forward this message', schedule_message: 'Schedule this message', edit_message: 'Change your message', choose_option: 'Send this choice', react_message: 'Send this reaction' };
export function cardText(card) {
  const r = card.to, s = card.show, about = [], lines = [(VERBS[card.tool] || 'Send this') + ' to ' + r.name + ' (' + r.number + ')?'];
  if (s.when) about.push('Goes out: ' + oneLine(s.when) + '.');
  if (card.profile) about.push('From your profile: ' + oneLine(card.profile) + '.');
  if (s.from) about.push('Forwarded from: ' + s.from.name + ' (' + s.from.number + ').');
  if (s.message) about.push('Message being changed: ' + oneLine(s.message) + '.');
  if (s.file) about.push('File: ' + oneLine(s.file.name) + ' (' + oneLine(s.file.type) + (s.file.bytes !== undefined ? ', ' + s.file.bytes.toLocaleString('en-US') + ' bytes' : '') + ').');
  if (s.note) about.push(s.note + '.');
  if (about.length) lines.push(about.join('\n'));
  if (s.text !== undefined) lines.push((s.file ? 'Caption: ' : '') + '“' + s.text + '”');
  lines.push('Accept sends it now, once. Decline cancels it. Expires in 5 minutes.');
  return lines.join('\n\n');
}

// Returned by a sending tool while the owner's answer is outstanding.
export class ApprovalNeeded {
  constructor(registry, record) { this.registry = registry; this.record = record; }
  get id() { return this.record.id; }
  get key() { return this.record.key; }
  get card() { return this.record.card; }
  get message() { return cardText(this.record.card); }
  // Too long for the app to show in full: the owner reads and approves it on the dashboard instead.
  get fitsCard() { return this.message.length <= CARD_TEXT_MAX; }
  awaiting() {
    return { status: 'awaiting_approval', approvalId: this.record.id, to: this.record.card.to.name, expiresAt: new Date(this.record.expires).toISOString(),
      note: 'Not sent yet. The owner approves sends: Relay sends this as soon as the owner presses Send on the Relay dashboard, then reports it in wait_updates (type send_approval). Do not send it again.' };
  }
}

const digestOf = (profile, name, input, file) => createHash('sha256').update(JSON.stringify([profile, name, input, file || null])).digest('base64url');

export class SendApprovals {
  constructor(router, { now = Date.now, ttl = APPROVAL_TTL_MS } = {}) {
    this.router = router; this.now = now; this.ttl = ttl; this.records = new Map(); this.waiters = new Map();
  }
  get store() { return this.router.profiles.main?.bridge?.store; }
  // On unless the owner turned it off on the dashboard.
  enabled() { return !!this.store?.kv && this.store.kv(SETTING_KEY) !== false; }
  setEnabled(on) {
    this.store.kv(SETTING_KEY, Boolean(on));
    if (!on) for (const r of this.records.values()) if (r.state === 'pending') this.finish(r, 'cancelled', { reason: 'The owner turned send approval off; ask again to send it.' });
    return this.enabled();
  }
  // Checks the request the way the tool would, then holds it for the owner. Throws for anything the tool would refuse.
  async request(name, args, profileName) {
    const profile = this.router.profiles.get(profileName), bridge = profile.bridge;
    const tool = bridge.definitions.find(d => d.name === name);
    if (!tool) throw new Error('Unknown tool');
    const input = tool.schema.parse(args);
    const chat = input.chat ? bridge.normalizeChat(input.chat) : null;
    bridge.check(chat, true);
    if (name === 'forward_message') bridge.check(bridge.normalizeChat(input.to), true);
    if (['edit_message', 'forward_message', 'react_message', 'choose_option'].includes(name)) bridge.message(chat, input.id, name === 'edit_message');
    const shown = { ...input, chat };
    const show = await describe(bridge, name, shown);
    const to = recipient(bridge.store, name === 'forward_message' ? bridge.normalizeChat(input.to) : chat);
    const id = randomUUID(), created = this.now();
    const record = { id, key: randomBytes(24).toString('base64url'), name, args: { ...args }, profile: profile.id, chat,
      digest: digestOf(profile.id, name, input, show.file?.sha256), created, expires: created + this.ttl, state: 'pending',
      card: { tool: name, title: TITLES[name], to, profile: (this.router.profiles.all?.().length || 1) > 1 ? profile.name : undefined, show } };
    this.sweep(); this.records.set(id, record);
    return new ApprovalNeeded(this, record);
  }
  // True when these arguments are exactly what the approval was created for.
  async matches(id, name, args, profileName) {
    const r = this.records.get(id); if (!r || r.name !== name) return false;
    const profile = this.router.profiles.get(profileName), tool = profile.bridge.definitions.find(d => d.name === name);
    let input; try { input = tool.schema.parse(args); } catch { return false; }
    const file = r.card.show.file?.sha256 && (await describe(profile.bridge, name, { ...input, chat: r.chat }).catch(() => ({}))).file?.sha256;
    return profile.id === r.profile && digestOf(profile.id, name, input, file) === r.digest;
  }
  get(id) { this.sweep(); return this.records.get(id) || null; }
  pending() { this.sweep(); return [...this.records.values()].filter(r => r.state === 'pending'); }
  view(r) { return { id: r.id, state: r.state, tool: r.name, card: r.card, text: cardText(r.card), createdAt: new Date(r.created).toISOString(), expiresAt: new Date(r.expires).toISOString(), error: r.error }; }
  checkKey(r, key) {
    const a = Buffer.from(String(key || '')), b = Buffer.from(r.key);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  // The owner pressed Send: send exactly what was shown, now, once.
  async approve(id, { via, key } = {}) {
    const r = this.get(id);
    if (!r) return { status: 'unknown', error: 'No such approval. It may have expired; ask again for a new one.' };
    if (via === 'card' && !this.checkKey(r, key)) return { status: 'refused', error: 'This card does not belong to that approval.' };
    if (r.state !== 'pending') return this.outcome(r);
    r.state = 'sending'; r.via = via;
    this.router.activeCalls++; // an update waits for this send, like for any other call
    try {
      const bridge = this.router.profiles.get(r.profile).bridge;
      // A file, or a message to forward, may have changed since the card was shown.
      const now = await describe(bridge, r.name, { ...bridge.definitions.find(d => d.name === r.name).schema.parse(r.args), chat: r.chat });
      if (now.file?.sha256 !== r.card.show.file?.sha256) throw new Error('The file changed after the card was shown. Nothing was sent; ask again for a new approval.');
      if (now.text !== r.card.show.text) throw new Error('The message changed after the card was shown. Nothing was sent; ask again for a new approval.');
      const result = await bridge.call(r.name, r.args, { pass: PASS });
      return this.finish(r, 'sent', { result });
    } catch (e) { return this.finish(r, 'failed', { error: e.message }); }
    finally { this.router.activeCalls--; }
  }
  cancel(id, { via, key } = {}) {
    const r = this.get(id);
    if (!r) return { status: 'unknown', error: 'No such approval.' };
    if (via === 'card' && !this.checkKey(r, key)) return { status: 'refused', error: 'This card does not belong to that approval.' };
    if (r.state !== 'pending') return this.outcome(r);
    return this.finish(r, 'cancelled', { reason: via === 'dashboard' ? 'The owner pressed Cancel on the Relay dashboard.' : 'The owner declined the Send card.' });
  }
  finish(r, state, { result, error, reason } = {}) {
    r.state = state; r.result = result; r.error = error; r.reason = reason; r.done = this.now();
    try { this.router.profiles.get(r.profile).bridge.store.event('send_approval', r.chat, { approvalId: r.id, status: state, tool: r.name, via: r.via, error, reason }); } catch {}
    for (const resolve of this.waiters.get(r.id) || []) resolve();
    this.waiters.delete(r.id);
    return this.outcome(r);
  }
  outcome(r) {
    if (r.state === 'sent') return { status: 'sent', approvalId: r.id, result: r.result };
    if (r.state === 'pending') return { status: 'awaiting_approval', approvalId: r.id };
    if (r.state === 'sending') return { status: 'sending', approvalId: r.id };
    return { status: r.state === 'failed' ? 'failed' : r.state === 'expired' ? 'expired' : 'not_sent', approvalId: r.id, error: r.error, reason: r.reason || (r.state === 'expired' ? 'Nobody approved it within 5 minutes.' : undefined) };
  }
  // Waits until the owner answers (or the wait ends), then reports.
  async wait(id, ms) {
    const r = this.get(id); if (!r) return { status: 'unknown', error: 'No such approval.' };
    if (r.state === 'pending' || r.state === 'sending') {
      await new Promise(resolve => {
        const t = setTimeout(done, Math.max(0, Math.min(ms, r.expires - this.now())));
        function done() { clearTimeout(t); resolve(); }
        if (!this.waiters.has(id)) this.waiters.set(id, []);
        this.waiters.get(id).push(done);
      });
    }
    this.sweep();
    return this.outcome(this.records.get(id));
  }
  sweep() {
    const t = this.now();
    for (const r of this.records.values()) {
      if (r.state === 'pending' && r.expires <= t) this.finish(r, 'expired', {});
      if (r.state !== 'pending' && r.state !== 'sending' && (r.done ?? r.expires) + this.ttl < t) this.records.delete(r.id);
    }
  }
}

// What the AI sees once its send has an answer.
export function approvalResult(o, toolResult) {
  if (o.status === 'sent') return toolResult(o.result);
  const text = o.status === 'awaiting_approval' ? null : { status: o.status === 'sending' ? 'sending' : 'not-sent', approvalId: o.approvalId, reason: o.reason || o.error };
  return { content: [{ type: 'text', text: JSON.stringify(text) }], isError: o.status === 'failed' || undefined };
}

// ---- The card on the web endpoint for apps on protocol 2026-07-28 (Multi Round-Trip Requests). That revision sends
// the card as an input_required result; the app shows it, then repeats the call with the owner's answer and the
// sealed requestState. The state names the approval, the caller and an expiry, sealed with AES-256-GCM using a key that
// lives only in this process; the approval itself is single-use and remembers the exact content it was made for.
export function mrtrCards({ now = Date.now } = {}) {
  const key = randomBytes(32);
  const seal = value => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); const body = Buffer.concat([c.update(JSON.stringify(value)), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url'); };
  const open = text => { try { const raw = Buffer.from(String(text), 'base64url'), d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString()); } catch { return null; } };
  return {
    // A JSON-RPC response to send instead of the normal handler, or null when this request isn't a card round trip.
    async handle({ body, principal, router, toolResult }) {
      if (!body || Array.isArray(body) || body.method !== 'tools/call' || !router?.approvals?.enabled()) return null;
      const name = body.params?.name, raw = body.params?.arguments && typeof body.params.arguments === 'object' ? body.params.arguments : {};
      if (!needsApproval(name, raw)) return null;
      const meta = body.params?._meta || {};
      if (!meta['io.modelcontextprotocol/clientCapabilities']?.elicitation && body.params?.requestState === undefined) return null;
      const reply = result => ({ jsonrpc: '2.0', id: body.id, result });
      const fail = text => reply({ isError: true, content: [{ type: 'text', text }] });
      const { profile, ...args } = raw;
      const card = async () => {
        let needed;
        try { needed = await router.approvals.request(name, args, profile); } catch (e) { return fail(e.message); }
        if (!needed.fitsCard) return reply({ content: [{ type: 'text', text: JSON.stringify({ ...needed.awaiting(), note: 'Not sent yet. This message is too long to show in full on a card here, so the owner approves it on the Relay dashboard (Send approvals). Do not send it again.' }) }] });
        return reply({ resultType: 'input_required',
          inputRequests: { [CARD_KEY]: { method: 'elicitation/create', params: { mode: 'form', message: needed.message, requestedSchema: { type: 'object', properties: {} } } } },
          requestState: seal({ id: needed.id, who: principal, exp: needed.record.expires }) });
      };
      if (body.params.requestState === undefined) return card();
      const state = open(body.params.requestState);
      if (!state || state.who !== principal || state.exp < now()) return fail('That Send card is not valid here or has expired. Nothing was sent; ask again for a new card.');
      // Changed text, file or recipient: the old card no longer applies, so the owner gets a new one.
      if (!(await router.approvals.matches(state.id, name, args, profile))) { router.approvals.cancel(state.id, {}); return card(); }
      const answer = body.params.inputResponses?.[CARD_KEY];
      const record = router.approvals.get(state.id);
      const o = answer?.action === 'accept' ? await router.approvals.approve(state.id, { via: 'card', key: record?.key })
        : router.approvals.cancel(state.id, { via: 'card', key: record?.key });
      return reply(approvalResult(o, toolResult));
    },
  };
}
