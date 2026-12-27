# GuruBox — Nuvio / Stremio multi-server addon

Stremio-protocol addon (`manifest.json` + `stream`) that returns playable
streams from BingeAPI, VidSrc, VidNext, VidFast, VidMario (movies/TV) and
AniPM (anime, sub/dub), with a stateless URL configuration page.

## Quick Start (One Command)

Run GuruBox on your **own PC** so streams resolve from your residential IP
(the IP the providers accept) and play **inside Nuvio**. Each installer
downloads GuruBox, generates a persistent `PROXY_SECRET`, starts the addon
plus a free, zero-account **Cloudflare HTTPS tunnel**, and prints a
ready-to-paste `https://…trycloudflare.com/manifest.json` URL — zero hosting
fees, works on your phone/TV anywhere.

### 1. Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/Antisocialdude/Edudlaicositnaa/main/scripts/install-windows.ps1 | iex
```

- Downloads GuruBox to `%LOCALAPPDATA%\gurubox-addon` (or installs in place when run from a local clone — e.g. double-click **`start-windows.bat`**), installs Node.js via `winget` if missing, and prints your manifest URL.
- **Private repo?** GitHub returns `404` for the one-liner above. Either make the repo public (**Settings → General → Danger Zone → Change repository visibility → Public**), or download the repo ZIP while logged in, unzip it, and double-click `start-windows.bat` — that path works with a private repo.
- Re-run the same command anytime to update without changing your `PROXY_SECRET` (set `$env:DISABLE_TUNNEL='1'` to skip the tunnel).
- Free Quick Tunnel URLs change when the PC restarts — re-run the command (or check `tunnel.err.log`) for the new URL. Same-Wi-Fi devices can also use the printed LAN URL (`http://<your-lan-ip>:3000/manifest.json`); if LAN devices still can't connect, run once in Admin PowerShell:

  ```
  New-NetFirewallRule -DisplayName "GuruBox Addon" -Direction Inbound -Protocol TCP -LocalPort 3000 -Profile Private -Action Allow
  ```

### 2. Linux (Bash)

```bash
curl -fsSL https://raw.githubusercontent.com/Antisocialdude/Edudlaicositnaa/main/scripts/install-linux.sh | bash
```

Same flow: installs to `~/gurubox-addon`, starts the addon + HTTPS tunnel in the background (logs/PIDs in the install folder), prints your manifest URL. `DISABLE_TUNNEL=1` skips the tunnel.

### 3. Manual (any platform)

```sh
npm install --legacy-peer-deps
npm run build
npm start
# optional HTTPS tunnel:  cloudflared tunnel --url http://127.0.0.1:3000
```

Then install `http://<this-host>:3000/manifest.json` (or the tunnel URL) in
Nuvio → **Settings → Addons → Add** (same URL works in Stremio).

## Why clicking a provider used to open a browser

It was doing exactly what the addon protocol told it to. The Stremio/Nuvio
stream object has two different fields:

| Field | Meaning |
| --- | --- |
| `url` | Direct media file (`.m3u8`, `.mp4`, …) — played by the app's built-in player, **inside** Nuvio |
| `externalUrl` | Web page — **opened in the system browser** by definition |

All six providers serve HTML embed *players*, not media files, and this
addon returned only `externalUrl` (with `notWebReady: true`). No setting in
Nuvio can change that: an `externalUrl` stream can never play in-app, and
the embed page URL isn't a media asset the native player can open either.

## How in-app playback works now

For every stream, the server now resolves an in-app-playable `url` first:

1. **Custom resolver** (optional, Advanced settings) — if configured, its
   `{ streamUrl, headers }` result is used.
2. **Built-in `.m3u8` extractors** (`src/server/extractDirectStream.ts`) —
   per-provider chains that resolve the direct source the way the
   provider's own player does:
   - **AniPM**: public Settlar session flow (`search → series →
     playback-bootstrap → settlar/session → embed session`), returning the
     HLS source plus subtitle tracks (verified against the live API).
   - **VidFast**: page token → route-config → generate → server list →
     stream, via the public token/decrypt worker (`VIDFAST_WORKER_URL`,
     overridable/self-hostable).
   - **VidSrc (vidsrc.sh / vsembed family)**: data-API `stream_urls`,
     decrypting the WASM/ChaCha20-protected payload when present, with
     per-request JWT token stamping handled by the proxy.
   - **Generic follower** (BingeAPI, VidNext, VidMario): searches the embed
     HTML (plain, JSON-escaped, and Dean-Edwards-packed JS), follows one
     level of inner iframes, then the page's script bundles and any
     `/api/...` endpoints they reference.
   Results are cached (5 min hits / 60 s misses).
3. **Signed HLS proxy** (`src/server/hlsProxy.ts`) — the extracted URL is
   *not* handed to Nuvio raw, because those CDNs are usually
   Referer-locked. Instead Nuvio receives
   `https://<this-host>/hls-proxy/<hmac-token>.m3u8` (the `.m3u8` suffix
   matters: some players sniff format from the URL). The proxy fetches the
   upstream playlist with the provider Referer/Origin, rewrites every
   variant/segment/key/subtitle URI back through itself, and streams
   segments with Range support for seeking. Tokens are HMAC-signed, so
   this is not an open proxy — only URLs this server minted can be fetched.
4. **Fallback** — only if no direct stream can be extracted does the addon
   emit an `externalUrl`, and the stream title says so (“browser”).
   `inapp`/`direct` fall back to the **provider's own player page** (never
   this website); legacy `failover` falls back to the hosted `/watch` page
   with 1-click server switching. The proxy also handles the quirks of
   this provider family: extension-less signed playlists (detected by
   content peek), per-request `?token=` stamping, and JPEG-photo-prefixed
   MPEG-TS segments (prefix stripped).

Playback modes (`cfg.playbackMode`, encoded in the manifest URL):

- `inapp` (default) — in-app first; fallback is the provider's own player.
- `failover` (legacy installs) — also tries in-app first; fallback is the
  `/watch` failover player with 1-click server switching.
- `direct` (legacy installs) — also tries in-app first; fallback is the raw
  provider embed URL.

> **Already installed in Nuvio?** Just redeploy — installs encoded with the
> old `failover`/`direct` modes now attempt in-app playback too, so no
> reinstall is needed. Re-copying the manifest URL picks up the new
> `inapp` default explicitly.

Resolved HLS masters are split into **separate per-quality entries**
(1080p, 720p, 480p, ...) and providers with internal sub-servers (VidFast's
server list, VidSrc mirrors, distinct-host sources exposed by JS players)
list each sub-server as its own entry — pick
whichever plays. The proxy also carries session cookies from master
playlists to their children (some CDNs 404 without them) and logs upstream
failures as `[hls-proxy] upstream <status> for <host/path>` in the server
log. BingeAPI's XOR-obfuscated `master.txt` masters are decoded (with
`.txt` <-> `.m3u8` retries and identity transfer encoding) before
splitting, so its qualities appear as separate single-quality entries
instead of one encrypted master. BingeAPI's 14 internal servers
(Sirius, Markab, Yildun, Aldebaran, Vega, Canopus, Regulus, Wezen,
Mira, Nashira, Fomalhaut, Tarazed, Ogma, Botein) are resolved
through the player's own ticket-protected
`sources`/`resolve` API and listed
as separate entries named e.g. `BingeAPI - Sirius - 4K`,
`BingeAPI - Markab - 720p`, for every quality that server has.

## In-app extraction status (please read)

The built-in `.m3u8` extractors are implemented and verified against the
provider protocols (offline fixture tests + the same flows used by public
scraper projects). Whether a given stream resolves to in-app playback at
runtime depends on the **egress IP reputation of the host running this
addon**: these providers put their *data* endpoints behind Cloudflare bot
rules that block many datacenter IPs while serving the public pages
normally. Live testing from Render's shared free-tier IP showed:

- **AniPM** — `403` on every path of anipm.pk / ani.pm / ani.nz (same
  operator). The chain itself works end-to-end from unflagged IPs.
- **VidFast** — page + worker token steps succeed; the server-list POST
  to vidfast.vc returns `404` from datacenter IPs.
- **VidSrc** — `data.vidsrcme.ru` answers a bot-wall page and
  `data.vidsrc.sh` returns `403` from datacenter IPs.
- **VidMario** — embed page itself returns `403` from datacenter IPs.
- **BingeAPI / VidNext** — pages load, but their players build stream
  URLs purely in JS; no direct media URL is exposed to scrape.

When a provider is blocked this way the stream falls back to that
provider's own player page (labelled "browser") — never to this website.

To get true in-app playback for the blocked providers, run this addon
from an unflagged egress (a home server/Raspberry Pi, a VPS whose IP
range the providers accept) — the same code resolves them there; the
one-command installers in [Quick Start](#quick-start-one-command) set
exactly this up (your PC + HTTPS tunnel) — or point it at an extractor
you control:

- `RESOLVER_ENDPOINT` — `POST {url}` → `{url, headers?|referer?}` is
  tried before the built-in extractors.

Diagnostics: stream resolution logs `[guru-extract] <host> fell back:
<step-by-step reasons>` to the server console, and the preview endpoint
(`/api/addon/preview-streams?type=movie&id=tt…`) includes the same
reasons per stream as `meta.extractNotes`.

## Run

```sh
npm install --legacy-peer-deps   # or: bun install
cp .env.example .env             # set PROXY_SECRET in production
npm run dev                      # http://localhost:3000
```

Install in Nuvio: copy the manifest URL from the configure page →
Nuvio **Settings → Addons → Add**, paste, install. The same URL works in
Stremio.

Production build:

```sh
npm run build
NODE_ENV=production npm start
```

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | Listen port (default `3000`) |
| `PROXY_SECRET` | HMAC key for `/hls-proxy/*` tokens; set a long random value so proxied URLs survive restarts (unset = ephemeral per-process secret) |
| `NODE_ENV=production` / `RENDER=true` | Serve the built SPA instead of the Vite dev server |
| `RESOLVER_ENDPOINT` (optional) | External extractor tried before the built-in ones: `POST {url}` → `{url, headers?}` |
| `VIDFAST_WORKER_URL` (optional) | VidFast token/decrypt worker; defaults to the public one — point at your own if you proxy that traffic |

## Tests

```sh
npm test   # extraction helpers, token signing, playlist rewriting,
           # plus an end-to-end proxy round-trip vs a local
           # Referer-locked upstream
```

## Layout

- `server.ts` — addon protocol endpoints, stream resolution, HLS proxy wiring
- `src/server/extractDirectStream.ts` — embed page → direct media URL
- `src/server/hlsProxy.ts` — signed tokens, playlist rewriting, media proxy
- `src/shared/addonConfig.ts` — stateless config encoding (`/<config>/manifest.json`), manifest builder
- `src/shared/nuvioConfig.ts` — provider definitions and embed URL builders
- `src/components/` — configurator UI, stream preview, `/watch` failover player


## Nuvio JS plugin (Hermes)

`nuvio-plugin.js` (repo root) is the standalone plugin form of the same
rules: entry point `getStreams(tmdbId, mediaType, seasonNum, episodeNum)`
returning a Promise of stream objects, using only `var`/`function`,
standard `fetch` and Promise chains (no Node APIs), so it runs in Nuvio's
Hermes/QuickJS runtime.

- **Never an embed URL**: `stream.url` is only ever a direct `.m3u8`/`.mp4`
  extracted from a player API or playlist, with `Referer`/`User-Agent`
  headers. A provider that cannot resolve one returns `[]` (omitted) —
  the final filter drops anything that is not `.m3u8`/`.mp4`.
- **Every server, every real quality**: BingeAPI's ticket-protected
  player API (`sources` -> per-server `resolve`, payload decryption in
  pure JS SHA-256) enumerates *all* servers that have the title; each
  resolved master (including XOR-obfuscated `master.txt`, decoded
  byte-exact when `arrayBuffer` is available) is fetched and split per
  real `#EXT-X-STREAM-INF` resolution into entries like
  `BingeAPI - Sirius - 1080p`, `BingeAPI - Markab - 720p` pointing at that
  variant's exact URL (one `Auto` entry for single-quality playlists).
  No invented quality strings.
- **VidSrc.sh**: TMDB id via the `/info` probe for IMDb ids, plain
  data-API `stream_urls` first, then embed-page scraping (one iframe
  level). WASM-encrypted data-API payloads are omitted rather than
  faked in the plugin runtime — the server addon above decrypts those.
- **Get it**: a running install serves the file at
  `https://<this-host>/nuvio-plugin.js` (or take it from the repo) and
  paste its contents into Nuvio's plugin editor.
- **Verify offline**: `node --check nuvio-plugin.js` (syntax) and
  `node nuvio-plugin.test.cjs` (mocked-fetch end-to-end: SHA-256
  vectors, player-crypto round-trip, per-server × per-quality split,
  failure -> `[]`).
