# Relay

**Your WhatsApp, as 71 MCP tools for Claude and ChatGPT: self-hosted, failover-ready, and free to run.**

[![CI](https://github.com/viaanshetty3-debug/relay-whatsapp-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/viaanshetty3-debug/relay-whatsapp-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js ≥ 22.13](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey.svg)](#auto-start-on-login)
[![MCP tools](https://img.shields.io/badge/MCP%20tools-71-8A2BE2.svg)](#tool-reference)
[![Security policy](https://img.shields.io/badge/security-policy-green.svg)](SECURITY.md)
[![npm](https://img.shields.io/npm/v/relay-whatsapp-mcp.svg)](https://www.npmjs.com/package/relay-whatsapp-mcp)
[![Relay MCP server on Glama](https://glama.ai/mcp/servers/viaanshetty3-debug/relay-whatsapp-mcp/badges/score.svg)](https://glama.ai/mcp/servers/viaanshetty3-debug/relay-whatsapp-mcp)

<p align="center"><img src="https://raw.githubusercontent.com/viaanshetty3-debug/relay-whatsapp-mcp/main/docs/claude-reads-whatsapp.png" alt="Asked &quot;What did I miss on WhatsApp? Is there anything I need to reply to?&quot;, Claude uses Relay's list_chats and get_messages tools and answers: two chats need a reply (Alex wants the project notes; the Weekend crew group is waiting for you to confirm Saturday at 10), one needs nothing, and it has not sent anything." width="760"></p>
<p align="center"><sub>A real Claude answer through Relay, using the sample chats from <code>npx relay-whatsapp-mcp demo</code>. Claude reads; it only sends when you ask.</sub></p>

<p align="center"><a href="https://viaanshetty3-debug.github.io/relay-whatsapp-mcp/try/"><strong>▶ Try the dashboard in your browser</strong></a><br><sub>Sample chats, no sign-in, nothing to install. Nothing is sent.</sub></p>

<p align="center"><img src="https://raw.githubusercontent.com/viaanshetty3-debug/relay-whatsapp-mcp/main/docs/dashboard-demo.gif" alt="The Relay dashboard in demo mode: an inbox of sample chats, opening a conversation, sending a reply, and adding a second WhatsApp profile called Work." width="820"></p>
<p align="center"><sub>Demo mode with sample chats (<code>npx relay-whatsapp-mcp demo</code>). Your real chats never leave your computer.</sub></p>

<p align="center"><img src="https://raw.githubusercontent.com/viaanshetty3-debug/relay-whatsapp-mcp/main/docs/voice-library-demo.gif" alt="The voice library: search French, download a voice with one click, play a sample and choose it for voice notes" width="760"></p>
<p align="center"><sub>Voice library: 183 voices in 53 languages, one click to download, test and use. Recorded in demo mode.</sub></p>

**Ask your AI things like:**
- *"What did I miss in the family group today? Summarise it in three lines."*
- *"What did I miss since this morning?"* (`inbox_digest`)
- *"Find the address Sam sent me last month."*
- *"What did Raj say in the class group this week?"*
- *"Transcribe the voice note from Priya and draft a reply. Don't send it yet."*
- *"Check my Work WhatsApp for anything urgent."*
- *"Reply to Mum with a short voice note in French."* (voices in 53 languages, downloaded with one click)

**Why people use it:** free and self-hosted, speaks and transcribes voice notes on your own computer, works with Claude and ChatGPT, several WhatsApp accounts in one place, nothing sent without you asking, and a standby that takes over in seconds if your computer sleeps.

**[💬 Ask Relay AI (Free Live Assistant)](https://relay-docs-ai.viaan-mcp.workers.dev)**: a help page with a searchable troubleshooting guide and an AI chat sidebar for questions about setup, failover, the tools or security. It's free, with no login or key, and each visitor's chat stays private in their own browser. Answers come from these docs via Google Gemini and can be wrong. If Gemini isn't available, it answers from a docs search instead.

## Contents

- [Quickstart with npx](#quickstart-with-npx)
- [Why Relay](#why-relay)
- [5-minute quickstart](#5-minute-quickstart)
- [Tool reference](#tool-reference)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)
- [Development](#development)
- [Verified end to end](#verified-end-to-end)
- [Limits and honest caveats](#limits-and-honest-caveats)
- [Relay on Glama](#relay-on-glama)
- [Contributors](#contributors)
- [License](#license)

## Quickstart with npx

Use [Node.js 22.13 or later](https://nodejs.org). On its first run, `npx` may download Relay.

| Try sample chats | Connect your WhatsApp |
| --- | --- |
| [Watch the sample inbox](docs/dashboard-demo.gif) without an account, or launch the practice dashboard with `npx relay-whatsapp-mcp demo`. | Run `npx relay-whatsapp-mcp` to start your own dashboard, then follow the connection steps below. |

**Practice dashboard.** Look for `WhatsApp AI Bridge — DEMO` in the terminal and open the printed dashboard address (normally <http://127.0.0.1:8787>). On a fresh profile, the interactive demo shows Relay’s account screen before the sample inbox. It uses pretend WhatsApp data and needs no WhatsApp account or phone scan. Press **Ctrl+C** in the terminal to stop the demo before starting the real dashboard.

**Optional setup check.** Before starting your own dashboard, run `npx relay-whatsapp-mcp doctor --offline` to check local settings. If the setup file is missing, it exits with status 1 and suggests `npx relay-whatsapp-mcp setup`. Accept the defaults for a local-only setup and repeat the check. Status 0 means the local settings passed. Once Relay is running, use `npx relay-whatsapp-mcp doctor` to diagnose connectivity.

**Connect your WhatsApp**

1. Your browser opens <http://127.0.0.1:8787>. **Create your account** with Google, GitHub or email.
2. Click **Connect WhatsApp** and scan the QR code from your phone: **WhatsApp → Settings → Linked devices → Link a device**.
3. Open **Connections** and click **Add to Claude Desktop**, **Add to Claude Code** or **Add to Cursor**. This adds Relay to that app's settings for you.
4. **Quit and reopen Claude** (Cursor picks it up by itself). Ask it "List my recent WhatsApp chats". From now on the app starts Relay in the background whenever it needs it; you don't have to start it yourself.

Prefer the terminal for step 3? Run `npx relay-whatsapp-mcp connect` instead (it sets up every one of those apps it finds). For Cursor's one-click button, see [Connect Cursor](#connect-cursor); for ChatGPT, see [Connect ChatGPT](#connect-chatgpt).

<details><summary>Prefer to set it up by hand?</summary>

Claude Code: `claude mcp add whatsapp -- npx -y relay-whatsapp-mcp mcp`. Claude Desktop, in `claude_desktop_config.json`:

```json
{ "mcpServers": { "whatsapp": { "command": "npx", "args": ["-y", "relay-whatsapp-mcp", "mcp"] } } }
```

Cursor: the same block in `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).
</details>

Run `npx relay-whatsapp-mcp help` to list all commands. Your private files (`.env`, the WhatsApp session, data) live in `~/.relay-whatsapp-mcp`, never inside npm's folders; set `RELAY_HOME` to change that. If Claude Desktop reports that `npx` was not found, put the full path from `which npx` (`where npx` on Windows) in `"command"`. To run Relay at login, install it permanently with `npm install -g relay-whatsapp-mcp`, then run `relay-whatsapp-mcp autostart`. The optional Cloudflare relay (Claude on your phone, failover) is deployed from a clone: see the [5-minute quickstart](#5-minute-quickstart).

### Automatic updates for a running bridge

Add `RELAY_AUTO_UPDATE=true` to Relay’s `.env` and restart once using `relay-whatsapp-mcp start`, `npm start`, or Relay’s background service. Install a release that includes the updater first if you’re on an older version. If you use a hosted relay, run the bridge and remote agent together with `relay-whatsapp-mcp service` or `autostart` to update both together.

Relay checks npm in the background for compatible stable releases. It downloads the new version alongside the running copy, waits for active work to finish, and briefly restarts the bridge while keeping your WhatsApp session and data. If the new version fails to start, Relay resumes the previous release. A saved update that is only slow to start (for example, while the computer is still starting up) is tried again, and is dropped only after three failed starts in a row. Updates stay within the current major version (2.x) unless you also add `RELAY_AUTO_UPDATE_MAJOR=true`. Version pins and manually managed paths keep their usual behavior unless you enable updates. Container deployments still use their image update process. Restart your MCP client to pick up newly added tools. With a hosted relay, the primary device sends it the new tool list, so the relay does not need redeploying for new tools.

Most releases are automatic: a changelog entry titled “Baileys X → Y (automatic)” only updates the WhatsApp library after all tests pass and adds no new features. Feature changes are listed under their own changelog entries.

<p align="center"><img src="https://raw.githubusercontent.com/viaanshetty3-debug/relay-whatsapp-mcp/main/docs/failover-demo.gif" alt="Terminal recording: a client lists WhatsApp chats; the primary bridge is frozen like a closed laptop lid; the standby takes over 5.3 s later and answers in 5.8 s; a message is sent once with zero duplicates; the primary comes back." width="760"></p>
<p align="center"><sub>A real run on Cloudflare's free plan with two demo bridges (fake chats), replayed from the recorded terminal output; the waiting part is sped up 2×. The client calls Relay through the same doorway Claude uses.</sub></p>

Relay links your own WhatsApp account as a **linked device** (like WhatsApp Web) on a computer you control and exposes it to AI assistants through the [Model Context Protocol](https://modelcontextprotocol.io). Ask Claude to summarise a group chat, find the address a friend sent last month, transcribe a voice note, or draft and send a reply. It acts only when you ask it to.

```
   ┌──────────┐                 ┌──────────┐
   │ ChatGPT  │                 │  Claude  │   claude.ai · Desktop · Code · mobile
   └────┬─────┘                 └────┬─────┘
        │ owner sign-in               │ x-api-key
        │                    ┌────────▼──────────┐
        │                    │ Cloudflare doorway│  claude-proxy/ (free Worker)
        │                    └────────┬──────────┘
        │                             │ client key
   ┌────▼─────────────────────────────▼──────────┐
   │            Relay  (relay-worker/)            │  owner-only MCP endpoint
   │  queue encrypted at rest · AES-256-GCM       │  Worker + D1 (free tier)
   └───────────────┬────────────────┬─────────────┘
       outbound    │ long poll      │ long poll    outbound only:
       HTTPS only  │                │              no open ports at home
   ┌───────────────▼─────┐   ┌──────▼──────────────────┐
   │  Primary bridge     │   │  Standby bridge         │
   │  macOS·Linux·Windows│   │  macOS·Linux·Windows    │
   │  WhatsApp linked    │   │  (optional) its own     │
   │  device #1          │   │  linked device #2       │
   └─────────────────────┘   └─────────────────────────┘
         WhatsApp keys and message history never leave these machines
```

You don't need the hosted part: a single bridge with Claude Desktop or Claude Code on the same computer works with no hosting at all.

---

## Why Relay

### 71 WhatsApp tools, not just "send a message"
Read and search history, follow live events with a durable cursor, download and **analyse attachments of any size** (local transcription, PDF/OCR, video frames, optional local vision), send and reply, edit, delete, react, forward, polls, drafts, scheduled messages, groups and presence. [Full reference ↓](#tool-reference)

### Failover in about 4–6 seconds, never sending twice
- Run an optional **standby** bridge on a second computer. If the primary sleeps or loses its connection, the standby starts serving after about **4–6 seconds** of silence (about 7–9 s with the free-tier setting), then steps back when the primary returns.
- **Reads in progress are handed over.** If a device goes silent in the middle of a read-only request, the relay re-queues that request for the other device.
- **Writes are never re-queued or retried automatically** (send, edit, delete, react, groups and so on). Each queued request is claimed by exactly one device (an atomic `UPDATE … WHERE status='queued'`). A write that times out is reported as *may have executed*, with an instruction to check the chat instead of retrying. `send_message` also accepts a `requestId`, so a retry with the same ID is de-duplicated, and an interrupted scheduled send is marked *uncertain* rather than re-sent.

### Built-in defences against indirect prompt injection
Incoming WhatsApp content is written by other people, so Relay treats it as **data, never instructions**:
- Every MCP server Relay exposes (local, remote and relay) carries server instructions saying that message text, attachments and contact names are untrusted and must not be followed as instructions.
- Attachment and analysis results are labelled as untrusted content.
- Writes happen only through explicit, schema-validated tool calls. `READ_ONLY=true` turns off every outgoing action, and `ALLOWED_CHATS` limits which chats the AI can see at all.
- Reading never sends read receipts, so an AI browsing your chats doesn't reveal that you've seen them.
- **Send approval**, on by default: nothing your AI sends goes out until you press Send (see below).

These measures reduce the risk; they can't make a language model immune to manipulation. See [SECURITY.md](SECURITY.md).

### Cross-platform, runs on free tiers
- The bridge is plain Node.js, so it runs on **macOS, Linux and Windows**. It also runs on Android (Termux) as an experimental option.
- **Auto-start** templates for launchd, systemd and Task Scheduler, installed with one command.
- No AI API key, no subscription and no per-message fees. The relay and the Claude doorway both run on Cloudflare's **free** Workers and D1 plans. See [free-tier budget](#free-tier-budget) for the numbers.

---

## 5-minute quickstart

**You need:** Node.js 22.13+ and WhatsApp on your phone.

```sh
git clone https://github.com/viaanshetty3-debug/relay-whatsapp-mcp.git && cd relay-whatsapp-mcp
npm install
npm run setup
```

`npm run setup` (macOS, Linux and Windows):
1. generates strong random keys (32 bytes each, from `crypto.randomBytes`),
2. asks for your relay and Cloudflare doorway URLs. **Both are optional**: press Enter to stay local-only,
3. writes a private `.env` (and, if you use them, `relay-worker/.secrets.json` and `claude-proxy/.secrets.json` for deploying),
4. prints **ready-to-paste configs** for Claude Desktop, Claude Code and ChatGPT.

Then link WhatsApp:

```sh
npm start
```

Open <http://127.0.0.1:8787> and **create your account** (see [Dashboard sign-in](#dashboard-sign-in)). Then choose **Connect WhatsApp**, and on your phone go to **WhatsApp → Settings → Linked devices → Link a device** and scan the QR code. Paste the printed config into your AI client and ask it:

> Check my WhatsApp connection and list my 3 most recent chats. Don't send anything.

To see your configs again later: `npm run setup -- --print`. If anything seems off, run **`npm run doctor`**. In a few seconds it checks Node, your `.env`, the bridge and WhatsApp session, the relay and the Claude doorway, and says what to fix.

### Several WhatsApp profiles

One Relay can hold up to 10 WhatsApp accounts, for example personal and work. In the dashboard, open the profile menu next to the connection status and choose **＋ Add another WhatsApp…**, name it, and scan the QR code with that phone. Switch between profiles from the same menu, and use **⋯** to rename or remove one.

- Each profile is its own linked device with its own folder (`data/profiles/<id>/`): login, messages and media are never shared. The first profile ("Main") keeps the original data folder, so existing installs need no migration.
- **One AI connection reaches all of them.** Every tool takes an optional `profile` (a name or id), and `list_profiles` shows what's linked. Without `profile`, tools use Main. For example: *"Check my Work WhatsApp for anything urgent."*
- Removing a profile unlinks Relay from that WhatsApp account and deletes its synced data from this computer; the phone keeps everything. Main can be renamed but not removed.

### Dashboard sign-in

The sign-in page has two tabs, **Sign in** and **Create account**. Both work in two ways:

- **With Google, Microsoft, GitHub or Facebook** (whichever are set up): one click, with no form, phone number or emailed code. Relay takes your name and verified email from the provider. The first time, you choose a **passcode** (at least 8 characters). After that the provider button proves who you are and the passcode opens your chats.
- **With your email:**
  1. Enter your **full name, country, phone number** (with its country code) and **email**.
  2. Choose a **strong password**: 10+ characters with upper and lower case, a number and a symbol. It can't contain your name or email, and the form shows each rule as you type.
  3. Relay emails a **6-digit code** to confirm your email. Enter it, and you're in.

**Already made an account on another computer?** Use the **Sign in** tab the same way you created it. If you turned on [account sync](#use-an-account-on-another-computer-optional) there, your settings come along: with email and password directly, or with the provider button followed by **I already use this account on another computer** and your passcode.

**The page locks itself after 15 minutes without use** and asks for your password or passcode again. This applies to every account.

**Forgot password?** (or **Forgot passcode?**) emails a code to set a new one.

- **Who can create an account:** a local bridge only allows sign-up from the computer it runs on. A hosted bridge (`PUBLIC_URL`) also asks for the owner token, so a stranger can't claim it.
- **Nothing to set up:** codes are emailed, and the sign-in buttons run, through the shared **Relay Accounts** service (`accounts-worker/`, a Cloudflare Worker). It sees only the email address, the code and which provider you used, never your password. Unless you turn on account sync (below), it stores no accounts and your account lives only on your bridge. The service sends your bridge back a short-lived Ed25519-signed answer, which the bridge checks with a public key built into Relay. In demo mode, codes are shown on screen.
- **Running it all yourself:** set `SMTP_URL` (any SMTP server) to send codes yourself, and/or add your own `*_CLIENT_ID` and `*_CLIENT_SECRET` for each provider with the redirect URL `http://localhost:8787/auth/callback/<google|microsoft|github|facebook>` (or your `PUBLIC_URL`). `RELAY_ACCOUNTS_URL=off` turns the shared service off completely.
- **Which sign-ins count:** a provider signs you in to an account only if it's linked to that account or reports the same verified email. Microsoft emails count as verified only for personal accounts.
- **Security:** passwords are stored with scrypt. Sessions are HttpOnly cookies that last 30 days, and resetting the password signs out every other session. Ten wrong passwords lock sign-in for 15 minutes, and five wrong codes void a code.
- **The owner token still exists** for local MCP clients and adapters, and as a recovery sign-in under **Use the owner token instead**. AI clients connecting with OAuth (such as ChatGPT) are approved by the signed-in account.

### Several accounts on one computer

One computer can hold up to five Relay accounts, for example **Business** and **Private**. Each account has its own WhatsApp profiles, messages, encryption key, owner token and AI-app approvals, in its own folder (`data/accounts/<id>/`; the first account keeps using `data/`). Nothing in one account can be read from another.

- **Add one:** in the dashboard's account menu (bottom left) choose **Use another account…**, then use the **Sign in** or **Create account** tab. Each account needs its own email.
- **Switch:** pick the account in the same menu. A browser can stay signed in to several accounts; **Sign out** signs out of the one in front.
- **Claude:** **Add to Claude Desktop** adds the account in front. The first account appears in Claude as `whatsapp`, and further ones as `whatsapp-<email>`, so Claude can use both and you can say which one you mean.
- **ChatGPT and other OAuth clients:** an approval belongs to the account that was in front when you approved it, and the client reaches only that account's WhatsApp.
- **Remove one:** **Connections → This account → Remove this account from this computer** (asks for its password or passcode). The first account can't be removed this way.
- The optional Cloudflare relay ([Use it from anywhere](#use-it-from-anywhere-optional)) serves the first account only.

### Use an account on another computer (optional)

Off by default. In **Connections → Use this account on other computers**, enter your password and the 6-digit code Relay emails you. For an account made with Google, GitHub and so on, the passcode goes where the password would. After that, signing in to Relay on another computer with the same email and password brings the account there.

| | |
| --- | --- |
| **What travels** | Your name (and country and phone number, if you gave them), the names of your WhatsApp profiles, and which AI apps you set up. |
| **What never travels** | Your password, the WhatsApp link itself, messages, contacts, media, and AI-app tokens. |

- **Each computer links WhatsApp once.** WhatsApp's link can't be copied between computers (copying it breaks the link on both), so the new computer shows a short checklist: scan a QR code for each profile, and click **Add to Claude Desktop** again. ChatGPT connectors live in your ChatGPT account and point at one bridge's address, so they don't move by themselves.
- **The service can't read it.** Relay makes two keys from your password on your computer. One proves who you are to the Relay Accounts service, which keeps only a hash of it. The other encrypts the synced copy and never leaves your computers. See [SECURITY.md](SECURITY.md) for the limits of this.
- **Changes** to profile names travel both ways. A profile removed on one computer stays linked on the others until you remove it there too.
- **Password changes:** resetting your password on a computer that has the account re-locks the synced copy with the new password. If you forget the password and no computer still has the account, the synced copy can't be opened; turn sync on again from a new account with the same email to replace it.
- **Turning it off** deletes the service's copy. `RELAY_ACCOUNTS_URL=off` disables it, and when it is off or you have no account on this computer with the email you typed, a failed sign-in is all that happens.
- When this is available, signing in with an email that has no account on this computer asks the service whether a synced account exists for it. That request carries the email address and a key derived from the password you typed, never the password.

### Keep it running

```sh
npm run service       # bridge (+ relay agent, if configured), restarts automatically if it crashes
```

### Auto-start on login

```sh
npm run autostart                   # install and start
npm run autostart -- --dry-run      # preview what will be installed
npm run autostart -- --uninstall    # remove
```

| Platform | Mechanism | Template |
| --- | --- | --- |
| macOS | launchd user agent | [`scripts/macos/whatsapp-relay.plist`](scripts/macos/whatsapp-relay.plist) |
| Linux | systemd user service | [`scripts/linux/whatsapp-relay.service`](scripts/linux/whatsapp-relay.service) (`sudo loginctl enable-linger $USER` makes it start at boot without logging in) |
| Windows | Task Scheduler, at logon, no admin needed | [`scripts/windows/install-autostart.ps1`](scripts/windows/install-autostart.ps1) |

Each template has instructions for installing it by hand at the top. Logs go to `data/service.log` on macOS and Windows, and `journalctl --user -u whatsapp-relay` on Linux.

### Use it from anywhere (optional)

1. **Deploy the relay** (free Worker + D1):
   ```sh
   cd relay-worker
   npx wrangler login
   npx wrangler d1 create whatsapp-relay   # paste the printed database_id into wrangler.toml
   npx wrangler deploy                     # prints https://whatsapp-relay.<you>.workers.dev
   ```
   Run `npm run setup` in the repo root and give it that address. It writes `relay-worker/.secrets.json`; upload it with `cd relay-worker && npx wrangler secret bulk .secrets.json`. Later redeploys can use `npm run deploy`, which does both.
2. **Deploy the Claude doorway** (free):
   ```sh
   cd claude-proxy
   npx wrangler login
   npm run deploy        # wrangler deploy + upload .secrets.json
   ```
   Its `wrangler.toml` links it straight to the `whatsapp-relay` Worker with a service binding: Cloudflare doesn't let one Worker call another on the same account by its public URL. If your relay is hosted elsewhere, delete the `[[services]]` block. Add the resulting `https://whatsapp-claude.<you>.workers.dev` address as `CLAUDE_DOORWAY_URL` in `.env`, then run `npm run setup -- --print`.
3. In **claude.ai → Settings → Connectors → Add custom connector**, use the printed URL, choose *No sign-in*, and add the request header `x-api-key`.

### Connect Cursor

<a href="https://cursor.com/install-mcp?name=whatsapp&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInJlbGF5LXdoYXRzYXBwLW1jcCIsIm1jcCJdfQ%3D%3D"><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Add Relay to Cursor" height="32"></a>

On some computers Cursor is called **Grok Build**. It is the same app and uses the same settings.

1. Run `npx relay-whatsapp-mcp` once, create your account and link WhatsApp (steps 1–2 of the [Quickstart](#quickstart-with-npx)).
2. Add Relay to Cursor, whichever way is easiest:
   - **Dashboard:** Connections → **Add to Cursor**. Best choice: it writes full paths, so it works even when Cursor can't find `npx`.
   - **The button above:** Cursor asks you to confirm, then installs the server.
   - **Terminal:** `npx relay-whatsapp-mcp connect`.
   - **By hand:** put the JSON from [Prefer to set it up by hand?](#quickstart-with-npx) in `~/.cursor/mcp.json`.
3. In Cursor, open **Settings → MCP** (called *Tools & MCP* in some versions): **whatsapp** should be listed and switched on, with its tools.
4. Ask the agent *"What did I miss in the family group today?"*. Cursor asks before each tool call unless you allow it; for reading only, start Relay with `READ_ONLY=true`.

If Cursor shows the server as failing with "npx: command not found" or "spawn npx ENOENT", use the dashboard's **Add to Cursor**: Cursor, like other desktop apps, doesn't always load your terminal's `PATH`. Several WhatsApp accounts? Switch account in the dashboard and click **Add to Cursor** again: each account gets its own entry (`whatsapp`, `whatsapp-<account>`).

### Connect ChatGPT

**From the dashboard (no server needed):** open **Connections → ChatGPT** and click **Turn on ChatGPT access**.

1. Relay opens a separate, locked-down door for ChatGPT on a free Cloudflare address (a [quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)). The first time, it downloads Cloudflare's official `cloudflared` from Cloudflare's GitHub releases (on macOS it checks Cloudflare's code signature first). No Cloudflare account is needed.
2. Copy the address it shows (ending in `/mcp`).
3. In ChatGPT: **Settings → Apps & Connectors → Advanced settings**, turn on **Developer mode**, then **Create**. Name it *Relay*, paste the address and choose **OAuth**. (You need a ChatGPT plan that allows custom connectors, and menu names change from time to time.)
4. ChatGPT opens a page with a code. In Relay's dashboard, click **Approve** next to the same code.

What the door can and can't do: it serves only OAuth and `/mcp`. The dashboard, sign-in and account creation are never reachable through it, and nobody types a password on the public page. ChatGPT gets access only after you approve it in your dashboard; revoke it any time under **Connected AI clients**, or click **Turn off**.

The free address changes when Relay or your computer restarts. If ChatGPT stops reaching WhatsApp, open **Connections** and update the connector with the new address. For a permanent address, choose **Use my own https address instead** and point your own HTTPS address (ngrok, Tailscale Funnel or a server) at the door, `http://127.0.0.1:8788` by default (`CHATGPT_DOOR_PORT`).

<details><summary>On a hosted bridge with its own domain</summary>

If your bridge already runs on a server with its own domain, ChatGPT can connect to it directly over HTTPS and sign in with the bridge's built-in OAuth:

**You need:** a ChatGPT plan that allows custom connectors (check ChatGPT's settings; the free plan currently doesn't), and Relay on a public `https://` address: a server with a domain, set up with [deploy/SELF-HOST.md](deploy/SELF-HOST.md).

1. On the server, run `node scripts/self-host.mjs setup --domain relay.example.com --email you@example.com`, then `node scripts/self-host.mjs start`. Check that `https://relay.example.com/healthz` opens.
2. Open `https://relay.example.com`, create your account and click **Connect WhatsApp** to link it. Link each WhatsApp account on one bridge only: unlink it elsewhere first.
3. In ChatGPT: **Settings → Connectors** (custom connectors are usually under **Advanced** or **Developer mode**) → **Create**. Name it *Relay*, set the URL to `https://relay.example.com/mcp`, and choose **OAuth**.
4. ChatGPT opens Relay's approval page. Sign in with your Relay account and approve.
5. In a new chat, turn the Relay connector on and ask "List my recent WhatsApp chats".

Menu names in ChatGPT change from time to time; if they differ, look for "connectors" or "apps" in its settings.

</details>

### You approve every send

This is on by default; there is nothing to set up. If you run automations that must send without you, turn it off in the dashboard under **Send approvals**. Only you can change it there: no AI tool can.

Every tool that puts something in a chat waits for you: messages, files, voice notes, contacts, polls, events, forwards, scheduled messages, edits, reactions and business-message choices. Relay itself holds the send, so it can't go out any other way.

- **In your AI app:** Relay asks the app to show you a card with the person or group's name, their number and the exact text or file (name, type and size). A message too long for the card (about 4,000 characters) waits on the dashboard instead. The app draws the card and its buttons (often Accept and Decline): accepting sends it at once, and only then does your AI hear that it went. This works in local apps (Claude Desktop, Claude Code, Cursor and others that show MCP elicitation cards) and in apps on MCP protocol 2026-07-28, directly or through the hosted relay.
- **In ChatGPT:** Relay draws the card in the chat, with Send and Cancel. If you connected ChatGPT before Relay 2.3.0, press **Refresh** on Relay in ChatGPT's plugin settings once and start a new chat, so ChatGPT learns about the card.
- **On the dashboard:** apps that can't show a card wait for you on the Send approvals page, which has Send and Cancel buttons. If you press Send while the AI is still waiting, it is told the message was sent. If you press it later, Relay sends it then and your AI sees it in `wait_updates` (type `send_approval`).
- Each approval works once, sends exactly what you saw, and expires after 5 minutes. A different text, file or recipient needs a new approval.

Relay can't tell a person from a program that holds the owner token: anything with that token (your dashboard, the local adapter, your hosted relay's agent) counts as you, as it does for every owner setting. The AI only reaches its tools, and none of them can approve a send. Sends you make yourself on the dashboard don't need approval, and messages scheduled before you updated to 2.3.0 still go out.

If you use a standby device with a hosted relay, deploy the current `relay-worker`. While the main device is offline, a standby older than 2.3.0, or one where you turned send approval off, can then only read.

### Free-tier budget

Cloudflare's free plan currently allows **100,000 Worker requests** and **100,000 D1 rows written per day** (check [Cloudflare's pricing](https://developers.cloudflare.com/workers/platform/pricing/) for current limits).

| Setup | Requests/day (approx.) | Fits the free tier? |
| --- | --- | --- |
| One bridge, idle | ~37,000 (one 2-second long poll at a time) | ✅ |
| Primary + standby, default `RELAY_WATCH_MS=750` | ~37,000 + ~115,000 | ❌ over the request limit |
| Primary + standby, `RELAY_WATCH_MS=3000` on the standby | ~37,000 + ~29,000 | ✅ (failover takes ~7–9 s instead of ~4–6 s) |

Each poll also writes about two D1 rows (device liveness), so an always-on primary uses roughly 70% of the free daily writes. Tool calls add a few requests and writes each.

### Add a standby later (24/7)

On a second computer: clone, `npm install`, `npm run setup`, and choose **2) standby**. Paste `RELAY_REMOTE_URL`, `RELAY_AGENT_KEY` and `RELAY_AGENT_ID` from the primary's `.env`. Then `npm start` and **link WhatsApp again on that machine**, so it's a separate linked device. Never copy `data/` between machines: two bridges sharing one WhatsApp session will break both. If your relay is on `workers.dev`, setup sets `RELAY_WATCH_MS=3000` on the standby to stay within the free tier.

---

## Tool reference

**Access:** 🟢 read-only · 🟡 write (changes WhatsApp or local state) · 🔴 destructive · ⚪ local cache only

| Tool | Access | What it does |
| --- | :-: | --- |
| **Chats and messages** | | |
| `status` | 🟢 | Connection state, live event cursor, counts and capabilities |
| `list_profiles` | 🟢 | The WhatsApp profiles linked to this Relay (id, name, connection state, phone); pass one as `profile` to any other tool to use that WhatsApp |
| `list_chats` | 🟢 | Chats with names, unread counts, previews and exact chat IDs (JIDs) |
| `list_contacts` | 🟢 | Search synced contacts and permitted direct chats by name, phone number, or WhatsApp ID |
| `get_messages` | 🟢 | Read messages newest first, with pagination; `sender` for one person's messages in a group; `around` for the conversation around one message. Compact by default with readable delivery status; use `raw: true` for expanded, sanitized metadata. Never sends read receipts |
| `search_messages` | 🟢 | Text search across one chat or every permitted chat, ignoring case and accents; `match: all` finds every word in any order, `match: any` ranks past conversations on a topic; `context` adds the messages just before and after each hit; `sender` narrows it to one person |
| `inbox_digest` | 🟢 | What came in since the last check, grouped by chat with counts and the latest messages; remembers where it stopped |
| `wait_updates` | 🟢 | Live messages, edits, receipts, reactions and presence after a durable cursor |
| `export_chat` | 🟢 | Export a page of history as JSON or plain text |
| **Sending and changing messages** | | |
| `send_message` | 🟡 | Send a text or reply, with optional @-`mentions` and a link preview card under the first link; `requestId` de-duplicates retries. A submitted send is not a delivery confirmation; check `message_info` with the returned message ID |
| `choose_option` | 🟡 | Tap a button or pick a list option in a business message (booking, order, delivery); without `option` it lists the choices |
| `edit_message` | 🔴 | Edit your own text message (WhatsApp time limits apply) |
| `delete_message` | 🔴 | Delete your own message for everyone |
| `react_message` | 🟡 | Add or remove an emoji reaction |
| `forward_message` | 🟡 | Forward a message to another permitted chat |
| `star_message` | 🟡 | Star or unstar a message |
| `pin_message` | 🟡 | Pin a message to the top of its chat (24 hours, 7 or 30 days) or unpin it |
| `delete_message_for_me` | 🔴 | Remove a message from your own view only |
| `message_info` | 🟢 | When a message was sent and who it was delivered to and read by |
| `create_poll` | 🟡 | Create a poll |
| `get_poll_results` | 🟢 | Read locally observed option counts. Coverage is partial, or unavailable when Relay has no usable votes. |
| `send_event` | 🟡 | Send an event invitation (name, start, optional end) |
| `send_contact` | 🟡 | Send a contact card |
| `labels` | 🟡 | WhatsApp Business labels: list, create, rename, recolor, delete, and put them on chats or messages (Business accounts only) |
| `mark_read` | 🟡 | Send read receipts for specific messages, only when you ask |
| **Inbox helpers** | | |
| `suggest_reply_from_history` | 🟢 | Find what was said about something in up to 4 chats and suggest a short question to confirm it (never sent) |
| `follow_up` | 🟢 | Watch one of your sent messages; after the due time, see whether they replied or get a suggested follow-up line (never sent) |
| `draft_updates` | 🟡 | Save individual updates for up to 3 people as local drafts, one per person |
| `task_row_from_message` | 🟢 | Turn a message's `Task:` and `Due:` lines into a spreadsheet row preview |
| `activity_alerts` | 🟢 | Whether new messages arrived in the chats you ticked on the dashboard's Activity alerts page, without their text, sender or attachments |
| **Media** | | |
| `list_media` | 🟢 | Find photos, videos, voice notes, stickers and documents in history |
| `download_media` | 🟢 | Download an attachment of any size as a private, temporary file handle. Use `delivery: "inline"` only for small files when base64 is needed; use `read_media` for a native preview |
| `read_media` | 🟢 | Inspect an attachment as a native image, audio or document, or as a file handle |
| `read_media_chunk` | 🟢 | Read a cached attachment in bounded chunks |
| `media_capabilities` | 🟢 | Check local transcription, PDF, video-frame and vision support |
| `analyze_media` | 🟢 | Start a local analysis job: transcription, text extraction or visual description |
| `get_media_analysis` | 🟢 | Job status and paginated results |
| `cancel_media_analysis` | ⚪ | Cancel a queued or running analysis job |
| `delete_cached_media` | ⚪ | Remove a cached download or upload (doesn't touch WhatsApp) |
| `create_media_upload` | 🟡 | Start a chunked upload for sending a file of any size |
| `upload_media_chunk` | 🟡 | Append up to 1 MB to an upload (safe to retry at the same offset) |
| `send_media` | 🟡 | Send an image, video, audio, document or sticker (`kind: sticker` turns a picture, GIF or short video into a WhatsApp sticker); `voiceNote: true` sends an audio file (mp3, m4a, wav...) as a playable voice note |
| **Groups, presence and chat settings** | | |
| `get_contact_info` | 🟢 | A person's Contact info page: saved and WhatsApp names, number, About, photo, business details, blocked, mute/disappearing settings, starred and media counts, groups in common |
| `edit_contact` | 🟡 | Save or rename a contact (first name, last name, username; optionally save to the phone) |
| `delete_contact` | 🔴 | Delete a saved contact (needs `confirm: true`; the chat stays) |
| `block_contact` | 🔴 | Block or unblock a person |
| `set_disappearing_messages` | 🟡 | Disappearing messages: off, 24 hours, 7 days or 90 days |
| `set_chat_theme` | 🟡 | Chat theme, for everyone in the chat or just for you (`who: me`: colors only, shown in Relay's dashboard, nothing is sent): bubble color, background color, wallpaper picture, your own photo, pattern, a saved theme, or back to the default; without a theme it lists the choices. Experimental: WhatsApp is still rolling shared themes out |
| `saved_themes` | 🟡 | Your own named themes, kept in Relay: list, save (from choices or from a chat) and delete; sends nothing. Each device keeps its own list |
| `clear_chat` | 🔴 | Clear all messages in a chat for you (needs `confirm: true`) |
| `create_group` | 🟡 | Create a group with a name and people |
| `add_to_group` | 🟡 | Add people to a group you administer |
| `list_starred` | 🟢 | Starred messages, in one chat or all chats |
| `list_links` | 🟢 | Links shared in a chat |
| `get_group` | 🟢 | Group subject, description, participants and roles; set `includeJoinRequests: true` to review pending requests as an admin, without changing membership |
| `update_group` | 🔴 | Change a group's subject or description |
| `set_presence` | 🟡 | Online/offline, typing or recording indicators |
| `subscribe_presence` | 🟢 | Receive a chat's typing and presence events through `wait_updates` |
| `set_chat_settings` | 🟡 | Archive/unarchive, mute/unmute |
| **Voice and calls** | | |
| `send_voice_note` | 🟡 | Speak text as a WhatsApp voice note, using a voice on this computer (labelled "AI-generated voice note" unless you turn that off) |
| `transcribe_voice_note` | 🟢 | Turn a voice note into text, locally (needs *Enable Media Analysis* once) |
| `list_calls` | 🟢 | Calls Relay has seen: incoming, missed, declined, answered elsewhere |
| `decline_call` | 🟡 | Decline a call that is ringing, optionally sending the caller a short text |
| `list_voices` | 🟢 | The text-to-speech voices available on this computer |
| `voice_settings` | 🟡 | Read or change voice settings: auto-transcribe, auto-decline calls, hourly limit on AI voice notes |
| **Drafts and scheduling** | | |
| `save_draft` | 🟡 | Save or update a local draft without sending |
| `list_drafts` | 🟢 | List drafts |
| `delete_draft` | 🔴 | Delete a draft |
| `schedule_message` | 🟡 | Schedule a text for an ISO 8601 time; interrupted sends become *uncertain*, never re-sent |
| `list_scheduled` | 🟢 | Scheduled messages and their delivery status |
| `cancel_scheduled` | 🔴 | Cancel a pending scheduled message |

**Voice notes, not live calls.** WhatsApp's own apps can place calls, but the library Relay is built on (Baileys) cannot place or answer calls or carry call audio, and reverse-engineering WhatsApp's call system would risk a ban on your number, so Relay doesn't try. What it does instead: it reads incoming voice notes (`transcribe_voice_note`), lets the AI answer in a spoken voice note (`send_voice_note`, an on-computer text-to-speech voice, nothing sent to a cloud voice service), shows your calls (`list_calls`) and can decline a ringing one with a text (`decline_call`). Voice notes need `ffmpeg` and a voice. For a **natural voice**, double-click **Enable Voice.command** once (it installs [Piper](https://github.com/OHF-Voice/piper1-gpl), a free local voice, and downloads a 63 MB voice file checked against a pinned checksum); without it Relay uses the basic system voice (macOS and Windows have one built in; on Linux or Termux install `espeak-ng`). Run `media_capabilities` to see what is ready. Making a voice note takes a few seconds on a normal computer. Text longer than 1,500 characters is split into several voice notes at sentence ends.

**A voice in any language, one click to download.** Open the 🎙 voice dialog and choose **Choose a voice or download languages…** to browse the Voice library: 183 voices in 53 languages (over 2,000 speakers, from Arabic to Welsh). Click **Download** next to a voice, **▶ Test** to hear it, and **Use** to make it the voice for voice notes; or download a whole language, or everything (about 12 GB). Nothing is bundled in the package: voices come from Piper's public voice collection at a pinned revision and are checked against its checksums before use. Only you can download voices (the AI can list them and speak with ones you have installed), and only on your own computer. This is Piper's voice set: accents come from the voice and its region (for example `en_GB`), not from cloning.

**Names said right.** Voice settings has a pronunciation list: one `word = how to say it` per line (for example `Viaan = Vee-ahn`). It changes only the spoken audio, never the text, and matches whole words regardless of case (up to 50 entries; the AI can set it with `voice_settings`).

**Safe by default.** An AI voice note is preceded by "🤖 AI-generated voice note" unless the AI is told not to, at most 10 are sent per chat per hour, and everything that acts on its own (transcribing every incoming voice note, declining calls) is **off** until you turn it on. In the dashboard, the paperclip menu has **🎙 Voice note (spoken by AI)**, with the settings underneath; incoming voice notes get a **Transcribe** button, and a ringing call gets **Decline**. Practice mode has a working voice too.

The bridge also exposes the resource `whatsapp://recent` (recent permitted messages, labelled untrusted).

---

## Configuration

`npm run setup` writes `.env` (in the clone, or in `~/.relay-whatsapp-mcp` when installed from npm). Every value can also be set as a normal environment variable. See [.env.example](.env.example).

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | Where the local bridge listens |
| `BRIDGE_TOKEN` | generated | Owner token for local MCP clients, and a recovery sign-in for the dashboard (≥ 32 characters) |
| `RELAY_ACCOUNTS_URL` | `https://relay-accounts.viaan-mcp.workers.dev` | Shared service that emails sign-in codes and runs the sign-in buttons; `off` disables it |
| `RELAY_ENCRYPTION` | on | `off` stores data unencrypted (not recommended) |
| `RELAY_DATA_KEY` | Keychain / key file | Your own 32-byte base64 data key instead of the system key store |
| `SMTP_URL` / `MAIL_FROM` | unset | Your own email server for sign-in codes (used instead of the shared service) |
| `GOOGLE_`/`MICROSOFT_`/`GITHUB_`/`FACEBOOK_CLIENT_ID` and `_CLIENT_SECRET` | unset | Your own OAuth apps for the sign-in buttons (used instead of the shared service) |
| `AUTO_CONNECT` | `true` with `npm run service` | Reconnect a saved WhatsApp session on start |
| `READ_ONLY` | `false` | Block every outgoing action, draft change and schedule |
| `RELAY_MEDIA_LIMIT_MB` | none | Largest attachment Relay downloads or uploads, in MB. By default there is no Relay limit (WhatsApp's own limits still apply); Relay checks free disk space instead and keeps 256 MB spare |
| `RELAY_TOOLSET` | `all` | Which tools your AI is offered. `core` is the everyday set (about 20 tools) and saves context in every conversation; add groups with commas, for example `core,voice,groups`. Groups: `core`, `messages`, `media`, `voice`, `groups`, `contacts`, `business` (`choose_option`, `labels`), `inbox` (`suggest_reply_from_history`, `follow_up`, `draft_updates`, `task_row_from_message`, `activity_alerts`). The dashboard always has every tool |
| `ALLOWED_CHATS` | all chats | Comma-separated chat JIDs the AI may access |
| `PUBLIC_URL` | local | Public HTTPS origin if you expose the bridge directly (enables OAuth) |
| `RELAY_HOME` | the clone, or `~/.relay-whatsapp-mcp` for npm installs | Folder holding `.env` and `data/` |
| `DATA_DIR` | `$RELAY_HOME/data` | WhatsApp credentials, SQLite history, media cache |
| `RELAY_REMOTE_URL` | none | Your relay's HTTPS origin (leave unset for local-only) |
| `RELAY_AGENT_KEY` / `RELAY_AGENT_ID` | generated | Shared by your devices; the key also encrypts the relay queue |
| `RELAY_DEVICE_ID` | generated | Unique per device; used for failover and read handoff |
| `RELAY_FAILOVER_ROLE` | `primary` | Set `standby` on a second device |
| `RELAY_WATCH_MS` | `750` | Standby only: how often to check the primary (`3000` for the free tier) |
| `RELAY_SITE_KEY` | none | Optional bearer credential if your relay sits behind an extra access layer |

Relay secrets: `WA_AGENT_KEY`, `WA_CLIENT_KEY` ([relay-worker/.env.example](relay-worker/.env.example)). Doorway secrets: `RELAY_URL`, `PROXY_KEY`, `CLIENT_KEY`, `SITE_KEY` (optional) ([claude-proxy/.env.example](claude-proxy/.env.example)).

---

## Troubleshooting

For a local setup check before starting Relay, run `npm run doctor -- --offline` in a clone or `relay-whatsapp-mcp doctor --offline` after a global install. It checks Node and the setup file, prints the next step, and exits with status 1 if setup needs attention.

**Start with `npm run doctor` for connection problems.** It catches most of the problems below automatically.

| Symptom | Fix |
| --- | --- |
| `Relay needs Node.js 22.13 or newer`, `No such built-in module: node:sqlite` | Install the current LTS from [nodejs.org](https://nodejs.org); check with `node --version`. |
| No QR code, or "session rejected" | In the dashboard choose **Retry pairing**. On your phone, remove stale entries under *Linked devices*. |
| AI says "Start the WhatsApp bridge first" | The local MCP adapter talks to the running bridge: run `npm start` or `npm run service`. |
| Claude connector: `401 Unauthorized` | The `x-api-key` header doesn't match `PROXY_KEY`. Run `npm run setup -- --print` and paste the key again. |
| Claude connector: `404` from the doorway | The doorway can't reach a relay on the same Cloudflare account by URL. Keep the `[[services]]` binding in `claude-proxy/wrangler.toml` pointing at your relay Worker's name. |
| Claude connector: `500 Forwarder is not configured` | Upload the doorway secrets: `cd claude-proxy && npx wrangler secret bulk .secrets.json`. |
| "Your Mac bridge is offline" from the relay | No device has polled for 45 seconds. Check that `npm run service` is running and online, and that `RELAY_*` in `.env` match the relay's secrets. |
| `409 Another Mac agent is already connected` | Two devices are using different `RELAY_AGENT_ID`s. A standby must reuse the primary's ID. |
| A send timed out and "may have executed" | Intended behaviour: check the chat with `get_messages` before trying again. Relay never retries writes automatically. |
| Both devices answer for a few seconds | Harmless overlap during failover; each request is still handled exactly once. |
| Auto-start doesn't start (macOS) | `launchctl print gui/$(id -u)/com.example.whatsapp-relay.service` and `data/service.log`. That is the default label; if you set `RELAY_LAUNCHD_PREFIX` in `.env`, use that prefix followed by `.service`. |
| Auto-start doesn't start (Linux) | `systemctl --user status whatsapp-relay.service` and `journalctl --user -u whatsapp-relay.service`. |
| Auto-start doesn't start (Windows) | Task Scheduler → *WhatsApp Relay* → History, and `data\service.log`. |
| Port 8787 in use | Set `PORT=8789` in `.env` (and re-run `npm run setup -- --print` for new configs). |

### Updating Node.js on macOS

Relay requires Node.js **22.13 or newer**.

1. **Check your current version** in Terminal:
   ```sh
   node --version
   ```
2. **Update Node.js** using whichever method you used to install it:
   - **Homebrew:**
     ```sh
     brew update && brew upgrade node
     ```
     *(If Node is not installed via Homebrew yet, run `brew install node`.)*
   - **Installer:** download and run the current LTS `.pkg` installer from [nodejs.org](https://nodejs.org).
   - **nvm:**
     ```sh
     nvm install --lts && nvm alias default 'lts/*'
     ```
3. **Verify the update** by opening a new Terminal window and running:
   ```sh
   node --version
   ```
   Confirm the version is `v22.13.0` or higher.

### Updating Node.js on Windows

1. In PowerShell, run `node --version`. If it reports `v22.13.0` or newer, you can skip the update.
2. Use the same method you used to install Node.js:
   - **Windows installer:** Download the current LTS Windows installer from [nodejs.org](https://nodejs.org/), run it and follow the prompts.
   - **WinGet:** Run `winget list --name Node.js` to find the installed package ID. For the LTS package, run `winget upgrade --id OpenJS.NodeJS.LTS --exact`. For the standard package, use `OpenJS.NodeJS` instead.
   - **nvm-windows:** In an administrator PowerShell window, run `nvm install lts`, then `nvm list`. Run `nvm use VERSION`, replacing `VERSION` with the exact number you just installed.
3. Close PowerShell, open a new window and run `node --version` again. Confirm it reports `v22.13.0` or newer.

---

## Project layout

```
bin/              `relay-whatsapp-mcp` command for the npm package (setup, start, mcp, doctor, …)
src/              bridge: WhatsApp session (Baileys), SQLite store, MCP tools, dashboard API, remote agent
public/           dashboard (no build step, no external assets)
scripts/          setup helpers, service runner, auto-start installers (macos/, linux/, windows/)
relay-worker/     hosted relay: Cloudflare Worker + D1; src/lib/ holds the broker and encrypted queue protocol
claude-proxy/     Cloudflare Worker "doorway" for claude.ai custom connectors
docs-ai-worker/   "Relay Help": troubleshooting guide + Ask Relay AI sidebar on Cloudflare Workers AI
deploy/           Docker / self-hosting recipes (see deploy/SELF-HOST.md, deploy/HOSTING.md)
test/             Node test suite (+ Python tests for media and session transfer)
setup.mjs         `npm run setup`
server.json       MCP Registry metadata (must match package.json's version and mcpName)
```

## Development

```sh
npm test                                    # bridge, relay broker, failover, setup, auto-start
(cd claude-proxy && npm test)               # doorway
(cd relay-worker && npm test)               # standalone relay
python3 -I -m unittest discover -s test     # optional media worker / transfer helpers
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Verified end to end

Before release, the full path (a Claude-style MCP client → Cloudflare doorway → relay Worker + D1 on the **free plan** → two bridges in demo mode, primary and standby) was deployed with the commands in this README and tested live:

| Check | Result |
| --- | --- |
| Wrong `x-api-key` | rejected (401) |
| `initialize`, `tools/list` | 71 tools |
| Tool call round trip (`status`, `list_chats`, `send_message`, `search_messages`) | ~0.4–0.8 s each |
| Same `send_message` `requestId` sent twice | one message |
| Primary frozen (like a closed laptop lid) | standby took over after **4.0 s** and **5.3 s** in two runs; a request already claimed by the frozen primary was handed over and answered in 5.8 s |
| Primary frozen partway through a read (`wait_updates`) | read handed to the standby and answered; the late primary's result was refused (409) |
| A write after failover | exactly one message |
| macOS launchd auto-start | starts; a killed bridge restarts in ~2 s; a killed runner is restarted by launchd; uninstall removes everything |

Linux (systemd) and Windows (Task Scheduler) auto-start are installed and checked for real on GitHub-hosted machines in [CI](.github/workflows/ci.yml).

## Limits and honest caveats

- Relay uses [Baileys](https://github.com/WhiskeySockets/Baileys), an **unofficial** WhatsApp Web client. WhatsApp changes can break it, and automated use can lead to account restrictions. Use it for your own account and normal conversations.
- Only history that WhatsApp syncs to the linked device is available.
- AI clients read live data when they call a tool. Relay doesn't make an idle conversation run on its own, and there are no automatic AI replies.
- WhatsApp credentials and message history are **encrypted at rest** with a per-device key kept in the Keychain (macOS) or a private key file in your user profile (Windows, Linux, Termux). This protects copies and backups of `data/`, not a machine someone is signed in to, and the media cache isn't encrypted yet. See [SECURITY.md](SECURITY.md#encryption-at-rest-on-each-bridge).

## Relay on Glama

Relay is listed on [Glama](https://glama.ai/mcp/servers/viaanshetty3-debug/relay-whatsapp-mcp). There you can browse its tools and quality score, and try it in the browser with the [MCP Inspector](https://glama.ai/mcp/inspector) before installing anything.

## Contributors

Thanks to everyone who has helped build Relay! New here? Pick a [good first issue](https://github.com/viaanshetty3-debug/relay-whatsapp-mcp/labels/good%20first%20issue) and read [CONTRIBUTING.md](CONTRIBUTING.md). Once your pull request is merged, your picture appears here.

<a href="https://github.com/viaanshetty3-debug/relay-whatsapp-mcp/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=viaanshetty3-debug/relay-whatsapp-mcp" alt="Pictures of Relay's contributors" />
</a>

## License

[MIT](LICENSE). Dependencies keep their own licenses. WhatsApp is a trademark of WhatsApp LLC; Relay is not affiliated with or endorsed by WhatsApp, Meta, Anthropic or OpenAI.
