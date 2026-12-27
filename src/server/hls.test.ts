/**
 * Offline tests for in-app playback: stream extraction helpers, the signed
 * HLS proxy token/playlist rewriting, and an end-to-end proxy round-trip
 * against a local Referer-locked upstream (no external network needed).
 *
 * Run: npm test   (tsx --test src/server/hls.test.ts)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import express from 'express';
import {
  chacha20Xor,
  extractApiLeads,
  decodeBbPlayerConfig,
  decryptBbPayload,
  extractDirectStreamUrl,
  extractViaProvider,
  extractVidFastToken,
  findDecryptorKey,
  findMediaUrlsInHtml,
  parseWasmDataSegments,
  pickAniPmItem,
  unpackPackedJs,
} from './extractDirectStream.ts';
import {
  buildProxiedStreamUrl,
  createHlsProxyHandler,
  decodePlaylistBytes,
  decodeProxyTarget,
  encodeProxyTarget,
  fetchHlsVariants,
  mergeCookieHeader,
  parseHlsVariants,
  rewritePlaylist,
} from './hlsProxy.ts';

const BASE = 'https://addon.example.com';

describe('findMediaUrlsInHtml', () => {
  it('finds a plain absolute m3u8', () => {
    const html = `<script>var src = "https://cdn.example.com/hls/master.m3u8?token=abc";</script>`;
    const urls = findMediaUrlsInHtml(html, 'https://provider.example/embed/movie/tt1');
    assert.ok(urls.includes('https://cdn.example.com/hls/master.m3u8?token=abc'));
  });

  it('finds JSON-escaped URLs (https:\\/\\/...)', () => {
    const html = String.raw`{"source":"https:\/\/cdn2.example.com\/vid\/index.m3u8?auth=x"}`;
    const urls = findMediaUrlsInHtml(html, 'https://provider.example/embed/1');
    assert.ok(urls.some((u) => u === 'https://cdn2.example.com/vid/index.m3u8?auth=x'));
  });

  it('resolves quoted relative and protocol-relative URLs', () => {
    const html = `<video src="/hls/rel.m3u8"></video><script>var a="//cdn3.example.com/p.m3u8";</script>`;
    const urls = findMediaUrlsInHtml(html, 'https://provider.example/watch/tt1');
    assert.ok(urls.includes('https://provider.example/hls/rel.m3u8'));
    assert.ok(urls.includes('https://cdn3.example.com/p.m3u8'));
  });

  it('unpacks Dean Edwards packed JS and finds the hidden m3u8', () => {
    // payload tokens 0,1,2 -> dict entries
    const dict = 'https://packed.example.com/master.m3u8|play|src'.split('|');
    const packed =
      `eval(function(p,a,c,k,e,d){e=function(c){return c};while(c--){if(k[c])p=p.replace(/\\b\\w+\\b/g,k[c])}return p}` +
      `('0;1.2="0"',36,3,'${dict.join('|')}'.split('|'),0,{}))`;
    const unpacked = unpackPackedJs(packed);
    assert.ok(unpacked[0].includes('https://packed.example.com/master.m3u8'));

    const urls = findMediaUrlsInHtml(`<script>${packed}</script>`, 'https://provider.example/e');
    assert.ok(urls.includes('https://packed.example.com/master.m3u8'));
  });

  it('ignores trailers/samples and non-media files', () => {
    const html = `"https://cdn.example.com/trailer.m3u8" "https://cdn.example.com/poster.jpg"`;
    const urls = findMediaUrlsInHtml(html, 'https://provider.example/e');
    assert.equal(urls.length, 0);
  });
});

describe('proxy tokens', () => {
  it('round-trips upstream url + referer + headers', () => {
    const token = encodeProxyTarget({
      u: 'https://cdn.example.com/a/master.m3u8?x=1',
      r: 'https://provider.example/embed/movie/tt1',
      h: { Referer: 'https://provider.example/embed/movie/tt1' },
    });
    const decoded = decodeProxyTarget(token);
    assert.equal(decoded?.u, 'https://cdn.example.com/a/master.m3u8?x=1');
    assert.equal(decoded?.r, 'https://provider.example/embed/movie/tt1');
  });

  it('rejects tampered tokens', () => {
    const token = encodeProxyTarget({ u: 'https://cdn.example.com/a.m3u8' });
    const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
    assert.equal(decodeProxyTarget(tampered), null);
    assert.equal(decodeProxyTarget('not-a-token'), null);
  });

  it('proxied stream URLs end in .m3u8 for player format sniffing', () => {
    const url = buildProxiedStreamUrl(BASE, 'https://cdn.example.com/a/seg.mp4');
    assert.ok(url.startsWith(`${BASE}/hls-proxy/`));
    assert.ok(url.endsWith('.m3u8'));
    // and the .m3u8 suffix still decodes back to the upstream
    const token = url.split('/hls-proxy/')[1];
    assert.equal(decodeProxyTarget(token)?.u, 'https://cdn.example.com/a/seg.mp4');
  });
});

describe('rewritePlaylist', () => {
  it('rewrites variant lines, segment lines and URI attributes', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000',
      '720/index.m3u8',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MAP:URI="init.mp4"',
      'seg-001.ts',
      '',
    ].join('\n');
    const rewritten = rewritePlaylist(
      playlist,
      'https://cdn.example.com/hls/720/index.m3u8',
      BASE,
      'https://provider.example/embed/1'
    );

    const lines = rewritten.split('\n');
    assert.ok(lines[2].startsWith(`${BASE}/hls-proxy/`));
    assert.ok(lines[3].includes(`URI="${BASE}/hls-proxy/`));
    assert.ok(lines[4].includes(`URI="${BASE}/hls-proxy/`));
    assert.ok(lines[5].startsWith(`${BASE}/hls-proxy/`));

    // Each rewritten URI must decode to the correct absolute upstream URL.
    const upstreamOf = (proxyUrl: string) => {
      const token = proxyUrl.split('/hls-proxy/')[1].split('/')[0];
      return decodeProxyTarget(token)?.u;
    };
    assert.equal(upstreamOf(lines[2]), 'https://cdn.example.com/hls/720/720/index.m3u8');
    assert.equal(upstreamOf(lines[5]), 'https://cdn.example.com/hls/720/seg-001.ts');
    const keyMatch = /URI="([^"]+)"/.exec(lines[3]);
    assert.ok(keyMatch);
    assert.equal(upstreamOf(keyMatch[1]), 'https://cdn.example.com/hls/720/key.bin');
  });
});

describe('hls proxy end-to-end (local Referer-locked upstream)', () => {
  it('serves a rewritten playlist and proxied segments with the provider Referer', async () => {
    // Upstream CDN: 403s unless the request carries the embed Referer.
    let sawReferer = '';
    const upstream = http.createServer((req, res) => {
      sawReferer = req.headers.referer || '';
      if (!String(req.headers.referer || '').includes('provider.example')) {
        res.writeHead(403).end('forbidden');
        return;
      }
      if (req.url === '/hls/master.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720/index.m3u8\n');
        return;
      }
      if (req.url === '/hls/720/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:10,\nseg.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (req.url === '/hls/720/seg.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end('SEGMENT-BYTES');
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const app = express();
    // Like the real server, rewrite against the host the client used.
    const handler = createHlsProxyHandler((req) => `http://${req.headers.host}`);
    app.all('/hls-proxy/:token', handler);
    app.all('/hls-proxy/:token/*', handler);
    const proxyServer = http.createServer(app);
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as AddressInfo).port;

    try {
      const masterUrl = buildProxiedStreamUrl(
        `http://127.0.0.1:${proxyPort}`,
        `http://127.0.0.1:${upstreamPort}/hls/master.m3u8`,
        'https://provider.example/embed/movie/tt1'
      );

      const masterRes = await fetch(masterUrl);
      assert.equal(masterRes.status, 200);
      const masterText = await masterRes.text();
      assert.ok(masterText.startsWith('#EXTM3U'));
      const variantLine = masterText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(variantLine, 'master playlist should contain a proxied variant URL');
      assert.ok(
        sawReferer.includes('provider.example'),
        'proxy must send the provider Referer upstream'
      );

      const mediaRes = await fetch(variantLine);
      assert.equal(mediaRes.status, 200);
      const mediaText = await mediaRes.text();
      const segLine = mediaText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(segLine, 'media playlist should contain a proxied segment URL');

      const segRes = await fetch(segLine);
      assert.equal(segRes.status, 200);
      assert.equal(await segRes.text(), 'SEGMENT-BYTES');

      // Forged token is refused rather than proxied.
      const forged = await fetch(`http://127.0.0.1:${proxyPort}/hls-proxy/forged.sig.m3u8`);
      assert.equal(forged.status, 403);
    } finally {
      proxyServer.close();
      upstream.close();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Provider extractor chains (local fixtures, no external network)     */
/* ------------------------------------------------------------------ */

function ulebEncode(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    out.push(byte);
  } while (v > 0);
  return out;
}

/** Build a minimal WASM binary whose two data segments XOR to `key`. */
function buildDecryptorWasm(key: Uint8Array): Uint8Array {
  const segA = Array.from({ length: 32 }, (_, i) => i * 7 + 3);
  const segB = Array.from(segA, (byte, i) => byte ^ key[i]);
  const segment = (offset: number, data: number[]) => [
    0x00, // flags: active, memidx 0 (implicit)
    0x41, // i32.const
    ...ulebEncode(offset), // sleb-positive offsets < 64 encode identically
    0x0b, // end
    ...ulebEncode(data.length),
    ...data,
  ];
  const body = [
    ...ulebEncode(2),
    ...segment(0, segA),
    ...segment(32, segB),
  ];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    11,
    ...ulebEncode(body.length),
    ...body,
  ]);
}

describe('ChaCha20 + WASM decryptor key', () => {
  it('matches OpenSSL ChaCha20-Poly1305 encryption at counter 1 (RFC 8439 AEAD layout)', () => {
    const key = randomBytes(32);
    const nonce = randomBytes(12);
    const data = Buffer.from('https://cdn.example.com/master.m3u8?token=abc');
    const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    const opensslCiphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    // AEAD encrypts data starting at block counter 1 (counter 0 = poly key).
    const ours = Buffer.from(chacha20Xor(key, nonce, data, 1));
    assert.deepEqual(ours, opensslCiphertext);
    // and our counter-0 stream round-trips
    const roundtrip = Buffer.from(chacha20Xor(key, nonce, Buffer.from(ours), 1));
    assert.deepEqual(roundtrip, data);
  });

  it('derives the XOR key from a crafted WASM data section', () => {
    const key = randomBytes(32);
    const wasm = buildDecryptorWasm(key);
    assert.equal(parseWasmDataSegments(wasm).length, 2);
    const nonce = randomBytes(12);
    const plain = Buffer.from('https://cdn.example.com/a/master.m3u8');
    const encrypted = Buffer.concat([nonce, Buffer.from(chacha20Xor(key, nonce, plain, 0))]);
    const derived = findDecryptorKey(wasm, encrypted);
    assert.deepEqual(Buffer.from(derived), Buffer.from(key));
  });
});

describe('VidFast token extraction', () => {
  it('finds the escaped and plain "en" payloads', () => {
    assert.equal(extractVidFastToken(String.raw`{"x\":\"en\":\"TOKEN1\"}`), 'TOKEN1');
    assert.equal(extractVidFastToken(String.raw`\"en\":\"TOKENABC\"`), 'TOKENABC');
    assert.equal(extractVidFastToken('{"en":"TOKENXYZ"}'), 'TOKENXYZ');
    assert.equal(extractVidFastToken('<html>no token here</html>'), null);
  });
});

describe('AniPM item picking', () => {
  it('prefers exact AniList, then MAL matches over first hit', () => {
    const items = [
      { anilistId: '999', malId: '888', title: 'Other' },
      { anilistId: '16498', malId: '16498', title: 'AoT' },
    ] as Array<Record<string, unknown>>;
    assert.equal(pickAniPmItem(items, { anilistId: '16498' })?.title, 'AoT');
    assert.equal(pickAniPmItem(items, { malId: '888' })?.title, 'Other');
    assert.equal(pickAniPmItem(items, {})?.title, 'Other');
    assert.equal(pickAniPmItem([], { anilistId: '1' }), null);
  });
});

describe('generic API leads', () => {
  it('collects quoted /api/ leads, skips templates and assets', () => {
    const corpus = [
      'fetch("/api/player/sources?tmdb=550")',
      'const u = "https://api.example.com/v1/title/550.json"',
      'const t = `/api/x/${id}/y`',
      'import "/static/chunk.js"',
    ].join('\n');
    const leads = extractApiLeads(corpus, 'https://provider.example/watch/1');
    assert.ok(leads.includes('https://provider.example/api/player/sources?tmdb=550'));
    assert.ok(leads.includes('https://api.example.com/v1/title/550.json'));
    assert.equal(leads.length, 2);
  });
});

async function listenOn(srv: http.Server): Promise<number> {
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  return (srv.address() as AddressInfo).port;
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

describe('provider chains against local fixtures', () => {
  it('AniPM Settlar flow resolves a direct source + subtitles', async () => {
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://fixture.local');
      const json = (obj: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === '/api/anime/search') {
        return json({
          items: [
            { id: 999, source: 'settlar', routeId: 'wrong-999', anilistId: '1', malId: '2' },
            { id: 1631, source: 'settlar', routeId: 'attack-on-titan-1631', anilistId: '16498', malId: 16498 },
          ],
        });
      }
      if (url.pathname === '/api/anime/series/attack-on-titan-1631') {
        return json({ id: 1631, sid: '1631', episodes: [{ number: 1, sub: true, dub: true }] });
      }
      if (url.pathname === '/api/anime/playback-bootstrap/settlar/1631') {
        return json({ settlarSelection: 'SEL-TOKEN' });
      }
      if (url.pathname === '/api/anime/settlar/session') {
        assert.equal(url.searchParams.get('selection'), 'SEL-TOKEN');
        return json({ embedUrl: `http://127.0.0.1:${port}/embed?t=EMBED-TOKEN` });
      }
      if (url.pathname === '/api/embed/session') {
        assert.equal(url.searchParams.get('t'), 'EMBED-TOKEN');
        return json({
          source: 'https://media.settlar.example/hls/master.m3u8',
          subtitles: [
            { url: 'https://media.settlar.example/en.vtt', srclang: 'en', label: 'English', default: true },
          ],
        });
      }
      res.writeHead(404).end();
    });
    const port = await listenOn(srv);
    try {
      const result = await extractViaProvider(`http://127.0.0.1:${port}/embed/ani/16498/1/sub`, {
        serverId: 'anime_anipm',
        kind: 'anime',
        anilistId: '16498',
        episode: 1,
        audio: 'sub',
        title: 'Attack on Titan',
      });
      assert.ok(result, 'AniPM fixture chain should resolve');
      assert.equal(result.url, 'https://media.settlar.example/hls/master.m3u8');
      assert.equal(result.headers.Referer, `http://127.0.0.1:${port}/`);
      assert.equal(result.subtitles?.length, 1);
      assert.equal(result.subtitles?.[0].lang, 'en');
    } finally {
      srv.close();
    }
  });

  it('VidFast token chain resolves via worker route-config/generate/decrypt', async () => {
    const prevWorker = process.env.VIDFAST_WORKER_URL;
    const srv = http.createServer(async (req, res) => {
      const url = req.url || '';
      const json = (obj: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url.startsWith('/movie/')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><script>self.__next_f.push([1,"{\\"en\\":\\"TOKEN123\\"}"])</script></html>');
        return;
      }
      if (url === '/route-config') {
        return json({
          data: { static_path: 'static', server_path: 'servers', stream_path: 'stream' },
          headers: { Referer: `http://127.0.0.1:${port}/`, 'X-CSRF-Token': 'csrf1' },
        });
      }
      if (url === '/generate') {
        const body = JSON.parse(await readBody(req));
        assert.equal(body.siteData, 'TOKEN123');
        return json({ payload: 'PAYLOAD' });
      }
      if (url === '/static/servers/PAYLOAD') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('ENC_SERVERS');
      }
      if (url === '/static/stream/SRV1') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('ENC_STREAM');
      }
      if (url === '/decrypt') {
        const body = JSON.parse(await readBody(req));
        if (body.response === 'ENC_SERVERS') return json({ data: [{ name: 'VFast', data: 'SRV1' }] });
        if (body.response === 'ENC_STREAM') {
          return json({
            data: {
              url: 'https://cdn.vidfast.example/master.m3u8',
              tracks: [{ kind: 'captions', file: 'https://cdn.vidfast.example/en.vtt', label: 'English' }],
            },
          });
        }
      }
      res.writeHead(404).end();
    });
    const port = await listenOn(srv);
    process.env.VIDFAST_WORKER_URL = `http://127.0.0.1:${port}`;
    try {
      const result = await extractViaProvider(`http://127.0.0.1:${port}/movie/tt0137523`, {
        serverId: 'guru4_vidfast',
        kind: 'movie',
        imdbId: 'tt0137523',
      });
      assert.ok(result, 'VidFast fixture chain should resolve');
      assert.equal(result.url, 'https://cdn.vidfast.example/master.m3u8');
      assert.equal(result.subtitles?.[0]?.url, 'https://cdn.vidfast.example/en.vtt');
    } finally {
      if (prevWorker === undefined) delete process.env.VIDFAST_WORKER_URL;
      else process.env.VIDFAST_WORKER_URL = prevWorker;
      srv.close();
    }
  });

  it('VidSrc data-API chain decrypts WASM/ChaCha stream_urls', async () => {
    const key = randomBytes(32);
    const wasm = buildDecryptorWasm(key);
    const nonce = randomBytes(12);
    const plain = Buffer.from('https://cdn.vidsrc.example/hls/movie.m3u8\nhttps://cdn.vidsrc.example/movie.mp4');
    const encrypted = Buffer.concat([nonce, Buffer.from(chacha20Xor(key, nonce, plain, 0))]);
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://fixture.local');
      if (url.pathname === '/api.php') {
        assert.equal(url.searchParams.get('tmdb'), '550');
        assert.equal(req.headers.referer, 'https://cloudorchestranova.com/');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status_code: '200',
            data: {
              stream_urls: encrypted.toString('base64'),
              gen_token_url: 'https://cdn.vidsrc.example/generate.php',
            },
            vs: { w: 424242, wasm: Buffer.from(wasm).toString('base64') },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    const port = await listenOn(srv);
    try {
      const result = await extractViaProvider('https://vidsrc.sh/embed/movie/550', {
        serverId: 'guru2_vidsrc',
        kind: 'movie',
        tmdbId: '550',
        apiBaseOverride: `http://127.0.0.1:${port}`,
      });
      assert.ok(result, 'VidSrc fixture chain should resolve');
      // m3u8 ranks above mp4
      assert.equal(result.url, 'https://cdn.vidsrc.example/hls/movie.m3u8');
      assert.equal(result.genTokenUrl, 'https://cdn.vidsrc.example/generate.php');
    } finally {
      srv.close();
    }
  });
});

describe('proxy: extension-less playlists, gen tokens, JPEG-prefixed segments', () => {
  it('handles all three against a local upstream', async () => {
    const tsPacket = Buffer.alloc(188, 0x42);
    tsPacket[0] = 0x47;
    const tsSegment = Buffer.concat([tsPacket, tsPacket, tsPacket]);
    const jpegPrefixed = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from('FAKEJPEGPHOTO'),
      tsSegment,
    ]);

    const upstream = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://upstream.local');
      if (url.pathname === '/gen') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token: 'good-jwt' }));
        return;
      }
      if (url.pathname === '/obj/master') {
        // Extension-less playlist with a generic content type.
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end('#EXTM3U\n#EXTINF:10,\nseg.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (url.pathname === '/obj/seg.ts') {
        if (url.searchParams.get('token') !== 'good-jwt') {
          res.writeHead(403).end('missing token');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(jpegPrefixed);
        return;
      }
      res.writeHead(404).end();
    });
    const upstreamPort = await listenOn(upstream);

    const app = express();
    const handler = createHlsProxyHandler((req) => `http://${req.headers.host}`);
    app.all('/hls-proxy/:token', handler);
    app.all('/hls-proxy/:token/*', handler);
    const proxyServer = http.createServer(app);
    const proxyPort = await listenOn(proxyServer);

    try {
      const masterUrl = buildProxiedStreamUrl(
        `http://127.0.0.1:${proxyPort}`,
        `http://127.0.0.1:${upstreamPort}/obj/master`,
        'https://provider.example/embed/1',
        undefined,
        `http://127.0.0.1:${upstreamPort}/gen`
      );
      const masterRes = await fetch(masterUrl);
      assert.equal(masterRes.status, 200);
      const masterText = await masterRes.text();
      assert.ok(masterText.startsWith('#EXTM3U'), 'extension-less playlist should be detected + rewritten');
      const segLine = masterText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(segLine);

      const segRes = await fetch(segLine);
      assert.equal(segRes.status, 200);
      assert.equal(segRes.headers.get('content-type'), 'video/mp2t');
      const segBytes = Buffer.from(await segRes.arrayBuffer());
      assert.deepEqual(segBytes, tsSegment, 'JPEG photo prefix should be stripped');
    } finally {
      proxyServer.close();
      upstream.close();
    }
  });
});

describe('HLS variant listing', () => {
  it('parses STREAM-INF variants, dedupes by height, sorts best first', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
      '360/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
      '1080/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720',
      '720/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080',
      '1080-alt/index.m3u8',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio/main.m3u8"',
    ].join('\n');
    const variants = parseHlsVariants(master, 'https://cdn.example.com/hls/master.m3u8', {});
    assert.deepEqual(variants.map((v) => v.label), ['1080p', '720p', '360p']);
    // highest-bandwidth 1080p wins the dedupe
    assert.equal(variants[0].url, 'https://cdn.example.com/hls/1080-alt/index.m3u8');
    assert.equal(variants[0].height, 1080);
  });

  it('mergeCookieHeader: new pairs win by name', () => {
    assert.equal(
      mergeCookieHeader('a=1; b=2', ['b=99; Path=/', 'c=3; HttpOnly']),
      'a=1; b=99; c=3'
    );
  });

  it('fetchHlsVariants carries master Set-Cookie into variant headers', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/master.m3u8') {
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Set-Cookie': 'sid=abc123; Path=/',
        });
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nv/index.m3u8\n#EXT-X-ENDLIST\n');
        return;
      }
      res.writeHead(404).end();
    });
    const port = await listenOn(srv);
    try {
      const variants = await fetchHlsVariants(`http://127.0.0.1:${port}/master.m3u8`, {
        Referer: 'https://provider.example/embed/1',
      });
      assert.equal(variants.length, 1);
      assert.equal(variants[0].label, '720p');
      assert.match(variants[0].url, /\/v\/index\.m3u8$/);
      assert.ok(variants[0].headers.Cookie?.includes('sid=abc123'));
    } finally {
      srv.close();
    }
  });
});

describe('proxy: master Set-Cookie threads to variant + segments', () => {
  it('plays a cookie-bound master->variant->segment chain', async () => {
    const upstream = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://upstream.local');
      const cookie = req.headers.cookie || '';
      if (url.pathname === '/master.m3u8') {
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Set-Cookie': 'sid=abc123; Path=/',
        });
        res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nv/index.m3u8\n');
        return;
      }
      if (url.pathname === '/v/index.m3u8') {
        if (!cookie.includes('sid=abc123')) {
          res.writeHead(403).end('no cookie');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:5,\nseg.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (url.pathname === '/v/seg.ts') {
        if (!cookie.includes('sid=abc123')) {
          res.writeHead(403).end('no cookie');
          return;
        }
        res.writeHead(200).end('SEG');
        return;
      }
      res.writeHead(404).end();
    });
    const upstreamPort = await listenOn(upstream);
    const app = express();
    const handler = createHlsProxyHandler((req) => `http://${req.headers.host}`);
    app.all('/hls-proxy/:token', handler);
    app.all('/hls-proxy/:token/*', handler);
    const proxyServer = http.createServer(app);
    const proxyPort = await listenOn(proxyServer);
    try {
      const masterUrl = buildProxiedStreamUrl(
        `http://127.0.0.1:${proxyPort}`,
        `http://127.0.0.1:${upstreamPort}/master.m3u8`,
        'https://provider.example/embed/1'
      );
      const masterRes = await fetch(masterUrl);
      assert.equal(masterRes.status, 200);
      const masterText = await masterRes.text();
      const variantLine = masterText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(variantLine, 'master should contain proxied variant');
      const variantRes = await fetch(variantLine);
      assert.equal(variantRes.status, 200, 'variant requires threaded cookie');
      const variantText = await variantRes.text();
      const segLine = variantText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(segLine, 'variant should contain proxied segment');
      const segRes = await fetch(segLine);
      assert.equal(segRes.status, 200);
      assert.equal(await segRes.text(), 'SEG');
    } finally {
      proxyServer.close();
      upstream.close();
    }
  });
});

describe('BingeAPI obfuscated .txt masters', () => {
  const BINGE_KEY = Buffer.from([
    93, 98, 209, 200, 117, 153, 117, 214, 237, 28, 19, 135, 180, 216, 114, 36, 196,
    150, 148, 185, 162, 79, 130, 23, 201, 239, 194, 191, 39, 240, 91, 195,
  ]);
  const xor = (buf: Buffer): Buffer =>
    Buffer.from([...buf].map((b, i) => b ^ BINGE_KEY[i % BINGE_KEY.length]));
  const MASTER =
    [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720',
      'v720/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480',
      'v480/index.m3u8',
      '',
    ].join('\n') + '\n';

  const lonerReferer = 'https://bingeapi.example/embed/movie/tt1';

  function makeUpstream(): http.Server {
    return http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://upstream.local');
      const refOk = String(req.headers.referer || '').includes('bingeapi.example');
      if (url.pathname === '/master.m3u8') {
        // The .m3u8 form does not exist on this server — only .txt does.
        res.writeHead(404).end('nope');
        return;
      }
      if (url.pathname === '/master.txt') {
        if (!refOk) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(xor(Buffer.from(MASTER, 'utf8')));
        return;
      }
      if (url.pathname === '/v720/index.m3u8') {
        if (!refOk) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:4,\nseg.html\n#EXT-X-ENDLIST\n');
        return;
      }
      if (url.pathname === '/v720/seg.html') {
        if (!refOk) {
          res.writeHead(403).end();
          return;
        }
        // fMP4 segment disguised as an HTML page.
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('FMP4SEG');
        return;
      }
      if (url.pathname === '/v480/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXTINF:4,\nseg480.ts\n#EXT-X-ENDLIST\n');
        return;
      }
      if (url.pathname === '/v480/seg480.ts') {
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end('SEG480');
        return;
      }
      res.writeHead(404).end();
    });
  }

  it('decodePlaylistBytes: plain passes through, XOR decodes, junk rejected', () => {
    assert.equal(decodePlaylistBytes(Buffer.from(MASTER))?.startsWith('#EXTM3U'), true);
    assert.equal(decodePlaylistBytes(xor(Buffer.from(MASTER)))?.startsWith('#EXTM3U'), true);
    assert.equal(decodePlaylistBytes(Buffer.alloc(64, 0)), null);
  });

  it('findMediaUrlsInHtml: master.txt is a candidate below .m3u8, robots.txt is not', () => {
    const html =
      '"https://cdn.example.com/robots.txt" "https://cdn.example.com/hls/master.txt" ' +
      '"https://cdn.example.com/hls/720/index.m3u8"';
    const urls = findMediaUrlsInHtml(html, 'https://bingeapi.example/embed/movie/tt1');
    assert.ok(urls.includes('https://cdn.example.com/hls/master.txt'));
    assert.ok(!urls.some((u) => u.includes('robots.txt')));
    assert.ok(urls[0].endsWith('/720/index.m3u8'), `m3u8 should rank first, got ${urls[0]}`);
  });

  it('fetchHlsVariants: .m3u8 404 -> .txt twin -> XOR decode -> per-quality split', async () => {
    const upstream = makeUpstream();
    const port = await listenOn(upstream);
    try {
      const variants = await fetchHlsVariants(
        `http://127.0.0.1:${port}/master.m3u8`,
        { Referer: lonerReferer }
      );
      assert.deepEqual(variants.map((v) => v.label), ['720p', '480p']);
      assert.match(variants[0].url, /\/v720\/index\.m3u8$/);
    } finally {
      upstream.close();
    }
  });

  it('proxy: XOR master via .txt twin plays; split variant is single-quality', async () => {
    const upstream = makeUpstream();
    const upstreamPort = await listenOn(upstream);
    const app = express();
    const handler = createHlsProxyHandler((req) => `http://${req.headers.host}`);
    app.all('/hls-proxy/:token', handler);
    app.all('/hls-proxy/:token/*', handler);
    const proxyServer = http.createServer(app);
    const proxyPort = await listenOn(proxyServer);
    const base = `http://127.0.0.1:${proxyPort}`;
    try {
      // 1. The (unsplit) master URL through the proxy decodes + rewrites.
      const masterRes = await fetch(
        buildProxiedStreamUrl(base, `http://127.0.0.1:${upstreamPort}/master.m3u8`, lonerReferer)
      );
      assert.equal(masterRes.status, 200);
      const masterText = await masterRes.text();
      assert.ok(masterText.startsWith('#EXTM3U'), 'XOR master must be decoded by the proxy');

      // 2. The split 720p entry points straight at the variant playlist:
      //    a media playlist with NO further STREAM-INF (no quality menu).
      const variants = await fetchHlsVariants(
        `http://127.0.0.1:${upstreamPort}/master.m3u8`,
        { Referer: lonerReferer }
      );
      const entry = variants.find((v) => v.label === '720p');
      assert.ok(entry, '720p variant expected');
      const entryRes = await fetch(
        buildProxiedStreamUrl(base, entry.url, lonerReferer, entry.headers)
      );
      assert.equal(entryRes.status, 200);
      const entryText = await entryRes.text();
      assert.ok(entryText.startsWith('#EXTM3U'));
      assert.ok(!entryText.includes('#EXT-X-STREAM-INF'), 'split entry must be single-quality');
      const segLine = entryText.split('\n').find((l) => l.includes('/hls-proxy/'));
      assert.ok(segLine, 'variant should contain a proxied segment');
      const segRes = await fetch(segLine);
      assert.equal(segRes.status, 200);
      assert.equal(await segRes.text(), 'FMP4SEG');
      assert.match(segRes.headers.get('content-type') || '', /application\/octet-stream/);
    } finally {
      proxyServer.close();
      upstream.close();
    }
  });
});

describe('generic follower: distinct-host sub-servers become alternates', () => {
  it('keeps other-host sources, drops same-host renditions', async () => {
    const page = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        '<script>' +
          'var a="https://one.example.com/hls/master.m3u8";' +
          'var b="https://one.example.com/hls/720/index.m3u8";' +
          'var c="https://two.example.com/hls/master.txt";' +
          'var d="https://three.example.com/hls/master.m3u8";' +
          '</script>'
      );
    });
    const port = await listenOn(page);
    try {
      const result = await extractDirectStreamUrl(`http://127.0.0.1:${port}/embed/movie/tt1`);
      assert.ok(result, 'direct page source expected');
      assert.equal(result.url, 'https://one.example.com/hls/master.m3u8');
      const labels = (result.alternates || []).map((a) => a.label).sort();
      assert.deepEqual(labels, ['three.example.com', 'two.example.com']);
    } finally {
      page.close();
    }
  });
});

describe('BingeAPI internal servers', () => {
  const SALT = '9e2b7c41a0f6d85b3c1e7a94f25d0b86';
  const TICKET = 'TESTTICKET123';
  // Mirror of the player bundle crypto (encrypt side, for fixtures).
  const bbEncrypt = (plain: string, ticket: string): string => {
    const key = createHash('sha256').update(SALT + ticket, 'utf8').digest();
    const iv = Buffer.alloc(16, 7);
    const data = Buffer.from(plain, 'utf8');
    const out = Buffer.alloc(data.length);
    let offset = 0;
    let counter = 0;
    while (offset < data.length) {
      const ctr = Buffer.alloc(4);
      ctr.writeUInt32BE(counter);
      const stream = createHash('sha256')
        .update(Buffer.concat([key, iv, ctr]))
        .digest();
      const block = Math.min(32, data.length - offset);
      for (let i = 0; i < block; i++) out[offset + i] = data[offset + i] ^ stream[i];
      offset += block;
      counter++;
    }
    return Buffer.concat([iv, out]).toString('base64url');
  };
  const bbPage = (): string => {
    const cfg =
      'window.__BB_PLAYER__={ticket:"' +
      TICKET +
      '",sourcesUrl:"/api/player/sources",mediaType:"movie",mediaId:550,title:"Fixture"};';
    const key = [7, 19, 42, 101];
    const d = [...Buffer.from(cfg, 'utf8')].map((b, i) => b ^ key[i % key.length]);
    return `<html><script>var k=[${key.join(',')}],d=[${d.join(',')}];</script></html>`;
  };

  it('parseHlsVariants labels 2160p as 4K', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=20000000,RESOLUTION=3840x2160',
      '4k/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
      '1080/index.m3u8',
      '',
    ].join('\n');
    const variants = parseHlsVariants(master, 'https://cdn.example.com/hls/master.m3u8', {});
    assert.deepEqual(variants.map((v) => v.label), ['4K', '1080p']);
  });

  it('decodeBbPlayerConfig + decryptBbPayload round-trip the bundle crypto', () => {
    const cfg = decodeBbPlayerConfig(bbPage());
    assert.ok(cfg?.includes('__BB_PLAYER__'));
    assert.ok(cfg?.includes(TICKET));
    const plain = JSON.stringify({ ok: true, servers: [{ label: 'Sirius' }] });
    const body = JSON.stringify({ enc: bbEncrypt(plain, TICKET) });
    assert.equal(decryptBbPayload(body, TICKET), plain);
    assert.equal(decryptBbPayload('{"ok":true}', TICKET), '{"ok":true}');
  });

  it('resolves every player server via sources + resolve (no pinning)', async () => {
    const resolvedBySrc: Record<string, object> = {
      'https://sirius.example.com/src/a': {
        url: 'https://sirius.example.com/hls/master.m3u8',
        type: 'hls',
        subtitles: [{ url: 'https://sirius.example.com/subs/en.vtt', lang: 'en', label: 'English' }],
      },
      'https://markab.example.com/src/b': {
        url: 'https://markab.example.com/hls/master.m3u8',
        type: 'hls',
      },
    };
    let sawTicket = '';
    const page = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://fixture.local');
      if (url.pathname === '/embed/movie/tt1') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(bbPage());
        return;
      }
      if (url.pathname === '/api/player/sources') {
        sawTicket = String(req.headers['x-bb-ticket'] || '');
        const payload = {
          ok: true,
          servers: [
            { label: 'Sirius', quality: '4K', source_url: 'https://sirius.example.com/src/a' },
            { label: 'Markab', quality: 'HD', source_url: 'https://markab.example.com/src/b' },
          ],
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ enc: bbEncrypt(JSON.stringify(payload), TICKET) }));
        return;
      }
      if (url.pathname === '/api/player/resolve') {
        const src = url.searchParams.get('src') || '';
        const payload = resolvedBySrc[src];
        if (!payload) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ enc: bbEncrypt(JSON.stringify(payload), TICKET) }));
        return;
      }
      res.writeHead(404).end();
    });
    const port = await listenOn(page);
    try {
      const result = await extractDirectStreamUrl(
        `http://127.0.0.1:${port}/embed/movie/tt1?color=e5a93c`,
        { serverId: 'guru1_bingeapi', kind: 'movie' }
      );
      assert.ok(result, 'bingeapi player result expected');
      assert.equal(sawTicket, TICKET);
      assert.equal(result.label, 'Sirius');
      assert.equal(result.url, 'https://sirius.example.com/hls/master.m3u8');
      assert.equal(result.headers.Referer, `http://127.0.0.1:${port}/`);
      assert.equal(result.subtitles?.length, 1);
      assert.equal(result.subtitles?.[0].lang, 'en');
      const altLabels = (result.alternates || []).map((a) => a.label);
      assert.deepEqual(altLabels, ['Markab']);
      assert.equal(result.alternates?.[0].url, 'https://markab.example.com/hls/master.m3u8');
    } finally {
      page.close();
    }
  });
});
