# Hyper Do sync server: one address every device can reach — design (9 Dec 2026)

## Problem

Sync (#16) works through a file the user hosts (WebDAV or a mirrored folder). That needs a third-party cloud with
WebDAV, CORS set up by hand for the PWA, and a full file URL typed on every device. The Telegram Mini App reaches the
data from any phone, but only while the PC is on. There is no single address that works from every device, always.

## Decision

An **optional, self-hosted** server (`server/`), not a hosted service: the app keeps working with no server and no
account; whoever wants a hub runs this one process on a VPS / NAS / home server. It does two things:

1. keeps one sync document per account, and
2. serves the web build, so the same address opens the app in any browser.

Rejected: desktop-as-hub (needs the PC on), a hosted backend such as Supabase / Firebase (third party holds the data,
real accounts, a different privacy model), making WebDAV setup easier (keeps the third-party dependency).

## Behaviour

- [x] `server/hyperdo-server.ts` — `node:http`, no dependencies, no `electron` import (Vitest runs it).
  - `GET /api/health` → `{ ok, name: 'hyper-do-server', version }`, no auth.
  - `GET | HEAD | PUT /api/sync` → the account's document (`<data>/docs/<user>.json`), a `SyncDoc` exactly as the
    WebDAV / folder transports store it. ETag = SHA-256 of the body; `If-None-Match` → 304; `PUT` honours
    `If-Match` / `If-None-Match: *` → 412 when another device wrote first; body validated with `parseSyncDoc`
    (400), ≤ 20 MB (413); written with temp file + rename. Precondition check and write are one synchronous block.
  - The server **never merges**. Devices merge (`mergeData`) and push conditionally, as with WebDAV; so the server
    needs no knowledge of task semantics and old / new app versions can share it.
  - Auth: HTTP Basic against `<data>/users.json` (scrypt + random salt, file mode 600, re-read when it changes).
    Unknown user costs the same time as a wrong password; 10 failures per address in 10 minutes → 429. No
    `WWW-Authenticate` header (no browser login popup over the app). Verified credentials are cached in memory,
    keyed by the stored hash (a password change locks the old one out at once).
  - CORS open (`*`; auth is a header, not a cookie), `ETag` exposed — a PWA on another origin can sync too.
  - Static: `/` → `index.html`, hashed `/assets/*` immutable, traversal-safe; missing build → API-only.
  - Binds 127.0.0.1 by default; TLS is the reverse proxy's job. `--trust-proxy` reads `X-Forwarded-For`.
- [x] `server/cli.ts` → `npm run build:server` → `dist-server/hyperdo-server.mjs` (one file, runs without
  `node_modules`): `serve` (default), `add-user`, `remove-user`, `list-users`; flags `--port --host --data --static
  --trust-proxy`, env `PORT HOST HYPERDO_DATA HYPERDO_STATIC HYPERDO_TRUST_PROXY HYPERDO_PASSWORD`. No sign-up over
  HTTP: accounts are created by whoever runs the server.
- [x] App: `SyncMode` gains `server`, `settings.sync.serverUrl` (default `''`). `syncServerUrl(base)` →
  `<base>/api/sync`; `remoteTransport(settings, creds)` (synctransport.ts) builds the `WebDavTransport` for both
  `webdav` and `server` (`kind: 'server'` in the status) and is used by Electron main and the browser / mobile
  bridge. Username / password reuse the existing credential store (outside AppData and backups).
- [x] Settings → Sync: mode **Hyper Do server** (first after Off) with address, username, password. TR / EN / RU.
- [x] `Dockerfile` (web + server build, data volume `/data`). **Not built here** (no Docker on the dev machine).

## What does not change

Settings, the running Hyper Focus session, attachments' bytes, the Telegram token and calendar credentials are not in
a `SyncDoc`, so they never reach the server. The merge rules, tombstones and the engine's schedule are untouched.

## Known limits

- The password travels with every request (Basic): plain `http://` is only acceptable on a trusted LAN. A PWA opened
  over https cannot call an `http://` server at all (mixed content).
- The PWA served by the server still has no reminders while it is closed (unchanged web limitation).
- One document per account, no history / versions on the server: back up `<data>/docs`.
- The WebDAV and server modes share one stored username / password per device.
- Telegram stays desktop-only; the server does not host the bot.

## Tests

`server/hyperdo-server.test.ts` (accounts, auth + lockout, document API, isolation, CORS, static, and the real
`WebDavTransport` in `server` mode with two devices and a conflict, and two `SyncEngine`s syncing
through the server end to end: merge both ways, rename, deletion, wrong password). Hand test: `docs/MANUAL-TEST-2026-10.md` § E4.
