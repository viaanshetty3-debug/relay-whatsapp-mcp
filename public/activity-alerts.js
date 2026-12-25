// Activity alerts page: the owner ticks the chats whose new messages the AI may hear about (without their content).
// Chat names are untrusted text, so they are drawn with textContent only.
const get = id => document.getElementById(id);
let profile = '', state = { chats: [], limit: 10, readOnly: false }, chats = [];
function relayToken() { try { return sessionStorage.getItem('relay-token'); } catch { return null; } }
async function request(path, body) {
  const token = relayToken(), sep = path.includes('?') ? '&' : '?';
  const response = await fetch(path + (profile ? sep + 'profile=' + encodeURIComponent(profile) : ''), {
    method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403) throw new Error('Sign in to the Relay dashboard to choose alert chats.');
  if (!response.ok) throw new Error(result?.error || 'Relay did not respond.');
  return result;
}
function showError(message) { const out = get('request-error'); out.textContent = message || ''; out.hidden = !message; }
const run = fn => async (...args) => { try { showError(''); await fn(...args); } catch (e) { showError(e.message); } };
const option = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
function paint() {
  get('alert-chats').replaceChildren(...chats.map(c => {
    const label = document.createElement('label'), input = document.createElement('input');
    input.type = 'checkbox'; input.value = c.id; input.checked = state.chats.includes(c.id); input.disabled = state.readOnly;
    label.append(input, document.createTextNode(c.name || c.id)); return label;
  }));
  get('alerts-status').textContent = state.chats.length ? 'Alerts are on for ' + state.chats.length + (state.chats.length === 1 ? ' chat.' : ' chats.') : 'Alerts are off.';
}
async function load() {
  const [s, list] = await Promise.all([request('/api/activity-alerts'), request('/api/tools/list_chats', { limit: 500 })]);
  state = s; chats = list.result || []; paint();
}
get('alerts-form').addEventListener('submit', run(async e => {
  e.preventDefault();
  const picked = [...get('alert-chats').querySelectorAll('input:checked')].map(i => i.value);
  if (picked.length > state.limit) throw new Error('Choose up to ' + state.limit + ' chats.');
  state.chats = (await request('/api/activity-alerts', { chats: picked })).chats; paint();
}));
get('profile').addEventListener('change', run(async () => { profile = get('profile').value; await load(); }));
run(async () => {
  const profiles = await request('/api/profiles');
  get('profile').replaceChildren(...profiles.map(p => option(p.id, p.name)));
  get('profile').closest('label').hidden = profiles.length < 2;
  profile = profiles[0]?.id || '';
  await load();
})();
