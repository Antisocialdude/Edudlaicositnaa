/**
 * Server-side direct-stream extraction for iframe embed providers.
 *
 * Why this exists
 * ---------------
 * BingeAPI / VidSrc / VidNext / VidFast / VidMario / AniPM all serve *HTML
 * player pages*, not media files. The Stremio/Nuvio addon protocol is strict
 * about this distinction:
 *   - `stream.url`        -> played by the app's built-in player (in-app)
 *   - `stream.externalUrl`-> opened in a browser (by definition)
 *
 * So returning only `externalUrl` can *never* play inside Nuvio — the click
 * is handed to the system browser. To play in-app we must find the direct
 * media URL (usually an `.m3u8` HLS playlist) that the embed page's JavaScript
 * loads, return it as `url`, and (because those CDNs are usually
 * Referer-locked) serve it through our own HLS proxy — see hlsProxy.ts.
 *
 * Extraction strategy (best-effort, no headless browser):
 *   1. Fetch the embed page HTML.
 *   2. Search the raw HTML, JSON-escaped variants, and Dean-Edwards packed
 *      JS (unpacked) for .m3u8/.mpd/.mp4 URLs (absolute, protocol-relative
 *      and quoted-relative references).
 *   3. If nothing is found, follow up to a few <iframe> srcs one level deep
 *      (many providers bounce embed -> player iframe -> source).
 * Results (including failures, briefly) are cached so repeated stream
 * requests from Nuvio don't re-scrape every provider on every click.
 */

/** An additional sub-server/mirror source for the same title (e.g. VidFast's
 * other servers, VidSrc mirror URLs). The server lists each as its own
 * stream entry so users can pick a working server directly. */
import { createHash } from 'node:crypto';

export interface ExtractedAlternateStream {
  url: string;
  headers: Record<string, string>;
  genTokenUrl?: string;
  subtitles?: Array<{ url: string; lang: string; label: string; isDefault?: boolean }>;
  /** Sub-server/mirror label (e.g. VidFast server name), when known. */
  label?: string;
}

export interface ExtractedDirectStream {
  url: string;
  headers: Record<string, string>;
  /** Sub-server label for the primary source (e.g. BingeAPI server name). */
  label?: string;
  /**
   * VidSrc-family token-generator endpoint: the HLS proxy stamps the JWT
   * it returns as `?token=` on upstream requests (see hlsProxy.ts).
   */
  genTokenUrl?: string;
  /** Subtitle tracks returned alongside the source, when the provider exposes them. */
  subtitles?: Array<{ url: string; lang: string; label: string; isDefault?: boolean }>;
  /** Additional sub-server/mirror sources for the same title, when known. */
  alternates?: ExtractedAlternateStream[];
}

/** Everything a provider-specific extractor might need to resolve a title. */
export interface ExtractContext {
  serverId?: string;
  kind?: 'movie' | 'tv' | 'anime';
  tmdbId?: string;
  imdbId?: string;
  season?: number;
  episode?: number;
  anilistId?: string;
  malId?: string;
  title?: string;
  audio?: 'sub' | 'dub';
  /** Test/self-host override for the VidSrc data-API base URL. */
  apiBaseOverride?: string;
  /**
   * Optional sink for human-readable extraction failure notes (which step
   * failed and why). Used by the server to log why a provider fell back to
   * the browser and to surface it in preview metadata. Capped internally.
   */
  notes?: string[];
}

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const MAX_PAGE_CHARS = 2_000_000;
const SUCCESS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  value: ExtractedDirectStream | null;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

const MAX_NOTES = 12;

/** Append a diagnostic note (bounded) describing an extraction failure step. */
function note(notes: string[] | undefined, message: string): void {
  if (!notes || notes.length >= MAX_NOTES) return;
  notes.push(message);
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 70 ? `${u.pathname.slice(0, 70)}…` : u.pathname;
    return `${u.hostname}${path}`;
  } catch {
    return url.slice(0, 80);
  }
}

function errText(err: unknown): string {
  if (err instanceof Error) return err.name === 'AbortError' ? 'timeout/aborted' : err.message.slice(0, 120);
  return String(err).slice(0, 120);
}

async function fetchPageText(
  url: string,
  referer: string | undefined,
  timeoutMs: number,
  notes?: string[]
): Promise<{ text: string; finalUrl: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        ...(referer ? { Referer: referer } : {}),
      },
    });
    if (!res.ok && res.status !== 206) {
      note(notes, `GET ${shortUrl(url)} -> HTTP ${res.status}`);
      return null;
    }
    const text = await res.text();
    return { text: text.slice(0, MAX_PAGE_CHARS), finalUrl: res.url || url };
  } catch (err) {
    note(notes, `GET ${shortUrl(url)} -> ${errText(err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextUpTo(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxChars = MAX_PAGE_CHARS,
  notes?: string[]
): Promise<{ text: string; finalUrl: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers },
    });
    if (!res.ok) {
      note(notes, `GET ${shortUrl(url)} -> HTTP ${res.status}`);
      return null;
    }
    const text = await res.text();
    return { text: text.slice(0, maxChars), finalUrl: res.url || url };
  } catch (err) {
    note(notes, `GET ${shortUrl(url)} -> ${errText(err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonUpTo<T = Record<string, unknown>>(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 7000,
  init: { method?: string; body?: string } = {},
  notes?: string[]
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const method = init.method || 'GET';
  try {
    const res = await fetch(url, {
      method,
      body: init.body,
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'application/json', ...headers },
    });
    if (!res.ok) {
      note(notes, `${method} ${shortUrl(url)} -> HTTP ${res.status}`);
      return null;
    }
    try {
      return (await res.json()) as T;
    } catch {
      note(notes, `${method} ${shortUrl(url)} -> non-JSON response (possible bot wall)`);
      return null;
    }
  } catch (err) {
    note(notes, `${method} ${shortUrl(url)} -> ${errText(err)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function isHttps(v: unknown): v is string {
  return typeof v === 'string' && /^https?:\/\/\S+$/.test(v);
}

/* ------------------------------------------------------------------ */
/* Dean Edwards packer unpacking                                      */
/* ------------------------------------------------------------------ */

/** Parse one JS string/number literal starting at `start`. */
function parseJsLiteral(
  text: string,
  start: number
): { value: string | number; end: number } | null {
  const quote = text[start];
  if (quote === "'" || quote === '"') {
    let out = '';
    let i = start + 1;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        const next = text[i + 1] ?? '';
        if (next === 'n') out += '\n';
        else if (next === 't') out += '\t';
        else if (next === 'r') out += '\r';
        else if (next === 'x') {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 4), 16) || 0);
          i += 2;
        } else if (next === 'u') {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16) || 0);
          i += 4;
        } else {
          out += next;
        }
        i += 2;
        continue;
      }
      if (ch === quote) return { value: out, end: i + 1 };
      out += ch;
      i += 1;
    }
    return null;
  }
  const numMatch = /^-?\d+(?:\.\d+)?/.exec(text.slice(start, start + 24));
  if (numMatch) {
    return { value: Number(numMatch[0]), end: start + numMatch[0].length };
  }
  return null;
}

function skipWsAndCommas(text: string, i: number): number {
  let idx = i;
  while (idx < text.length && /[\s,]/.test(text[idx])) idx += 1;
  return idx;
}

/**
 * Token (as produced by the packer's index encoder) -> dictionary index.
 * The classic encoder emits base-radix digits using 0-9, a-z (10-35) and
 * A-Z (36-61); multi-digit tokens are the recursive prefix encoding.
 */
function tokenToIndex(token: string, radix: number): number | null {
  if (!token) return null;
  let value = 0;
  for (const ch of token) {
    const code = ch.charCodeAt(0);
    let digit: number;
    if (code >= 48 && code <= 57) digit = code - 48; // 0-9
    else if (code >= 97 && code <= 122) digit = code - 87; // a-z -> 10-35
    else if (code >= 65 && code <= 90) digit = code - 29; // A-Z -> 36-61
    else return null;
    if (digit >= radix) return null;
    value = value * radix + digit;
  }
  return value;
}

function legacyUnescape(input: string): string {
  return input
    .replace(/%u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16) || 0)
    )
    .replace(/%([0-9a-fA-F]{2})/g, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16) || 0)
    );
}

function unpackOnePack(payload: string, radix: number, dict: string[]): string {
  return payload.replace(/\b[0-9A-Za-z]+\b/g, (token) => {
    const idx = tokenToIndex(token, radix);
    if (idx === null || idx < 0 || idx >= dict.length) return token;
    return dict[idx] ? dict[idx] : token;
  });
}

/**
 * Find every Dean-Edwards packed block `eval(function(p,a,c,k,e,d){...}('p',r,c,'d'.split('|'),0,{}))`
 * anywhere in `html` and return the unpacked JavaScript for each.
 */
export function unpackPackedJs(html: string): string[] {
  const unpacked: string[] = [];
  const marker = 'function(p,a,c,k,e,d)';
  let searchFrom = 0;

  for (;;) {
    const fnIdx = html.indexOf(marker, searchFrom);
    if (fnIdx === -1) break;
    // The call that feeds the packer starts right after the function's
    // closing brace: `}('payload', ...)`
    const callIdx = html.indexOf('}(', fnIdx + marker.length);
    if (callIdx === -1) break;
    searchFrom = fnIdx + marker.length;

    let i = callIdx + 2; // just after '('
    i = skipWsAndCommas(html, i);
    const payloadLit = parseJsLiteral(html, i);
    if (!payloadLit || typeof payloadLit.value !== 'string') continue;
    i = skipWsAndCommas(html, payloadLit.end);

    const radixLit = parseJsLiteral(html, i);
    if (!radixLit || typeof radixLit.value !== 'number') continue;
    const radix = radixLit.value;
    i = skipWsAndCommas(html, radixLit.end);

    const countLit = parseJsLiteral(html, i);
    if (!countLit) continue;
    i = skipWsAndCommas(html, countLit.end);

    const dictLit = parseJsLiteral(html, i);
    if (!dictLit || typeof dictLit.value !== 'string') continue;

    // Dictionary separator: usually `.split('|')` right after the literal.
    let separator = '|';
    const after = html.slice(dictLit.end, dictLit.end + 24);
    const splitMatch = /^\s*\.split\s*\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*\)/.exec(after);
    if (splitMatch) {
      const sepLit = parseJsLiteral(splitMatch[0].slice(splitMatch[0].indexOf(splitMatch[1])), 0);
      if (sepLit && typeof sepLit.value === 'string') separator = sepLit.value;
    }

    const dict = (dictLit.value as string).split(separator);
    const payload = payloadLit.value as string;
    unpacked.push(unpackOnePack(payload, radix, dict));
    // Some packer variants wrap the payload in unescape(); search that too.
    if (/%[0-9a-fA-F]{2}|%u[0-9a-fA-F]{4}/.test(payload)) {
      unpacked.push(unpackOnePack(legacyUnescape(payload), radix, dict));
    }
  }

  return unpacked;
}

/* ------------------------------------------------------------------ */
/* Media URL discovery                                                */
/* ------------------------------------------------------------------ */

const MEDIA_URL_RE =
  /https?:\/\/[^\s"'<>\\)\\]+?\.(?:m3u8|mpd|mp4|txt)(?:[^\s"'<>\\)\\]*)/gi;
const PROTO_RELATIVE_RE =
  /\/\/[^\s"'<>\\)\\]+?\.(?:m3u8|mpd|mp4|txt)(?:[^\s"'<>\\)\\]*)/gi;
const QUOTED_RELATIVE_RE =
  /["'`](\/?[^\s"'`<>\\]+?\.(?:m3u8|mpd|mp4|txt)(?:[^\s"'`<>\\]*)?)["'`]/gi;

function cleanCandidate(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/\\u002f/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\/$/, (m, offset: number, s: string) =>
      // keep a trailing slash only if it is part of a query-less .m3u8/ path
      /\.(m3u8|mpd|mp4)\/$/i.test(s) ? '/' : m.replace(/\//, '')
    )
    .replace(/\.(m3u8|mpd|mp4|txt)[,;]+$/i, '.$1')
    .trim();
}

function scoreCandidate(url: string): number {
  let score = 0;
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) score += 40;
  else if (lower.includes('.mpd')) score += 10;
  else if (lower.includes('.mp4')) score += 20;
  // BingeAPI masters travel as master.txt (XOR-obfuscated HLS): a real
  // playlist candidate, but ranked below any plain .m3u8.
  else if (lower.includes('.txt')) score += 15;
  if (/master|playlist|index|hls|stream|source/.test(lower)) score += 10;
  // Signed/expiring CDN URLs (Cloudfront-style etc.) are the real sources.
  if (/token|signature|auth|key=|expires|=akamai/i.test(url)) score += 5;
  return score;
}

function isLikelyJunk(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    /sample|trailer|teaser|preview|promo|advert|bumper/.test(lower) ||
    /\.(?:png|jpe?g|gif|webp|svg|css|js|html?)(?:[?#]|$)/.test(lower) ||
    // .txt counts as a stream only for playlist-shaped names (master.txt,
    // index.txt, ...); robots.txt/license.txt etc. are not media.
    (/\.txt(?:[?#]|$)/i.test(lower) && !/master|playlist|index|hls|stream/.test(lower))
  );
}

/**
 * Extract candidate direct-media URLs from one HTML document. Pure (no I/O)
 * so it can be unit-tested with fixture pages.
 */
/**
 * Alternate sources from a ranked candidate list: same-host entries are
 * almost always other renditions of the primary master (the server splits
 * those per-quality itself), so only distinct-host URLs are kept - those
 * are genuine sub-servers/mirrors exposed by JS players (BingeAPI & co).
 */
function distinctHostAlternates(
  urls: string[],
  headers: Record<string, string>,
  primaryUrl: string
): ExtractedAlternateStream[] {
  const primaryHost = hostnameOf(primaryUrl);
  const out: ExtractedAlternateStream[] = [];
  for (const u of urls) {
    if (u === primaryUrl) continue;
    const host = hostnameOf(u);
    if (!host || host === primaryHost) continue;
    if (out.some((a) => hostnameOf(a.url) === host)) continue;
    out.push({ url: u, headers, label: host });
    if (out.length >= 3) break;
  }
  return out;
}

export function findMediaUrlsInHtml(html: string, baseUrl: string): string[] {
  const corpora: string[] = [
    html,
    html.replace(/\\\//g, '/'), // JSON-escaped slashes: https:\/\/cdn\/x.m3u8
    html.replace(/\\u002f/gi, '/'),
    ...unpackPackedJs(html),
  ];

  const found = new Map<string, number>();
  const consider = (raw: string) => {
    const cleaned = cleanCandidate(raw);
    if (!cleaned || isLikelyJunk(cleaned)) return;
    let absolute: string;
    try {
      absolute = cleaned.startsWith('//')
        ? new URL(`${new URL(baseUrl).protocol}${cleaned}`).toString()
        : new URL(cleaned, baseUrl).toString();
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(absolute) || isLikelyJunk(absolute)) return;
    const prev = found.get(absolute) ?? -1;
    found.set(absolute, Math.max(prev, scoreCandidate(absolute)));
  };

  for (const corpus of corpora) {
    for (const match of corpus.matchAll(MEDIA_URL_RE)) consider(match[0]);
    for (const match of corpus.matchAll(PROTO_RELATIVE_RE)) consider(match[0]);
    for (const match of corpus.matchAll(QUOTED_RELATIVE_RE)) consider(match[1]);
  }

  return [...found.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([url]) => url);
}

function findIframeSrcs(html: string, baseUrl: string): string[] {
  const srcs: string[] = [];
  const re = /<iframe[^>]+src\s*=\s*(["'])(.*?)\1/gi;
  for (const match of html.matchAll(re)) {
    const raw = match[2]?.trim();
    if (!raw || raw === 'about:blank') continue;
    try {
      const resolved = new URL(raw, baseUrl).toString();
      const lower = resolved.toLowerCase();
      if (/doubleclick|googlesyndication|adsbygoogle|analytics|advert/.test(lower)) continue;
      if (!srcs.includes(resolved)) srcs.push(resolved);
    } catch {
      // ignore malformed src
    }
  }
  return srcs.slice(0, 3);
}

/* ------------------------------------------------------------------ */
/* ChaCha20 + WASM decryptor-key derivation (VidSrc data-API family)   */
/* ------------------------------------------------------------------ */

function readUleb128(bytes: Uint8Array, cursor: { offset: number }): number {
  let value = 0;
  let shift = 0;
  while (cursor.offset < bytes.length && shift <= 35) {
    const byte = bytes[cursor.offset++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return value;
    shift += 7;
  }
  throw new Error('Invalid ULEB128 in decryptor');
}

function readSleb128(bytes: Uint8Array, cursor: { offset: number }): number {
  let value = 0;
  let shift = 0;
  let byte = 0;
  do {
    if (cursor.offset >= bytes.length || shift > 35) throw new Error('Invalid SLEB128 in decryptor');
    byte = bytes[cursor.offset++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80);
  if (shift < 32 && (byte & 0x40)) value -= 2 ** shift;
  return value;
}

/**
 * Parse the data section (id 11) of a WASM binary and return its initialized
 * segments. The VidSrc data-API ships a decryptor WASM whose key is split
 * across two data segments (XOR of the pair) — a standard, publicly
 * documented layout for this provider family.
 */
export function parseWasmDataSegments(
  bytes: Uint8Array
): Array<{ offset: number; data: Uint8Array }> {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    throw new Error('Invalid decryptor WASM');
  }
  const cursor = { offset: 8 };
  while (cursor.offset < bytes.length) {
    const sectionId = bytes[cursor.offset++];
    const sectionLength = readUleb128(bytes, cursor);
    const sectionEnd = cursor.offset + sectionLength;
    if (sectionEnd > bytes.length) throw new Error('Invalid decryptor section');
    if (sectionId !== 11) {
      cursor.offset = sectionEnd;
      continue;
    }
    const segments: Array<{ offset: number; data: Uint8Array }> = [];
    const count = readUleb128(bytes, cursor);
    for (let i = 0; i < count; i++) {
      const flags = readUleb128(bytes, cursor);
      let offset: number | null = null;
      if (flags === 0) {
        if (bytes[cursor.offset++] !== 0x41) throw new Error('Unsupported segment offset');
        offset = readSleb128(bytes, cursor);
        if (bytes[cursor.offset++] !== 0x0b || offset < 0) throw new Error('Unsupported segment offset');
      } else if (flags === 1) {
        offset = null; // passive segment
      } else if (flags === 2) {
        if (readUleb128(bytes, cursor) !== 0) throw new Error('Unsupported memory index');
        if (bytes[cursor.offset++] !== 0x41) throw new Error('Unsupported segment offset');
        offset = readSleb128(bytes, cursor);
        if (bytes[cursor.offset++] !== 0x0b || offset < 0) throw new Error('Unsupported segment offset');
      } else {
        throw new Error('Unsupported data segment kind');
      }
      const length = readUleb128(bytes, cursor);
      const end = cursor.offset + length;
      if (end > sectionEnd) throw new Error('Invalid data segment length');
      if (offset !== null && length >= 32) {
        segments.push({ offset, data: bytes.slice(cursor.offset, end) });
      }
      cursor.offset = end;
    }
    return segments;
  }
  throw new Error('Decryptor has no data section');
}

function rotl32(v: number, n: number): number {
  return ((v << n) | (v >>> (32 - n))) >>> 0;
}

function quarterRound(s: Uint32Array, a: number, b: number, c: number, d: number): void {
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b]) >>> 0;
  s[d] = rotl32(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) >>> 0;
  s[b] = rotl32(s[b] ^ s[c], 7);
}

function readLe32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/** ChaCha20 stream XOR (RFC 8439). `nonce` is 12 bytes. */
export function chacha20Xor(
  key: Uint8Array,
  nonce: Uint8Array,
  data: Uint8Array,
  counter = 0
): Uint8Array {
  const out = new Uint8Array(data.length);
  const initial = new Uint32Array(16);
  initial.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let i = 0; i < 8; i++) initial[4 + i] = readLe32(key, i * 4);
  initial[12] = counter >>> 0;
  for (let i = 0; i < 3; i++) initial[13 + i] = readLe32(nonce, i * 4);

  for (let offset = 0; offset < data.length; offset += 64) {
    const state = new Uint32Array(initial);
    for (let round = 0; round < 10; round++) {
      quarterRound(state, 0, 4, 8, 12);
      quarterRound(state, 1, 5, 9, 13);
      quarterRound(state, 2, 6, 10, 14);
      quarterRound(state, 3, 7, 11, 15);
      quarterRound(state, 0, 5, 10, 15);
      quarterRound(state, 1, 6, 11, 12);
      quarterRound(state, 2, 7, 8, 13);
      quarterRound(state, 3, 4, 9, 14);
    }
    const block = new Uint8Array(64);
    for (let i = 0; i < 16; i++) {
      const word = (state[i] + initial[i]) >>> 0;
      block[i * 4] = word & 0xff;
      block[i * 4 + 1] = (word >>> 8) & 0xff;
      block[i * 4 + 2] = (word >>> 16) & 0xff;
      block[i * 4 + 3] = (word >>> 24) & 0xff;
    }
    const len = Math.min(64, data.length - offset);
    for (let i = 0; i < len; i++) out[offset + i] = data[offset + i] ^ block[i];
    initial[12] = (initial[12] + 1) >>> 0;
  }
  return out;
}

/** Derive the 32-byte ChaCha20 key: XOR of a pair of WASM data segments. */
export function findDecryptorKey(wasmBytes: Uint8Array, encrypted: Uint8Array): Uint8Array {
  const segments = parseWasmDataSegments(wasmBytes);
  const probe = encrypted.subarray(0, Math.min(encrypted.length, 44));
  if (probe.length < 20) throw new Error('Encrypted payload too short');
  const nonce = probe.subarray(0, 12);
  const cipherHead = probe.subarray(12);
  for (const left of segments) {
    for (const right of segments) {
      const key = new Uint8Array(32);
      for (let i = 0; i < 32; i++) key[i] = left.data[i] ^ right.data[i];
      const plain = chacha20Xor(key, nonce, cipherHead);
      if (Buffer.from(plain).toString('utf8', 0, Math.min(plain.length, 8)) === 'https://') {
        return key;
      }
    }
  }
  throw new Error('Decryptor key layout unsupported');
}

const decryptorKeyCache = new Map<number, Promise<Uint8Array>>();

async function getVidSrcDecryptorKey(
  vs: { w?: unknown; wasm?: unknown; wasm_url?: unknown },
  headers: Record<string, string>,
  encrypted: Uint8Array
): Promise<Uint8Array> {
  if (!vs || typeof vs.w !== 'number') throw new Error('Missing decryptor metadata');
  const cacheKey = vs.w;
  const cached = decryptorKeyCache.get(cacheKey);
  if (cached) return cached;
  const pending = (async () => {
    let wasmBytes: Uint8Array;
    if (isHttps(vs.wasm_url)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(vs.wasm_url, {
          signal: controller.signal,
          headers: { 'User-Agent': BROWSER_UA, ...headers },
        });
        if (!res.ok) throw new Error(`Decryptor fetch failed (${res.status})`);
        wasmBytes = new Uint8Array(await res.arrayBuffer());
      } finally {
        clearTimeout(timer);
      }
    } else if (typeof vs.wasm === 'string' && vs.wasm) {
      wasmBytes = new Uint8Array(Buffer.from(vs.wasm, 'base64'));
    } else {
      throw new Error('Stream API provided no decryptor');
    }
    return findDecryptorKey(wasmBytes, encrypted);
  })();
  decryptorKeyCache.set(cacheKey, pending);
  pending.catch(() => decryptorKeyCache.delete(cacheKey));
  return pending;
}

/* ------------------------------------------------------------------ */
/* Provider-specific extractors                                        */
/* ------------------------------------------------------------------ */

function pickSubtitles(
  raw: unknown,
  mapOne: (item: Record<string, unknown>) => ExtractedDirectStream['subtitles'] extends (infer T)[] | undefined ? T | null : never
): NonNullable<ExtractedDirectStream['subtitles']> {
  if (!Array.isArray(raw)) return [];
  const out: NonNullable<ExtractedDirectStream['subtitles']> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const mapped = mapOne(item as Record<string, unknown>);
    if (mapped) out.push(mapped);
  }
  // Keep the default track first, then English, then the rest — max 3.
  out.sort((a, b) => {
    const score = (s: { lang: string; isDefault?: boolean }) =>
      (s.isDefault ? 2 : 0) + (/^en/i.test(s.lang) ? 1 : 0);
    return score(b) - score(a);
  });
  return out.slice(0, 3);
}

/* ---- AniPM (Settlar session flow; plain public JSON APIs) ---- */

async function anilistTitleById(anilistId: string, notes?: string[]): Promise<string> {
  const data = await fetchJsonUpTo<{ data?: { Media?: { title?: { english?: string; romaji?: string } } } }>(
    'https://graphql.anilist.co',
    { 'Content-Type': 'application/json' },
    6000,
    {
      method: 'POST',
      body: JSON.stringify({
        query: 'query($id:Int){Media(id:$id,type:ANIME){title{english romaji}}}',
        variables: { id: Number(anilistId) },
      }),
    },
    notes
  );
  const title = data?.data?.Media?.title;
  return title?.english || title?.romaji || '';
}

export function pickAniPmItem(
  items: Array<Record<string, unknown>>,
  ctx: ExtractContext
): Record<string, unknown> | null {
  if (!Array.isArray(items) || items.length === 0) return null;
  if (ctx.anilistId) {
    const byAni = items.find((i) => String(i.anilistId ?? '') === String(ctx.anilistId));
    if (byAni) return byAni;
  }
  if (ctx.malId) {
    const byMal = items.find((i) => String(i.malId ?? '') === String(ctx.malId));
    if (byMal) return byMal;
  }
  return items[0];
}

async function extractAniPmSettlar(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const embedOrigin = originOf(embedUrl) || 'https://anipm.pk';
  // AniPM's Cloudflare zone sometimes blocks datacenter IPs on one domain
  // (observed: HTTP 403 from Render on anipm.pk for every path) while its
  // alternate domains stay reachable — try them all for the search step,
  // then stick to whichever base answered.
  const bases = Array.from(
    new Set([embedOrigin, 'https://ani.pm', 'https://ani.nz', 'https://www.anipm.pk'])
  );
  const episode = Math.max(1, Number(ctx.episode) || 1);
  const lang = ctx.audio === 'dub' ? 'dub' : 'sub';
  const notes = ctx.notes;
  const headersForBase = (base: string) => ({
    Referer: `${base}/`,
    Accept: 'application/json',
  });

  // Title resolution: caller-provided → AniPM partner API (no third-party
  // dependency) → AniList GraphQL.
  let title = ctx.title?.trim() || '';
  if (!title && ctx.anilistId) {
    for (const candidate of bases) {
      const partner = await fetchJsonUpTo<{ data?: { title?: unknown } }>(
        `${candidate}/api/partner/v1/series/${encodeURIComponent(ctx.anilistId)}`,
        headersForBase(candidate),
        7000,
        {},
        notes
      );
      if (typeof partner?.data?.title === 'string') {
        title = partner.data.title;
        break;
      }
    }
  }
  if (!title && ctx.anilistId) {
    title = await anilistTitleById(ctx.anilistId, notes);
  }
  if (!title) {
    note(notes, 'anipm: could not resolve a title to search (no ctx.title, partner API and AniList failed)');
    return null;
  }

  let domain = bases[0];
  let item: Record<string, unknown> | null = null;
  for (const candidate of bases) {
    const search = await fetchJsonUpTo<{ items?: Array<Record<string, unknown>> }>(
      `${candidate}/api/anime/search?q=${encodeURIComponent(title)}`,
      headersForBase(candidate),
      7000,
      {},
      notes
    );
    const picked = pickAniPmItem(search?.items || [], ctx);
    if (picked) {
      domain = candidate;
      item = picked;
      break;
    }
  }
  if (!item) {
    note(notes, `anipm: search for "${title}" returned no usable items on any known domain`);
    return null;
  }
  const headers = headersForBase(domain);

  const source = typeof item.source === 'string' && item.source ? item.source : 'settlar';
  const route =
    (typeof item.routeId === 'string' && item.routeId) ||
    (item.slug && item.id ? `${item.slug}-${item.id}` : '');
  if (!route) {
    note(notes, 'anipm: search item has no routeId/slug');
    return null;
  }
  const seriesPath = source === 'settlar' ? 'series' : 'ani';

  const series = await fetchJsonUpTo<Record<string, unknown>>(
    `${domain}/api/anime/${seriesPath}/${encodeURIComponent(route)}?routes=e4`,
    headers,
    7000,
    {},
    notes
  );
  if (!series) {
    note(notes, `anipm: series fetch failed for route "${route}"`);
    return null;
  }
  const sid = String(series.sid ?? series.id ?? route);

  const boot = await fetchJsonUpTo<Record<string, unknown>>(
    `${domain}/api/anime/playback-bootstrap/${encodeURIComponent(source)}/${encodeURIComponent(sid)}?ep=${episode}&lang=${lang}`,
    headers,
    7000,
    {},
    notes
  );
  const selection = boot?.settlarSelection;
  if (typeof selection !== 'string' || !selection) {
    note(notes, `anipm: playback-bootstrap returned no settlarSelection (source=${source} sid=${sid} ep=${episode} lang=${lang})`);
    return null;
  }

  const sess = await fetchJsonUpTo<Record<string, unknown>>(
    `${domain}/api/anime/settlar/session?selection=${encodeURIComponent(selection)}&provider=anipm&ep=${episode}&channel=${lang}&telemetry=0`,
    headers,
    7000,
    {},
    notes
  );
  const settlarEmbedUrl = sess?.embedUrl;
  if (!isHttps(settlarEmbedUrl)) {
    note(notes, 'anipm: settlar/session returned no embedUrl');
    return null;
  }
  const tokenMatch = /[?&]t=([^&#]+)/.exec(settlarEmbedUrl);
  if (!tokenMatch) {
    note(notes, 'anipm: settlar embedUrl has no t= token');
    return null;
  }
  const settlarHost = originOf(settlarEmbedUrl) || 'https://embed.settlar.io';

  const session = await fetchJsonUpTo<Record<string, unknown>>(
    `${settlarHost}/api/embed/session?t=${encodeURIComponent(tokenMatch[1])}`,
    {
      Referer: settlarEmbedUrl,
      Origin: settlarHost,
      Accept: 'application/json',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
    },
    7000,
    {},
    notes
  );
  const sourceUrl = session?.source;
  if (!isHttps(sourceUrl)) {
    note(notes, 'settlar: embed/session returned no https source');
    return null;
  }

  return {
    url: sourceUrl,
    headers: {
      Referer: `${settlarHost}/`,
      Origin: settlarHost,
      'User-Agent': BROWSER_UA,
    },
    subtitles: pickSubtitles(session?.subtitles, (s) => {
      if (!isHttps(s.url)) return null;
      return {
        url: s.url,
        lang: String(s.srclang || s.label || ''),
        label: String(s.label || s.srclang || ''),
        isDefault: Boolean(s.default),
      };
    }),
  };
}

/* ---- VidFast (encrypted-token chain via public worker) ---- */

export function extractVidFastToken(html: string): string | null {
  const escaped = /\\"en\\":\\"([^"]+)\\"/.exec(html);
  if (escaped) return escaped[1];
  const plain = /"en"\s*:\s*"([^"]+)"/.exec(html);
  return plain ? plain[1] : null;
}

export function extractVidFastTokens(html: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/\\"en\\":\\"([^"]+)\\"/g)) {
    if (m[1]) found.add(m[1]);
  }
  for (const m of html.matchAll(/"en"\s*:\s*"([^"]+)"/g)) {
    if (m[1]) found.add(m[1]);
  }
  // The real site-data token is long; short matches are usually language
  // labels ("en":"English"). Longest candidates first.
  return [...found]
    .filter((t) => t.length >= 8)
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
}

interface VidFastRouteConfig {
  static_path: string;
  server_path: string;
  stream_path: string;
  headers: Record<string, string>;
}

let vidFastRouteCache: { cfg: VidFastRouteConfig; expiresAt: number } | null = null;

function vidFastWorkerBase(): string {
  return (process.env.VIDFAST_WORKER_URL?.trim() || 'https://vidfast.yogeshkumarjamre1.workers.dev').replace(
    /\/$/,
    ''
  );
}

async function getVidFastRouteConfig(notes?: string[]): Promise<VidFastRouteConfig | null> {
  if (vidFastRouteCache && vidFastRouteCache.expiresAt > Date.now()) {
    return vidFastRouteCache.cfg;
  }
  const worker = vidFastWorkerBase();
  const json = await fetchJsonUpTo<{ data?: Record<string, unknown>; headers?: Record<string, string> }>(
    `${worker}/route-config`,
    { Accept: 'application/json' },
    8000,
    {},
    notes
  );
  const data = json?.data;
  if (
    !data ||
    typeof data.static_path !== 'string' ||
    typeof data.server_path !== 'string' ||
    typeof data.stream_path !== 'string'
  ) {
    return null;
  }
  const cfg: VidFastRouteConfig = {
    static_path: data.static_path,
    server_path: data.server_path,
    stream_path: data.stream_path,
    headers: json.headers || {},
  };
  vidFastRouteCache = { cfg, expiresAt: Date.now() + 5 * 60_000 };
  return cfg;
}

async function extractVidFast(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const notes = ctx.notes;
  const site = originOf(embedUrl) || 'https://vidfast.vc';
  const worker = vidFastWorkerBase();

  // Fetch the embed page ourselves so we can capture its session cookies:
  // the real player's POSTs carry them (and the CSRF token is often paired
  // with a cookie), which a bare fetch from a datacenter IP otherwise lacks.
  let cookieHeader = '';
  let pageText = '';
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(embedUrl, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: `${site}/`,
        },
      });
      if (!res.ok) {
        note(notes, `vidfast: embed page -> HTTP ${res.status}`);
        return null;
      }
      const rawCookies: string[] =
        typeof (res.headers as { getSetCookie?: unknown }).getSetCookie === 'function'
          ? ((res.headers as { getSetCookie: () => string[] }).getSetCookie() ?? [])
          : [];
      cookieHeader = rawCookies
        .map((c) => c.split(';')[0].trim())
        .filter(Boolean)
        .join('; ');
      pageText = (await res.text()).slice(0, MAX_PAGE_CHARS);
    } catch (err) {
      note(notes, `vidfast: embed page -> ${errText(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  note(notes, `vidfast: embed page cookies captured: ${cookieHeader ? cookieHeader.split('; ').length : 0}`);
  const candidates = extractVidFastTokens(pageText);
  if (candidates.length === 0) {
    note(notes, 'vidfast: no "en" token found in embed page (page shape may have changed)');
    return null;
  }

  const cfg = await getVidFastRouteConfig(notes);
  if (!cfg) {
    note(notes, `vidfast: worker route-config failed (worker=${shortUrl(worker)})`);
    return null;
  }

  const postEncrypted = async (url: string): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: '{}',
        signal: controller.signal,
        headers: {
          ...cfg.headers,
          'Content-Type': 'application/json',
          // Mimic the same-origin XHR the embed player itself sends.
          Origin: site,
          'Sec-Fetch-Site': 'same-origin',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Dest': 'empty',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
      });
      if (!res.ok) {
        note(notes, `POST ${shortUrl(url)} -> HTTP ${res.status}`);
        return null;
      }
      return await res.text();
    } catch (err) {
      note(notes, `POST ${shortUrl(url)} -> ${errText(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const decrypt = async <T,>(responseText: string): Promise<T | null> =>
    fetchJsonUpTo<T>(
      `${worker}/decrypt`,
      { 'Content-Type': 'application/json' },
      8000,
      { method: 'POST', body: JSON.stringify({ response: responseText }) },
      notes
    );

  // Try each candidate token: the worker encrypts any string, but only
  // the real site-data token yields a server-list path vidfast.vc accepts
  // (wrong tokens get HTTP 404).
  for (const siteData of candidates) {
    const generated = await fetchJsonUpTo<{ payload?: unknown }>(
      `${worker}/generate`,
      { 'Content-Type': 'application/json' },
      8000,
      { method: 'POST', body: JSON.stringify({ siteData }) },
      notes
    );
    const payload = generated?.payload;
    if (typeof payload !== 'string' || !payload) {
      note(notes, `vidfast: worker /generate returned no payload (token len ${siteData.length})`);
      continue;
    }

    // NOTE: the generated payload is a multi-segment path — inserted RAW
    // (encoding its slashes as %2F makes vidfast.vc 404).
    const encServers = await postEncrypted(
      `${site}/${cfg.static_path}/${cfg.server_path}/${payload}`
    );
    if (!encServers) {
      note(notes, `vidfast: server-list POST failed (token len ${siteData.length})`);
      continue;
    }
    const decServers = await decrypt<{ data?: Array<{ name?: unknown; data?: unknown }> }>(encServers);
    const servers = Array.isArray(decServers?.data) ? decServers.data : [];
    if (servers.length === 0) {
      note(notes, 'vidfast: decrypted server list is empty');
      continue;
    }

    const collected: Array<{ name?: string; stream: ExtractedDirectStream }> = [];
    for (const server of servers.slice(0, 4)) {
      const serverId = server?.data;
      if (typeof serverId !== 'string' || !serverId) continue;
      const encStream = await postEncrypted(
        `${site}/${cfg.static_path}/${cfg.stream_path}/${serverId}`
      );
      if (!encStream) continue;
      const decStream = await decrypt<{ data?: { url?: unknown; tracks?: unknown } }>(encStream);
      const streamUrl = decStream?.data?.url;
      if (!isHttps(streamUrl)) {
        note(notes, `vidfast: stream decrypt for server ${serverId} returned no https url`);
        continue;
      }
      collected.push({
        name: typeof server?.name === 'string' && server.name ? server.name : undefined,
        stream: {
          url: streamUrl,
          headers: { Referer: `${site}/`, 'User-Agent': BROWSER_UA },
          subtitles: pickSubtitles(decStream?.data?.tracks, (t) => {
            if (t.kind !== 'captions' || !isHttps(t.file)) return null;
            return { url: t.file, lang: String(t.label || ''), label: String(t.label || '') };
          }),
        },
      });
    }
    if (collected.length > 0) {
      const [first, ...rest] = collected;
      return {
        ...first.stream,
        ...(rest.length
          ? {
              alternates: rest.map((c) => ({
                url: c.stream.url,
                headers: c.stream.headers,
                genTokenUrl: c.stream.genTokenUrl,
                subtitles: c.stream.subtitles,
                label: c.name,
              })),
            }
          : {}),
      };
    }
  }
  return null;
}

/* ---- VidSrc data-API family (stream_urls + WASM/ChaCha decryptor) ---- */

function rankVidSrcUrl(url: string): number {
  if (/\.m3u8(?:[?#]|$)/i.test(url)) return 40;
  if (/\.mp4(?:[?#]|$)/i.test(url)) return 30;
  if (/\/plp?\//i.test(url)) return 20;
  return 0;
}

async function resolveVidSrcTmdbId(
  embedUrl: string,
  ctx: ExtractContext
): Promise<{ tmdbId: string; kind: 'movie' | 'tv' } | null> {
  const host = hostnameOf(embedUrl);
  const pathMatch = /\/(movie|tv)\/([^/?#]+)/i.exec(new URL(embedUrl).pathname);
  const kind: 'movie' | 'tv' =
    ctx.kind === 'tv' || pathMatch?.[1].toLowerCase() === 'tv' ? 'tv' : 'movie';
  if (ctx.tmdbId && /^\d+$/.test(ctx.tmdbId.trim())) return { tmdbId: ctx.tmdbId.trim(), kind };
  const pathId = pathMatch?.[2] || '';
  if (/^\d+$/.test(pathId)) return { tmdbId: pathId, kind };
  const imdbId = ctx.imdbId || (/^tt\d+$/i.test(pathId) ? pathId : '');
  if (imdbId && host) {
    const info = await fetchJsonUpTo<Record<string, unknown>>(
      `https://${host}/info/${kind}/${encodeURIComponent(imdbId)}.json`,
      { Accept: 'application/json' },
      6000,
      {},
      ctx.notes
    );
    const tmdbId = info?.tmdb_id;
    if (tmdbId !== undefined && tmdbId !== null && /^\d+$/.test(String(tmdbId))) {
      return { tmdbId: String(tmdbId), kind };
    }
  }
  return null;
}

async function extractVidSrcDataApi(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const notes = ctx.notes;
  const resolved = await resolveVidSrcTmdbId(embedUrl, ctx);
  if (!resolved) {
    note(notes, 'vidsrc: could not resolve a TMDB id (no ctx.tmdbId, numeric path id, or /info probe result)');
    return null;
  }
  const { tmdbId, kind } = resolved;

  const embedHost = hostnameOf(embedUrl);
  const bases = ctx.apiBaseOverride
    ? [ctx.apiBaseOverride.replace(/\/$/, '')]
    : Array.from(
        new Set(
          [
            'https://data.vidsrcme.ru',
            embedHost ? `https://data.${embedHost}` : '',
            'https://data.vsembed.ru',
            'https://data.vidlink.pro',
          ].filter(Boolean)
        )
      );
  const playerOrigin = 'https://cloudorchestranova.com';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Referer: `${playerOrigin}/`,
  };

  for (const base of bases) {
    const params = new URLSearchParams({ type: kind, tmdb: tmdbId, stream_urls: '' });
    if (kind === 'tv') {
      params.set('season', String(Math.max(1, Number(ctx.season) || 1)));
      params.set('episode', String(Math.max(1, Number(ctx.episode) || 1)));
    }
    const payload = await fetchJsonUpTo<Record<string, any>>(
      `${base}/api.php?${params.toString()}`,
      headers,
      8000,
      {},
      notes
    );
    if (!payload || String(payload.status_code) !== '200' || !payload.data) {
      if (payload) {
        note(notes, `vidsrc: ${shortUrl(base)}/api.php status_code=${String(payload.status_code)}`);
      }
      continue;
    }
    const data = payload.data as Record<string, any>;

    let urls: string[] = [];
    if (Array.isArray(data.stream_urls)) {
      urls = data.stream_urls.filter((u: unknown): u is string => isHttps(u));
    } else if (typeof data.stream_urls === 'string' && data.stream_urls && payload.vs) {
      try {
        const encrypted = new Uint8Array(Buffer.from(data.stream_urls, 'base64'));
        const key = await getVidSrcDecryptorKey(payload.vs, headers, encrypted);
        if (encrypted.length < 12) continue;
        const plain = chacha20Xor(key, encrypted.subarray(0, 12), encrypted.subarray(12));
        urls = new TextDecoder('utf-8', { fatal: true })
          .decode(plain)
          .split('\n')
          .map((v) => v.trim())
          .filter(Boolean)
          .filter(isHttps);
      } catch (err) {
        note(notes, `vidsrc: stream_urls decryption failed (${errText(err)})`);
        continue;
      }
    }
    const ranked = urls
      .map((u) => ({ u, rank: rankVidSrcUrl(u) }))
      .filter((x) => x.rank > 0)
      .sort((a, b) => b.rank - a.rank);
    if (ranked.length === 0) {
      note(notes, `vidsrc: ${shortUrl(base)}/api.php returned no m3u8/mp4/plp urls (${urls.length} raw)`);
      continue;
    }

    const embedOrigin = originOf(embedUrl);
    const streamHeaders: Record<string, string> = {
      Referer: embedOrigin ? `${embedOrigin}/` : `${playerOrigin}/`,
      ...(embedOrigin ? { Origin: embedOrigin } : {}),
      'User-Agent': BROWSER_UA,
    };
    const genTokenUrl = isHttps(data.gen_token_url) ? data.gen_token_url : undefined;
    const alternates = ranked.slice(1, 4).map((r) => {
      let label = 'mirror';
      try {
        label = new URL(r.u).hostname;
      } catch {
        // keep generic label
      }
      return { url: r.u, headers: streamHeaders, genTokenUrl, label };
    });
    return {
      url: ranked[0].u,
      headers: streamHeaders,
      genTokenUrl,
      ...(alternates.length ? { alternates } : {}),
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* BingeAPI internal servers (Sirius, Markab, ...)                     */
/* ------------------------------------------------------------------ */

/**
 * BingeAPI's 14 internal servers, in the player's default order (public
 * docs table: number -> name). Used only as a label fallback when the
 * player's own sources list arrives unlabelled; the authoritative labels
 * come from /api/player/sources itself. Resolving every server there
 * (deduped by source URL) lets the addon list each server as its own
 * stream set - e.g. "BingeAPI - Sirius - 4K", "BingeAPI - Markab - 720p".
 */

export const BINGEAPI_SERVERS = [
  { num: 80, name: 'Sirius' },
  { num: 85, name: 'Markab' },
  { num: 87, name: 'Yildun' },
  { num: 81, name: 'Aldebaran' },
  { num: 86, name: 'Vega' },
  { num: 96, name: 'Canopus' },
  { num: 95, name: 'Regulus' },
  { num: 84, name: 'Wezen' },
  { num: 93, name: 'Mira' },
  { num: 88, name: 'Nashira' },
  { num: 82, name: 'Fomalhaut' },
  { num: 94, name: 'Tarazed' },
  { num: 91, name: 'Ogma' },
  { num: 92, name: 'Botein' },
] as const;

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

const BB_CRYPTO_SALT = '9e2b7c41a0f6d85b3c1e7a94f25d0b86';

/**
 * Decode the XOR-obfuscated player config embedded in BingeAPI/BingeBang
 * play pages (`var k=[...],d=[...]` -> `window.__BB_PLAYER__={...}`).
 * Pure function for testing.
 */
export function decodeBbPlayerConfig(html: string): string | null {
  const combined = /k\s*=\s*\[([0-9,\s]+)\]\s*,\s*d\s*=\s*\[([0-9,\s]+)\]/.exec(html);
  const keyText = combined?.[1];
  const dataText = combined?.[2];
  if (!keyText || !dataText) return null;
  const key = keyText
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v));
  const data = dataText
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v));
  if (!key.length || !data.length) return null;
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[i % key.length];
  return out.toString('utf8');
}

/**
 * Decrypt a `{enc: "<base64url>"}` player-API payload: key =
 * SHA256(salt + ticket), first 16 bytes are the IV, and the keystream is
 * SHA256(key || iv || uint32be(counter)) blocks XORed with the payload.
 * Bodies without `enc` pass through unchanged. Pure function for testing.
 */
export function decryptBbPayload(body: string, ticket: string): string {
  const match = /"enc"\s*:\s*"([^"]+)"/.exec(body);
  if (!match) return body;
  let raw: Buffer;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    raw = Buffer.from(padded, 'base64');
  } catch {
    return body;
  }
  if (raw.length <= 48) return body;
  const key = createHash('sha256').update(BB_CRYPTO_SALT + ticket, 'utf8').digest();
  const iv = raw.subarray(0, 16);
  const payload = raw.subarray(16);
  const out = Buffer.alloc(payload.length);
  let offset = 0;
  let counter = 0;
  while (offset < payload.length) {
    const counterBuf = Buffer.alloc(4);
    counterBuf.writeUInt32BE(counter >>> 0, 0);
    const stream = createHash('sha256')
      .update(Buffer.concat([key, Buffer.from(iv), counterBuf]))
      .digest();
    const block = Math.min(32, payload.length - offset);
    for (let i = 0; i < block; i++) out[offset + i] = payload[offset + i] ^ stream[i];
    offset += block;
    counter++;
  }
  return out.toString('utf8');
}

async function fetchBbText(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 8000
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal, headers });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * BingeAPI resolves each internal server through its ticket-protected
 * player API (the same player as BingeBang): decode the page ticket,
 * GET /api/player/sources for the server list, then
 * GET /api/player/resolve?src=<source_url> per server. Static HTML
 * scraping can only ever find the one default source, which is why the
 * previous servers= pinning approach collapsed to a single entry.
 * Falls back to generic extraction when the player API is unreachable.
 */
async function extractBingeApiServers(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const origin = originOf(embedUrl);
  const fallback = async (): Promise<ExtractedDirectStream | null> => {
    try {
      return await extractGeneric(embedUrl, ctx);
    } catch {
      return null;
    }
  };
  if (!origin) return fallback();

  const page = await fetchPageText(embedUrl, undefined, 8000, ctx.notes);
  if (!page) return fallback();
  const cfgText = decodeBbPlayerConfig(page.text);
  const ticket = cfgText ? /ticket:\s*"([^"]+)"/.exec(cfgText)?.[1] : undefined;
  if (!cfgText || !ticket) {
    note(ctx.notes, 'bingeapi player: no ticket config on page');
    return fallback();
  }
  const sourcesRaw = /sourcesUrl:\s*"([^"]+)"/.exec(cfgText)?.[1] || '/api/player/sources';
  let sourcesUrl: string;
  try {
    sourcesUrl = new URL(sourcesRaw, `${origin}/`).toString();
  } catch {
    sourcesUrl = `${origin}/api/player/sources`;
  }
  const playerHeaders: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/plain, */*',
    Referer: page.finalUrl || embedUrl,
    Origin: origin,
    'X-BB-Player': '1',
    'X-BB-Ticket': ticket,
  };
  const parseBbJson = (body: string | null): Record<string, any> | null => {
    if (!body) return null;
    try {
      const value = JSON.parse(decryptBbPayload(body, ticket)) as unknown;
      return value && typeof value === 'object' ? (value as Record<string, any>) : null;
    } catch {
      return null;
    }
  };

  const sourcesJson = parseBbJson(await fetchBbText(sourcesUrl, playerHeaders));
  const serversRaw: unknown[] = Array.isArray(sourcesJson?.servers) ? sourcesJson.servers : [];
  if (!serversRaw.length) {
    note(ctx.notes, `bingeapi player: sources empty/failed (${shortUrl(sourcesUrl)})`);
    return fallback();
  }

  const mediaHeaders: Record<string, string> = {
    Referer: `${origin}/`,
    Origin: origin,
    'User-Agent': BROWSER_UA,
  };
  const resolvedList = await mapConcurrent(serversRaw, 4, async (srvRaw, idx) => {
    const srv =
      srvRaw && typeof srvRaw === 'object' ? (srvRaw as Record<string, any>) : {};
    const sourceUrl = [srv.source_url, srv.sourceUrl, srv.src].find(
      (v): v is string => typeof v === 'string' && v.length > 0
    );
    if (!sourceUrl) return null;
    const labelRaw = [srv.label, srv.name]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
      ?.trim();
    const label =
      labelRaw && !/^server\s*\d+$/i.test(labelRaw)
        ? labelRaw
        : BINGEAPI_SERVERS[idx]?.name || labelRaw || `Server ${idx + 1}`;

    let resolvedJson: Record<string, any> | null = null;
    for (let attempt = 0; attempt < 2 && !resolvedJson; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 250));
      let resolveUrl: string;
      try {
        const u = new URL('/api/player/resolve', `${origin}/`);
        u.searchParams.set('src', sourceUrl);
        resolveUrl = u.toString();
      } catch {
        return null;
      }
      const candidate = parseBbJson(await fetchBbText(resolveUrl, playerHeaders));
      if (candidate && typeof candidate.url === 'string' && candidate.url) {
        resolvedJson = candidate;
      }
    }
    if (!resolvedJson) return null;
    const streamUrl = resolvedJson.url as string;
    if (!isHttps(streamUrl)) return null;
    const subtitles = Array.isArray(resolvedJson.subtitles)
      ? resolvedJson.subtitles
          .map((sub: any) => {
            if (!sub || typeof sub !== 'object' || !isHttps(sub.url)) return null;
            const lang = String(sub.lang || sub.language || '');
            const subLabel = String(sub.label || sub.name || lang || '');
            return { url: sub.url as string, lang: lang || subLabel || 'und', label: subLabel || lang };
          })
          .filter(
            (x): x is { url: string; lang: string; label: string } => Boolean(x)
          )
      : undefined;
    return {
      label,
      source: {
        url: streamUrl,
        headers: mediaHeaders,
        ...(subtitles && subtitles.length ? { subtitles } : {}),
      } satisfies ExtractedDirectStream,
    };
  });

  const seen = new Set<string>();
  const collected: Array<{ label: string; source: ExtractedDirectStream }> = [];
  for (const item of resolvedList) {
    if (!item || seen.has(item.source.url)) continue;
    seen.add(item.source.url);
    collected.push(item);
  }
  if (collected.length === 0) {
    note(ctx.notes, 'bingeapi player: no server resolved');
    return fallback();
  }
  const [first, ...rest] = collected;
  return {
    ...first.source,
    label: first.label,
    ...(rest.length
      ? {
          alternates: rest.map((c) => ({
            url: c.source.url,
            headers: c.source.headers,
            genTokenUrl: c.source.genTokenUrl,
            subtitles: c.source.subtitles,
            label: c.label,
          })),
        }
      : {}),
  };
}

export async function extractViaProvider(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const host = hostnameOf(embedUrl);
  try {
    if (
      ctx.serverId === 'anime_anipm' ||
      host === 'anipm.pk' ||
      host === 'ani.pm' ||
      host === 'ani.nz' ||
      host.endsWith('.anipm.pk')
    ) {
      return await extractAniPmSettlar(embedUrl, ctx);
    }
    if (
      ctx.serverId === 'guru1_bingeapi' ||
      host === 'bingeapi.st' ||
      host.endsWith('.bingeapi.st')
    ) {
      return await extractBingeApiServers(embedUrl, ctx);
    }
    if (ctx.serverId === 'guru4_vidfast' || host === 'vidfast.vc' || host.endsWith('.vidfast.vc')) {
      return await extractVidFast(embedUrl, ctx);
    }
    if (
      ctx.serverId === 'guru2_vidsrc' ||
      host.startsWith('vidsrc.') ||
      host.startsWith('vsembed.') ||
      host.includes('vidsrc')
    ) {
      return await extractVidSrcDataApi(embedUrl, ctx);
    }
  } catch (err) {
    note(ctx.notes, `provider chain threw: ${errText(err)}`);
    return null;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Generic API-lead following (BingeAPI / VidNext / VidMario / …)      */
/* ------------------------------------------------------------------ */

function findScriptSrcs(html: string, baseUrl: string): string[] {
  const srcs: string[] = [];
  const re = /<script[^>]+src\s*=\s*(["'])(.*?)\1/gi;
  for (const match of html.matchAll(re)) {
    const raw = match[2]?.trim();
    if (!raw) continue;
    try {
      const resolved = new URL(raw, baseUrl).toString();
      const lower = resolved.toLowerCase();
      if (/google-analytics|googletagmanager|doubleclick|adsbygoogle|cloudflare.*insights|\/analytics/.test(lower)) continue;
      if (!srcs.includes(resolved)) srcs.push(resolved);
    } catch {
      // ignore
    }
  }
  return srcs.slice(0, 5);
}

export function extractApiLeads(corpus: string, baseUrl: string): string[] {
  const leads = new Set<string>();
  const quoted = /["'`](https?:\/\/[^\s"'`<>\\]+|\/[^\s"'`<>\\]+)["'`]/g;
  for (const match of corpus.matchAll(quoted)) {
    const raw = match[1];
    if (raw.includes('${') || /\.(?:js|css|png|jpe?g|gif|webp|svg|woff2?|ico)(?:[?#]|$)/i.test(raw)) continue;
    if (!/\/api(?:\/|[?#]|$)/i.test(raw) && !/\/v\d+\//i.test(raw) && !/\.json(?:[?#]|$)/i.test(raw)) continue;
    try {
      const absolute = new URL(raw, baseUrl).toString();
      if (/^https?:\/\//i.test(absolute)) leads.add(absolute);
    } catch {
      // ignore
    }
    if (leads.size >= 4) break;
  }
  return [...leads];
}

const bundleTextCache = new Map<string, { text: string; expiresAt: number }>();
const BUNDLE_CACHE_TTL_MS = 10 * 60_000;

async function followApiLeads(
  pageText: string,
  pageUrl: string,
  notes?: string[]
): Promise<ExtractedDirectStream | null> {
  const headersFor = (u: string): Record<string, string> => ({
    Referer: u,
    'User-Agent': BROWSER_UA,
  });

  // 1. Fetch same-page script bundles and search them (media URL or API lead).
  const bundles: string[] = [];
  for (const src of findScriptSrcs(pageText, pageUrl)) {
    const cachedBundle = bundleTextCache.get(src);
    if (cachedBundle && cachedBundle.expiresAt > Date.now()) {
      bundles.push(cachedBundle.text);
      continue;
    }
    const fetched = await fetchTextUpTo(src, headersFor(pageUrl), 6000, 1_000_000, notes);
    if (fetched) {
      bundles.push(fetched.text);
      bundleTextCache.set(src, {
        text: fetched.text,
        expiresAt: Date.now() + BUNDLE_CACHE_TTL_MS,
      });
    }
  }
  const corpus = [pageText, ...bundles].join('\n');
  const fromScripts = findMediaUrlsInHtml(corpus, pageUrl);
  if (fromScripts.length > 0) {
    const headers = headersFor(pageUrl);
    const alternates = distinctHostAlternates(fromScripts, headers, fromScripts[0]);
    return {
      url: fromScripts[0],
      headers,
      ...(alternates.length ? { alternates } : {}),
    };
  }

  // 2. Follow up to four API-looking endpoints referenced by the page/scripts.
  const leads = extractApiLeads(corpus, pageUrl);
  for (const lead of leads) {
    const fetched = await fetchTextUpTo(lead, headersFor(pageUrl), 6000, 1_000_000, notes);
    if (!fetched) continue;
    const urls = findMediaUrlsInHtml(fetched.text, fetched.finalUrl);
    if (urls.length > 0) {
      const headers = headersFor(fetched.finalUrl);
      const alternates = distinctHostAlternates(urls, headers, urls[0]);
      return {
        url: urls[0],
        headers,
        ...(alternates.length ? { alternates } : {}),
      };
    }
  }
  note(notes, `generic: no media url in page/scripts/api leads (${bundles.length} bundles, ${leads.length} leads)`);
  return null;
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Try to extract a direct media URL (m3u8/mp4/mpd) from a provider embed
 * page. Returns null when the page does not expose one in its HTML/JS
 * (e.g. the source is built by executing JS or sits behind a bot wall) —
 * callers should then fall back to an `externalUrl` browser stream.
 */
export async function extractDirectStreamUrl(
  embedUrl: string,
  ctx: ExtractContext = {}
): Promise<ExtractedDirectStream | null> {
  const cached = cache.get(embedUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const result = await extractUncached(embedUrl, ctx);

  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(embedUrl, {
    value: result,
    expiresAt: Date.now() + (result ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
  });
  return result;
}

async function extractUncached(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  // Provider-specific API chains first (AniPM Settlar, VidFast token chain,
  // VidSrc data-API) — these resolve sources that are not in the page HTML.
  const viaProvider = await extractViaProvider(embedUrl, ctx);
  if (viaProvider) return viaProvider;
  return extractGeneric(embedUrl, ctx);
}

async function extractGeneric(
  embedUrl: string,
  ctx: ExtractContext
): Promise<ExtractedDirectStream | null> {
  const page = await fetchPageText(embedUrl, undefined, 6000, ctx.notes);
  if (!page) {
    note(ctx.notes, 'generic: embed page fetch failed');
    return null;
  }

  const origin = (() => {
    try {
      return new URL(page.finalUrl).origin;
    } catch {
      return undefined;
    }
  })();
  const headersFor = (pageUrl: string): Record<string, string> => ({
    Referer: pageUrl,
    ...(origin ? { Origin: origin } : {}),
    'User-Agent': BROWSER_UA,
  });

  const direct = findMediaUrlsInHtml(page.text, page.finalUrl);
  if (direct.length > 0) {
    const headers = headersFor(page.finalUrl);
    const alternates = distinctHostAlternates(direct, headers, direct[0]);
    return {
      url: direct[0],
      headers,
      ...(alternates.length ? { alternates } : {}),
    };
  }

  // One level of iframe following: embed page -> inner player page -> source.
  const iframes = findIframeSrcs(page.text, page.finalUrl).filter((u) => u !== page.finalUrl);
  if (iframes.length > 0) {
    const nested = await Promise.all(
      iframes.map(async (iframeUrl) => {
        const nestedPage = await fetchPageText(iframeUrl, page.finalUrl, 5000, ctx.notes);
        if (!nestedPage) return null;
        const urls = findMediaUrlsInHtml(nestedPage.text, nestedPage.finalUrl);
        if (urls.length === 0) return null;
        return {
          url: urls[0],
          headers: headersFor(nestedPage.finalUrl),
        } satisfies ExtractedDirectStream;
      })
    );

    const foundList = nested.filter((x): x is ExtractedDirectStream => Boolean(x));
    const found = foundList[0];
    if (found) {
      const primaryHost = hostnameOf(found.url);
      const alternates = foundList
        .slice(1)
        .filter((x) => hostnameOf(x.url) && hostnameOf(x.url) !== primaryHost)
        .map((x) => ({ url: x.url, headers: x.headers, label: hostnameOf(x.url) }));
      return {
        ...found,
        ...(alternates.length ? { alternates } : {}),
      };
    }
  }

  // Last resort: follow the page's own script bundles / API references
  // (BingeAPI, VidNext, VidMario-style JS players).
  return followApiLeads(page.text, page.finalUrl, ctx.notes);
}
