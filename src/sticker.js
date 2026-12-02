// WhatsApp stickers are 512×512 WebP images (animated ones too). A WebP is sent as it is; any other picture,
// GIF or short video is converted with ffmpeg: fitted inside 512×512 on a transparent background, animated
// stickers at most 6 seconds at 15 frames a second, and recompressed until WhatsApp's size limits are met.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const STICKER_LIMIT = { still: 100 * 1024, animated: 500 * 1024 };

function run(command, args, timeout = 120000) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stderr.on('data', d => { error += d; if (error.length > 4000) error = error.slice(-4000); });
    child.on('error', e => { clearTimeout(timer); fail(e.code === 'ENOENT' ? new Error('ffmpeg is needed to turn pictures into stickers. Run Enable Media Analysis.command (or install ffmpeg), or send a .webp sticker.') : e); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? done() : fail(new Error('Could not make a sticker from that file: ' + (error.trim().split('\n').pop() || 'ffmpeg failed'))); });
  });
}

// input: a Buffer or the path of a private upload Relay owns. Returns a WebP Buffer.
export async function makeSticker(input, { mimeType, ffmpeg = 'ffmpeg', dir }) {
  if (mimeType === 'image/webp') return Buffer.isBuffer(input) ? input : readFileSync(input);
  if (!/^(image|video)\//.test(mimeType)) throw new Error('A sticker must be made from a picture, GIF or short video');
  const animated = mimeType === 'image/gif' || mimeType.startsWith('video/');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = resolve(dir, randomUUID()), source = Buffer.isBuffer(input) ? base + '.in' : input, out = base + '.webp';
  try {
    if (Buffer.isBuffer(input)) writeFileSync(source, input, { mode: 0o600 });
    const fit = 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
    for (const quality of animated ? [70, 45, 25] : [80, 55, 30]) {
      await run(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-i', source, ...(animated ? ['-t', '6', '-vf', 'fps=15,' + fit, '-loop', '0'] : ['-frames:v', '1', '-vf', fit]),
        '-an', '-c:v', 'libwebp', '-q:v', String(quality), '-compression_level', '6', out]);
      if (!existsSync(out)) throw new Error('Could not make a sticker from that file');
      const webp = readFileSync(out);
      if (webp.length <= (animated ? STICKER_LIMIT.animated : STICKER_LIMIT.still)) return webp;
    }
    throw new Error('That file is too detailed to fit WhatsApp\'s sticker size limit; try a simpler or shorter one.');
  } finally {
    for (const f of [Buffer.isBuffer(input) ? source : null, out]) if (f) try { rmSync(f, { force: true }); } catch {}
  }
}
