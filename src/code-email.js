// The 6-digit code email, shared by the bridge (own SMTP server) and Relay Accounts (accounts-worker/).
// Laid out the way mail apps recognise one-time codes, so Gmail can offer its "Copy code" button:
// the code is in the subject next to the words "verification code", sits alone on its own line,
// and is the only number in the message. Gmail decides for itself when to show the button.
const ACTIONS = {
  verify: 'finish creating your Relay account',
  reset: 'reset your Relay password',
  sync: 'let your Relay account follow you to another computer',
};

export function codeEmailParts({ code, purpose }) {
  code = String(code);
  if (!/^\d{6}$/.test(code)) throw new Error('A Relay code has exactly 6 digits.');
  const action = ACTIONS[purpose] || ACTIONS.verify;
  const subject = `Your Relay verification code: ${code}`;
  const text = [
    'Your Relay verification code is:',
    '',
    code,
    '',
    `Enter it in Relay to ${action}. It expires in ten minutes.`,
    '',
    "If you didn't ask for this code, you can ignore this email.",
    '',
    'Relay is an open-source WhatsApp bridge: https://github.com/viaanshetty3-debug/relay-whatsapp-mcp',
  ].join('\n');
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2125">
<div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<p style="margin:0 0 12px;font-size:16px">Your Relay verification code is:</p>
<p style="margin:0 0 20px;font-size:34px;font-weight:700;letter-spacing:6px;font-family:SFMono-Regular,Menlo,Consolas,monospace">${code}</p>
<p style="margin:0 0 16px;font-size:15px">Enter it in Relay to ${action}. It expires in ten minutes.</p>
<p style="margin:0;font-size:13px;color:#5f6b76">If you didn't ask for this code, you can ignore this email.</p>
<p style="margin:20px 0 0;font-size:12px;color:#5f6b76">Relay is an <a href="https://github.com/viaanshetty3-debug/relay-whatsapp-mcp" style="color:#5f6b76">open-source WhatsApp bridge</a>.</p>
</div></body></html>`;
  return { subject, text, html };
}
