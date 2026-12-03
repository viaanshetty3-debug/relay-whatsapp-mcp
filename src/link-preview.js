// Link previews (title, description and a small picture under a link), built without letting a message turn
// the bridge into a way to reach private addresses. An AI chooses the text of a message, so the link in it may
// point anywhere: a home router, a cloud metadata address, a service on this computer. The preview's title would
// then go out over WhatsApp. So every connection, including each redirect, is checked at the moment it connects
// (no DNS tricks), only http/https on ports 80 and 443 are allowed, and size and time are capped.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const MAX_HTML = 512 * 1024, MAX_IMAGE = 3 * 1024 * 1024, TIMEOUT_MS = 5000, MAX_REDIRECTS = 3;

// True for addresses that must never be fetched: loopback, private networks, link-local, carrier NAT,
// multicast, documentation and reserved ranges, and IPv6 equivalents (including IPv4-mapped forms).
export function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51) || (a === 203 && b === 0) || (a === 192 && b === 88);
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(lower)) {
      const [hi, lo] = lower.slice(7).split(':').map(h => parseInt(h, 16));
      return isPrivateAddress([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
    }
    return lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower)
      || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8') || lower.startsWith('100:');
  }
  return true;
}

// dns.lookup replacement used at connect time: refuses the connection if any address is private.
export function guardedLookup(lookup = dns.lookup) {
  return (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: options?.family || 4 }];
      if (!list.length || list.some(a => isPrivateAddress(a.address))) return callback(Object.assign(new Error('Refusing to fetch a private or local address'), { code: 'EPRIVATE' }));
      if (options?.all) return callback(null, list);
      callback(null, list[0].address, list[0].family);
    });
  };
}

// GET with the guard, manual redirects (each one checked again), a timeout and a size cap.
export async function safeGet(url, { maxBytes = MAX_HTML, timeout = TIMEOUT_MS, redirects = MAX_REDIRECTS, lookup = guardedLookup(), accept = '*/*' } = {}) {
  let target = new URL(url);
  for (let hop = 0; hop <= redirects; hop++) {
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Only http and https links get previews');
    if (target.port && !['80', '443'].includes(target.port)) throw new Error('Only the standard web ports get previews');
    if (target.username || target.password) throw new Error('Links with passwords get no preview');
    const host = target.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host)) throw new Error('Refusing to fetch a private or local address');
    const response = await new Promise((resolve, reject) => {
      const request = (target.protocol === 'https:' ? https : http).get(target, {
        lookup, timeout, headers: { 'user-agent': 'Mozilla/5.0 (compatible; RelayLinkPreview/1.0)', accept, 'accept-language': 'en' },
      }, resolve);
      request.on('timeout', () => request.destroy(new Error('Preview timed out')));
      request.on('error', reject);
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.resume();
      target = new URL(response.headers.location, target);
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) { response.resume(); throw new Error('Preview fetch failed (' + response.statusCode + ')'); }
    const chunks = []; let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maxBytes) { response.destroy(); if (chunks.length) break; throw new Error('Too large for a preview'); }
      chunks.push(chunk);
    }
    return { url: target.href, type: String(response.headers['content-type'] || ''), body: Buffer.concat(chunks) };
  }
  throw new Error('Too many redirects');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = s => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENTITIES[e.toLowerCase()] ?? m;
}).replace(/\s+/g, ' ').trim();

// Title, description and image from a page's Open Graph / Twitter / standard tags.
export function parsePreview(html, base) {
  const head = String(html).slice(0, MAX_HTML);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1]?.toLowerCase();
    const value = (tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (key && value !== undefined && !(key in meta)) meta[key] = decode(value);
  }
  const title = meta['og:title'] || meta['twitter:title'] || decode((head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  const description = meta['og:description'] || meta['twitter:description'] || meta.description || '';
  let image = meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || '';
  try { image = image ? new URL(image, base).href : ''; } catch { image = ''; }
  return { title: title.slice(0, 300), description: description.slice(0, 600), image };
}

export const firstUrl = text => (String(text).match(/\bhttps?:\/\/[^\s<>"']+/i) || [])[0]?.replace(/[).,!?;:'"\]]+$/, '');

// The preview WhatsApp shows under a link, or undefined (the message is then sent without one).
export async function linkPreview(text, { thumbnail, get = safeGet } = {}) {
  const url = firstUrl(text);
  if (!url) return undefined;
  try {
    const page = await get(url, { accept: 'text/html,application/xhtml+xml' });
    if (!/html/i.test(page.type)) return undefined;
    const info = parsePreview(page.body.toString('utf8'), page.url);
    if (!info.title) return undefined;
    let jpegThumbnail;
    if (info.image && thumbnail) {
      try {
        const picture = await get(info.image, { maxBytes: MAX_IMAGE, accept: 'image/*' });
        if (/^image\//i.test(picture.type)) jpegThumbnail = (await thumbnail(picture.body))?.buffer;
      } catch {}
    }
    return { 'canonical-url': page.url, 'matched-text': url, title: info.title, description: info.description, ...(jpegThumbnail ? { jpegThumbnail } : {}) };
  } catch { return undefined; }
}
