# Changelog

## Unreleased

### Added
- **Show and Hide on the dashboard's password boxes**, so you can check what you typed. Owner token boxes stay hidden.

### Fixed
- **A pasted 6-digit code can have spaces or dashes**, in the email check, password reset and sync code boxes.
- The dashboard's symbol-only buttons (new conversation, attach a file, cancel reply) now have names that screen readers can say.

## 2.3.0 — 2026-12-30

### Added
- **You approve every send, on by default.** Nothing your AI sends goes out until you accept it: on a card in your AI app, or with Send on the dashboard. The card shows the name, the number and the exact text or file. Relay sends exactly that, once, the moment you accept, and only then tells the AI. If the AI asks again with the same `requestId` before you answer, you still see one card. Covers messages, files, voice notes, contacts, polls, events, forwards, scheduled messages, edits, reactions and business-message choices. No AI tool can approve a send or change the setting. **If you run automations that send without you, they now wait for you:** turn this off in the dashboard under **Send approvals** to keep them as they were.
- **A Send card inside ChatGPT**, with Send and Cancel buttons, directly or through the hosted relay. If ChatGPT is already connected, press **Refresh** on Relay in ChatGPT's plugin settings once and start a new chat.
- **It also holds during failover.** With approval on, the hosted relay gives a standby that can't ask you only read requests, and tells the AI that nothing was sent. Redeploy `relay-worker` to get this.
- **Chat themes, for everyone in the chat or just for you (69 → 71 tools).** `set_chat_theme` changes the bubble color, the background (WhatsApp's 36 colors, any other color, or plain), the wallpaper picture (WhatsApp's 62, and 4 that move), your own photo, and the pattern, one at a time or together, or puts the default back. What you don't change stays as it is, also a photo that someone else chose. Your own photo is sent without its hidden data, such as where it was taken. `saved_themes` keeps your own named themes. The dashboard has a **Theme** button in each chat, shows the chat in its colors, and picks up themes that other people set. Your AI needs your approval to change a chat's theme, as with every send. This is experimental. A theme set from Relay was seen on a phone, but WhatsApp on a computer or a linked tablet may not show shared themes, and WhatsApp is still rolling them out. Choose **Just for me** to change only how the chat looks in Relay's dashboard, with a bubble color and a background color: nothing is sent, and your phone looks the same.
- **Node.js stays current by itself.** Relay is built and released with the newest long-term-support Node.js. Every day it checks for a new version, tests with it, and releases a new Relay version when everything passes. That includes whole new long-term-support versions; if one fails the tests, Relay stays on the version in use and an issue is opened.

### Fixed
- **A clear message on an old Node.js.** On Node.js 20 Relay stopped with `No such built-in module: node:sqlite`. It now says which version it needs, which one to install and how. `doctor` also tells you when a newer version is out.
- Relay's builds no longer use GitHub steps made for Node.js 20, which GitHub has deprecated.
- **Stickers, voice notes and media reading open only real media.** A text file posing as a picture or sound could make ffmpeg pull in another file from Relay's private media folder, if its random name was known. The approval card would not have shown that.
- On Android, `phone-relay.sh stop` said it had stopped but left the bridge and the relay agent running. It now stops both, and checks.
- An automatic update check that fails, for example because the computer went to sleep during the download, is tried again after 15 minutes instead of 6 hours.

## 2.2.2 — 2026-12-26

### Changed
- **WhatsApp library updated:** Baileys 7.3.0 → 7.3.1. Released automatically after all tests passed; nothing else changed.

## 2.2.1 — 2026-12-25

### Added
- **New tools reach your AI apps without redeploying the hosted relay.** The primary device now sends its tool list to the relay when the list changes, and the relay stores it encrypted. Deploy `relay-worker` once more to get this; later tool changes then arrive by themselves. AI apps may need a new chat or a reconnect to notice them.
- `RELAY_AUTO_UPDATE_MAJOR=true` lets automatic updates move to a new major version too (2.x to 3.x). Off by default.

### Fixed
- **A slow computer no longer undoes an automatic update for good.** Relay gave a saved update 15 seconds to start, for example while a Mac was still starting up, and then went back to the originally installed version permanently. It now waits up to 90 seconds, keeps the update selected, tries it again once Relay is running, and drops it only after three failed starts in a row.

## 2.2.0 — 2026-12-25

### Added
- **Five inbox helpers (64 → 69 tools):** `suggest_reply_from_history`, `follow_up`, `draft_updates`, `task_row_from_message` and `activity_alerts`. None of them send, schedule or mark anything read, and all follow `ALLOWED_CHATS`.
- **Activity alerts page** on the dashboard: only the owner picks which chats raise alerts; the AI can only read and acknowledge them.

### Changed
- **No attachment size limit of Relay's own.** The 500 MB cap is gone (WhatsApp's limits still apply). Relay checks free disk space instead and keeps 256 MB spare, also when several uploads run at once. Set `RELAY_MEDIA_LIMIT_MB` for a limit of your own.
- **Hosted relay: about two thirds fewer database writes.** Idle polls no longer record each device's time, so a Mac plus a standby stay well inside Cloudflare's free 100,000 writes a day. Failover timing is unchanged. Redeploy `relay-worker` to get this and the new tools.

### Fixed
- Two tests that failed depending on the time of day or a slow machine.

## 2.1.2 — 2026-12-25

### Changed
- **Code emails you can copy in one tap.** The sign-up and password-reset email now puts the 6-digit code in the subject and alone on its own line, with a plain-text and an HTML version, the layout Gmail and other mail apps use to offer a "Copy code" button. Sign-in itself is unchanged: the code is only for creating an account or resetting a password.
- **Security updates:** cross-spawn 7.1.2 (critical, Windows command injection), ws 8.23.4 (high, memory exhaustion), hono 4.13.28 and parse5 (tests only). `npm audit` reports no known vulnerabilities.

### Added
- A test that fails if the Signal library ever starts printing sessions (which hold private keys) to the console again. Older versions did; the one Relay ships does not.
- `glama.json` and a demo-mode image (`Dockerfile.glama`) so Glama can run and inspect Relay with sample chats only.

## 2.1.1 — 2026-12-22

### Changed
- **WhatsApp library updated:** Baileys 7.2.4 → 7.3.0. Released automatically after all tests passed; nothing else changed.

## 2.1.0 — 2026-12-21

### Added
- **Connect ChatGPT from the dashboard, with no server.** Connections → ChatGPT → **Turn on ChatGPT access** gives Relay a free public address (a Cloudflare quick tunnel, using Cloudflare's official `cloudflared`, downloaded on first use and signature-checked on macOS). Paste the address into ChatGPT's connector settings, and approve the request in your dashboard by matching a short code. Or use your own https address (ngrok, Tailscale Funnel, a server).
- **A separate, locked-down door for ChatGPT** (`src/chatgpt-door.js`): it serves only OAuth and `/mcp`, on its own port (`CHATGPT_DOOR_PORT`, default dashboard port + 1). The dashboard, sign-in and account creation are never reachable through it, its tokens only work on the door (and stop working if the address changes), and the owner token is not accepted there. Off by default; the setting is remembered across restarts.

## 2.0.0 — 2026-12-21

Relay 2.0: catch up on WhatsApp in one question, and find old conversations by topic. 64 tools, free and MIT.

### Added
- **Inbox digest:** new `inbox_digest` tool answers "what did I miss?": new messages from other people since the last check, grouped by chat (busiest first) with counts and the latest few in brief form. It remembers where it stopped, so the next digest shows only what's new (`since` to choose the start, `remember: false` to leave it alone). Respects `ALLOWED_CHATS`; never sends read receipts.
- **Topic search:** `search_messages` takes `match: "all"` (every word, in any order: "pickup cafe" finds "café pickup at 6") and `match: "any"` (any word, best matches first), so your AI can find past conversations on a topic before drafting a reply. The default (`phrase`) is unchanged.

### Changed
- **Automatic WhatsApp-library releases bump the patch number** (2.0.0 → 2.0.1). Minor and major versions are for feature releases made by a person.
- No breaking changes: tools, settings and data from 1.x work as before. Upgrade with `npx relay-whatsapp-mcp@latest` (or `npm i -g relay-whatsapp-mcp@latest`). Relay's own auto-update stays within 1.x, so moving to 2.0 is your choice.

## 1.16.0 — 2026-12-20

### Added
- **Brief messages:** `get_messages`, `search_messages` and `list_starred` take `format: "brief"`: only id, name, local time, text and a media label, about half the size of compact. Set `RELAY_MESSAGE_FORMAT` for a default and `RELAY_TIME_ZONE` for the times.
- **Big PDFs:** `analyze_media` mode `pages` returns up to 10 chosen pages as pictures with their text, so a large PDF no longer needs dozens of `read_media_chunk` calls.
- **Poll results:** new `get_poll_results` tool reads the votes Relay has already seen for one poll. It never requests updates or sends receipts.
- **Quick replies:** save replies in the dashboard and insert one into the message box. Nothing is sent until you press Send.
- **Group join requests:** `get_group` with `includeJoinRequests` lists pending requests for groups you administer. It never approves or denies them.

### Fixed
- Media downloads, delivery status in `message_info`, contact search and compact message output.
- Expired media links are refreshed through your phone once, then retried once.
- Media downloads run three at a time and the rest wait in order (`MEDIA_DOWNLOAD_CONCURRENCY`, 1 to 6).
- `media_capabilities` says why local media analysis is off (missing Python, broken link, failed Python), and setup rebuilds a broken environment.
- Dashboard: "Load older messages" waits for older messages to arrive and stops if you switch chats.

### Changed
- The daily Baileys job refuses to release when Relay's own version isn't a plain x.y.z number. Minor bumps have no ceiling, so automatic releases continue past 1.19.x.
- README says plainly that automatic Baileys releases add no features.
- 1.15.0 also included the demo-first quickstart (#10), clickable toasts (#11), a header that fits narrow screens (#12), README fixes (#14) and the Try Relay demo page (#15).

## 1.15.0 — 2026-12-18

### Changed
- **WhatsApp library updated:** Baileys 7.2.3 → 7.2.4. Released automatically after all tests passed; nothing else changed.

## 1.14.0 — 2026-12-15

### Changed
- **WhatsApp library updated:** Baileys 7.2.2 → 7.2.3. Released automatically after all tests passed; nothing else changed.

## 1.13.0 — 2026-12-14

### Changed
- **WhatsApp library updated:** Baileys 7.2.1 → 7.2.2. Released automatically after all tests passed; nothing else changed.

## 1.12.0 — 2026-12-12

### Changed
- **WhatsApp library updated:** Baileys 7.2.0 → 7.2.1. Released automatically after all tests passed; nothing else changed.

## 1.11.0 — 2026-12-09

### Changed
- **WhatsApp library updated:** Baileys 7.1.1 → 7.2.0. Released automatically after all tests passed; nothing else changed.

## 1.10.0 — 2026-12-07

### Changed
- **WhatsApp library updated:** Baileys 7.1.0 → 7.1.1. Released automatically after all tests passed; nothing else changed.

## 1.9.0 — 2026-12-06

### Changed
- **WhatsApp library updated:** Baileys 7.0.2 → 7.1.0. Released automatically after all tests passed; nothing else changed.

## 1.8.0 — 2026-12-06

### Added

- Run `relay-whatsapp-mcp doctor --offline` before starting Relay to check Node.js and your local setup. It prints the next step without contacting services or displaying configuration values.

## 1.7.0 — 2026-12-05

### Changed
- Updated Baileys, the WhatsApp library, from 7.0.1 to 7.0.2.

### Fixed

- Unknown CLI commands such as `constructor` now print usage guidance and exit with status 2.
- `setup` now reports an error and exits with status 1 if input ends before all prompts have been answered.
- `connect` now accepts Claude Desktop and Cursor settings files saved with a UTF-8 byte-order mark and preserves existing server entries.

## 1.6.0 — 2026-12-04

### Changed
- **WhatsApp library updated:** Baileys 7.0.0 → 7.0.1. Released automatically after all tests passed; nothing else changed.

## 1.5.2 — 2026-12-03

### Added
- Optional automatic updates for running bridges and remote agents managed by Relay’s CLI or background service. Updates use your existing data and WhatsApp session and fall back to the previous release if startup fails.

## 1.5.1 — 2026-12-03

### Fixed
- On Node 22 and 24, a WhatsApp event without an ID could fail with "Provided value cannot be bound to SQLite parameter 1." and skip the rest of that batch. Relay now ignores the entry that has no ID.

## 1.5.0 — 2026-12-03

### Added
- **Messages from one person** (`sender` on `get_messages` and `search_messages`): "what did Raj say in the class group?". Older databases get a one-time, automatic upgrade (a `sender` column).
- **The conversation around a message:** `search_messages` takes `context` (the messages just before and after each hit), and `get_messages` takes `around` (a message id).
- **Send an audio file as a voice note:** `send_media` with `voiceNote: true` converts mp3, m4a, wav and other audio into a playable WhatsApp voice note.
- **@-mentions** in `send_message` (`mentions`), so the people tagged in a group are notified.
- **Add to Cursor:** a dashboard button, `npx relay-whatsapp-mcp connect` and a one-click install link set Relay up in Cursor.
- README: a real Claude answer through Relay at the top, and a Connect Cursor section.
- **Stickers:** `send_media` with `kind: sticker` sends a .webp as it is, or turns a picture, GIF or short video into a 512×512 WhatsApp sticker (animated ones too).
- **Link previews:** `send_message` shows a preview card (title, description, picture) under the first link, like the WhatsApp app. Relay builds it itself and never fetches private or local addresses (`linkPreview: false` turns it off).
- **Tap buttons in business messages:** `choose_option` lists the buttons and list options of a booking, order or delivery message and sends your choice, quoting it.
- **WhatsApp Business labels:** the `labels` tool lists, creates, renames, recolors and deletes labels and puts them on chats or messages (Business accounts only).
- **Voice notes for Claude and ChatGPT.** `send_voice_note` speaks text as a WhatsApp voice note, with a proper waveform, using a voice on your own computer: the natural **Piper** voice (one-time **Enable Voice.command**, 63 MB, checksum-pinned) or the system voice (macOS `say`, Windows speech, espeak-ng). Nothing goes to a cloud voice service. Slow, normal or fast; long text becomes several notes. By default a short "🤖 AI-generated voice note" line is sent first so people know it is not your own voice, and at most 10 AI voice notes go to one chat per hour. `list_voices` lists the voices.
- **Transcribe voice notes.** `transcribe_voice_note` turns an incoming voice note into text locally (the Whisper setup from *Enable Media Analysis*) and keeps the text under the voice note, where `get_messages` and the dashboard show it. Optional **auto-transcribe** does it for every new incoming voice note.
- **Calls you can see and decline.** `list_calls` lists calls (incoming, missed, declined, answered on another device); `decline_call` declines a call that is ringing and can text the caller. Optional **auto-decline** declines incoming one-to-one calls and texts the caller (at most once per 10 minutes each).
- **Voice library: every Piper language, downloaded from the dashboard.** The full catalog (183 voices, 53 languages, 2,000+ speakers) ships in the package; the voice files do not (about 12 GB). Dashboard > 🎙 > *Choose a voice or download languages…* lets you download one voice, a language, or everything with a progress bar and Cancel, test a voice with ▶, choose it with *Use*, and remove it. Files come from Piper's public collection at a pinned revision and are checked against its MD5 before they count as installed. `list_voices` accepts `language` to browse the catalog; `send_voice_note` accepts any installed voice (`fr_FR-siwis-medium`, or `en_GB-vctk-medium@12` for a numbered speaker), and `voice_settings` has a default `voice`. Only the owner can download, and never on a hosted Relay. Also installs the voice engine itself from the dashboard. `python3 scripts/setup-voice.py --list/--voice/--language/--all` does the same from a terminal.
- **Pronunciation list.** Voice settings take `word = how to say it` lines (up to 50) so names are spoken right; only the audio changes, never the text.
- **`RELAY_TOOLSET`** lets you offer your AI fewer tools (`core`, or `core,voice,groups`...) to save context. Default is all of them.
- `voice_settings` (and a **Voice settings** panel in the dashboard) controls all of this. Everything that acts on its own is off until you turn it on. 62 tools.
- **Dashboard:** 🎙 *Voice note (spoken by AI)* in the paperclip menu, **Transcribe** on incoming voice notes, transcripts under them, **Decline** on a ringing call. Practice mode has a working voice too.
- Not included: placing or answering calls and live call audio. WhatsApp's own apps can do it, but the library Relay uses (Baileys) cannot, and reverse-engineering the call system would risk a ban. Voice notes are the supported way to talk.

### Fixed
- **Staying linked.** WhatsApp can count down to logging out a linked device that never shows itself online ("Logging out in N days", reported by other WhatsApp bridges). Relay now appears online for about three seconds once a day so that doesn't happen (`RELAY_PRESENCE_KEEPALIVE=false` turns it off).
- **Search ignores accents and case:** "jose" finds "José", "cafe" finds "Café", in plain and encrypted databases.
- **Business messages with buttons, lists or templates** were stored with empty text; their text and options are kept now. Forwarded messages are marked `forwarded`.
- Phone numbers are accepted as people write them ("+65 9111 0001", "(555) 010-0001").
- Your own messages are filed under your number without the device suffix.
- `list_chats` and `list_contacts` no longer return raw internal rows (message secrets, media keys, tokens, identity keys, thumbnails). Chats return `id`, `name`, `unreadCount`, `conversationTimestamp` and `preview`; contacts return `id`, `name`, `notify` and `verifiedName` (only the fields that have a value).
- `list_starred`, `list_links`, `list_calls` and the counts in `get_contact_info` filter in the database instead of loading up to 100,000 messages into memory. Older databases get a one-time, automatic upgrade (a `starred` column).
- The MCP server reported version 1.1.0; it now reports the real package version. `status` counts `list_profiles`, so it agrees with the tools clients see.
- A profile-photo notice from someone who isn't in your contacts no longer creates a bogus contact row. For unsaved people WhatsApp sends a privacy hash, and Baileys reports an ID that isn't the contact.

- The × button in dashboard dialogs did nothing (the page's security policy blocks inline click handlers); it works now.

### Changed
- **Automatic WhatsApp library updates.** A daily job checks for a new Baileys release; when one passes lint and every test, it is released on its own as the next minor version (for example 1.5.0 → 1.6.0). A failing update, or a new major Baileys version, opens an issue instead of releasing.
- **Passwords need at least 10 characters** (was 12), on the server and in every password field.
- README: step-by-step quick start and a Connect ChatGPT section.
- Tests no longer hang on Windows when a folder is still open; CI jobs have time limits.

## 1.4.1 — 2026-12-02

### Fixed
- **WhatsApp stopped connecting (error 405) from 2026-11-30.** WhatsApp now rejects the WhatsApp Web version built into the WhatsApp library. Relay now connects with the live version (asked from web.whatsapp.com, falling back to the built-in one).

### Changed
- WhatsApp library (Baileys) updated from 7.0.0-rc14 to the stable 7.0.0.

## 1.4.0 — 2026-11-22

### Added
- **WhatsApp's Contact info and Edit contact screens, for Claude and ChatGPT.** Ten new tools: `get_contact_info` (About, photo, business details, blocked, mute and disappearing settings, starred and media counts, groups in common), `edit_contact`, `delete_contact`, `block_contact`, `set_disappearing_messages`, `clear_chat`, `create_group`, `add_to_group`, `list_starred` and `list_links` (54 tools). Searching a chat, media and docs, mute, sharing a contact and exporting a chat were already tools.
- Not possible from a linked device, so not included: calls, chat theme, Save to Photos, Lock chat, Restricted chat, Favourites and lists, a contact's birthday, verifying the encryption code, and Report.

## 1.3.0 — 2026-11-19

### Added
- **Sign in or create an account from the same page.** The sign-in page now has **Sign in** and **Create account** tabs, on a brand-new computer too, so an account made elsewhere can be opened straight away.
- **WhatsApp's message menu in the dashboard.** Every message has a ⋯ menu: Reply, Reply privately (groups), React, Star, Pin (1, 7 or 30 days), Forward, Copy, Edit (your own), Message <person> (groups), Delete for everyone (your own), Info (when it was sent, delivered and read), Delete for me, and Select messages (copy, forward, star or delete several at once). Starred and pinned messages are marked in the chat.
- **The ＋ attach menu**: File, Photos and videos, Poll, Event and Contact. Polls, events and contact cards are sent from small forms.
- Three new tools for Claude and ChatGPT: `star_message`, `pin_message`, `delete_message_for_me`, `message_info`, `send_event`, `send_contact` (44 tools).

### Changed
- **Google, GitHub (and Microsoft, Facebook when set up) need no form.** Signing up with a provider creates the account from the provider's name and verified email: no country, phone number, password rules or emailed code. You choose a **passcode** (at least 8 characters) once; after that the provider button plus the passcode opens your chats. The email sign-up form is unchanged.
- **The dashboard locks after 15 minutes without use** and asks for your password or passcode again.
- **A provider account can move between computers.** Turn on account sync with the passcode; on another computer, use the provider button, tick **I already use this account on another computer** and enter the passcode. The Relay Accounts service still can't read the synced copy.
- A request the server refuses no longer signs the browser out of the account; it shows the sign-in or passcode page instead.

## 1.2.0 — 2026-11-15

### Added
- **Several accounts on one computer.** Up to five Relay accounts (for example Business and Private), each with its own WhatsApp profiles, messages, encryption key, owner token and AI-app approvals. Switch from the account menu without signing out. "Add to Claude Desktop" gives each account its own entry (`whatsapp`, `whatsapp-<email>`). Existing installs keep working: your account becomes the first one.
- **Use an account on another computer (optional, off by default).** Turn it on under Connections, then sign in on another computer with the same email and password. Your profile names and settings arrive, encrypted with a key made from your password that the Relay Accounts service never sees. WhatsApp itself is linked again on each computer with a QR code, and messages never leave your computers. See README and SECURITY.md.
- `RELAY_ACCOUNT` (set for you by "Add to Claude Desktop") tells the local adapter which account to use.
- **Encryption at rest.** Messages, chats, contacts, drafts, scheduled messages, your dashboard account and the WhatsApp session files are encrypted with AES-256-GCM, using a per-device key kept in the macOS Keychain or a private key file in your user profile (Windows, Linux, Termux). Phone numbers and group IDs are stored as keyed hashes. Existing data is converted automatically on first start. See SECURITY.md for exactly what this does and doesn't protect.
- `RELAY_ENCRYPTION=off` and `RELAY_DATA_KEY` settings.
- **One-click Claude setup.** "Add to Claude Desktop" and "Add to Claude Code" buttons in the dashboard, and `npx relay-whatsapp-mcp connect` in a terminal. No JSON editing; existing Claude settings are kept and backed up.
- **Help page: your own model on Colab.** `colab/Relay_model_on_Colab.ipynb` runs a model (Qwen 3.8 27B by default) on a Colab GPU; while it runs, the help page answers with it first and falls back to Gemini/Cloudflare when the session ends.
- **Relay starts itself.** When Claude Desktop or Claude Code needs Relay and it isn't running, the adapter starts it in the background (`RELAY_AUTOLAUNCH=off` to disable).

### Fixed
- @mentions in group chats show the person's name (saved contact name, else their WhatsApp profile name, else +phone) instead of WhatsApp's hidden ID number. Older messages are fixed on connect.

### Changed
- Sign-up no longer closes after the first account: on a local bridge, anyone using the computer can add an account of their own (it starts empty and can't see the others). Hosted bridges still require the owner token to create any account.
- A Google/GitHub sign-in that doesn't match an existing account is offered a new account instead of an error (hosted bridges still refuse it).
- Signing out signs out of the account in front; other accounts in the same browser stay signed in.
- "Registered AI clients" lists the clients the account in front approved. Revoking removes that account's access.
- **Practice mode starts unlinked.** `npx relay-whatsapp-mcp demo` now begins like a first run: create an account, click Connect WhatsApp, see a clearly labelled pretend QR code (nothing to scan), and the sample chats appear after a few seconds. `RELAY_DEMO_LINKED=1` restores the old always-connected demo.
- The local adapter reports Relay's real version (it said 1.1.0).
- "Transfer WhatsApp from Phone" carries an encrypted session's key and stores it in the Mac's Keychain.

## 1.1.1 — 2026-11-13

### Added
- **Call logs.** Voice and video calls (missed, declined, answered with their length) appear in the chat and in `get_messages` as `kind: "call"` entries. Calls are captured from the moment you update.
- **Voice-note summaries.** `analyze_media` has a `summarize` mode (transcribe, then summarize with a local model).
- **Load older messages** button in the dashboard asks your phone for earlier history.

### Fixed
- Chats split by WhatsApp's hidden IDs (`@lid`) are merged into one chat under the phone number and contact name; existing split chats are repaired on start.
- Dates showing "Invalid Date" for some chats.
- People not in your contacts show as +number instead of a long ID.
- Edited messages (`secretEncryptedMessage`) are decrypted and applied instead of showing as a separate unreadable message.

## 1.1.0 — 2026-11-13

### Added
- **Accounts for the dashboard.** Create an account with your name, country, phone, email (confirmed with a 6-digit emailed code) and a strong password, or sign up with Google or GitHub. No more pasting the owner token (it still works for local MCP clients and as a recovery sign-in).
- **Relay Accounts service** (`accounts-worker/`): emails the codes and runs the sign-in buttons for every install, so there's nothing to set up. It stores no accounts and never sees your password; turn it off with `RELAY_ACCOUNTS_URL=off` and use your own SMTP server or OAuth apps instead.
- **Several WhatsApp profiles in one Relay** (up to 10), each its own linked device with its own data. One AI connection reaches all of them: every tool takes an optional `profile`, and the new `list_profiles` tool lists them (38 tools).
- `npx relay-whatsapp-mcp` with no command starts Relay and opens the dashboard in your browser.

### Changed
- Email codes: one per 30 s and five per hour per purpose; five wrong guesses void a code.
- The hosted relay's tool catalog includes the `profile` argument (`scripts/tool-catalog.mjs` keeps it in step).
- Setup no longer asks for a Gmail app password.

### Fixed
- Sign-up no longer offers an email form when codes can't be sent.
- Hosted bridges can sign up with Google or GitHub.
- Behind a hosting proxy, rate limits use the visitor's address.

## 1.0.0 — 2026-11-12

First release: 37 MCP tools, self-hosted bridge, optional Cloudflare relay and doorway, primary/standby failover.
