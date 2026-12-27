/* Offline regression test for nuvio-plugin.js (Node-only test harness;
 * the plugin file itself uses no Node APIs). Run: node nuvio-plugin.test.cjs */
const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');

const SALT = '9e2b7c41a0f6d85b3c1e7a94f25d0b86';
const TICKET = 'TESTTICKET123';
let scenario = 'ok';
const requested = [];
let sawTicket = '';
let resolveCalls = {};

function bbEncrypt(plain, ticket) {
  const key = createHash('sha256').update(SALT + ticket, 'utf8').digest();
  const iv = Buffer.alloc(16, 7);
  const data = Buffer.from(plain, 'utf8');
  const out = Buffer.alloc(data.length);
  let offset = 0, counter = 0;
  while (offset < data.length) {
    const ctr = Buffer.alloc(4); ctr.writeUInt32BE(counter);
    const stream = createHash('sha256').update(Buffer.concat([key, iv, ctr])).digest();
    const block = Math.min(32, data.length - offset);
    for (let i = 0; i < block; i++) out[offset + i] = data[offset + i] ^ stream[i];
    offset += block; counter++;
  }
  return Buffer.concat([iv, out]).toString('base64url');
}
function bbPage() {
  const cfg = 'window.__BB_PLAYER__={ticket:"' + TICKET + '",sourcesUrl:"/api/player/sources",mediaType:"movie",mediaId:550,title:"Fixture"};';
  const key = [7, 19, 42, 101];
  const d = [...Buffer.from(cfg, 'utf8')].map((b, i) => b ^ key[i % key.length]);
  return `<html><script>var k=[${key.join(',')}],d=[${d.join(',')}];</script></html>`;
}
const XOR_KEY = Buffer.from([93,98,209,200,117,153,117,214,237,28,19,135,180,216,114,36,196,150,148,185,162,79,130,23,201,239,194,191,39,240,91,195]);
function xorBytes(text) {
  const b = Buffer.from(text, 'utf8');
  const out = Buffer.alloc(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b[i] ^ XOR_KEY[i % XOR_KEY.length];
  return out;
}
const SIRIUS_MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=20000000,RESOLUTION=3840x2160', '4k/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', '1080/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080', '1080/alt.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720', '720/index.m3u8',
  '',
].join('\n');
const MARKAB_MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', '1080/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480', '/hls/480.m3u8',
  '',
].join('\n');
const VSRC_MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080', '1080/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720', '720/index.m3u8',
  '',
].join('\n');
const MEDIA_ONLY = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg1.ts\n#EXT-X-ENDLIST\n';

function bufAB(buf) { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); }
function respText(body, url, noAB) {
  const r = { ok: true, status: 200, url, text: () => Promise.resolve(body) };
  if (!noAB) r.arrayBuffer = () => Promise.resolve(bufAB(Buffer.from(body, 'utf8')));
  return r;
}
function respBytes(buf, url) {
  return { ok: true, status: 200, url, text: () => Promise.resolve(buf.toString('utf8')), arrayBuffer: () => Promise.resolve(bufAB(buf)) };
}
function resp404(url) { return { ok: false, status: 404, url, text: () => Promise.resolve('not found') }; }

async function mockFetch(url, opts) {
  requested.push(url);
  if (scenario === 'fail') return resp404(url);
  const u = new URL(url);
  const hdrs = (opts && opts.headers) || {};
  const host = u.hostname;
  const path = u.pathname;

  if (host === 'bingeapi.st' && path.startsWith('/embed/')) return respText(bbPage(), url);
  if (host === 'bingeapi.st' && path === '/api/player/sources') {
    sawTicket = String(hdrs['X-BB-Ticket'] || '');
    assert.equal(hdrs['X-BB-Player'], '1');
    const payload = { ok: true, servers: [
      { label: 'Sirius', quality: '4K', source_url: 'https://sirius.example.com/src/a' },
      { label: 'Markab', quality: 'HD', source_url: 'https://markab.example.com/src/b' },
      { label: 'Yildun', quality: 'HD', source_url: 'https://yildun.example.com/src/c' },
    ]};
    return respText(JSON.stringify({ enc: bbEncrypt(JSON.stringify(payload), TICKET) }), url);
  }
  if (host === 'bingeapi.st' && path === '/api/player/resolve') {
    const src = u.searchParams.get('src') || '';
    resolveCalls[src] = (resolveCalls[src] || 0) + 1;
    const map = {
      'https://sirius.example.com/src/a': { url: 'https://sirius.example.com/hls/master.txt', type: 'hls', subtitles: [{ url: 'https://sirius.example.com/subs/en.vtt', lang: 'en', label: 'English' }] },
      'https://markab.example.com/src/b': { url: 'https://markab.example.com/hls/master.m3u8', type: 'hls' },
    };
    const p = map[src];
    if (!p) return resp404(url);
    return respText(JSON.stringify({ enc: bbEncrypt(JSON.stringify(p), TICKET) }), url);
  }
  if (url === 'https://sirius.example.com/hls/master.txt') return respBytes(xorBytes(SIRIUS_MASTER), url);
  if (url === 'https://markab.example.com/hls/master.m3u8') return respText(MARKAB_MASTER, url, true); // text-only path
  if (host === 'sirius.example.com' && path === '/hls/master.m3u8') return respBytes(xorBytes(SIRIUS_MASTER), url); // twin

  if (host === 'vidsrc.sh' && path.startsWith('/info/')) return respText(JSON.stringify({ tmdb_id: 238 }), url);
  if (host === 'data.vidsrcme.ru' && path === '/api.php') {
    return respText(JSON.stringify({ status_code: 200, data: { stream_urls: ['https://vsrc.example.com/movie.mp4', 'https://vsrc.example.com/hls/master.m3u8'] } }), url);
  }
  if (url === 'https://vsrc.example.com/hls/master.m3u8') return respText(VSRC_MASTER, url, true);
  if (url === 'https://media.example.com/single.m3u8') return respText(MEDIA_ONLY, url, true);
  if (url === 'https://media.example.com/movie.mp4') return respBytes(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]), url);
  return resp404(url);
}

const code = fs.readFileSync(require('path').join(__dirname, 'nuvio-plugin.js'), 'utf8');
const sandbox = { fetch: mockFetch, console };
vm.createContext(sandbox);
vm.runInContext(code + '\n;this.__g = { getStreams: getStreams, sha256Bytes: sha256Bytes, utf8Encode: utf8Encode, decodeBbPlayerConfig: decodeBbPlayerConfig, decryptBbPayload: decryptBbPayload, expandM3u8Qualities: expandM3u8Qualities, getAllBingeServerEndpoints: getAllBingeServerEndpoints };', sandbox);
const G = sandbox.__g;

function eqJ(a, b, msg) { assert.equal(JSON.stringify(a), JSON.stringify(b), msg); }
function hex(bytes) { return Buffer.from(bytes).toString('hex'); }

async function main() {
  // SHA-256 vectors
  assert.equal(hex(G.sha256Bytes(G.utf8Encode(''))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(G.sha256Bytes(G.utf8Encode('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hex(G.sha256Bytes(G.utf8Encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  const rnd = randomBytes(200);
  assert.equal(hex(G.sha256Bytes([...rnd])), createHash('sha256').update(rnd).digest('hex'));
  assert.equal(hex(G.sha256Bytes(G.utf8Encode(SALT + TICKET))), createHash('sha256').update(SALT + TICKET, 'utf8').digest('hex'));
  console.log('SHA-256 vectors OK');

  // Binge crypto round-trip
  const cfg = G.decodeBbPlayerConfig(bbPage());
  assert.ok(cfg && cfg.includes(TICKET) && cfg.includes('__BB_PLAYER__'));
  const plain = JSON.stringify({ ok: true, servers: [{ label: 'Sirius' }] });
  assert.equal(G.decryptBbPayload(JSON.stringify({ enc: bbEncrypt(plain, TICKET) }), TICKET), plain);
  assert.equal(G.decryptBbPayload('{"ok":true}', TICKET), '{"ok":true}');
  console.log('BB crypto round-trip OK');

  // Movie end-to-end (Godfather-style tt id)
  requested.length = 0; resolveCalls = {}; sawTicket = '';
  const streams = await G.getStreams('tt0068646', 'movie');
  const names = streams.map((s) => s.name);
  console.log('movie streams:\n' + streams.map((s) => '  ' + s.name + ' -> ' + s.url).join('\n'));
  eqJ(names, [
    'BingeAPI - Sirius - 4K',
    'BingeAPI - Sirius - 1080p',
    'BingeAPI - Sirius - 720p',
    'BingeAPI - Markab - 1080p',
    'BingeAPI - Markab - 480p',
    'VidSrc.sh - 1080p',
    'VidSrc.sh - 720p',
  ]);
  eqJ(streams.map((s) => s.url), [
    'https://sirius.example.com/hls/4k/index.m3u8',
    'https://sirius.example.com/hls/1080/index.m3u8',
    'https://sirius.example.com/hls/720/index.m3u8',
    'https://markab.example.com/hls/1080/index.m3u8',
    'https://markab.example.com/hls/480.m3u8',
    'https://vsrc.example.com/hls/1080/index.m3u8',
    'https://vsrc.example.com/hls/720/index.m3u8',
  ]);
  for (const s of streams) {
    assert.ok(s.url.includes('.m3u8') || s.url.includes('.mp4'), s.url);
    assert.ok(!s.url.includes('/embed/'), 'embed leaked: ' + s.url);
    assert.ok(!s.name.includes('Auto /') && !s.title.includes('Auto /'), 'fake quality string');
    assert.ok(s.headers && s.headers.Referer && s.headers['User-Agent'], 'headers missing');
  }
  assert.equal(streams[0].headers.Origin, 'https://bingeapi.st');
  assert.equal(streams[0].headers.Referer, 'https://bingeapi.st/');
  assert.equal(sawTicket, TICKET);
  assert.ok(resolveCalls['https://sirius.example.com/src/a'] >= 1);
  assert.ok(resolveCalls['https://markab.example.com/src/b'] >= 1);
  assert.ok(resolveCalls['https://yildun.example.com/src/c'] >= 1, 'failed server attempted then omitted');
  assert.ok(!names.some((n) => n.includes('Yildun')), 'failed server must be omitted, not faked');
  assert.ok(!names.some((n) => n.includes('alt')), 'duplicate 1080p alt variant deduped');
  assert.equal(streams[0].title, '4K \u2022 HLS');
  console.log('movie end-to-end OK');

  // TV path
  requested.length = 0;
  const tv = await G.getStreams('tt0903747', 'tv', 1, 2);
  assert.ok(requested.some((r) => r.includes('/embed/tv/tt0903747/1/2')), 'binge tv embed: ' + requested.join(' | '));
  assert.ok(requested.some((r) => r.includes('/info/tv/tt0903747.json')), 'vidsrc info tv');
  assert.ok(requested.some((r) => r.includes('season=1') && r.includes('episode=2')), 'vidsrc data tv params');
  assert.ok(tv.length >= 2 && tv.every((s) => s.url.includes('.m3u8')));
  console.log('tv path OK (' + tv.length + ' streams)');

  // Single-quality media playlist -> one Auto entry
  const hdrs = { Referer: 'https://media.example.com/', 'User-Agent': 'UA' };
  const auto = await G.expandM3u8Qualities('https://media.example.com/single.m3u8', 'X', hdrs);
  eqJ(auto.map((s) => s.name), ['X - Auto']);
  assert.equal(auto[0].url, 'https://media.example.com/single.m3u8');
  // Direct mp4 -> one Auto entry, no playlist fetch needed
  const mp4 = await G.expandM3u8Qualities('https://media.example.com/movie.mp4', 'X', hdrs);
  eqJ(mp4.map((s) => [s.name, s.url]), [['X - Auto', 'https://media.example.com/movie.mp4']]);
  console.log('Auto/mp4 handling OK');

  // Total failure -> [] (never embed URLs)
  scenario = 'fail';
  const none = await G.getStreams('tt0068646', 'movie');
  eqJ(none, []); assert.equal(none.length, 0);
  console.log('failure -> [] OK');
  console.log('\nALL PLUGIN TESTS PASSED');
}
main().catch((e) => { console.error('FAIL:', e); process.exit(1); });
