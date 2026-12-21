// A free Cloudflare quick tunnel to the ChatGPT door: gives Relay a public https:// address with no
// account, domain or server. It uses Cloudflare's official `cloudflared` program: one already on the
// PATH, or a copy Relay downloads from Cloudflare's GitHub releases (only when you click "Turn on").
// On macOS the download must carry Cloudflare's code signature (team 68WVV388M8) or it is refused.
//
// Quick-tunnel addresses change each time the tunnel restarts, so ChatGPT has to be pointed at the
// new address after a restart. A stable address of your own (ngrok, Tailscale Funnel, a server)
// can be used instead.
import { spawn, execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const CLOUDFLARE_TEAM = '68WVV388M8';
// The tunnel's own address; never api.trycloudflare.com, which cloudflared names in its error messages.
export const TUNNEL_URL = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com(?![\w.-]*\/)/;

// The official release file for this computer, or null when Cloudflare doesn't publish one.
export function releaseAsset(platform = process.platform, arch = process.arch) {
  const map = {
    darwin: { arm64: 'cloudflared-darwin-arm64.tgz', x64: 'cloudflared-darwin-amd64.tgz' },
    linux: { x64: 'cloudflared-linux-amd64', arm64: 'cloudflared-linux-arm64', arm: 'cloudflared-linux-arm', ia32: 'cloudflared-linux-386' },
    win32: { x64: 'cloudflared-windows-amd64.exe', ia32: 'cloudflared-windows-386.exe', arm64: 'cloudflared-windows-amd64.exe' },
  };
  return map[platform]?.[arch] || null;
}
const exe = (platform = process.platform) => platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

export class Tunnel extends EventEmitter {
  constructor({ dir, port, platform = process.platform, arch = process.arch, env = process.env, spawnImpl = spawn, fetchImpl = fetch, verify } = {}) {
    super();
    Object.assign(this, { dir, port, platform, arch, env, spawnImpl, fetchImpl });
    this.verifyImpl = verify || (path => this.verifySignature(path));
    this.state = 'off'; this.url = null; this.error = null; this.child = null;
  }
  status() { return { state: this.state, url: this.url, error: this.error, installed: Boolean(this.find()), canInstall: Boolean(releaseAsset(this.platform, this.arch)) }; }
  set(state, extra = {}) { Object.assign(this, { state, error: null, ...extra }); this.emit('change', this.status()); }

  ownCopy() { return join(this.dir, 'bin', exe(this.platform)); }
  pidFile() { return join(this.dir, 'bin', 'cloudflared.pid'); }
  // A tunnel left behind by a Relay that crashed: stop it before starting a new one.
  async stopLeftover() {
    let pid; try { pid = Number(readFileSync(this.pidFile(), 'utf8')); } catch { return; }
    rmSync(this.pidFile(), { force: true });
    if (!Number.isInteger(pid) || pid <= 1 || this.platform === 'win32') return;
    try { const { stdout } = await run('ps', ['-p', String(pid), '-o', 'comm=']); if (/cloudflared/.test(stdout)) process.kill(pid); } catch {}
  }
  find() {
    if (this.env.RELAY_CLOUDFLARED && existsSync(this.env.RELAY_CLOUDFLARED)) return this.env.RELAY_CLOUDFLARED;
    for (const folder of String(this.env.PATH || '').split(delimiter)) { if (!folder) continue; const p = join(folder, exe(this.platform)); if (existsSync(p)) return p; }
    return existsSync(this.ownCopy()) ? this.ownCopy() : null;
  }

  async verifySignature(path) {
    if (this.platform !== 'darwin') return; // Linux and Windows releases are fetched over HTTPS from Cloudflare's GitHub only.
    try { await run('codesign', ['--verify', '--strict', `-R=anchor apple generic and certificate leaf[subject.OU] = "${CLOUDFLARE_TEAM}"`, path]); }
    catch { throw new Error('The downloaded cloudflared is not signed by Cloudflare, so Relay deleted it.'); }
  }

  async install() {
    const asset = releaseAsset(this.platform, this.arch);
    if (!asset) throw new Error('Cloudflare does not publish cloudflared for this computer. Use your own public address instead.');
    const folder = join(this.dir, 'bin'); mkdirSync(folder, { recursive: true, mode: 0o700 });
    const res = await this.fetchImpl(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`, { redirect: 'follow' });
    const host = res.url ? new URL(res.url).hostname : '';
    if (!res.ok || !(host === 'github.com' || host.endsWith('.githubusercontent.com'))) throw new Error(`Couldn't download cloudflared (${res.status || 'network error'}).`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length < 1_000_000 || bytes.length > 200_000_000) throw new Error('The cloudflared download looks wrong. Try again later.');
    const target = this.ownCopy(), temp = target + '.download';
    rmSync(temp, { force: true, recursive: true });
    if (asset.endsWith('.tgz')) {
      mkdirSync(temp, { recursive: true }); const archive = join(temp, 'cf.tgz'); writeFileSync(archive, bytes);
      await run('tar', ['-xzf', archive, '-C', temp]);
      const inner = join(temp, 'cloudflared'); if (!existsSync(inner)) throw new Error('The cloudflared download looks wrong. Try again later.');
      try { await this.verifyImpl(inner); } catch (e) { rmSync(temp, { force: true, recursive: true }); throw e; }
      chmodSync(inner, 0o755); renameSync(inner, target); rmSync(temp, { force: true, recursive: true });
    } else {
      writeFileSync(temp, bytes, { mode: 0o755 });
      try { await this.verifyImpl(temp); } catch (e) { rmSync(temp, { force: true }); throw e; }
      renameSync(temp, target);
    }
    this.emit('change', this.status());
    return target;
  }

  async start() {
    if (this.child) return this.status();
    this.set('starting', { url: null });
    let bin = this.find();
    try { if (!bin) { this.set('installing'); bin = await this.install(); this.set('starting'); } }
    catch (e) { this.set('error', { error: e.message }); return this.status(); }
    await this.stopLeftover();
    const child = this.spawnImpl(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    if (child.pid) try { mkdirSync(join(this.dir, 'bin'), { recursive: true, mode: 0o700 }); writeFileSync(this.pidFile(), String(child.pid)); } catch {}
    const timer = setTimeout(() => { if (this.child === child && !this.url) { this.set('error', { error: 'The tunnel did not start within 60 seconds. Check your internet connection and try again.' }); child.kill(); } }, 60000);
    timer.unref?.();
    const read = chunk => {
      const m = String(chunk).match(TUNNEL_URL);
      if (m && this.child === child && this.url !== m[0]) { clearTimeout(timer); this.set('on', { url: m[0] }); this.emit('url', m[0]); }
    };
    child.stdout?.on('data', read); child.stderr?.on('data', read);
    child.on('error', e => { clearTimeout(timer); if (this.child === child) { this.child = null; this.set('error', { url: null, error: 'cloudflared could not start: ' + e.message }); this.emit('url', null); } });
    child.on('exit', () => {
      clearTimeout(timer); rmSync(this.pidFile(), { force: true });
      if (this.child !== child) return;
      this.child = null;
      if (this.state !== 'off') { this.set('error', { url: null, error: this.error || 'The tunnel stopped. Turn it on again to get a new address.' }); this.emit('url', null); }
    });
    return this.status();
  }

  stop() {
    const child = this.child; this.child = null;
    this.set('off', { url: null }); this.emit('url', null);
    child?.kill();
    return this.status();
  }
}
