import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ALLOWED_CHECK_DOMAINS,
  type AnimeAudio,
  type MediaKind,
  type MediaSelection,
  resolveEmbedUrl,
} from './src/shared/nuvioConfig.ts';
import {
  type AddonConfig,
  DEFAULT_ADDON_CONFIG,
  buildOrderedServersFromAddonConfig,
  buildStremioManifestFromAddonConfig,
  decodeAddonConfig,
  encodeAddonConfig,
} from './src/shared/addonConfig.ts';
import {
  BROWSER_UA,
  extractDirectStreamUrl,
  type ExtractContext,
} from './src/server/extractDirectStream.ts';
import {
  buildProxiedChildUrl,
  buildProxiedStreamUrl,
  createHlsProxyHandler,
  fetchHlsVariants,
} from './src/server/hlsProxy.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';

function getBaseUrl(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

function setAddonCors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface AniPmParsed {
  anilistId: number | null;
  malId: number | null;
  title: string | null;
  totalEpisodes: number | null;
  subEpisodes: number | null;
  dubEpisodes: number | null;
  year: number | null;
  score: number | null;
  durationMinutes: number | null;
  raw: Record<string, unknown> | null;
}

/**
 * Parses the REAL anipm.pk/api/partner/v1/series/{anilistId} JSON response:
 * { data: { anilistId, malId, title, episodes: { total, sub, dub }, year, score, durationMinutes } }
 */
function parseAniPmPayload(payload: unknown): AniPmParsed | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const node = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;
  const eps = (node.episodes && typeof node.episodes === 'object' ? node.episodes : {}) as Record<string, unknown>;

  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  return {
    anilistId: numOrNull(node.anilistId),
    malId: numOrNull(node.malId),
    title: typeof node.title === 'string' ? node.title : null,
    totalEpisodes: numOrNull(eps.total) ?? numOrNull(node.totalEpisodes),
    subEpisodes: numOrNull(eps.sub),
    dubEpisodes: numOrNull(eps.dub),
    year: numOrNull(node.year),
    score: numOrNull(node.score),
    durationMinutes: numOrNull(node.durationMinutes),
    raw: root,
  };
}

async function fetchAniPmSeries(anilistId: string): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  endpoint: string;
  parsed: AniPmParsed | null;
  rawPreview?: string | null;
  error?: string;
}> {
  const endpoint = `https://anipm.pk/api/partner/v1/series/${encodeURIComponent(anilistId)}`;
  const started = Date.now();
  try {
    const res = await fetchWithTimeout(
      endpoint,
      {
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en-US,en;q=0.9',
          Referer: 'https://anipm.pk/',
          'User-Agent': BROWSER_UA,
        },
      },
      7000
    );
    const latencyMs = Date.now() - started;
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      latencyMs,
      endpoint,
      parsed: parseAniPmPayload(json),
      rawPreview: json ? null : text.slice(0, 600),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      endpoint,
      parsed: null,
      error: err instanceof Error ? err.message : 'Partner API request failed',
    };
  }
}

async function resolveCinemetaMeta(type: 'movie' | 'series', imdbId: string): Promise<{
  imdbId: string;
  tmdbId: string;
  title: string;
  year: string;
  poster: string;
}> {
  try {
    const url = `https://v3-cinemeta.strem.io/meta/${type}/${encodeURIComponent(imdbId)}.json`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 5000);
    if (!res.ok) return { imdbId, tmdbId: '', title: '', year: '', poster: '' };
    const data = (await res.json()) as {
      meta?: {
        moviedb_id?: number | string;
        name?: string;
        releaseInfo?: string;
        year?: string;
        poster?: string;
      };
    };
    return {
      imdbId,
      tmdbId: data.meta?.moviedb_id ? String(data.meta.moviedb_id) : '',
      title: data.meta?.name || '',
      year: data.meta?.releaseInfo || data.meta?.year || '',
      poster: data.meta?.poster || '',
    };
  } catch {
    return { imdbId, tmdbId: '', title: '', year: '', poster: '' };
  }
}

async function searchAniListByTitle(title: string): Promise<{ anilistId: string; malId: string } | null> {
  if (!title.trim()) return null;
  const gql = `query ($s: String) { Media(search: $s, type: ANIME, sort: POPULARITY_DESC) { id idMal } }`;
  try {
    const res = await fetchWithTimeout(
      'https://graphql.anilist.co',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: gql, variables: { s: title.trim() } }),
      },
      5000
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { Media?: { id?: number; idMal?: number | null } } };
    if (!json.data?.Media?.id) return null;
    return {
      anilistId: String(json.data.Media.id),
      malId: json.data.Media.idMal ? String(json.data.Media.idMal) : '',
    };
  } catch {
    return null;
  }
}

async function maybeResolveDirectStreamUrl(
  resolverUrl: string,
  embedUrl: string
): Promise<{ url: string; headers?: Record<string, string> } | null> {
  if (!resolverUrl || !/^https?:\/\//i.test(resolverUrl)) return null;
  try {
    const sep = resolverUrl.includes('?') ? '&' : '?';
    const res = await fetchWithTimeout(`${resolverUrl}${sep}url=${encodeURIComponent(embedUrl)}`, {}, 5000);
    if (!res.ok) return null;
    const data = (await res.json()) as { streamUrl?: string; headers?: Record<string, string> };
    if (data && typeof data.streamUrl === 'string' && /^https?:\/\//i.test(data.streamUrl)) {
      return { url: data.streamUrl, headers: data.headers };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve an in-app-playable stream URL for a provider embed page.
 *
 * Nuvio/Stremio only play `url` fields inside their built-in player;
 * `externalUrl` is, by the addon spec, handed to the system browser — which
 * is why embed-only streams "take me to a browser". So before falling back
 * to any externalUrl we try, in order:
 *   1. the user's optional custom resolver endpoint, then
 *   2. built-in extraction of the direct .m3u8/.mp4 the embed page loads.
 * The upstream URL is then wrapped in our signed HLS proxy (it ends in
 * .m3u8 and carries the provider Referer), because raw CDN URLs are
 * typically Referer-locked and players sniff format from the URL suffix.
 * Returns null when no direct stream can be found — callers then emit the
 * legacy externalUrl fallback, clearly labelled as opening in a browser.
 */
interface ResolvedInAppEntry {
  url: string;
  upstreamUrl: string;
  subtitles?: Array<{ id: string; url: string; lang: string }>;
  /** HLS variant quality label (e.g. "1080p") when split per-quality. */
  qualityLabel?: string;
  /** Sub-server/mirror label when a provider exposes several servers. */
  serverLabel?: string;
}

type ResolvableSource = {
  url: string;
  headers: Record<string, string>;
  genTokenUrl?: string;
  subtitles?: Array<{ url: string; lang: string; label: string; isDefault?: boolean }>;
  label?: string;
};

/**
 * Resolve a provider embed to one or more in-app-playable entries: the
 * primary source split per HLS quality variant (1080p/720p/... as separate
 * entries, since some players choke on multi-variant masters), plus any
 * sub-server alternates the extractor found (best quality each). Returns
 * null when nothing resolves — callers then emit the browser fallback.
 */
async function resolveInAppStreams(
  cfg: AddonConfig,
  baseUrl: string,
  embedUrl: string,
  ctx: ExtractContext = {},
  notesOut?: string[]
): Promise<ResolvedInAppEntry[] | null> {
  const wrapSubtitles = (extracted: ResolvableSource) =>
    extracted.subtitles?.length
      ? extracted.subtitles.map((s, i) => ({
          id: `${s.lang || 'sub'}-${i}`,
          // Route subtitle files through the proxy too: provider subtitle
          // URLs are usually Referer-locked signed objects.
          url: buildProxiedChildUrl(
            baseUrl,
            s.url,
            extracted.headers.Referer || embedUrl,
            extracted.headers,
            extracted.genTokenUrl
          ),
          lang: s.lang || s.label || 'und',
        }))
      : undefined;

  const looksLikePlaylist = (url: string): boolean => {
    try {
      const u = new URL(url);
      if (/\.m3u8$/i.test(u.pathname)) return true;
      if (/\.txt$/i.test(u.pathname) && /master|playlist|index|hls|stream/i.test(u.pathname)) {
        return true;
      }
      if (/\.(mp4|mkv|webm|mpd)$/i.test(u.pathname)) return false;
      const last = u.pathname.split('/').pop() || '';
      return !last.includes('.') || /master|playlist|hls/i.test(u.pathname);
    } catch {
      return /\.m3u8($|[?#])/i.test(url);
    }
  };

  const expandSource = async (
    src: ResolvableSource,
    maxVariants: number
  ): Promise<ResolvedInAppEntry[]> => {
    const referer = src.headers.Referer || src.headers.referer || embedUrl;
    if (looksLikePlaylist(src.url)) {
      const variants = await fetchHlsVariants(src.url, src.headers, src.genTokenUrl);
      if (variants.length > 0) {
        return variants.slice(0, maxVariants).map((v) => ({
          url: buildProxiedStreamUrl(baseUrl, v.url, referer, v.headers, src.genTokenUrl),
          upstreamUrl: v.url,
          subtitles: wrapSubtitles(src),
          qualityLabel: v.label,
          serverLabel: src.label,
        }));
      }
    }
    return [
      {
        url: buildProxiedStreamUrl(baseUrl, src.url, referer, src.headers, src.genTokenUrl),
        upstreamUrl: src.url,
        subtitles: wrapSubtitles(src),
        serverLabel: src.label,
      },
    ];
  };

  if (cfg.resolverUrl) {
    const resolved = await maybeResolveDirectStreamUrl(cfg.resolverUrl, embedUrl);
    if (resolved) {
      return expandSource({ url: resolved.url, headers: resolved.headers || {} }, 5);
    }
  }
  const notes = notesOut ?? ctx.notes ?? [];
  try {
    const extracted = await extractDirectStreamUrl(embedUrl, { ...ctx, notes });
    if (extracted) {
      const entries = await expandSource(extracted, 5);
      for (const alt of (extracted.alternates || []).slice(0, 16)) {
        entries.push(...(await expandSource(alt, 5)));
      }
      return entries.length ? entries : null;
    }
  } catch (err) {
    // extraction is best-effort; fall through to the browser fallback
    notes.push(
      `extraction threw: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (notes.length > 0) {
    let host = embedUrl;
    try {
      host = new URL(embedUrl).hostname;
    } catch {
      // keep raw embedUrl
    }
    console.warn(`[guru-extract] ${host} fell back to browser:`, notes.join(' ;; '));
  }
  return null;
}

/** Browser fallback target when no direct stream could be extracted. */
function browserFallbackUrl(cfg: AddonConfig, watchUrl: string, embedUrl: string): string {
  // Legacy 'failover' opens our hosted /watch page (1-click server
  // switching). 'inapp'/'direct' open the provider's own player directly —
  // clicking a stream should never land the user on *this* website.
  return cfg.playbackMode === 'failover' ? watchUrl : embedUrl;
}

interface AddonStreamItem {
  name: string;
  title: string;
  url?: string;
  externalUrl?: string;
  subtitles?: Array<{ id: string; url: string; lang: string }>;
  behaviorHints?: Record<string, unknown>;
  meta?: {
    serverId: string;
    serverName: string;
    domain: string;
    quality: string;
    audio?: string;
    directEmbedUrl: string;
    watchUrl: string;
    priority: number;
    usedIdType: string;
    usedIdValue: string;
    /** 'in-app' = playable `url` via HLS proxy; 'browser' = externalUrl-only fallback. */
    playback?: 'in-app' | 'browser';
    /** Direct upstream media URL behind the proxy (in-app streams only). */
    upstreamUrl?: string;
    /** Proxied in-app URL handed to Nuvio/Stremio (in-app streams only). */
    proxiedUrl?: string;
    /** Sub-server label when a provider exposes several servers (VidFast etc.). */
    serverLabel?: string;
    /** HLS variant quality label (e.g. "1080p") when split per-quality. */
    variantLabel?: string;
    /** Why in-app extraction failed (browser-fallback streams, preview/diagnostics). */
    extractNotes?: string[];
  };
}

function bingeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'auto';
}

async function resolveAddonStreams(
  cfg: AddonConfig,
  encodedConfig: string,
  baseUrl: string,
  rawType: string,
  rawId: string,
  includeMeta = false
): Promise<{
  streams: AddonStreamItem[];
  resolvedInfo: {
    kind: MediaKind;
    title: string;
    imdbId: string;
    tmdbId: string;
    anilistId: string;
    malId: string;
    season: number;
    episode: number;
    anipmSummary?: {
      totalEpisodes: number | null;
      subEpisodes: number | null;
      dubEpisodes: number | null;
    } | null;
  };
}> {
  let cleanId = rawId.replace(/\.json$/i, '');
  try {
    cleanId = decodeURIComponent(cleanId);
  } catch {
    // keep raw string if percent-encoding is malformed
  }
  let kind: MediaKind = 'movie';
  let imdbId = '';
  let tmdbId = '';
  let anilistId = '';
  let malId = '';
  let season = 1;
  let episode = 1;
  let title = '';

  if (
    rawType === 'anime' ||
    cleanId.startsWith('anilist:') ||
    cleanId.startsWith('mal:') ||
    cleanId.startsWith('kitsu:')
  ) {
    kind = 'anime';
    const parts = cleanId.split(':');
    if (parts[0] === 'anilist') {
      anilistId = parts[1] || '';
      episode = Number(parts[2]) || 1;
    } else if (parts[0] === 'mal') {
      malId = parts[1] || '';
      episode = Number(parts[2]) || 1;
    } else if (parts[0] === 'kitsu') {
      episode = Number(parts[2]) || 1;
      // Resolve Kitsu title -> AniList/MAL ID
      try {
        const kRes = await fetchWithTimeout(
          `https://kitsu.io/api/edge/anime/${encodeURIComponent(parts[1] || '')}`,
          { headers: { Accept: 'application/vnd.api+json' } },
          5000
        );
        if (kRes.ok) {
          const kData = (await kRes.json()) as {
            data?: { attributes?: { canonicalTitle?: string; titles?: { en?: string } } };
          };
          title = kData.data?.attributes?.titles?.en || kData.data?.attributes?.canonicalTitle || '';
          const match = await searchAniListByTitle(title);
          if (match) {
            anilistId = match.anilistId;
            malId = match.malId;
          }
        }
      } catch {
        // leave empty if lookup fails
      }
    } else if (parts[0].startsWith('tt')) {
      imdbId = parts[0];
      episode = Number(parts[parts.length - 1]) || 1;
      const cin = await resolveCinemetaMeta('series', imdbId);
      title = cin.title;
      const match = await searchAniListByTitle(title);
      if (match) {
        anilistId = match.anilistId;
        malId = match.malId;
      }
    } else {
      anilistId = parts[0] || '';
      episode = Number(parts[1]) || 1;
    }
  } else if (rawType === 'series' || rawType === 'tv') {
    kind = 'tv';
    const parts = cleanId.split(':');
    if (parts[0] === 'tmdb') {
      tmdbId = parts[1] || '';
      season = Number(parts[2]) || 1;
      episode = Number(parts[3]) || 1;
    } else {
      imdbId = parts[0] || '';
      season = Number(parts[1]) || 1;
      episode = Number(parts[2]) || 1;
      const cin = await resolveCinemetaMeta('series', imdbId);
      tmdbId = cin.tmdbId;
      title = cin.title;
    }
  } else {
    kind = 'movie';
    if (cleanId.startsWith('tmdb:')) {
      tmdbId = cleanId.replace('tmdb:', '');
    } else {
      imdbId = cleanId;
      const cin = await resolveCinemetaMeta('movie', imdbId);
      tmdbId = cin.tmdbId;
      title = cin.title;
    }
  }

  const orderedServers = buildOrderedServersFromAddonConfig(cfg).filter((s) => s.enabled);
  const streams: AddonStreamItem[] = [];
  let anipmSummary: {
    totalEpisodes: number | null;
    subEpisodes: number | null;
    dubEpisodes: number | null;
  } | null = null;

  const cleanBase = baseUrl.replace(/\/$/, '');

  if (kind === 'anime') {
    const aniServer = orderedServers.find((s) => s.id === 'anime_anipm');
    if (aniServer) {
      let allowSub = cfg.audioFilter === 'both' || cfg.audioFilter === 'sub';
      let allowDub = cfg.audioFilter === 'both' || cfg.audioFilter === 'dub';
      let epMetaLabel = '';

      if (cfg.partnerApi && anilistId) {
        const lookup = await fetchAniPmSeries(anilistId);
        if (lookup.ok && lookup.parsed) {
          if (!title && lookup.parsed.title) title = lookup.parsed.title;
          if (!malId && lookup.parsed.malId) malId = String(lookup.parsed.malId);
          anipmSummary = {
            totalEpisodes: lookup.parsed.totalEpisodes,
            subEpisodes: lookup.parsed.subEpisodes,
            dubEpisodes: lookup.parsed.dubEpisodes,
          };
          if (typeof lookup.parsed.subEpisodes === 'number') {
            allowSub = allowSub && episode <= lookup.parsed.subEpisodes;
          }
          if (typeof lookup.parsed.dubEpisodes === 'number') {
            allowDub = allowDub && episode <= lookup.parsed.dubEpisodes;
          }
          if (lookup.parsed.totalEpisodes) {
            epMetaLabel = ` · Ep ${episode}/${lookup.parsed.totalEpisodes}`;
          }
        }
      }

      const tracks: AnimeAudio[] = [];
      if (allowSub) tracks.push('sub');
      if (allowDub) tracks.push('dub');
      if (tracks.length === 0) tracks.push('sub');

      // Collect every candidate first, then resolve in-app playback in
      // parallel — extraction involves network fetches per source.
      const animeCandidates: Array<{
        track: AnimeAudio;
        src: 'ani' | 'mal';
        embedUrl: string;
        watchUrl: string;
        usedIdType: string;
        usedIdValue: string;
      }> = [];

      for (const track of tracks) {
        const sourcesToEmit =
          cfg.animeSource === 'mal'
            ? (['mal', 'ani'] as const)
            : (['ani', 'mal'] as const);

        for (const src of sourcesToEmit) {
          if (src === 'ani' && !anilistId) continue;
          if (src === 'mal' && !malId) continue;

          const selection: MediaSelection = {
            kind: 'anime',
            title,
            imdbId,
            tmdbId,
            season: 1,
            episode,
            anilistId,
            malId,
            animeAudio: track,
            animeIdSource: src,
            preferredVideoId: cfg.videoIdPref,
          };
          const resolved = resolveEmbedUrl(aniServer, selection);
          if (!resolved.url) continue;

          const watchParams = new URLSearchParams({
            c: encodedConfig,
            type: 'anime',
            ep: String(episode),
            audio: track,
            src,
            start: aniServer.id,
          });
          if (anilistId) watchParams.set('ani', anilistId);
          if (malId) watchParams.set('mal', malId);
          if (title) watchParams.set('title', title);

          animeCandidates.push({
            track,
            src,
            embedUrl: resolved.url,
            watchUrl: `${cleanBase}/watch?${watchParams.toString()}`,
            usedIdType: resolved.usedIdType,
            usedIdValue: resolved.usedIdValue,
          });
          // Legacy 'direct' mode emitted only the primary AniList/MAL source.
          if (cfg.playbackMode === 'direct') break;
        }
      }

      const animeItemsNested = await Promise.all(
        animeCandidates.map(async (cand, idx) => {
          const extractNotes: string[] = [];
          const entries = await resolveInAppStreams(
            cfg,
            baseUrl,
            cand.embedUrl,
            {
              serverId: 'anime_anipm',
              kind: 'anime',
              anilistId,
              malId,
              episode,
              audio: cand.track,
              title: title || undefined,
            },
            extractNotes
          );
          const srcLabel = cand.src === 'ani' ? 'AniList' : 'MAL';
          const qualityLabel =
            cfg.defaultQuality === 'Auto' ? aniServer.maxQuality : cfg.defaultQuality;

          const buildMeta = (
            entry: ResolvedInAppEntry | null
          ): NonNullable<AddonStreamItem['meta']> => {
            const meta: NonNullable<AddonStreamItem['meta']> = {
              serverId: aniServer.id,
              serverName: aniServer.name,
              domain: aniServer.domain,
              quality: entry?.qualityLabel || qualityLabel,
              audio: cand.track.toUpperCase(),
              directEmbedUrl: cand.embedUrl,
              watchUrl: cand.watchUrl,
              priority: idx + 1,
              usedIdType: cand.usedIdType,
              usedIdValue: cand.usedIdValue,
              playback: entry ? 'in-app' : 'browser',
            };
            if (entry) {
              meta.upstreamUrl = entry.upstreamUrl;
              meta.proxiedUrl = entry.url;
              if (entry.qualityLabel) meta.variantLabel = entry.qualityLabel;
              if (entry.serverLabel) meta.serverLabel = entry.serverLabel;
            }
            if (extractNotes.length) meta.extractNotes = extractNotes.slice(0, 12);
            return meta;
          };

          if (!entries?.length) {
            const item: AddonStreamItem = {
              name: `GuruBox\n${cand.track.toUpperCase()} · ${qualityLabel}`,
              title: `AniPM (${srcLabel}) · ${cand.track.toUpperCase()}${epMetaLabel}\nOpens in browser (no direct stream found)`,
              externalUrl: browserFallbackUrl(cfg, cand.watchUrl, cand.embedUrl),
              behaviorHints: {
                notWebReady: true,
                bingeGroup: `gurubox-anime-${cand.track}`,
              },
            };
            if (includeMeta) item.meta = buildMeta(null);
            return [item];
          }

          return entries.map((entry) => {
            const item: AddonStreamItem = {
              name: `GuruBox\n${cand.track.toUpperCase()} · ${entry.qualityLabel || qualityLabel}`,
              title: `AniPM (${srcLabel}) · ${cand.track.toUpperCase()}${epMetaLabel}${entry.qualityLabel ? ` · ${entry.qualityLabel}` : ''}\n▶ Direct stream · plays in-app`,
              url: entry.url,
              ...(entry.subtitles?.length ? { subtitles: entry.subtitles } : {}),
              behaviorHints: {
                notWebReady: false,
                bingeGroup: `gurubox-anime-${cand.track}${
                  entry.serverLabel || entry.qualityLabel
                    ? `-${bingeSlug(entry.serverLabel || 'auto')}-${bingeSlug(entry.qualityLabel || 'auto')}`
                    : ''
                }`,
              },
            };
            if (includeMeta) item.meta = buildMeta(entry);
            return item;
          });
        })
      );
      streams.push(...animeItemsNested.flat());
    }
  } else {
    const vodServers = orderedServers.filter((s) => s.category === 'vod');

    // Build candidates synchronously (priority order), then resolve in-app
    // playback for all of them in parallel.
    const vodCandidates: Array<{
      srv: (typeof vodServers)[number];
      embedUrl: string;
      watchUrl: string;
      usedIdType: string;
      usedIdValue: string;
      rank: number;
    }> = [];

    for (const srv of vodServers) {
      const selection: MediaSelection = {
        kind,
        title,
        imdbId,
        tmdbId,
        season,
        episode,
        anilistId: '',
        malId: '',
        animeAudio: 'sub',
        animeIdSource: 'ani',
        preferredVideoId: cfg.videoIdPref,
      };
      const resolved = resolveEmbedUrl(srv, selection);
      if (!resolved.url) continue;

      const watchParams = new URLSearchParams({
        c: encodedConfig,
        type: kind,
        start: srv.id,
      });
      if (imdbId) watchParams.set('imdb', imdbId);
      if (tmdbId) watchParams.set('tmdb', tmdbId);
      if (kind === 'tv') {
        watchParams.set('s', String(season));
        watchParams.set('ep', String(episode));
      }
      if (title) watchParams.set('title', title);

      vodCandidates.push({
        srv,
        embedUrl: resolved.url,
        watchUrl: `${cleanBase}/watch?${watchParams.toString()}`,
        usedIdType: resolved.usedIdType,
        usedIdValue: resolved.usedIdValue,
        rank: vodCandidates.length + 1,
      });
    }

    const vodItemsNested = await Promise.all(
      vodCandidates.map(async (cand) => {
        const { srv } = cand;
        const extractNotes: string[] = [];
        const entries = await resolveInAppStreams(
          cfg,
          baseUrl,
          cand.embedUrl,
          {
            serverId: srv.id,
            kind,
            tmdbId: tmdbId || undefined,
            imdbId: imdbId || undefined,
            season,
            episode,
            title: title || undefined,
          },
          extractNotes
        );
        const qualityLabel =
          cfg.defaultQuality === 'Auto' ? srv.maxQuality : cfg.defaultQuality;

        const buildMeta = (
          entry: ResolvedInAppEntry | null
        ): NonNullable<AddonStreamItem['meta']> => {
          const meta: NonNullable<AddonStreamItem['meta']> = {
            serverId: srv.id,
            serverName: srv.name,
            domain: srv.domain,
            quality: entry?.qualityLabel || qualityLabel,
            directEmbedUrl: cand.embedUrl,
            watchUrl: cand.watchUrl,
            priority: cand.rank,
            usedIdType: cand.usedIdType,
            usedIdValue: cand.usedIdValue,
            playback: entry ? 'in-app' : 'browser',
          };
          if (entry) {
            meta.upstreamUrl = entry.upstreamUrl;
            meta.proxiedUrl = entry.url;
            if (entry.qualityLabel) meta.variantLabel = entry.qualityLabel;
            if (entry.serverLabel) meta.serverLabel = entry.serverLabel;
          }
          if (extractNotes.length) meta.extractNotes = extractNotes.slice(0, 12);
          return meta;
        };

        if (!entries?.length) {
          const item: AddonStreamItem = {
            name: `${srv.name}\n${qualityLabel}`,
            title: `${srv.name} · ${srv.domain} · Priority #${cand.rank}\n${cand.usedIdType.toUpperCase()} ${cand.usedIdValue} · browser`,
            externalUrl: browserFallbackUrl(cfg, cand.watchUrl, cand.embedUrl),
            behaviorHints: {
              notWebReady: true,
              bingeGroup: `gurubox-${srv.id}`,
            },
          };
          if (includeMeta) item.meta = buildMeta(null);
          return [item];
        }

        return entries.map((entry) => {
          const suffix = [entry.serverLabel, entry.qualityLabel]
            .filter(Boolean)
            .join(' · ');
          const item: AddonStreamItem = {
            name: entry.serverLabel
              ? `${srv.name} - ${entry.serverLabel} - ${entry.qualityLabel || qualityLabel}`
              : `${srv.name}\n${entry.qualityLabel || qualityLabel}`,
            title: `${srv.name} · ${srv.domain} · Priority #${cand.rank}\n${cand.usedIdType.toUpperCase()} ${cand.usedIdValue}${suffix ? ` · ${suffix}` : ''} · ▶ plays in-app`,
            url: entry.url,
            ...(entry.subtitles?.length ? { subtitles: entry.subtitles } : {}),
            behaviorHints: {
              notWebReady: false,
              bingeGroup: `gurubox-${srv.id}${
                entry.serverLabel || entry.qualityLabel
                  ? `-${bingeSlug(entry.serverLabel || 'auto')}-${bingeSlug(entry.qualityLabel || 'auto')}`
                  : ''
              }`,
            },
          };
          if (includeMeta) item.meta = buildMeta(entry);
          return item;
        });
      })
    );
    streams.push(...vodItemsNested.flat());
  }

  return {
    streams,
    resolvedInfo: {
      kind,
      title,
      imdbId,
      tmdbId,
      anilistId,
      malId,
      season,
      episode,
      anipmSummary,
    },
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // =========================================================================
  // STREMIO & NUVIO STATELESS ADDON PROTOCOL (PenguPlay-style URL config)
  // =========================================================================

  // Default manifest
  app.options('/manifest.json', (_req, res) => {
    setAddonCors(res);
    res.status(204).end();
  });
  app.get('/manifest.json', (req: Request, res: Response) => {
    setAddonCors(res);
    const encoded = encodeAddonConfig(DEFAULT_ADDON_CONFIG);
    res.json(buildStremioManifestFromAddonConfig(DEFAULT_ADDON_CONFIG, getBaseUrl(req), encoded));
  });

  // Configured manifest: /:config/manifest.json
  app.options('/:config/manifest.json', (_req, res) => {
    setAddonCors(res);
    res.status(204).end();
  });
  app.get('/:config/manifest.json', (req: Request, res: Response) => {
    setAddonCors(res);
    const rawConfig = req.params.config;
    const cfg = decodeAddonConfig(rawConfig);
    res.json(buildStremioManifestFromAddonConfig(cfg, getBaseUrl(req), rawConfig));
  });

  // Default stream route: /stream/:type/:id.json
  app.options('/stream/:type/:id', (_req, res) => {
    setAddonCors(res);
    res.status(204).end();
  });
  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/stream/:type/:id', async (req: Request, res: Response) => {
    setAddonCors(res);
    try {
      const encoded = encodeAddonConfig(DEFAULT_ADDON_CONFIG);
      const result = await resolveAddonStreams(
        DEFAULT_ADDON_CONFIG,
        encoded,
        getBaseUrl(req),
        req.params.type,
        req.params.id,
        false
      );
      res.json({ streams: result.streams });
    } catch (err) {
      console.error('[stream] error:', err);
      res.status(500).json({ streams: [] });
    }
  });

  // Configured stream route: /:config/stream/:type/:id.json
  app.options('/:config/stream/:type/:id', (_req, res) => {
    setAddonCors(res);
    res.status(204).end();
  });
  app.get('/:config/stream/:type/:id', async (req: Request, res: Response) => {
    setAddonCors(res);
    try {
      const rawConfig = req.params.config;
      const cfg = decodeAddonConfig(rawConfig);
      const result = await resolveAddonStreams(
        cfg,
        rawConfig,
        getBaseUrl(req),
        req.params.type,
        req.params.id,
        false
      );
      res.json({ streams: result.streams });
    } catch (err) {
      console.error('[config stream] error:', err);
      res.status(500).json({ streams: [] });
    }
  });

  // Standalone Hermes plugin file (nuvio-plugin.js at the repo root), so a
  // running install can hand it out at <host>/nuvio-plugin.js for pasting
  // into Nuvio's plugin editor. Registered before the SPA fallback below.
  app.get('/nuvio-plugin.js', (_req, res) => {
    const pluginPath = path.resolve(__dirname, 'nuvio-plugin.js');
    if (!fs.existsSync(pluginPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.sendFile(pluginPath);
  });

  // =========================================================================
  // IN-APP HLS PROXY — stream.url values handed to Nuvio/Stremio point here.
  // Tokens minted by resolveInAppStreamUrl encode the upstream direct
  // stream + provider Referer; playlists are rewritten to route every
  // variant/segment back through this same proxy. This must be registered
  // before the SPA fallback / Vite middleware below.
  // =========================================================================
  const hlsProxyHandler = createHlsProxyHandler(getBaseUrl);
  app.all('/hls-proxy/:token', hlsProxyHandler);
  app.all('/hls-proxy/:token/*', hlsProxyHandler);

  // Rich preview endpoint used by the configurator UI to display exact addon stream cards
  app.get('/api/addon/preview-streams', async (req: Request, res: Response) => {
    try {
      const rawConfig = String(req.query.config || '');
      const type = String(req.query.type || 'movie');
      const id = String(req.query.id || 'tt0816692');
      const cfg = decodeAddonConfig(rawConfig);
      const encoded = rawConfig || encodeAddonConfig(cfg);
      const result = await resolveAddonStreams(cfg, encoded, getBaseUrl(req), type, id, true);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Preview lookup failed' });
    }
  });

  // =========================================================================
  // REAL UPSTREAM METADATA & HEALTH CHECK PROXIES
  // =========================================================================

  // AniPM Partner API proxy (real schema: { data: { episodes: { total, sub, dub }, ... } })
  app.get('/api/anipm/series/:anilistId', async (req: Request, res: Response) => {
    const anilistId = String(req.params.anilistId || '').trim();
    if (!/^\d{1,12}$/.test(anilistId)) {
      res.status(400).json({ ok: false, error: 'AniList ID must be a positive number.' });
      return;
    }
    const result = await fetchAniPmSeries(anilistId);
    res.status(result.ok ? 200 : result.status || 502).json({
      ok: result.ok,
      status: result.status,
      latencyMs: result.latencyMs,
      endpoint: result.endpoint,
      parsed: result.parsed,
      data: result.parsed?.raw || null,
      rawPreview: result.rawPreview,
      error: result.error,
    });
  });

  // Real AniList GraphQL search
  app.get('/api/anilist/search', async (req: Request, res: Response) => {
    const query = String(req.query.q || '').trim();
    if (!query || query.length < 2) {
      res.json({ results: [] });
      return;
    }
    const gql = `
      query ($search: String) {
        Page(page: 1, perPage: 8) {
          media(search: $search, type: ANIME, sort: POPULARITY_DESC) {
            id
            idMal
            title { english romaji }
            seasonYear
            episodes
            format
            coverImage { medium }
          }
        }
      }
    `;
    try {
      const response = await fetchWithTimeout(
        'https://graphql.anilist.co',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: gql, variables: { search: query } }),
        },
        7000
      );
      if (!response.ok) {
        res.status(response.status).json({ error: `AniList returned HTTP ${response.status}`, results: [] });
        return;
      }
      const payload = (await response.json()) as {
        data?: {
          Page?: {
            media?: Array<{
              id: number;
              idMal: number | null;
              title?: { english?: string | null; romaji?: string | null };
              seasonYear?: number | null;
              episodes?: number | null;
              format?: string | null;
              coverImage?: { medium?: string | null };
            }>;
          };
        };
      };
      const results = (payload.data?.Page?.media || []).map((item) => ({
        anilistId: String(item.id),
        malId: item.idMal ? String(item.idMal) : '',
        title: item.title?.english || item.title?.romaji || `AniList #${item.id}`,
        year: item.seasonYear ? String(item.seasonYear) : '',
        episodes: item.episodes || null,
        format: item.format || 'ANIME',
        poster: item.coverImage?.medium || '',
      }));
      res.json({ results });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'AniList search failed', results: [] });
    }
  });

  // Real Cinemeta search for Movies & TV Series
  app.get('/api/cinemeta/search', async (req: Request, res: Response) => {
    const query = String(req.query.q || '').trim();
    const rawType = String(req.query.type || 'movie');
    const cinType = rawType === 'tv' || rawType === 'series' ? 'series' : 'movie';
    if (!query || query.length < 2) {
      res.json({ results: [] });
      return;
    }
    try {
      const url = `https://v3-cinemeta.strem.io/catalog/${cinType}/top/search=${encodeURIComponent(query)}.json`;
      const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 7000);
      if (!response.ok) {
        res.status(response.status).json({ error: `Cinemeta HTTP ${response.status}`, results: [] });
        return;
      }
      const data = (await response.json()) as {
        metas?: Array<{ id?: string; name?: string; releaseInfo?: string; year?: string; poster?: string }>;
      };
      const results = (data.metas || []).slice(0, 8).map((m) => ({
        imdbId: m.id || '',
        title: m.name || 'Untitled',
        year: m.releaseInfo || m.year || '',
        poster: m.poster || '',
        type: cinType === 'series' ? 'tv' : 'movie',
      }));
      res.json({ results });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Search failed', results: [] });
    }
  });

  // Safe allowlisted HTTP reachability & iframe header probe
  app.get('/api/check-server', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid URL' });
      return;
    }
    const hostname = parsed.hostname.toLowerCase();
    const allowed = ALLOWED_CHECK_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
    if (!allowed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) {
      res.status(403).json({ ok: false, error: 'Domain not allowed' });
      return;
    }
    const started = Date.now();
    try {
      const response = await fetchWithTimeout(
        parsed.toString(),
        {
          method: 'GET',
          redirect: 'follow',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        },
        7000
      );
      const latencyMs = Date.now() - started;
      const xFrameOptions = response.headers.get('x-frame-options') || '';
      const csp = response.headers.get('content-security-policy') || '';
      const frameAncestorsMatch = csp.match(/frame-ancestors[^;]*/i);
      const frameAncestors = frameAncestorsMatch ? frameAncestorsMatch[0] : '';
      const blocksEmbed =
        /deny/i.test(xFrameOptions) ||
        /sameorigin/i.test(xFrameOptions) ||
        /frame-ancestors\s+'none'/i.test(frameAncestors) ||
        (/frame-ancestors\s+'self'/i.test(frameAncestors) && !/\*/.test(frameAncestors));

      try {
        await response.body?.cancel();
      } catch {
        // ignore cancel error
      }

      res.json({
        ok: response.status >= 200 && response.status < 400,
        status: response.status,
        latencyMs,
        xFrameOptions: xFrameOptions || null,
        frameAncestors: frameAncestors || null,
        blocksEmbed,
      });
    } catch (err) {
      res.json({
        ok: false,
        status: 0,
        latencyMs: Date.now() - started,
        xFrameOptions: null,
        frameAncestors: null,
        blocksEmbed: false,
        error: err instanceof Error ? err.message : 'Request failed',
      });
    }
  });

  // Redirect /configure to root configurator
  app.get('/configure', (_req, res) => {
    res.redirect('/');
  });

  // SPA fallback for /, /:config/configure, and /watch
  if (!isProd) {
    // HMR is disabled in AI Studio; replace Vite's client socket transport with a
    // local shim so CSS style injection still works without failing WebSocket errors.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + queryToInject;
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    // Loaded lazily (dev only): importing 'vite' pulls in Rolldown's native
    // binding, which must never be required to run the production API server.
    // Home installs run headless (NODE_ENV=production) — the UI is optional.
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GuruBox Stremio/Nuvio Addon running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start addon server:', err);
  process.exit(1);
});
