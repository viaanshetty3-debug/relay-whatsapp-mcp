// Business messages offer choices: buttons, template quick replies, list rows, and the newer "native flow"
// buttons. optionsOf lists them; replyFor builds what WhatsApp sends when you tap one. Link, call and copy
// buttons do not send anything to the business, so they are listed with their link or number instead.
const parse = json => { try { return JSON.parse(json || '{}'); } catch { return {}; } };

export function optionsOf(content) {
  if (!content || typeof content !== 'object') return [];
  const out = [];
  const b = content.buttonsMessage;
  if (b) (b.buttons || []).forEach(x => out.push({ label: x.buttonText?.displayText || '', type: 'button', id: x.buttonId }));
  const t = content.templateMessage?.hydratedTemplate || content.templateMessage?.hydratedFourRowTemplate || content.templateMessage?.fourRowTemplate;
  if (t) (t.hydratedButtons || t.buttons || []).forEach((x, i) => {
    if (x.quickReplyButton) out.push({ label: x.quickReplyButton.displayText || '', type: 'template', id: x.quickReplyButton.id, index: x.index ?? i });
    else if (x.urlButton) out.push({ label: x.urlButton.displayText || '', type: 'link', url: x.urlButton.url });
    else if (x.callButton) out.push({ label: x.callButton.displayText || '', type: 'call', phone: x.callButton.phoneNumber });
  });
  const l = content.listMessage;
  if (l) (l.sections || []).forEach(s => (s.rows || []).forEach(r => out.push({ label: r.title || '', type: 'list', id: r.rowId, description: r.description || undefined, section: s.title || undefined, listTitle: l.title || l.buttonText || '' })));
  const n = content.interactiveMessage?.nativeFlowMessage;
  if (n) (n.buttons || []).forEach(x => {
    const p = parse(x.buttonParamsJson);
    if (x.name === 'quick_reply') out.push({ label: p.display_text || '', type: 'quick_reply', id: p.id });
    else if (x.name === 'single_select') (p.sections || []).forEach(s => (s.rows || []).forEach(r => out.push({ label: r.title || '', type: 'single_select', id: r.id, description: r.description || undefined, section: s.title || undefined })));
    else if (x.name === 'cta_url') out.push({ label: p.display_text || '', type: 'link', url: p.url });
    else if (x.name === 'cta_call') out.push({ label: p.display_text || '', type: 'call', phone: p.phone_number });
    else if (x.name === 'cta_copy') out.push({ label: p.display_text || '', type: 'copy', code: p.copy_code });
  });
  return out.map((o, i) => ({ number: i + 1, ...o }));
}

// The option the user meant: its number (1, 2, ...) or its label, ignoring case and spaces.
export function pickOption(options, choice) {
  const text = String(choice).trim();
  if (/^\d+$/.test(text)) return options[Number(text) - 1];
  const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  return options.find(o => norm(o.label) === norm(text)) || options.find(o => norm(o.label).includes(norm(text)) && norm(text).length >= 3);
}

// What to send for a tapped option: {content} for Baileys' sendMessage, or {proto} for a raw message.
export function replyFor(option) {
  if (option.type === 'button') return { content: { buttonReply: { displayText: option.label, id: option.id }, type: 'plain' } };
  if (option.type === 'template') return { content: { buttonReply: { displayText: option.label, id: option.id, index: option.index }, type: 'template' } };
  if (option.type === 'list') return { proto: { listResponseMessage: { title: option.label, listType: 1, singleSelectReply: { selectedRowId: option.id }, ...(option.description ? { description: option.description } : {}) } } };
  if (option.type === 'quick_reply' || option.type === 'single_select') return { proto: { interactiveResponseMessage: {
    body: { text: option.label, format: 0 },
    nativeFlowResponseMessage: { name: option.type, paramsJson: JSON.stringify({ id: option.id }), version: 3 } } } };
  return null;
}
