/*
 * GuruBox - Nuvio JS plugin (Hermes / QuickJS compatible)
 * Version: 1.2.11
 * Entry point: getStreams(tmdbId, mediaType, seasonNum, episodeNum)
 *
 * Rules enforced by this file:
 *   1. stream.url is only ever a direct media file / HLS manifest
 *      (.m3u8 or .mp4) extracted from a player API or playlist. Embed
 *      webpage URLs are never returned in stream.url. A provider that
 *      cannot resolve a direct media URL returns [] (omitted), never the
 *      embed page.
 *   2. Every server is its own stream set, and every real playlist
 *      resolution (#EXT-X-STREAM-INF RESOLUTION lines) is its own stream
 *      object pointing at that exact variant URL. No invented quality
 *      strings: labels come only from resolutions actually present in a
 *      fetched master playlist (a single-quality playlist yields one
 *      "Auto" entry).
 *   3. Hermes-safe syntax only: var, function declarations, standard
 *      fetch and Promise chains. No Node APIs are used anywhere below.
 *
 * BingeAPI flow (same working player flow as the GuruBox server addon):
 *   fetch embed page -> decode the XOR player config (k/d arrays) ->
 *   ticket -> GET /api/player/sources with X-BB-Ticket / X-BB-Player
 *   headers -> decrypt the {enc} payload (SHA-256 keystream, salt baked
 *   into the public player bundle) -> for EVERY server in the sources
 *   list, GET /api/player/resolve?src=<source_url> -> decrypt -> that
 *   server's direct master playlist URL. Each resolved master is then
 *   fetched and split per real variant resolution.
 *   Servers the sources list does not contain for this title are not
 *   invented, and a server whose resolve fails is simply omitted.
 */

var UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

var BINGEAPI_ORIGIN = "https://bingeapi.st";
var BB_CRYPTO_SALT = "9e2b7c41a0f6d85b3c1e7a94f25d0b86";

/* BingeAPI master playlists may travel as XOR-obfuscated master.txt
 * (fixed 32-byte key baked into the public player bundle). Decoded
 * before variant parsing so the per-quality split sees the real
 * #EXT-X-STREAM-INF lines. */
var BINGEAPI_XOR_KEY = [
  93, 98, 209, 200, 117, 153, 117, 214, 237, 28, 19, 135, 180, 216, 114, 36,
  196, 150, 148, 185, 162, 79, 130, 23, 201, 239, 194, 191, 39, 240, 91, 195
];

/* Label fallback only, used when the sources list arrives unlabelled
 * (or labelled with a bare "Server N"): the player's own documented
 * server order. The authoritative server set always comes from
 * /api/player/sources for the requested title. */
var BINGEAPI_SERVER_NAMES = [
  "Sirius", "Markab", "Yildun", "Aldebaran", "Vega", "Canopus", "Regulus",
  "Wezen", "Mira", "Nashira", "Fomalhaut", "Tarazed", "Ogma", "Botein"
];

/* ------------------------------------------------------------------ */
/* Small string / URL helpers (no URL constructor assumed)            */
/* ------------------------------------------------------------------ */

function positiveInt(value, fallback) {
  var n = parseInt(value, 10);
  return n > 0 ? n : fallback;
}

function originOf(url) {
  var m = /^https?:\/\/[^\/\?#]+/i.exec(url || "");
  return m ? m[0] : "";
}

function schemeOf(url) {
  var i = String(url || "").indexOf("://");
  return i > 0 ? url.slice(0, i) : "https";
}

function trimLeftStr(s) {
  return String(s || "").replace(/^\s+/, "");
}

function normalizeUrlPath(origin, url) {
  var suffix = "";
  var q = url.indexOf("?");
  var h = url.indexOf("#");
  var cut = -1;
  if (q >= 0 && h >= 0) cut = q < h ? q : h;
  else if (q >= 0) cut = q;
  else if (h >= 0) cut = h;
  var path = url;
  if (cut >= 0) {
    suffix = url.slice(cut);
    path = url.slice(0, cut);
  }
  var rest = path.slice(origin.length);
  var parts = rest.split("/");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (p === ".") continue;
    if (p === "") {
      if (i === parts.length - 1 && i > 0) out.push("");
      continue;
    }
    if (p === "..") {
      if (out.length) out.pop();
      continue;
    }
    out.push(p);
  }
  return origin + "/" + out.join("/") + suffix;
}

function resolveUrl(base, rel) {
  if (!rel) return base;
  rel = String(rel).trim();
  if (!rel) return base;
  if (rel.indexOf("http://") === 0 || rel.indexOf("https://") === 0) return rel;
  var origin = originOf(base);
  if (!origin) return rel;
  if (rel.slice(0, 2) === "//") return schemeOf(base) + ":" + rel;
  if (rel.charAt(0) === "/") return origin + rel;
  var cleanBase = String(base).split("#")[0].split("?")[0];
  if (rel.charAt(0) === "?") return cleanBase + rel;
  if (rel.charAt(0) === "#") return cleanBase + rel;
  var dir = cleanBase.slice(0, cleanBase.lastIndexOf("/") + 1);
  if (dir.length <= origin.length) dir = origin + "/";
  return normalizeUrlPath(origin, dir + rel);
}

/* master.m3u8 <-> master.txt twin of a playlist URL, when it has one. */
function swapPlaylistExtension(url) {
  var s = String(url || "");
  var q = s.indexOf("?");
  var h = s.indexOf("#");
  var cut = -1;
  if (q >= 0 && h >= 0) cut = q < h ? q : h;
  else if (q >= 0) cut = q;
  else if (h >= 0) cut = h;
  var suffix = "";
  var path = s;
  if (cut >= 0) {
    suffix = s.slice(cut);
    path = s.slice(0, cut);
  }
  if (/\.m3u8$/i.test(path)) path = path.replace(/\.m3u8$/i, ".txt");
  else if (/\.txt$/i.test(path)) path = path.replace(/\.txt$/i, ".m3u8");
  else if (/\.m3u$/i.test(path)) path = path.replace(/\.m3u$/i, ".txt");
  else return null;
  return path + suffix;
}

/* ------------------------------------------------------------------ */
/* Byte helpers: UTF-8, latin1 strings, base64url                     */
/* ------------------------------------------------------------------ */

function utf8Encode(str) {
  var out = [];
  var s = String(str || "");
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 128) {
      out.push(c);
    } else if (c >= 55296 && c <= 56319 && i + 1 < s.length) {
      var c2 = s.charCodeAt(i + 1);
      if (c2 >= 56320 && c2 <= 57343) {
        var cp = 65536 + ((c - 55296) << 10) + (c2 - 56320);
        out.push(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
        i++;
      } else {
        out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
      }
    } else if (c < 2048) {
      out.push(192 | (c >> 6), 128 | (c & 63));
    } else {
      out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
  }
  return out;
}

function utf8Decode(bytes) {
  var out = "";
  var i = 0;
  while (i < bytes.length) {
    var b = bytes[i];
    if (b < 128) {
      out += String.fromCharCode(b);
      i += 1;
    } else if (b >= 194 && b < 224 && i + 1 < bytes.length) {
      out += String.fromCharCode(((b & 31) << 6) | (bytes[i + 1] & 63));
      i += 2;
    } else if (b >= 224 && b < 240 && i + 2 < bytes.length) {
      out += String.fromCharCode(((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63));
      i += 3;
    } else if (b >= 240 && b < 248 && i + 3 < bytes.length) {
      var cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63);
      cp -= 65536;
      out += String.fromCharCode(55296 + (cp >> 10), 56320 + (cp & 1023));
      i += 4;
    } else {
      out += String.fromCharCode(b & 255);
      i += 1;
    }
  }
  return out;
}

function bytesToLatin1String(bytes) {
  var out = "";
  var step = 4096;
  for (var start = 0; start < bytes.length; start += step) {
    var chunk = bytes.slice(start, Math.min(bytes.length, start + step));
    out += String.fromCharCode.apply(null, chunk);
  }
  return out;
}

function stringToLatin1Bytes(text) {
  var out = [];
  var s = String(text || "");
  for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 255);
  return out;
}

var B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64UrlDecodeToBytes(input) {
  var clean = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  var out = [];
  var acc = 0;
  var accBits = 0;
  for (var i = 0; i < clean.length; i++) {
    var ch = clean.charAt(i);
    if (ch === "=") continue;
    var v = B64_ALPHABET.indexOf(ch);
    if (v < 0) continue;
    acc = (acc << 6) | v;
    accBits += 6;
    if (accBits >= 8) {
      accBits -= 8;
      out.push((acc >> accBits) & 255);
      acc = acc & ((1 << accBits) - 1);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Pure-JS SHA-256 (Hermes has no Node crypto module)                 */
/* Input/output: plain arrays of byte values (0-255).                 */
/* ------------------------------------------------------------------ */

var SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr32(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(input) {
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  var bytes = input.slice(0);
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  var hi = Math.floor(bitLen / 4294967296);
  var lo = bitLen % 4294967296;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
  bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);

  var w = new Array(64);
  for (var chunk = 0; chunk < bytes.length; chunk += 64) {
    var i;
    for (i = 0; i < 16; i++) {
      var o = chunk + i * 4;
      w[i] = (bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
    }
    for (i = 16; i < 64; i++) {
      var w15 = w[i - 15];
      var s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      var w2 = w[i - 2];
      var s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = H[0] | 0, b = H[1] | 0, c = H[2] | 0, d = H[3] | 0;
    var e = H[4] | 0, f = H[5] | 0, g = H[6] | 0, h = H[7] | 0;
    for (i = 0; i < 64; i++) {
      var S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      var ch = (e & f) ^ ((~e) & g);
      var temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
      var S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e;
      e = (d + temp1) | 0;
      d = c; c = b; b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }

  var out = [];
  for (var j = 0; j < 8; j++) {
    out.push((H[j] >>> 24) & 255, (H[j] >>> 16) & 255, (H[j] >>> 8) & 255, H[j] & 255);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* BingeAPI player crypto (pure JS ports of the bundle algorithms)    */
/* ------------------------------------------------------------------ */

/* Decode the XOR-obfuscated player config embedded in play pages:
 * var k and d arrays with byte[i] = d[i] XOR k[i % k.length]. */
function decodeBbPlayerConfig(html) {
  var m = /k\s*=\s*\[([0-9,\s]+)\]\s*,\s*d\s*=\s*\[([0-9,\s]+)\]/.exec(html || "");
  if (!m) return null;
  var key = [];
  var data = [];
  var i;
  var kp = m[1].split(",");
  for (i = 0; i < kp.length; i++) {
    var kv = parseInt(kp[i], 10);
    if (kv === kv) key.push(kv);
  }
  var dp = m[2].split(",");
  for (i = 0; i < dp.length; i++) {
    var dv = parseInt(dp[i], 10);
    if (dv === dv) data.push(dv);
  }
  if (!key.length || !data.length) return null;
  var bytes = [];
  for (i = 0; i < data.length; i++) bytes.push(data[i] ^ key[i % key.length]);
  return utf8Decode(bytes);
}

/* Decrypt a {enc: "<base64url>"} player-API payload: key =
 * SHA256(salt + ticket), first 16 bytes are the IV, keystream blocks
 * are SHA256(key || iv || uint32BE(counter)) XORed with the payload.
 * Bodies without enc pass through unchanged. */
function decryptBbPayload(body, ticket) {
  var text = String(body || "");
  var m = /"enc"\s*:\s*"([^"]+)"/.exec(text);
  if (!m) return text;
  var raw = base64UrlDecodeToBytes(m[1]);
  if (!raw || raw.length <= 48) return text;
  var key = sha256Bytes(utf8Encode(BB_CRYPTO_SALT + ticket));
  var iv = raw.slice(0, 16);
  var payload = raw.slice(16);
  var out = [];
  var offset = 0;
  var counter = 0;
  while (offset < payload.length) {
    var ctr = [(counter >>> 24) & 255, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255];
    var stream = sha256Bytes(key.concat(iv).concat(ctr));
    var block = Math.min(32, payload.length - offset);
    for (var i = 0; i < block; i++) out.push(payload[offset + i] ^ stream[i]);
    offset += block;
    counter++;
  }
  return utf8Decode(out);
}

/* ------------------------------------------------------------------ */
/* Fetch helpers (standard fetch + Promise chains only)               */
/* ------------------------------------------------------------------ */

function fetchText(url, headers) {
  return fetch(url, { headers: headers }).then(function (res) {
    if (!res) throw new Error("empty response");
    if (res.ok === false || (typeof res.status === "number" && res.status >= 400)) {
      throw new Error("HTTP " + res.status + " for " + url);
    }
    return res.text().then(function (text) {
      return { text: text || "", url: res.url || url };
    });
  });
}

function bufToBytes(buf) {
  try {
    if (!buf) return null;
    var u8 = new Uint8Array(buf);
    var out = [];
    for (var i = 0; i < u8.length; i++) out.push(u8[i]);
    return out;
  } catch (err) {
    return null;
  }
}

/* Fetch one playlist candidate and return its decoded text (plain HLS
 * or XOR-decoded master.txt). Byte-exact decoding uses arrayBuffer
 * when the runtime offers it; otherwise falls back to text decoding. */
function fetchPlaylist(candidate, headers) {
  return fetch(candidate, { headers: headers }).then(function (res) {
    if (!res) throw new Error("empty playlist response");
    if (res.ok === false || (typeof res.status === "number" && res.status >= 400)) {
      throw new Error("HTTP " + res.status + " for " + candidate);
    }
    var finalUrl = res.url || candidate;
    if (typeof res.arrayBuffer === "function") {
      return res.arrayBuffer().then(function (buf) {
        var bytes = bufToBytes(buf);
        if (bytes) return { playlist: decodePlaylistBytes(bytes), url: finalUrl };
        return res.text().then(function (text) {
          return { playlist: decodePlaylistText(text), url: finalUrl };
        });
      });
    }
    return res.text().then(function (text) {
      return { playlist: decodePlaylistText(text), url: finalUrl };
    });
  });
}

function playlistTextIsHls(text) {
  var t = String(text || "");
  if (t.charCodeAt(0) === 65279) t = t.slice(1);
  return trimLeftStr(t).indexOf("#EXTM3U") === 0;
}

function decodePlaylistBytes(bytes) {
  if (!bytes || bytes.length < 7) return null;
  var start = 0;
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) start = 3;
  var head = "#EXTM3U";
  var plain = true;
  for (var i = 0; i < head.length; i++) {
    if (bytes[start + i] !== head.charCodeAt(i)) { plain = false; break; }
  }
  if (plain) return utf8Decode(bytes.slice(start));
  var xored = [];
  for (var j = 0; j < bytes.length; j++) xored.push(bytes[j] ^ BINGEAPI_XOR_KEY[j % BINGEAPI_XOR_KEY.length]);
  var decoded = utf8Decode(xored);
  return playlistTextIsHls(decoded) ? decoded : null;
}

function decodePlaylistText(text) {
  if (!text) return null;
  var clean = String(text);
  if (clean.charCodeAt(0) === 65279) clean = clean.slice(1);
  if (playlistTextIsHls(clean)) return clean;
  var bytes = stringToLatin1Bytes(clean);
  var xored = [];
  for (var i = 0; i < bytes.length; i++) xored.push(bytes[i] ^ BINGEAPI_XOR_KEY[i % BINGEAPI_XOR_KEY.length]);
  var decoded = bytesToLatin1String(xored);
  return playlistTextIsHls(decoded) ? decoded : null;
}

/* ------------------------------------------------------------------ */
/* Quality splitter: real #EXT-X-STREAM-INF resolutions -> entries    */
/* Deduped by height (best BANDWIDTH wins), sorted best first.       */
/* ------------------------------------------------------------------ */

function parsePlaylistVariants(playlistText, playlistUrl, labelPrefix, headers) {
  var lines = String(playlistText || "").split(/\r?\n/);
  var byKey = {};
  var entries = [];
  var pending = null;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (line.indexOf("#EXT-X-STREAM-INF:") === 0) {
      var bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
      var resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      pending = {
        bandwidth: bwMatch ? parseInt(bwMatch[1], 10) : 0,
        height: resMatch ? parseInt(resMatch[2], 10) : 0
      };
      continue;
    }
    if (!line || line.charAt(0) === "#") continue;
    if (!pending) continue;
    var height = pending.height;
    var bandwidth = pending.bandwidth;
    pending = null;
    var variantUrl = resolveUrl(playlistUrl, line);
    if (!variantUrl || variantUrl.indexOf("http") !== 0) continue;
    var quality = height
      ? (height >= 2160 ? "4K" : height + "p")
      : (bandwidth ? Math.round(bandwidth / 1000) + "k" : "Auto");
    var key = height ? "h" + height : "u" + variantUrl;
    var wrapper = {
      height: height,
      bandwidth: bandwidth,
      stream: {
        name: labelPrefix + " - " + quality,
        title: quality + " \u2022 HLS",
        url: variantUrl,
        headers: headers
      }
    };
    if (byKey[key]) {
      var prev = byKey[key];
      if (bandwidth > prev.bandwidth) {
        prev.bandwidth = bandwidth;
        prev.stream = wrapper.stream;
      }
    } else {
      byKey[key] = wrapper;
      entries.push(wrapper);
    }
  }
  entries.sort(function (a, b) {
    if (a.height !== b.height) return b.height - a.height;
    return b.bandwidth - a.bandwidth;
  });
  var streams = [];
  for (var j = 0; j < entries.length; j++) streams.push(entries[j].stream);
  return streams;
}

function expandPlaylistCandidates(candidates, idx, labelPrefix, headers) {
  if (idx >= candidates.length) return Promise.resolve([]);
  var candidate = candidates[idx];
  var candidatePath = String(candidate).split("#")[0].split("?")[0];
  if (/\.mp4$/i.test(candidatePath)) {
    /* Direct media file, not a playlist: one clean Auto entry. */
    return Promise.resolve([{
      name: labelPrefix + " - Auto",
      title: "Auto \u2022 HLS",
      url: candidate,
      headers: headers
    }]);
  }
  return fetchPlaylist(candidate, headers).then(function (page) {
    if (!page || !page.playlist) {
      return expandPlaylistCandidates(candidates, idx + 1, labelPrefix, headers);
    }
    var streams = parsePlaylistVariants(page.playlist, page.url || candidate, labelPrefix, headers);
    if (streams.length) return streams;
    /* Single-quality media playlist: one clean Auto entry, but only
     * with a URL the strict .m3u8/.mp4 filter accepts. */
    if (candidate.indexOf(".m3u8") !== -1 || candidate.indexOf(".mp4") !== -1) {
      return [{
        name: labelPrefix + " - Auto",
        title: "Auto \u2022 HLS",
        url: candidate,
        headers: headers
      }];
    }
    /* Extensionless / .txt media playlist: try the twin candidate. */
    if (idx + 1 < candidates.length) {
      return expandPlaylistCandidates(candidates, idx + 1, labelPrefix, headers);
    }
    return [];
  }).catch(function () {
    return expandPlaylistCandidates(candidates, idx + 1, labelPrefix, headers);
  });
}

function expandM3u8Qualities(masterUrl, labelPrefix, headers) {
  var candidates = [masterUrl];
  var swapped = swapPlaylistExtension(masterUrl);
  if (swapped && swapped !== masterUrl) candidates.push(swapped);
  return expandPlaylistCandidates(candidates, 0, labelPrefix, headers);
}

/* ------------------------------------------------------------------ */
/* 1. BINGEAPI: every server from /api/player/sources, separately     */
/* ------------------------------------------------------------------ */

function bingeEmbedUrl(id, mediaType, seasonNum, episodeNum) {
  var base = BINGEAPI_ORIGIN + "/embed/";
  if (mediaType === "tv" || mediaType === "series") {
    base += "tv/" + encodeURIComponent(id) + "/" + positiveInt(seasonNum, 1) + "/" + positiveInt(episodeNum, 1);
  } else {
    base += "movie/" + encodeURIComponent(id);
  }
  return base + "?color=e5a93c";
}

function resolveBingeServerRequest(sourceUrl, origin, playerHeaders, attempt) {
  var resolveUrlStr = origin + "/api/player/resolve?src=" + encodeURIComponent(sourceUrl);
  return fetchText(resolveUrlStr, playerHeaders).then(function (page) {
    var data = JSON.parse(decryptBbPayload(page.text, playerHeaders["X-BB-Ticket"]));
    if (!data || typeof data.url !== "string" || !data.url) {
      throw new Error("resolve returned no url");
    }
    return data;
  }).catch(function () {
    if (attempt < 1) return resolveBingeServerRequest(sourceUrl, origin, playerHeaders, attempt + 1);
    return null;
  });
}

function resolveBingeEndpoint(srvRaw, idx, origin, playerHeaders) {
  if (!srvRaw || typeof srvRaw !== "object") return Promise.resolve(null);
  var sourceUrl = srvRaw.source_url || srvRaw.sourceUrl || srvRaw.src || "";
  if (!sourceUrl || typeof sourceUrl !== "string") return Promise.resolve(null);
  var labelRaw = srvRaw.label || srvRaw.name || "";
  labelRaw = typeof labelRaw === "string" ? labelRaw.trim() : String(labelRaw || "");
  var label = labelRaw;
  if (!label || /^server\s*\d+$/i.test(label)) {
    label = BINGEAPI_SERVER_NAMES[idx] || labelRaw || ("Server " + (idx + 1));
  }
  return resolveBingeServerRequest(sourceUrl, origin, playerHeaders, 0).then(function (data) {
    if (!data || typeof data.url !== "string" || !data.url) return null;
    return {
      serverName: label,
      m3u8Url: data.url,
      referer: origin + "/",
      origin: origin
    };
  });
}

/* Resolve ALL BingeAPI servers that have this title:
 * [{ serverName, m3u8Url, referer, origin }] deduped by URL.
 * Returns [] when the player API is unreachable or yields nothing. */
function getAllBingeServerEndpoints(tmdbId, mediaType, seasonNum, episodeNum) {
  var embedUrl = bingeEmbedUrl(tmdbId || "", mediaType, seasonNum, episodeNum);
  var origin = originOf(embedUrl) || BINGEAPI_ORIGIN;
  return fetchText(embedUrl, {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
  }).then(function (page) {
    var cfgText = decodeBbPlayerConfig(page.text);
    var ticket = null;
    var sourcesRaw = "/api/player/sources";
    if (cfgText) {
      var tm = /ticket:\s*"([^"]+)"/.exec(cfgText);
      if (tm) ticket = tm[1];
      var sm = /sourcesUrl:\s*"([^"]+)"/.exec(cfgText);
      if (sm) sourcesRaw = sm[1];
    }
    if (!ticket) return [];
    var sourcesUrl = resolveUrl(origin + "/", sourcesRaw);
    var playerHeaders = {
      "User-Agent": UA,
      "Accept": "application/json, text/plain, */*",
      "Referer": page.url || embedUrl,
      "Origin": origin,
      "X-BB-Player": "1",
      "X-BB-Ticket": ticket
    };
    return fetchText(sourcesUrl, playerHeaders).then(function (sourcesPage) {
      var data = null;
      try {
        data = JSON.parse(decryptBbPayload(sourcesPage.text, ticket));
      } catch (err) {
        return [];
      }
      var servers = data && data.servers && typeof data.servers.length === "number" ? data.servers : [];
      if (!servers.length) return [];
      var tasks = [];
      for (var idx = 0; idx < servers.length; idx++) {
        tasks.push(resolveBingeEndpoint(servers[idx], idx, origin, playerHeaders));
      }
      return Promise.all(tasks).then(function (endpoints) {
        var seen = {};
        var out = [];
        for (var j = 0; j < endpoints.length; j++) {
          var ep = endpoints[j];
          if (!ep || !ep.m3u8Url) continue;
          if (seen[ep.m3u8Url]) continue;
          seen[ep.m3u8Url] = true;
          out.push(ep);
        }
        return out;
      });
    });
  }).catch(function () {
    return [];
  });
}

function fetchBingeApiServers(tmdbId, mediaType, seasonNum, episodeNum) {
  return getAllBingeServerEndpoints(tmdbId, mediaType, seasonNum, episodeNum)
    .then(function (servers) {
      if (!servers || !servers.length) return [];

      var tasks = servers.map(function (srv) {
        if (!srv.m3u8Url) return Promise.resolve([]);
        var headers = {
          "Referer": srv.referer || "https://bingeapi.st",
          "Origin": srv.origin || "https://bingeapi.st",
          "User-Agent": UA
        };
        return expandM3u8Qualities(srv.m3u8Url, "BingeAPI - " + srv.serverName, headers);
      });

      return Promise.all(tasks).then(function (nested) {
        return [].concat.apply([], nested);
      });
    })
    .catch(function () {
      return [];
    });
}

/* ------------------------------------------------------------------ */
/* 2. VIDSRC.SH: direct media URL only, never the embed page          */
/*    Order: data-API plain stream_urls (TMDB id resolved via the     */
/*    /info probe for IMDb ids), then embed page scraping with one    */
/*    iframe level. Encrypted data-API payloads are omitted ([]).    */
/* ------------------------------------------------------------------ */

function vidSrcEmbedUrl(id, mediaType, seasonNum, episodeNum) {
  var base = "https://vidsrc.sh/embed/";
  if (mediaType === "tv" || mediaType === "series") {
    base += "tv/" + encodeURIComponent(id) + "/" + positiveInt(seasonNum, 1) + "/" + positiveInt(episodeNum, 1);
  } else {
    base += "movie/" + encodeURIComponent(id);
  }
  return base;
}

function vidSrcKind(mediaType) {
  return mediaType === "tv" || mediaType === "series" ? "tv" : "movie";
}

function mediaUrlScore(url) {
  var score = url.toLowerCase().indexOf(".m3u8") !== -1 ? 2 : 1;
  if (/master|playlist|index|hls|stream/.test(url)) score += 1;
  return score;
}

function findMediaUrlsInText(text, baseUrl) {
  var corpora = [
    String(text || ""),
    String(text || "").replace(/\\\//g, "/"),
    String(text || "").replace(/\\u002f/gi, "/")
  ];
  var found = [];
  var seen = {};
  function consider(raw) {
    if (!raw) return;
    var cleaned = String(raw).replace(/&amp;/g, "&").replace(/[,;]+$/, "").trim();
    if (!cleaned) return;
    if (/sample|trailer|teaser|preview|promo|advert|bumper/i.test(cleaned)) return;
    var absolute = resolveUrl(baseUrl, cleaned);
    if (absolute.indexOf("http") !== 0) return;
    if (absolute.indexOf(".m3u8") === -1 && absolute.indexOf(".mp4") === -1) return;
    if (seen[absolute]) return;
    seen[absolute] = true;
    found.push(absolute);
  }
  for (var c = 0; c < corpora.length; c++) {
    var corpus = corpora[c];
    var m;
    var reAbs = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:[^\s"'<>\\]*)?/gi;
    while ((m = reAbs.exec(corpus)) !== null) consider(m[0]);
    var reProto = /\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:[^\s"'<>\\]*)?/gi;
    while ((m = reProto.exec(corpus)) !== null) consider(m[0]);
    var reQuoted = /["'](\/?[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:[^\s"'<>\\]*)?)["']/gi;
    while ((m = reQuoted.exec(corpus)) !== null) consider(m[1]);
  }
  found.sort(function (a, b) { return mediaUrlScore(b) - mediaUrlScore(a); });
  return found;
}

function findIframeSrcs(text, baseUrl, limit) {
  var out = [];
  var seen = {};
  var re = /<iframe[^>]+src\s*=\s*(["'])(.*?)\1/gi;
  var m;
  var s = String(text || "");
  while ((m = re.exec(s)) !== null) {
    var raw = (m[2] || "").trim();
    if (!raw || raw === "about:blank") continue;
    var resolved = resolveUrl(baseUrl, raw);
    if (/doubleclick|googlesyndication|adsbygoogle|analytics|advert/i.test(resolved)) continue;
    if (seen[resolved]) continue;
    seen[resolved] = true;
    out.push(resolved);
    if (out.length >= limit) break;
  }
  return out;
}

function pickBestMediaUrl(urls) {
  var best = null;
  var bestRank = 0;
  for (var i = 0; i < urls.length; i++) {
    var u = urls[i];
    if (typeof u !== "string" || u.indexOf("http") !== 0) continue;
    var rank = 0;
    if (/\.m3u8(?:[?#]|$)/i.test(u)) rank = 40;
    else if (/\.mp4(?:[?#]|$)/i.test(u)) rank = 30;
    else if (/\/plp?\//i.test(u)) rank = 20;
    if (rank > bestRank) {
      bestRank = rank;
      best = u;
    }
  }
  return best;
}

function resolveVidsrcTmdbId(id, mediaType) {
  var kind = vidSrcKind(mediaType);
  var idStr = String(id || "");
  if (/^\d+$/.test(idStr)) return Promise.resolve(idStr);
  if (/^tt\d+$/i.test(idStr)) {
    return fetchText("https://vidsrc.sh/info/" + kind + "/" + encodeURIComponent(idStr) + ".json", {
      "Accept": "application/json",
      "Referer": "https://vidsrc.sh/",
      "User-Agent": UA
    }).then(function (page) {
      try {
        var data = JSON.parse(page.text);
        var t = data ? data.tmdb_id : null;
        if (t !== null && t !== undefined && /^\d+$/.test(String(t))) return String(t);
      } catch (err) {}
      return null;
    }).catch(function () {
      return null;
    });
  }
  return Promise.resolve(null);
}

function tryVidSrcDataBases(bases, idx, tmdbId, kind, seasonNum, episodeNum) {
  if (idx >= bases.length) return Promise.resolve(null);
  var url = bases[idx] + "/api.php?type=" + kind + "&tmdb=" + encodeURIComponent(tmdbId) + "&stream_urls=";
  if (kind === "tv") {
    url += "&season=" + positiveInt(seasonNum, 1) + "&episode=" + positiveInt(episodeNum, 1);
  }
  return fetchText(url, {
    "Accept": "application/json",
    "Referer": "https://cloudorchestranova.com/",
    "User-Agent": UA
  }).then(function (page) {
    var payload = null;
    try {
      payload = JSON.parse(page.text);
    } catch (err) {
      return tryVidSrcDataBases(bases, idx + 1, tmdbId, kind, seasonNum, episodeNum);
    }
    if (!payload || String(payload.status_code) !== "200" || !payload.data) {
      return tryVidSrcDataBases(bases, idx + 1, tmdbId, kind, seasonNum, episodeNum);
    }
    var data = payload.data;
    var urls = [];
    if (data && data.stream_urls && typeof data.stream_urls.length === "number") {
      for (var i = 0; i < data.stream_urls.length; i++) {
        var u = data.stream_urls[i];
        if (typeof u === "string" && u.indexOf("http") === 0) urls.push(u);
      }
    }
    /* stream_urls as an encrypted string is not decrypted here: fall
     * through to the next base, then to embed scraping. */
    if (!urls.length) return tryVidSrcDataBases(bases, idx + 1, tmdbId, kind, seasonNum, episodeNum);
    var best = pickBestMediaUrl(urls);
    if (!best) return tryVidSrcDataBases(bases, idx + 1, tmdbId, kind, seasonNum, episodeNum);
    return { m3u8Url: best, referer: "https://vidsrc.sh/" };
  }).catch(function () {
    return tryVidSrcDataBases(bases, idx + 1, tmdbId, kind, seasonNum, episodeNum);
  });
}

function scrapeVidSrcIframes(iframes, idx, refererPageUrl) {
  if (idx >= iframes.length) return Promise.resolve(null);
  return fetchText(iframes[idx], {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Referer": refererPageUrl
  }).then(function (page) {
    var urls = findMediaUrlsInText(page.text, page.url || iframes[idx]);
    if (urls.length) return { m3u8Url: urls[0], referer: "https://vidsrc.sh/" };
    return scrapeVidSrcIframes(iframes, idx + 1, refererPageUrl);
  }).catch(function () {
    return scrapeVidSrcIframes(iframes, idx + 1, refererPageUrl);
  });
}

function scrapeVidSrcEmbed(id, mediaType, seasonNum, episodeNum) {
  var embedUrl = vidSrcEmbedUrl(id, mediaType, seasonNum, episodeNum);
  return fetchText(embedUrl, {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
  }).then(function (page) {
    var finalUrl = page.url || embedUrl;
    var urls = findMediaUrlsInText(page.text, finalUrl);
    if (urls.length) return { m3u8Url: urls[0], referer: "https://vidsrc.sh/" };
    var iframes = findIframeSrcs(page.text, finalUrl, 2);
    return scrapeVidSrcIframes(iframes, 0, finalUrl);
  }).catch(function () {
    return null;
  });
}

function resolveVidsrcM3u8(tmdbId, mediaType, seasonNum, episodeNum) {
  return resolveVidsrcTmdbId(tmdbId, mediaType).then(function (resolvedTmdbId) {
    if (resolvedTmdbId) {
      var bases = [
        "https://data.vidsrcme.ru",
        "https://data.vidsrc.sh",
        "https://data.vsembed.ru",
        "https://data.vidlink.pro"
      ];
      return tryVidSrcDataBases(bases, 0, resolvedTmdbId, vidSrcKind(mediaType), seasonNum, episodeNum)
        .then(function (resolved) {
          if (resolved) return resolved;
          return scrapeVidSrcEmbed(tmdbId, mediaType, seasonNum, episodeNum);
        });
    }
    return scrapeVidSrcEmbed(tmdbId, mediaType, seasonNum, episodeNum);
  }).catch(function () {
    return scrapeVidSrcEmbed(tmdbId, mediaType, seasonNum, episodeNum);
  });
}

function fetchVidsrcSh(tmdbId, mediaType, seasonNum, episodeNum) {
  return resolveVidsrcM3u8(tmdbId, mediaType, seasonNum, episodeNum)
    .then(function (resolved) {
      if (!resolved || !resolved.m3u8Url) return [];
      var headers = {
        "Referer": resolved.referer,
        "User-Agent": UA
      };
      return expandM3u8Qualities(resolved.m3u8Url, "VidSrc.sh", headers);
    })
    .catch(function () {
      return [];
    });
}

/* ------------------------------------------------------------------ */
/* Entry point                                                        */
/* ------------------------------------------------------------------ */

function getStreams(tmdbId, mediaType, seasonNum, episodeNum) {
  return Promise.all([
    fetchBingeApiServers(tmdbId, mediaType, seasonNum, episodeNum),
    fetchVidsrcSh(tmdbId, mediaType, seasonNum, episodeNum)
  ])
    .then(function (results) {
      /* Flatten all server arrays into one clean list for Nuvio */
      var allStreams = [].concat.apply([], results);
      /* Strict safety filter: drop any URL that is still an HTML embed page */
      return allStreams.filter(function (s) {
        return s && s.url && (s.url.indexOf(".m3u8") !== -1 || s.url.indexOf(".mp4") !== -1);
      });
    })
    .catch(function () {
      return [];
    });
}
