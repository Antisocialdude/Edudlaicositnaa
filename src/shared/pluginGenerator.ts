import {
  PluginConfig,
  QualityOption,
  ServerDefinition,
  getSortedServers,
  sanitizeHex,
} from './nuvioConfig';

export interface GeneratedFile {
  path: string;
  label: string;
  language: 'json' | 'javascript' | 'markdown';
  content: string;
  bytes: number;
}

export interface HermesCheckIssue {
  file: string;
  line: number;
  rule: string;
  snippet: string;
}

export interface HermesCheckResult {
  passed: boolean;
  filesChecked: number;
  issues: HermesCheckIssue[];
}

function getOrderedQualities(config: PluginConfig): QualityOption[] {
  const base = config.enabledQualities.length > 0 ? config.enabledQualities : [config.defaultQuality];
  const rest = base.filter((q) => q !== config.defaultQuality);
  return [config.defaultQuality, ...rest];
}

function buildProviderFilename(server: ServerDefinition): string {
  switch (server.id) {
    case 'guru1_bingeapi':
      return 'providers/guru1-bingeapi.js';
    case 'guru2_vidsrc':
      return 'providers/guru2-vidsrc.js';
    case 'guru3_vidnext':
      return 'providers/guru3-vidnext.js';
    case 'guru4_vidfast':
      return 'providers/guru4-vidfast.js';
    case 'guru5_vidmario':
      return 'providers/guru5-vidmario.js';
    case 'anime_anipm':
      return 'providers/anipm.js';
  }
}

function buildUrlBuilderJsSnippet(server: ServerDefinition): string {
  switch (server.id) {
    case 'guru1_bingeapi': {
      const color = sanitizeHex(server.accentColor, 'e5a93c');
      return `function buildUrl(ids, mediaType, season, episode) {
  if (!ids.imdbId) return null;
  if (mediaType === 'movie') {
    return 'https://bingeapi.st/embed/movie/' + encodeURIComponent(ids.imdbId) + '?color=${color}';
  }
  return 'https://bingeapi.st/embed/tv/' + encodeURIComponent(ids.imdbId) + '/' + season + '/' + episode + '?color=${color}';
}`;
    }
    case 'guru2_vidsrc':
      return `function buildUrl(ids, mediaType, season, episode) {
  if (!ids.imdbId) return null;
  if (mediaType === 'movie') {
    return 'https://vidsrc.sh/embed/movie/' + encodeURIComponent(ids.imdbId);
  }
  return 'https://vidsrc.sh/embed/tv/' + encodeURIComponent(ids.imdbId) + '/' + season + '/' + episode;
}`;
    case 'guru3_vidnext':
      return `function buildUrl(ids, mediaType, season, episode, pref) {
  var id = pref === 'tmdb' ? (ids.tmdbId || ids.imdbId) : (ids.imdbId || ids.tmdbId);
  if (!id) return null;
  if (mediaType === 'movie') {
    return 'https://vidnext.pro/movie/' + encodeURIComponent(id);
  }
  return 'https://vidnext.pro/tv/' + encodeURIComponent(id) + '/' + season + '/' + episode;
}`;
    case 'guru4_vidfast': {
      const autoPlay = server.autoPlay !== false ? 'true' : 'false';
      const theme = sanitizeHex(server.themeColor, 'ffffff');
      return `function buildUrl(ids, mediaType, season, episode, pref) {
  var id = pref === 'tmdb' ? (ids.tmdbId || ids.imdbId) : (ids.imdbId || ids.tmdbId);
  if (!id) return null;
  if (mediaType === 'movie') {
    return 'https://vidfast.vc/movie/' + encodeURIComponent(id) + '?autoPlay=${autoPlay}&theme=${theme}';
  }
  return 'https://vidfast.vc/tv/' + encodeURIComponent(id) + '/' + season + '/' + episode + '?autoPlay=${autoPlay}&theme=${theme}';
}`;
    }
    case 'guru5_vidmario':
      return `function buildUrl(ids, mediaType, season, episode, pref) {
  var id = pref === 'tmdb' ? (ids.tmdbId || ids.imdbId) : (ids.imdbId || ids.tmdbId);
  if (!id) return null;
  if (mediaType === 'movie') {
    return 'https://player.vidmario.net/embed/movie/' + encodeURIComponent(id);
  }
  return 'https://player.vidmario.net/embed/tv/' + encodeURIComponent(id) + '/' + season + '/' + episode;
}`;
    case 'anime_anipm':
      return `function buildUrl(ids, mediaType, season, episode, pref, audio) {
  var track = audio || '${server.defaultAudio || 'sub'}';
  var source = pref || '${server.preferredAnimeSource || 'ani'}';
  if (source === 'mal' && ids.malId) {
    return 'https://anipm.pk/embed/mal/' + encodeURIComponent(ids.malId) + '/' + episode + '/' + track;
  }
  if (ids.anilistId) {
    return 'https://anipm.pk/embed/ani/' + encodeURIComponent(ids.anilistId) + '/' + episode + '/' + track;
  }
  if (ids.malId) {
    return 'https://anipm.pk/embed/mal/' + encodeURIComponent(ids.malId) + '/' + episode + '/' + track;
  }
  return null;
}`;
  }
}

function generateCombinedProvider(config: PluginConfig): string {
  const orderedServers = getSortedServers(config).filter((s) => s.enabled);
  const qualities = getOrderedQualities(config);
  const resolverUrl = config.customResolverUrl.trim();
  const serverJson = JSON.stringify(
    orderedServers.map((s) => ({
      id: s.id,
      shortLabel: s.shortLabel,
      name: s.name,
      domain: s.domain,
      category: s.category,
      priority: s.priority,
      maxQuality: s.maxQuality,
      accentColor: s.accentColor ? sanitizeHex(s.accentColor, 'e5a93c') : undefined,
      autoPlay: s.autoPlay,
      themeColor: s.themeColor ? sanitizeHex(s.themeColor, 'ffffff') : undefined,
      defaultAudio: s.defaultAudio || 'sub',
      preferredAnimeSource: s.preferredAnimeSource || 'ani',
      partnerApiEnabled: s.partnerApiEnabled !== false,
    })),
    null,
    2
  );

  return `/**
 * ${config.pluginName} — Combined Multi-Server Failover Provider for Nuvio
 * Author: ${config.author}
 * Version: ${config.version}
 *
 * Runtime note: Written using Promise chains (.then/.catch) without async/await
 * for full React Native Hermes engine compatibility inside Nuvio.
 */

var SERVERS = ${serverJson};

var QUALITIES = ${JSON.stringify(qualities)};
var DEFAULT_QUALITY = ${JSON.stringify(config.defaultQuality)};
var PREFERRED_VIDEO_ID = ${JSON.stringify(config.preferredVideoId)};
var CUSTOM_RESOLVER_URL = ${JSON.stringify(resolverUrl)};
var INCLUDE_FAILOVER_HINTS = ${config.includeFailoverHints ? 'true' : 'false'};

var DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
};

function isImdbId(value) {
  return typeof value === 'string' && value.indexOf('tt') === 0;
}

function resolveIds(inputId, mediaType) {
  var raw = String(inputId || '').trim();
  var out = { imdbId: '', tmdbId: '', anilistId: '', malId: '' };

  if (!raw) {
    return Promise.resolve(out);
  }

  if (raw.indexOf('anilist:') === 0) {
    out.anilistId = raw.replace('anilist:', '');
    return Promise.resolve(out);
  }
  if (raw.indexOf('mal:') === 0) {
    out.malId = raw.replace('mal:', '');
    return Promise.resolve(out);
  }
  if (isImdbId(raw)) {
    out.imdbId = raw;
    var cinType = mediaType === 'movie' ? 'movie' : 'series';
    return fetch('https://v3-cinemeta.strem.io/meta/' + cinType + '/' + encodeURIComponent(raw) + '.json')
      .then(function(res) { return res.ok ? res.json() : null; })
      .then(function(data) {
        if (data && data.meta && data.meta.moviedb_id) {
          out.tmdbId = String(data.meta.moviedb_id);
        }
        return out;
      })
      .catch(function() { return out; });
  }

  if (mediaType === 'anime') {
    out.anilistId = raw;
    return Promise.resolve(out);
  }

  // Numeric TMDB ID passed by Nuvio
  out.tmdbId = raw;
  return fetch('https://api.themoviedb.org/3/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/' + encodeURIComponent(raw) + '/external_ids')
    .then(function(res) { return res.ok ? res.json() : null; })
    .then(function(data) {
      if (data && data.imdb_id) {
        out.imdbId = String(data.imdb_id);
      }
      return out;
    })
    .catch(function() { return out; });
}

function buildEmbedForServer(srv, ids, mediaType, season, episode, audioTrack) {
  var s = Number(season) || 1;
  var e = Number(episode) || 1;

  if (srv.id === 'anime_anipm') {
    var track = audioTrack || srv.defaultAudio || 'sub';
    var src = srv.preferredAnimeSource || 'ani';
    if (src === 'mal' && ids.malId) {
      return 'https://anipm.pk/embed/mal/' + encodeURIComponent(ids.malId) + '/' + e + '/' + track;
    }
    if (ids.anilistId) {
      return 'https://anipm.pk/embed/ani/' + encodeURIComponent(ids.anilistId) + '/' + e + '/' + track;
    }
    if (ids.malId) {
      return 'https://anipm.pk/embed/mal/' + encodeURIComponent(ids.malId) + '/' + e + '/' + track;
    }
    return null;
  }

  var prefId = PREFERRED_VIDEO_ID === 'tmdb'
    ? (ids.tmdbId || ids.imdbId)
    : (ids.imdbId || ids.tmdbId);

  if (srv.id === 'guru1_bingeapi') {
    if (!ids.imdbId) return null;
    var color = srv.accentColor || 'e5a93c';
    return mediaType === 'movie'
      ? 'https://bingeapi.st/embed/movie/' + encodeURIComponent(ids.imdbId) + '?color=' + color
      : 'https://bingeapi.st/embed/tv/' + encodeURIComponent(ids.imdbId) + '/' + s + '/' + e + '?color=' + color;
  }

  if (srv.id === 'guru2_vidsrc') {
    if (!ids.imdbId) return null;
    return mediaType === 'movie'
      ? 'https://vidsrc.sh/embed/movie/' + encodeURIComponent(ids.imdbId)
      : 'https://vidsrc.sh/embed/tv/' + encodeURIComponent(ids.imdbId) + '/' + s + '/' + e;
  }

  if (srv.id === 'guru3_vidnext') {
    if (!prefId) return null;
    return mediaType === 'movie'
      ? 'https://vidnext.pro/movie/' + encodeURIComponent(prefId)
      : 'https://vidnext.pro/tv/' + encodeURIComponent(prefId) + '/' + s + '/' + e;
  }

  if (srv.id === 'guru4_vidfast') {
    if (!prefId) return null;
    var autoPlay = srv.autoPlay !== false ? 'true' : 'false';
    var theme = srv.themeColor || 'ffffff';
    return mediaType === 'movie'
      ? 'https://vidfast.vc/movie/' + encodeURIComponent(prefId) + '?autoPlay=' + autoPlay + '&theme=' + theme
      : 'https://vidfast.vc/tv/' + encodeURIComponent(prefId) + '/' + s + '/' + e + '?autoPlay=' + autoPlay + '&theme=' + theme;
  }

  if (srv.id === 'guru5_vidmario') {
    if (!prefId) return null;
    return mediaType === 'movie'
      ? 'https://player.vidmario.net/embed/movie/' + encodeURIComponent(prefId)
      : 'https://player.vidmario.net/embed/tv/' + encodeURIComponent(prefId) + '/' + s + '/' + e;
  }

  return null;
}

function lookupAniPmAvailability(anilistId) {
  if (!anilistId) {
    return Promise.resolve({ sub: true, dub: true, episodes: null });
  }
  return fetch('https://anipm.pk/api/partner/v1/series/' + encodeURIComponent(anilistId))
    .then(function(res) { return res.ok ? res.json() : null; })
    .then(function(data) {
      if (!data) return { sub: true, dub: true, episodes: null };
      var hasDub = Boolean(data.hasDub || data.dubAvailable || (data.episodes && data.episodes.dub > 0));
      var hasSub = data.hasSub !== false;
      var total = data.totalEpisodes || (data.episodes && data.episodes.total) || null;
      return { sub: hasSub, dub: hasDub, episodes: total };
    })
    .catch(function() {
      return { sub: true, dub: true, episodes: null };
    });
}

function makeStreamEntry(srv, url, qualityLabel, extraLabel, rankIndex) {
  var headers = {
    'User-Agent': DEFAULT_HEADERS['User-Agent'],
    'Referer': 'https://' + srv.domain + '/',
    'Origin': 'https://' + srv.domain
  };
  var titleParts = [srv.shortLabel + ' (' + srv.domain + ')', qualityLabel];
  if (extraLabel) titleParts.push(extraLabel);
  if (INCLUDE_FAILOVER_HINTS) {
    titleParts.push('Priority #' + (rankIndex + 1));
  }
  return {
    name: srv.shortLabel + ' · ' + qualityLabel,
    title: titleParts.join(' · '),
    url: url,
    quality: qualityLabel === 'Auto' ? srv.maxQuality : qualityLabel,
    headers: headers,
    externalUrl: url,
    providerId: srv.id,
    failoverRank: rankIndex + 1
  };
}

function maybeResolveDirectStream(embedUrl, entry) {
  if (!CUSTOM_RESOLVER_URL) {
    return Promise.resolve(entry);
  }
  var endpoint = CUSTOM_RESOLVER_URL.replace(/\\/$/, '') + '?url=' + encodeURIComponent(embedUrl);
  return fetch(endpoint)
    .then(function(res) { return res.ok ? res.json() : null; })
    .then(function(data) {
      if (data && data.streamUrl) {
        entry.url = data.streamUrl;
        entry.format = data.format || 'm3u8';
        if (data.headers) {
          entry.headers = data.headers;
        }
      }
      return entry;
    })
    .catch(function() {
      return entry;
    });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var normalizedType = mediaType === 'anime' ? 'anime' : (mediaType === 'tv' || mediaType === 'series' ? 'tv' : 'movie');
  var isAnime = normalizedType === 'anime';

  return resolveIds(tmdbId, normalizedType).then(function(ids) {
    var activeServers = SERVERS.filter(function(srv) {
      return isAnime ? srv.category === 'anime' : srv.category === 'vod';
    });

    if (isAnime) {
      var aniServer = activeServers[0];
      if (!aniServer) return [];
      var checkPromise = aniServer.partnerApiEnabled
        ? lookupAniPmAvailability(ids.anilistId)
        : Promise.resolve({ sub: true, dub: true, episodes: null });

      return checkPromise.then(function(avail) {
        var results = [];
        var tracks = [];
        if (avail.sub) tracks.push('sub');
        if (avail.dub) tracks.push('dub');
        if (tracks.length === 0) tracks.push('sub');

        var rank = 0;
        for (var t = 0; t < tracks.length; t++) {
          var track = tracks[t];
          var url = buildEmbedForServer(aniServer, ids, normalizedType, season, episode, track);
          if (!url) continue;
          var label = track.toUpperCase() + (avail.episodes ? ' · ' + avail.episodes + ' eps' : '');
          results.push(makeStreamEntry(aniServer, url, DEFAULT_QUALITY, label, rank));
          rank++;
        }
        return Promise.all(results.map(function(entry) {
          return maybeResolveDirectStream(entry.url, entry);
        }));
      });
    }

    var tasks = [];
    var rankIdx = 0;
    for (var i = 0; i < activeServers.length; i++) {
      var srv = activeServers[i];
      var embedUrl = buildEmbedForServer(srv, ids, normalizedType, season, episode, null);
      if (!embedUrl) continue;

      // Emit preferred quality first, followed by backup quality tags for picker choice
      for (var q = 0; q < QUALITIES.length; q++) {
        var qLabel = QUALITIES[q];
        if (q === 0 || qLabel === srv.maxQuality) {
          var entry = makeStreamEntry(srv, embedUrl, qLabel, q === 0 ? 'Primary' : 'Mirror', rankIdx);
          tasks.push(maybeResolveDirectStream(embedUrl, entry));
          rankIdx++;
        }
      }
    }

    return Promise.all(tasks);
  }).catch(function(err) {
    console.error('[GuruBox] getStreams error:', err);
    return [];
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStreams: getStreams };
}
`;
}

function generateIndividualProvider(config: PluginConfig, server: ServerDefinition): string {
  const isAnime = server.category === 'anime';
  const qualities = getOrderedQualities(config);
  const urlBuilder = buildUrlBuilderJsSnippet(server);

  return `/**
 * ${server.shortLabel} — ${server.name} (${server.domain}) for Nuvio
 * Generated by ${config.pluginName} v${config.version}
 * Hermes-compatible Promise chain module (no async/await).
 */

var SERVER_DOMAIN = ${JSON.stringify(server.domain)};
var SERVER_NAME = ${JSON.stringify(`${server.shortLabel} · ${server.name}`)};
var MAX_QUALITY = ${JSON.stringify(server.maxQuality)};
var QUALITIES = ${JSON.stringify(qualities)};
var DEFAULT_QUALITY = ${JSON.stringify(config.defaultQuality)};
var PREFERRED_VIDEO_ID = ${JSON.stringify(config.preferredVideoId)};

${urlBuilder}

function resolveIds(inputId, mediaType) {
  var raw = String(inputId || '').trim();
  var ids = { imdbId: '', tmdbId: '', anilistId: '', malId: '' };
  if (!raw) return Promise.resolve(ids);

  if (raw.indexOf('anilist:') === 0) {
    ids.anilistId = raw.replace('anilist:', '');
    return Promise.resolve(ids);
  }
  if (raw.indexOf('mal:') === 0) {
    ids.malId = raw.replace('mal:', '');
    return Promise.resolve(ids);
  }
  if (raw.indexOf('tt') === 0) {
    ids.imdbId = raw;
    return Promise.resolve(ids);
  }
  if (mediaType === 'anime') {
    ids.anilistId = raw;
    return Promise.resolve(ids);
  }
  ids.tmdbId = raw;
  return fetch('https://api.themoviedb.org/3/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/' + encodeURIComponent(raw) + '/external_ids')
    .then(function(res) { return res.ok ? res.json() : null; })
    .then(function(data) {
      if (data && data.imdb_id) ids.imdbId = String(data.imdb_id);
      return ids;
    })
    .catch(function() { return ids; });
}

function getStreams(tmdbId, mediaType, season, episode) {
  var normalizedType = mediaType === 'anime' ? 'anime' : (mediaType === 'tv' || mediaType === 'series' ? 'tv' : 'movie');
  var s = Number(season) || 1;
  var e = Number(episode) || 1;

  return resolveIds(tmdbId, normalizedType).then(function(ids) {
    var headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Referer': 'https://' + SERVER_DOMAIN + '/',
      'Origin': 'https://' + SERVER_DOMAIN
    };

    ${
      isAnime
        ? `var lookup = ids.anilistId && ${server.partnerApiEnabled !== false ? 'true' : 'false'}
      ? fetch('https://anipm.pk/api/partner/v1/series/' + encodeURIComponent(ids.anilistId))
          .then(function(res) { return res.ok ? res.json() : null; })
          .catch(function() { return null; })
      : Promise.resolve(null);

    return lookup.then(function(meta) {
      var tracks = ['sub'];
      if (!meta || meta.hasDub || meta.dubAvailable) {
        tracks.push('dub');
      }
      var list = [];
      for (var i = 0; i < tracks.length; i++) {
        var url = buildUrl(ids, 'anime', s, e, ${JSON.stringify(server.preferredAnimeSource || 'ani')}, tracks[i]);
        if (!url) continue;
        list.push({
          name: SERVER_NAME + ' · ' + tracks[i].toUpperCase(),
          title: SERVER_DOMAIN + ' · ' + DEFAULT_QUALITY + ' · ' + tracks[i].toUpperCase(),
          url: url,
          quality: DEFAULT_QUALITY === 'Auto' ? MAX_QUALITY : DEFAULT_QUALITY,
          headers: headers,
          externalUrl: url
        });
      }
      return list;
    });`
        : `var url = buildUrl(ids, normalizedType, s, e, PREFERRED_VIDEO_ID);
    if (!url) return [];
    var streams = [];
    for (var i = 0; i < QUALITIES.length; i++) {
      var q = QUALITIES[i];
      if (i === 0 || q === MAX_QUALITY) {
        streams.push({
          name: SERVER_NAME + ' · ' + q,
          title: SERVER_DOMAIN + ' · ' + q + ' · Failover #' + (i + 1),
          url: url,
          quality: q === 'Auto' ? MAX_QUALITY : q,
          headers: headers,
          externalUrl: url
        });
      }
    }
    return streams;`
    }
  }).catch(function(err) {
    console.error('[' + SERVER_NAME + '] error:', err);
    return [];
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStreams: getStreams };
}
`;
}

export function generateManifestObject(config: PluginConfig): unknown {
  const ordered = getSortedServers(config);
  const scrapers: Array<Record<string, unknown>> = [];

  if (config.exportScope === 'both' || config.exportScope === 'combined') {
    scrapers.push({
      id: config.pluginId || 'gurubox-multi',
      name: config.pluginName,
      description: config.description,
      version: config.version,
      author: config.author,
      supportedTypes: ['movie', 'tv', 'anime'],
      filename: 'providers/guru-multi.js',
      enabled: true,
      contentLanguage: ['en', 'ja'],
      formats: ['m3u8', 'mp4', 'embed'],
      supportsExternalPlayer: true,
    });
  }

  if (config.exportScope === 'both' || config.exportScope === 'individual') {
    for (const srv of ordered) {
      scrapers.push({
        id: `${config.pluginId}-${srv.id.replace(/_/g, '-')}`,
        name: `${srv.shortLabel} — ${srv.name}`,
        description: srv.notes,
        version: config.version,
        author: config.author,
        supportedTypes: srv.supportedTypes,
        filename: buildProviderFilename(srv),
        enabled: srv.enabled,
        contentLanguage: srv.category === 'anime' ? ['ja', 'en'] : ['en'],
        formats: ['m3u8', 'mp4', 'embed'],
        supportsExternalPlayer: true,
      });
    }
  }

  if (config.manifestFormat === 'object') {
    return {
      name: config.pluginName,
      version: config.version,
      author: config.author,
      description: config.description,
      scrapers,
    };
  }

  return scrapers;
}

export function generateStremioManifest(config: PluginConfig, baseUrl = ''): Record<string, unknown> {
  return {
    id: `community.${config.pluginId.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'gurubox'}`,
    version: config.version,
    name: config.pluginName,
    description: config.description,
    resources: ['stream'],
    types: ['movie', 'series', 'anime'],
    idPrefixes: ['tt', 'tmdb:', 'anilist:', 'mal:', 'kitsu:'],
    catalogs: [],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
    ...(baseUrl ? { manifestUrl: `${baseUrl.replace(/\/$/, '')}/stremio/manifest.json` } : {}),
  };
}

function generateReadme(config: PluginConfig): string {
  const ordered = getSortedServers(config);
  const serverLines = ordered
    .map(
      (s, i) =>
        `${i + 1}. **${s.shortLabel} — ${s.name}** (\`${s.domain}\`) — ${s.enabled ? 'Enabled' : 'Disabled'} · Supports: ${s.supportedTypes.join(', ')}`
    )
    .join('\n');

  return `# ${config.pluginName}

Version: ${config.version}
Author: ${config.author}

${config.description}

## Configured Server Priority & Failover Order

${serverLines}

- Default Quality: **${config.defaultQuality}**
- Quality Picker Options: ${config.enabledQualities.join(', ')}
- Preferred Movie/TV ID: **${config.preferredVideoId.toUpperCase()}**

## Installing in Nuvio

### Option 1: GitHub Raw URL (Recommended)
1. Upload the contents of this archive to a public GitHub repository.
2. Copy the raw URL for \`manifest.json\`, e.g.:
   \`https://raw.githubusercontent.com/<your-user>/<your-repo>/main/manifest.json\`
3. Open **Nuvio → Settings → Plugins → Add Repository** and paste the URL.

### Option 2: Nuvio Developer Plugin Tester
1. Host this folder locally (e.g. \`npx serve .\`) or use your hosted GuruBox URL.
2. Open **Nuvio → Settings → Developer → Plugin Tester**.
3. Enter \`http://<your-ip>:<port>/manifest.json\` and run a movie, TV, or anime lookup.

### Option 3: Stremio / Nuvio HTTP Addon Compatibility
A Stremio-compatible manifest is included under \`stremio/manifest.json\`. It returns ranked \`externalUrl\` stream choices for every configured server so you can switch servers or fall back manually if one host stalls.

## Important Note on Embed Players
The six configured sites (\`bingeapi.st\`, \`vidsrc.sh\`, \`vidnext.pro\`, \`vidfast.vc\`, \`player.vidmario.net\`, and \`anipm.pk\`) serve web embed players rather than direct \`.m3u8\` files. Each generated provider:
- Sets proper \`Referer\` / \`Origin\` headers and returns \`externalUrl\` + ranked quality/server entries.
- Runs purely on ES5 Promise chains (\`.then/.catch\`) with zero \`async/await\` for Hermes compatibility.
- Includes an optional \`CUSTOM_RESOLVER_URL\` hook inside \`providers/guru-multi.js\` if you later deploy your own direct HLS extractor endpoint.
`;
}

function makeFile(
  path: string,
  label: string,
  language: 'json' | 'javascript' | 'markdown',
  content: string
): GeneratedFile {
  const bytes = new TextEncoder().encode(content).length;
  return { path, label, language, content, bytes };
}

export function generatePluginFiles(config: PluginConfig, baseUrl = ''): GeneratedFile[] {
  const files: GeneratedFile[] = [];

  const manifestJson = JSON.stringify(generateManifestObject(config), null, 2);
  files.push(makeFile('manifest.json', 'manifest.json', 'json', manifestJson));

  if (config.exportScope === 'both' || config.exportScope === 'combined') {
    files.push(
      makeFile(
        'providers/guru-multi.js',
        'guru-multi.js',
        'javascript',
        generateCombinedProvider(config)
      )
    );
  }

  if (config.exportScope === 'both' || config.exportScope === 'individual') {
    for (const srv of getSortedServers(config)) {
      const path = buildProviderFilename(srv);
      files.push(
        makeFile(
          path,
          path.replace('providers/', ''),
          'javascript',
          generateIndividualProvider(config, srv)
        )
      );
    }
  }

  files.push(
    makeFile(
      'stremio/manifest.json',
      'stremio/manifest.json',
      'json',
      JSON.stringify(generateStremioManifest(config, baseUrl), null, 2)
    )
  );

  files.push(makeFile('README.md', 'README.md', 'markdown', generateReadme(config)));

  return files;
}

export function runHermesCompatibilityCheck(files: GeneratedFile[]): HermesCheckResult {
  const jsFiles = files.filter((f) => f.language === 'javascript');
  const issues: HermesCheckIssue[] = [];

  const rules: Array<{ label: string; regex: RegExp }> = [
    { label: 'Avoid async keyword (use Promise chains)', regex: /\basync\s+function\b|\basync\s*\(/ },
    { label: 'Avoid await keyword (use .then)', regex: /\bawait\s+/ },
    { label: 'Avoid optional chaining (?.)', regex: /\?\.\w/ },
    { label: 'Avoid nullish coalescing (??)', regex: /\?\?/ },
    { label: 'Missing getStreams export/function', regex: /__never__/ },
  ];

  for (const file of jsFiles) {
    const lines = file.content.split('\n');
    let hasGetStreams = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
        continue;
      }
      if (/function\s+getStreams\s*\(/.test(line)) {
        hasGetStreams = true;
      }
      for (const rule of rules.slice(0, 4)) {
        if (rule.regex.test(line)) {
          issues.push({
            file: file.path,
            line: i + 1,
            rule: rule.label,
            snippet: trimmed.slice(0, 80),
          });
        }
      }
    }

    if (!hasGetStreams) {
      issues.push({
        file: file.path,
        line: 1,
        rule: 'Missing getStreams() entry point',
        snippet: file.path,
      });
    }
  }

  return {
    passed: issues.length === 0,
    filesChecked: jsFiles.length,
    issues,
  };
}
