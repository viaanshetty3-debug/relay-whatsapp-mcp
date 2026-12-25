// Send approvals page: the owner's switch for send approval, and Send/Cancel for sends waiting on the dashboard.
// Names, numbers and message text come from WhatsApp or the AI and are untrusted, so they are drawn with textContent only.
const get = id => document.getElementById(id);
function relayToken() { try { return sessionStorage.getItem('relay-token'); } catch { return null; } }
async function request(path, body) {
  const token = relayToken();
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-Relay-Client': 'dashboard', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 401) throw new Error('Sign in to the Relay dashboard to manage send approvals.');
  if (!response.ok) throw new Error(result?.error || 'Relay did not respond.');
  return result;
}
function showError(message) { const out = get('request-error'); out.textContent = message || ''; out.hidden = !message; }
const run = fn => async (...args) => { try { showError(''); await fn(...args); } catch (e) { showError(e.message); } };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const STATUS = { sent: 'Sent.', not_sent: 'Cancelled. Nothing was sent.', expired: 'This approval expired. Nothing was sent.', failed: 'Relay could not send it' };
function item(a) {
  const box = el('article', 'approval-item'), card = a.card, facts = el('dl', 'approval-facts');
  const who = el('div', 'approval-who'), names = el('div');
  const face = el('div', 'approval-face', card.to.group ? '#' : /^\p{L}/u.test(card.to.name) && card.to.name !== 'No saved name' ? Array.from(card.to.name)[0].toUpperCase() : '?');
  face.setAttribute('aria-hidden', 'true');
  names.append(el('div', 'approval-name', card.to.name), el('div', 'approval-number', card.to.number)); who.append(face, names);
  box.append(el('h3', '', card.title), who);
  const fact = (k, v) => { if (v !== undefined && v !== null && v !== '') facts.append(el('dt', '', k), el('dd', '', v)); };
  if (card.show.file) fact('File', card.show.file.name + ' (' + card.show.file.type + (card.show.file.bytes !== undefined ? ', ' + card.show.file.bytes.toLocaleString() + ' bytes' : '') + ')');
  fact('Profile', card.profile);
  if (card.show.from) fact('Forwarded from', card.show.from.name + ' (' + card.show.from.number + ')');
  fact('When', card.show.when); fact('Message being changed', card.show.message); fact('Note', card.show.note);
  if (card.show.text !== undefined) box.append(el('pre', 'approval-text', card.show.text));
  if (facts.children.length) box.append(facts);
  const send = el('button', 'approval-send', 'Send'), cancel = el('button', 'approval-cancel', 'Cancel'), out = el('p', 'approval-expiry', 'Waiting for you · Expires ' + new Date(a.expiresAt).toLocaleTimeString());
  out.setAttribute('role', 'status');
  const act = path => run(async () => {
    send.disabled = cancel.disabled = true;
    const o = await request('/api/send-approvals/' + encodeURIComponent(a.id) + '/' + path, {});
    out.textContent = o.status === 'failed' ? STATUS.failed + ': ' + (o.error || 'unknown error') : STATUS[o.status] || o.reason || o.status;
    setTimeout(load, 2500);
  });
  send.addEventListener('click', act('send')); cancel.addEventListener('click', act('cancel'));
  const actions = el('div', 'approval-actions'); actions.append(out, cancel, send);
  box.append(actions); box.dataset.id = a.id;
  return box;
}
let shown = '';
async function load() {
  const s = await request('/api/send-approval');
  get('approval-on').checked = s.enabled;
  get('setting-status').textContent = s.enabled ? 'On: your AI’s sends wait for you.' : 'Off: your AI’s sends go out without asking.';
  const ids = s.pending.map(p => p.id).join();
  if (ids !== shown) { shown = ids; get('pending').replaceChildren(...s.pending.map(item)); }
  get('pending-empty').hidden = s.pending.length > 0;
}
get('approval-on').addEventListener('change', run(async e => {
  const on = e.target.checked;
  if (!on && !confirm('Turn off send approval? Your AI’s sends will go out without asking, and anything waiting now is cancelled.')) { e.target.checked = true; return; }
  await request('/api/send-approval', { enabled: on }); await load();
}));
run(load)();
setInterval(() => { if (!document.hidden) run(load)(); }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) run(load)(); });
