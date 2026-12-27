/**
 * Signed HLS/media proxy — this is what makes direct streams playable
 * *inside* Nuvio/Stremio instead of in a browser.
 *
 * Flow:
 *   1. The addon extracts a direct .m3u8 URL from a provider embed page
 *      (extractDirectStream.ts) or gets one from the optional custom
 *      resolver.
 *   2. Instead of handing that raw upstream URL to Nuvio, we hand it a URL
 *      on *this* server:  https://<host>/hls-proxy/<signed-token>.m3u8
 *      - The `.m3u8` suffix matters: some players (ExoPlayer on Fire TV)
 *        sniff the format from the URL and fail on extension-less URLs.
 *      - The token is HMAC-signed and encodes { upstream url, referer,
 *        custom headers }, so this endpoint is not an open proxy: only
 *        URLs this server minted can be fetched through it.
 *   3. The proxy fetches the upstream playlist with the provider's
 *      Referer/Origin/UA (most CDNs are Referer-locked and would 403 the
 *      app's player directly), rewrites every variant/segment/key URI in
 *      the playlist to point back at this proxy, and streams segments
 *      through, honouring Range requests for seeking.
 *
 * Set PROXY_SECRET in the environment to keep issued stream URLs valid
 * across server restarts; otherwise an ephemeral per-process secret is
 * generated (URLs re-issued on the next stream request still work).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const envSecret = process.env.PROXY_SECRET?.trim();
const PROXY_SECRET = envSecret || randomBytes(32).toString('hex');
if (!envSecret) {
  console.warn(
    '[hls-proxy] PROXY_SECRET is not set — using an ephemeral secret. ' +
      'Proxied stream URLs will stop working after a restart (Nuvio re-requests ' +
      'streams on each open, so playback recovers; set PROXY_SECRET for stability).'
  );
}

export interface ProxyTarget {
  /** Absolute upstream URL to fetch. */
  u: string;
  /** Referer to send upstream (the provider embed page). */
  r?: string;
  /** Extra upstream request headers (e.g. from the custom resolver). */
  h?: Record<string, string>;
  /**
   * Optional token-generator endpoint (VidSrc family): a JWT is fetched
   * from this URL and stamped as `?token=` on upstream requests, because
   * those CDNs (/plp/… playlists) require the token on *every* request —
   * the web player stamps it per-request, native players cannot.
   */
  gen?: string;
}

function b64urlEncode(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function sign(body: string): string {
  return b64urlEncode(
    createHmac('sha256', PROXY_SECRET).update(body).digest('binary')
  );
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** Mint a signed token for an upstream URL. Only call with server-trusted URLs. */
export function encodeProxyTarget(target: ProxyTarget): string {
  const payload: ProxyTarget = { u: target.u };
  if (target.r) payload.r = target.r;
  if (target.h && Object.keys(target.h).length > 0) payload.h = target.h;
  if (isHttpUrl(target.gen)) payload.gen = target.gen;
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

/** Verify + decode a token. Returns null for forged/tampered tokens. */
export function decodeProxyTarget(token: string): ProxyTarget | null {
  const clean = token.replace(/\.m3u8$/i, '');
  const dot = clean.indexOf('.');
  if (dot <= 0) return null;
  const body = clean.slice(0, dot);
  const sig = clean.slice(dot + 1);
  const expected = sign(body);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(b64urlDecode(body)) as ProxyTarget;
    if (!parsed || typeof parsed.u !== 'string') return null;
    const url = new URL(parsed.u);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeBasename(url: string): string {
  try {
    const name = new URL(url).pathname.split('/').filter(Boolean).pop() || 'stream';
    const decoded = decodeURIComponent(name).replace(/[^\w.\-]/g, '') || 'stream';
    return decoded.slice(0, 80);
  } catch {
    return 'stream';
  }
}

function cleanBase(baseUrl: string): string {
  return baseUrl.replace(/\/$/, '');
}

/**
 * URL returned to Nuvio/Stremio as `stream.url`. Always ends in `.m3u8`
 * (even for mp4/mpd upstreams) so format sniffing in native players works;
 * the proxy serves the real content type regardless of the suffix.
 */
export function buildProxiedStreamUrl(
  baseUrl: string,
  upstreamUrl: string,
  referer?: string,
  headers?: Record<string, string>,
  genTokenUrl?: string
): string {
  const token = encodeProxyTarget({ u: upstreamUrl, r: referer, h: headers, gen: genTokenUrl });
  return `${cleanBase(baseUrl)}/hls-proxy/${token}.m3u8`;
}

/** URL used for playlist children (variants, segments, keys, subtitles). */
export function buildProxiedChildUrl(
  baseUrl: string,
  upstreamUrl: string,
  referer?: string,
  headers?: Record<string, string>,
  genTokenUrl?: string
): string {
  const token = encodeProxyTarget({ u: upstreamUrl, r: referer, h: headers, gen: genTokenUrl });
  return `${cleanBase(baseUrl)}/hls-proxy/${token}/${sanitizeBasename(upstreamUrl)}`;
}

/**
 * Rewrite an HLS playlist so every URI (variant lines, segment lines and
 * URI="..." attributes such as #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA)
 * points back through this proxy, resolved against the playlist's own URL.
 */
export function rewritePlaylist(
  playlistText: string,
  playlistUrl: string,
  baseUrl: string,
  referer?: string,
  headers?: Record<string, string>,
  genTokenUrl?: string
): string {
  const childFor = (rawUri: string): string => {
    const uri = rawUri.trim();
    if (!uri || uri.startsWith('data:')) return rawUri;
    try {
      const absolute = new URL(uri, playlistUrl).toString();
      return buildProxiedChildUrl(baseUrl, absolute, referer, headers, genTokenUrl);
    } catch {
      return rawUri;
    }
  };

  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${childFor(uri)}"`);
      }
      return childFor(line);
    })
    .join('\n');
}

function isPlaylistRequest(upstreamUrl: string, contentType: string): boolean {
  if (/mpegurl/i.test(contentType)) return true;
  try {
    const u = new URL(upstreamUrl);
    if (/\.m3u8($|[?#])/i.test(u.pathname + u.search)) return true;
    // BingeAPI's obfuscated masters are served as master.txt (text/plain):
    // still a playlist, just wearing a .txt name.
    return (
      /\.txt($|[?#])/i.test(u.pathname + u.search) &&
      /master|playlist|index|hls|stream/i.test(u.pathname)
    );
  } catch {
    return /\.m3u8($|[?#])/i.test(upstreamUrl);
  }
}

/* ------------------------------------------------------------------ */
/* BingeAPI obfuscated masters (XOR .txt playlists)                    */
/* ------------------------------------------------------------------ */

/**
 * BingeAPI's player rewrites `master.m3u8` to `master.txt` and XORs the
 * response with this fixed 32-byte key (baked into its public player
 * bundle). Serve that ciphertext to a native player and it fails with a
 * 404/parse error; our old variant splitter simply saw "not a playlist"
 * and fell back to emitting the single encrypted master labelled with the
 * configured quality — i.e. all qualities still inside one entry. Decoding
 * it here is what makes the per-quality split (and playback) work.
 */
const BINGEAPI_XOR_KEY = Buffer.from([
  93, 98, 209, 200, 117, 153, 117, 214, 237, 28, 19, 135, 180, 216, 114, 36, 196, 150,
  148, 185, 162, 79, 130, 23, 201, 239, 194, 191, 39, 240, 91, 195,
]);

function xorBingeApiBytes(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ BINGEAPI_XOR_KEY[i % BINGEAPI_XOR_KEY.length];
  }
  return out;
}

/**
 * Decode playlist bytes: returned as-is when plain HLS, XOR-decoded when
 * that yields HLS, otherwise null. Pure function for testing.
 */
export function decodePlaylistBytes(data: Buffer): string | null {
  if (data.length < 7) return null;
  const plain = data.toString('utf8');
  if (plain.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U')) return plain;
  const decoded = xorBingeApiBytes(data).toString('utf8');
  return decoded.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U') ? decoded : null;
}

/** `master.m3u8` <-> `master.txt` twin of a playlist URL, when it has one. */
export function swapPlaylistExtension(url: string): string | null {
  try {
    const u = new URL(url);
    if (/\.m3u8$/i.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\.m3u8$/i, '.txt');
    } else if (/\.txt$/i.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\.txt$/i, '.m3u8');
    } else if (/\.m3u$/i.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\.m3u$/i, '.txt');
    } else {
      return null;
    }
    return u.toString();
  } catch {
    return null;
  }
}

const FORWARDED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
] as const;

// Headers a token may legitimately ask us to send upstream. Anything else
// (Host, Content-Length, ...) is dropped so a token can never be used to
// smuggle hop-by-hop or routing headers.
const ALLOWED_UPSTREAM_HEADERS = new Set([
  'accept',
  'accept-language',
  'origin',
  'referer',
  'user-agent',
  'cookie',
]);

function upstreamHeadersFor(
  target: ProxyTarget,
  req: Request
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    Accept: '*/*',
    // Identity encoding is required for BingeAPI's XOR-obfuscated masters:
    // the cipher was applied to the stored bytes, so a gzipped transfer
    // would decode to garbage. Segment hosts do not gzip media anyway.
    'Accept-Encoding': 'identity',
  };
  if (target.r) {
    headers.Referer = target.r;
    try {
      headers.Origin = new URL(target.r).origin;
    } catch {
      // non-URL referer: send as-is without Origin
    }
  }
  if (target.h) {
    for (const [name, value] of Object.entries(target.h)) {
      if (typeof value === 'string' && ALLOWED_UPSTREAM_HEADERS.has(name.toLowerCase())) {
        headers[name] = value;
      }
    }
  }
  const range = req.headers.range;
  if (typeof range === 'string' && range.trim()) headers.Range = range.trim();
  return headers;
}

/* ------------------------------------------------------------------ */
/* VidSrc-family per-request token stamping                            */
/* ------------------------------------------------------------------ */

const genTokenCache = new Map<string, { token: string; expiresAt: number }>();

function parseGenToken(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const data = JSON.parse(trimmed) as Record<string, unknown> | string;
      if (typeof data === 'string') return data;
      for (const key of ['token', 'data', 'string', 'result']) {
        const value = (data as Record<string, unknown>)?.[key];
        if (typeof value === 'string' && value) return value;
      }
      return '';
    } catch {
      return '';
    }
  }
  // Plain-text token ("eyJ..."): single token-looking word only.
  return /^\S{10,}$/.test(trimmed) && !trimmed.startsWith('<') ? trimmed : '';
}

async function fetchGenToken(genUrl: string): Promise<string> {
  const cached = genTokenCache.get(genUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(genUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, Accept: '*/*', Referer: `${new URL(genUrl).origin}/` },
    });
    if (!res.ok) return '';
    const token = parseGenToken(await res.text());
    if (token) {
      genTokenCache.set(genUrl, { token, expiresAt: Date.now() + 50 * 60_000 });
    }
    return token;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/** Stamp `?token=<jwt>` (when the target carries a gen endpoint and no token yet). */
async function applyGenToken(upstreamUrl: string, genUrl: string | undefined): Promise<string> {
  if (!genUrl) return upstreamUrl;
  try {
    const url = new URL(upstreamUrl);
    if (url.searchParams.has('token')) return upstreamUrl;
    const token = await fetchGenToken(genUrl);
    if (!token) return upstreamUrl;
    url.searchParams.set('token', token);
    return url.toString();
  } catch {
    return upstreamUrl;
  }
}

/* ------------------------------------------------------------------ */
/* JPEG-prefixed MPEG-TS segments (VidSrc /plp/ family)                */
/* ------------------------------------------------------------------ */

/**
 * Some VidSrc-family CDNs prepend a JPEG "photo" to every TS segment and
 * rely on their web player to strip it; native players (ExoPlayer) choke.
 * Find the first true TS sync boundary: 0x47 repeated every 188 bytes.
 */
/* ---- Cookie threading + HLS variant listing --------------------------- */

/** Merge a Cookie header value with Set-Cookie values (new pairs win). */
export function mergeCookieHeader(
  existing: string | undefined,
  setCookies: string[]
): string {
  const jar = new Map<string, string>();
  const apply = (pair: string) => {
    const trimmed = pair.split(';')[0]?.trim();
    if (!trimmed) return;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) return;
    jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  };
  if (existing) existing.split(';').forEach(apply);
  setCookies.forEach(apply);
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function getSetCookies(headers: Headers): string[] {
  const anyHeaders = headers as Headers & { getSetCookie?: unknown };
  if (typeof anyHeaders.getSetCookie === 'function') {
    try {
      return (anyHeaders.getSetCookie as () => string[])() ?? [];
    } catch {
      return [];
    }
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function findHeaderValue(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/** Headers for playlist children, carrying cookies the playlist just set. */
export function headersWithCookies(
  headers: Record<string, string> | undefined,
  setCookies: string[]
): Record<string, string> {
  const base: Record<string, string> = { ...(headers || {}) };
  if (!setCookies.length) return base;
  const merged = mergeCookieHeader(findHeaderValue(base, 'cookie'), setCookies);
  if (merged) {
    for (const k of Object.keys(base)) {
      if (k.toLowerCase() === 'cookie') delete base[k];
    }
    base.Cookie = merged;
  }
  return base;
}

export interface HlsVariant {
  url: string;
  height: number | null;
  bandwidth: number | null;
  label: string;
  headers: Record<string, string>;
}

/**
 * Parse master-playlist variants (#EXT-X-STREAM-INF), deduped by height
 * (best bandwidth wins), sorted best-first. Pure function for testing.
 */
export function parseHlsVariants(
  playlistText: string,
  playlistUrl: string,
  headers: Record<string, string>
): HlsVariant[] {
  const lines = playlistText.split(/\r?\n/);
  const byHeight = new Map<string, HlsVariant>();
  let pending: { height: number | null; bandwidth: number | null } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
      const bwMatch = /BANDWIDTH=(\d+)/i.exec(attrs);
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(attrs);
      pending = {
        bandwidth: bwMatch ? Number(bwMatch[1]) : null,
        height: resMatch ? Number(resMatch[2]) : null,
      };
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    if (!pending) continue;
    const { height, bandwidth } = pending;
    pending = null;
    let absolute: string;
    try {
      absolute = new URL(line, playlistUrl).toString();
    } catch {
      continue;
    }
    const label = height
      ? height >= 2160
        ? '4K'
        : `${height}p`
      : bandwidth
        ? `${Math.round(bandwidth / 1000)}k`
        : 'Auto';
    const variant: HlsVariant = { url: absolute, height, bandwidth, label, headers };
    const key = height ? `h${height}` : `u${absolute}`;
    const prev = byHeight.get(key);
    if (!prev || (bandwidth || 0) > (prev.bandwidth || 0)) byHeight.set(key, variant);
  }
  return [...byHeight.values()].sort((a, b) => {
    const ah = a.height ?? 0;
    const bh = b.height ?? 0;
    if (ah !== bh) return bh - ah;
    return (b.bandwidth || 0) - (a.bandwidth || 0);
  });
}

/**
 * Fetch a source playlist and list its variants (for per-quality stream
 * entries). Returns [] when the source is not a master playlist. Cookies
 * set by the master response are merged into each variant's headers so
 * cookie-bound CDNs keep working through the proxy. Best-effort.
 */
export async function fetchHlsVariants(
  sourceUrl: string,
  headers: Record<string, string>,
  genTokenUrl?: string
): Promise<HlsVariant[]> {
  const candidates = [sourceUrl];
  const swapped = swapPlaylistExtension(sourceUrl);
  if (swapped && swapped !== sourceUrl) candidates.push(swapped);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    for (const candidate of candidates) {
      try {
        const fetchUrl = await applyGenToken(candidate, genTokenUrl);
        const res = await fetch(fetchUrl, {
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: '*/*',
            ...headers,
            'Accept-Encoding': 'identity',
          },
        });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer()).subarray(0, 1_000_000);
        const text = decodePlaylistBytes(Buffer.from(buf));
        if (!text) continue;
        const mergedHeaders = headersWithCookies(headers, getSetCookies(res.headers));
        return parseHlsVariants(text, res.url || fetchUrl, mergedHeaders);
      } catch {
        continue;
      }
    }
    return [];
  } finally {
    clearTimeout(timer);
  }
}
/* ---- Upstream failure logging (throttled) ------------------------------ */

const upstreamFailureLog = new Map<string, number>();

function logUpstreamFailure(url: string, status: number): void {
  let display = url.slice(0, 120);
  try {
    const u = new URL(url);
    display = `${u.hostname}${u.pathname.length > 80 ? `${u.pathname.slice(0, 80)}...` : u.pathname}`;
  } catch {
    // keep truncated raw url
  }
  const key = `${status} ${display}`;
  const now = Date.now();
  if (now - (upstreamFailureLog.get(key) || 0) < 30_000) return;
  upstreamFailureLog.set(key, now);
  console.warn(`[hls-proxy] upstream ${status || 'error'} for ${display}`);
}

export function findTsSyncOffset(buf: Buffer, complete: boolean): number {
  const TS_PACKET = 188;
  const limit = buf.length - TS_PACKET;
  for (let i = 1; i < limit; i++) {
    if (buf[i] !== 0x47) continue;
    if (buf[i + TS_PACKET] !== 0x47) continue;
    const third = i + TS_PACKET * 2;
    if (third >= buf.length) {
      // Not enough buffered data to confirm a third sync yet.
      if (!complete) return -1;
      continue;
    }
    if (buf[third] === 0x47) return i;
  }
  return -1;
}

function setCors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Accept-Ranges'
  );
}

/**
 * Express handler for GET/HEAD /hls-proxy/:token[.m3u8][/child]
 * `baseUrl` is supplied per-request by the caller (see server.ts) because
 * the public host is only known from the incoming request.
 */
export function createHlsProxyHandler(getBaseUrl: (req: Request) => string) {
  return async function hlsProxyHandler(req: Request, res: Response): Promise<void> {
    setCors(res);
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    const rawToken = String(req.params.token || '');
    const target = decodeProxyTarget(rawToken);
    if (!target) {
      res.status(403).json({ error: 'Invalid or expired stream token' });
      return;
    }

    const isHead = req.method === 'HEAD';
    const controller = new AbortController();
    const headerTimer = setTimeout(() => controller.abort(), 20_000);
    // Abort the upstream fetch if the player disconnects mid-stream.
    // (Listen on res, not req: req 'close' also fires on normal completion.)
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const upstreamUrl = await applyGenToken(target.u, target.gen);

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: isHead ? 'HEAD' : 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: upstreamHeadersFor(target, req),
      });
    } catch (err) {
      clearTimeout(headerTimer);
      logUpstreamFailure(upstreamUrl, 0);
      if (!res.headersSent) {
        res.status(502).json({
          error: `Upstream fetch failed: ${err instanceof Error ? err.message : 'unknown error'}`,
        });
      }
      return;
    }
    clearTimeout(headerTimer);
    if (!upstream.ok) {
      // BingeAPI serves some masters only as .txt while its player (and our
      // extractor, which captured the .m3u8 form) asks for .m3u8 — and the
      // reverse happens too. Retry the twin form before giving up.
      const swappedUrl = swapPlaylistExtension(upstreamUrl);
      if (swappedUrl) {
        try {
          const retry = await fetch(swappedUrl, {
            method: isHead ? 'HEAD' : 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: upstreamHeadersFor(target, req),
          });
          if (retry.ok) upstream = retry;
        } catch {
          // keep the original error response below
        }
      }
    }
    if (!upstream.ok) logUpstreamFailure(upstream.url || upstreamUrl, upstream.status);

    res.status(upstream.status);
    const contentType = upstream.headers.get('content-type') || '';
    const metaSaysPlaylist = isPlaylistRequest(target.u, contentType);
    const hasRange = typeof req.headers.range === 'string' && req.headers.range.trim() !== '';

    if (isHead || !upstream.body) {
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      if (metaSaysPlaylist) res.setHeader('Cache-Control', 'no-store');
      res.end();
      return;
    }

    // Peek at the first bytes: decide playlist vs media by *content*, not
    // just URL/headers. Settlar (AniPM) sources are extension-less signed
    // URLs whose playlists native players must still receive rewritten.
    const reader = upstream.body.getReader();
    try {
      const first = await reader.read();
      const firstBuf = first.value ? Buffer.from(first.value) : Buffer.alloc(0);
      const startText = firstBuf
        .toString('utf8', 0, Math.min(firstBuf.length, 1024))
        .replace(/^\uFEFF/, '')
        .trimStart();
      const peekText = decodePlaylistBytes(firstBuf);
      const isPlaylistContent =
        startText.startsWith('#EXTM3U') ||
        Boolean(
          peekText &&
            peekText.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U') &&
            peekText.includes('#EXT-X-')
        );

      const sendHeaders = (stripJpeg: boolean) => {
        for (const name of FORWARDED_RESPONSE_HEADERS) {
          if (stripJpeg && (name === 'content-length' || name === 'content-range')) continue;
          const value = upstream.headers.get(name);
          if (value) res.setHeader(name, value);
        }
        if (stripJpeg) res.setHeader('Content-Type', 'video/mp2t');
        // Some CDNs disguise fMP4 segments as .html with a text/html label;
        // native players should sniff the bytes, not be told it's a web page.
        if (!stripJpeg && /text\/html/i.test(contentType)) {
          res.setHeader('Content-Type', 'application/octet-stream');
        }
        if (metaSaysPlaylist) res.setHeader('Cache-Control', 'no-store');
      };

      // --- Playlist: buffer (playlists are small), rewrite, send. ---
      if (isPlaylistContent) {
        const chunks: Buffer[] = [firstBuf];
        let done = first.done;
        while (!done) {
          const next = await reader.read();
          if (next.value) chunks.push(Buffer.from(next.value));
          done = next.done;
        }
        const text =
          decodePlaylistBytes(Buffer.concat(chunks)) ||
          Buffer.concat(chunks).toString('utf8');
        const childHeaders = headersWithCookies(
          target.h,
          getSetCookies(upstream.headers)
        );
        const rewritten = rewritePlaylist(
          text,
          upstream.url || upstreamUrl,
          getBaseUrl(req),
          target.r,
          childHeaders,
          target.gen
        );
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      // --- JPEG-prefixed TS segment (VidSrc /plp/ family): strip photo. ---
      const looksJpegPrefixed =
        !hasRange && firstBuf.length >= 2 && firstBuf[0] === 0xff && firstBuf[1] === 0xd8;
      if (looksJpegPrefixed) {
        const MAX_PEEK = 8 * 1024 * 1024;
        let buf = firstBuf;
        let done = first.done;
        let offset = findTsSyncOffset(buf, done);
        while (offset === -1 && !done && buf.length < MAX_PEEK) {
          const next = await reader.read();
          if (next.value) buf = Buffer.concat([buf, Buffer.from(next.value)]);
          done = next.done;
          offset = findTsSyncOffset(buf, done);
        }
        if (offset > 0) {
          sendHeaders(true);
          res.write(buf.subarray(offset));
          while (!done) {
            const next = await reader.read();
            if (done) break;
            if (next.value) res.write(Buffer.from(next.value));
            done = next.done;
          }
          res.end();
          return;
        }
        // No TS sync found — fall through and send the buffered bytes as-is.
        sendHeaders(false);
        res.write(buf);
        while (!done) {
          const next = await reader.read();
          if (done) break;
          if (next.value) res.write(Buffer.from(next.value));
          done = next.done;
        }
        res.end();
        return;
      }

      // --- Regular media/subtitle passthrough. ---
      sendHeaders(false);
      if (firstBuf.length > 0) res.write(firstBuf);
      let done = first.done;
      while (!done) {
        const next = await reader.read();
        if (done) break;
        if (next.value) res.write(Buffer.from(next.value));
        done = next.done;
      }
      res.end();
    } catch {
      try {
        await reader.cancel();
      } catch {
        // reader already errored/closed
      }
      if (!res.headersSent) {
        res.status(502).json({ error: 'Upstream stream failed' });
      } else {
        res.destroy();
      }
    }
  };
}
