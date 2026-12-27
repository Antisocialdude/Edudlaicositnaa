import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import { createServer as createViteServer } from 'vite';
import {
  ALLOWED_CHECK_DOMAINS,
  DEFAULT_CONFIG,
  MediaKind,
  PluginConfig,
  ServerDefinition,
  getSortedServers,
  resolveEmbedUrl,
} from './src/shared/nuvioConfig.ts';
import {
  generateManifestObject,
  generatePluginFiles,
  generateStremioManifest,
} from './src/shared/pluginGenerator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Lightweight in-memory mirror of the last pushed config so hosted /manifest.json reflects edits
let hostedConfig: PluginConfig = { ...DEFAULT_CONFIG };

function getBaseUrl(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

function sanitizeConfig(raw: unknown): PluginConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_CONFIG;
  const src = raw as Partial<PluginConfig>;
  const safeServers: ServerDefinition[] = Array.isArray(src.servers) && src.servers.length > 0
    ? DEFAULT_CONFIG.servers.map((def) => {
        const match = src.servers?.find((s) => s && s.id === def.id);
        if (!match) return def;
        return {
          ...def,
          enabled: typeof match.enabled === 'boolean' ? match.enabled : def.enabled,
          priority: typeof match.priority === 'number' && Number.isFinite(match.priority) ? match.priority : def.priority,
          maxQuality: match.maxQuality || def.maxQuality,
          accentColor: typeof match.accentColor === 'string' ? match.accentColor : def.accentColor,
          autoPlay: typeof match.autoPlay === 'boolean' ? match.autoPlay : def.autoPlay,
          themeColor: typeof match.themeColor === 'string' ? match.themeColor : def.themeColor,
          defaultAudio: match.defaultAudio === 'dub' ? 'dub' : match.defaultAudio === 'sub' ? 'sub' : def.defaultAudio,
          preferredAnimeSource:
            match.preferredAnimeSource === 'mal'
              ? 'mal'
              : match.preferredAnimeSource === 'ani'
                ? 'ani'
                : def.preferredAnimeSource,
          partnerApiEnabled:
            typeof match.partnerApiEnabled === 'boolean' ? match.partnerApiEnabled : def.partnerApiEnabled,
        };
      })
    : DEFAULT_CONFIG.servers;

  const allowedQualities = new Set(['Auto', '4K', '1080p', '720p', '480p']);
  const enabledQualities = Array.isArray(src.enabledQualities)
    ? src.enabledQualities.filter((q) => allowedQualities.has(q))
    : DEFAULT_CONFIG.enabledQualities;

  return {
    pluginName: typeof src.pluginName === 'string' && src.pluginName.trim() ? src.pluginName.trim().slice(0, 64) : DEFAULT_CONFIG.pluginName,
    pluginId:
      typeof src.pluginId === 'string' && src.pluginId.trim()
        ? src.pluginId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-').slice(0, 48)
        : DEFAULT_CONFIG.pluginId,
    version: typeof src.version === 'string' && src.version.trim() ? src.version.trim().slice(0, 16) : DEFAULT_CONFIG.version,
    author: typeof src.author === 'string' && src.author.trim() ? src.author.trim().slice(0, 40) : DEFAULT_CONFIG.author,
    description: typeof src.description === 'string' && src.description.trim() ? src.description.trim().slice(0, 280) : DEFAULT_CONFIG.description,
    manifestFormat: src.manifestFormat === 'object' ? 'object' : 'array',
    exportScope: src.exportScope === 'combined' || src.exportScope === 'individual' ? src.exportScope : 'both',
    defaultQuality: typeof src.defaultQuality === 'string' && allowedQualities.has(src.defaultQuality) ? src.defaultQuality : DEFAULT_CONFIG.defaultQuality,
    enabledQualities: enabledQualities.length > 0 ? enabledQualities : DEFAULT_CONFIG.enabledQualities,
    preferredVideoId: src.preferredVideoId === 'tmdb' ? 'tmdb' : 'imdb',
    includeFailoverHints: typeof src.includeFailoverHints === 'boolean' ? src.includeFailoverHints : DEFAULT_CONFIG.includeFailoverHints,
    autoFailoverSeconds:
      typeof src.autoFailoverSeconds === 'number' && src.autoFailoverSeconds >= 0 && src.autoFailoverSeconds <= 60
        ? Math.floor(src.autoFailoverSeconds)
        : 0,
    customResolverUrl:
      typeof src.customResolverUrl === 'string' && /^https?:\/\//i.test(src.customResolverUrl.trim())
        ? src.customResolverUrl.trim().slice(0, 240)
        : '',
    servers: safeServers,
  };
}

function setPluginCors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  // Update the hosted live manifest configuration when user saves/syncs from UI
  app.post('/api/plugin/sync', (req: Request, res: Response) => {
    hostedConfig = sanitizeConfig(req.body);
    res.json({ ok: true, pluginId: hostedConfig.pluginId, serverCount: hostedConfig.servers.filter((s) => s.enabled).length });
  });

  // Hosted Nuvio repository manifest
  app.options('/manifest.json', (_req, res) => {
    setPluginCors(res);
    res.status(204).end();
  });
  app.get('/manifest.json', (_req: Request, res: Response) => {
    setPluginCors(res);
    res.json(generateManifestObject(hostedConfig));
  });

  // Hosted Nuvio provider JS files
  app.options('/providers/:filename', (_req, res) => {
    setPluginCors(res);
    res.status(204).end();
  });
  app.get('/providers/:filename', (req: Request, res: Response) => {
    setPluginCors(res);
    const filename = path.basename(req.params.filename || '');
    const files = generatePluginFiles(hostedConfig, getBaseUrl(req));
    const found = files.find((f) => f.path === `providers/${filename}`);
    if (!found) {
      res.status(404).type('text/plain').send('Provider not found');
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.send(found.content);
  });

  // Stremio / Nuvio HTTP Addon Manifest
  app.options('/stremio/manifest.json', (_req, res) => {
    setPluginCors(res);
    res.status(204).end();
  });
  app.get('/stremio/manifest.json', (req: Request, res: Response) => {
    setPluginCors(res);
    res.json(generateStremioManifest(hostedConfig, getBaseUrl(req)));
  });

  // Stremio / Nuvio Stream Endpoint (returns real embed URLs per enabled server in priority order)
  app.options('/stremio/stream/:type/:id', (_req, res) => {
    setPluginCors(res);
    res.status(204).end();
  });
  app.get('/stremio/stream/:type/:id', (req: Request, res: Response) => {
    setPluginCors(res);
    const rawType = req.params.type;
    const rawId = (req.params.id || '').replace(/\.json$/i, '');
    const decoded = decodeURIComponent(rawId);

    let kind: MediaKind = 'movie';
    let imdbId = '';
    let tmdbId = '';
    let anilistId = '';
    let malId = '';
    let season = 1;
    let episode = 1;

    if (rawType === 'anime' || decoded.startsWith('anilist:') || decoded.startsWith('mal:')) {
      kind = 'anime';
      const parts = decoded.split(':');
      if (parts[0] === 'anilist') {
        anilistId = parts[1] || '';
        episode = Number(parts[2]) || 1;
      } else if (parts[0] === 'mal') {
        malId = parts[1] || '';
        episode = Number(parts[2]) || 1;
      } else {
        anilistId = parts[0] || '';
        episode = Number(parts[1]) || 1;
      }
    } else if (rawType === 'series' || rawType === 'tv') {
      kind = 'tv';
      const parts = decoded.split(':');
      if (parts[0] === 'tmdb') {
        tmdbId = parts[1] || '';
        season = Number(parts[2]) || 1;
        episode = Number(parts[3]) || 1;
      } else {
        imdbId = parts[0] || '';
        season = Number(parts[1]) || 1;
        episode = Number(parts[2]) || 1;
      }
    } else {
      kind = 'movie';
      if (decoded.startsWith('tmdb:')) {
        tmdbId = decoded.replace('tmdb:', '');
      } else {
        imdbId = decoded;
      }
    }

    const ordered = getSortedServers(hostedConfig, kind).filter((s) => s.enabled);
    const streams: Array<Record<string, unknown>> = [];

    for (const srv of ordered) {
      if (kind === 'anime') {
        for (const audio of ['sub', 'dub'] as const) {
          const resolved = resolveEmbedUrl(srv, {
            kind,
            title: '',
            imdbId,
            tmdbId,
            season,
            episode,
            anilistId,
            malId,
            animeAudio: audio,
            animeIdSource: srv.preferredAnimeSource || 'ani',
            preferredVideoId: hostedConfig.preferredVideoId,
          });
          if (!resolved.url) continue;
          streams.push({
            name: `${srv.shortLabel}\n${audio.toUpperCase()}`,
            title: `${srv.name} (${srv.domain}) · ${hostedConfig.defaultQuality} · ${audio.toUpperCase()}`,
            externalUrl: resolved.url,
            behaviorHints: { notWebReady: true },
          });
        }
      } else {
        const resolved = resolveEmbedUrl(srv, {
          kind,
          title: '',
          imdbId,
          tmdbId,
          season,
          episode,
          anilistId,
          malId,
          animeAudio: 'sub',
          animeIdSource: 'ani',
          preferredVideoId: hostedConfig.preferredVideoId,
        });
        if (!resolved.url) continue;
        streams.push({
          name: `${srv.shortLabel}\n${hostedConfig.defaultQuality}`,
          title: `${srv.name} (${srv.domain}) · ${hostedConfig.defaultQuality} · Priority #${streams.length + 1}`,
          externalUrl: resolved.url,
          behaviorHints: { notWebReady: true },
        });
      }
    }

    res.json({ streams });
  });

  // Downloadable ZIP bundle of the complete Nuvio plugin repository
  app.post('/api/plugin/bundle', async (req: Request, res: Response) => {
    try {
      const cfg = sanitizeConfig(req.body);
      hostedConfig = cfg;
      const files = generatePluginFiles(cfg, getBaseUrl(req));
      const zip = new JSZip();

      for (const file of files) {
        zip.file(file.path, file.content);
      }

      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      const safeName = cfg.pluginId.replace(/[^a-z0-9-_]/gi, '-') || 'gurubox-nuvio';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}-nuvio-plugin.zip"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build ZIP archive' });
    }
  });

  // AniPM Partner API proxy (episode & dub lookup)
  app.get('/api/anipm/series/:anilistId', async (req: Request, res: Response) => {
    const anilistId = String(req.params.anilistId || '').trim();
    if (!/^\d{1,12}$/.test(anilistId)) {
      res.status(400).json({ error: 'AniList ID must be a positive number.' });
      return;
    }

    const targetUrl = `https://anipm.pk/api/partner/v1/series/${anilistId}`;
    const started = Date.now();
    try {
      const response = await fetchWithTimeout(
        targetUrl,
        {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; GuruBoxNuvio/1.0)',
          },
        },
        8000
      );
      const latencyMs = Date.now() - started;
      const text = await response.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }

      res.json({
        ok: response.ok,
        status: response.status,
        latencyMs,
        endpoint: targetUrl,
        data: parsed,
        rawPreview: parsed ? null : text.slice(0, 600),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        status: 0,
        latencyMs: Date.now() - started,
        endpoint: targetUrl,
        error: err instanceof Error ? err.message : 'Partner API request failed',
      });
    }
  });

  // Real AniList GraphQL search for anime titles (returns AniList ID + MAL ID + episode count)
  app.get('/api/anilist/search', async (req: Request, res: Response) => {
    const query = String(req.query.q || '').trim();
    if (!query || query.length < 2) {
      res.json({ results: [] });
      return;
    }

    const gql = `
      query ($search: String) {
        Page(page: 1, perPage: 10) {
          media(search: $search, type: ANIME, sort: POPULARITY_DESC) {
            id
            idMal
            title {
              english
              romaji
            }
            seasonYear
            episodes
            format
            status
            coverImage {
              medium
            }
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
        8000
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
              status?: string | null;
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
        status: item.status || '',
        poster: item.coverImage?.medium || '',
      }));

      res.json({ results });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AniList search failed',
        results: [],
      });
    }
  });

  // Real Cinemeta search for Movies & TV Series (returns genuine IMDb IDs + metadata)
  app.get('/api/cinemeta/search', async (req: Request, res: Response) => {
    const query = String(req.query.q || '').trim();
    const rawType = String(req.query.type || 'movie');
    const cinType = rawType === 'tv' || rawType === 'series' ? 'series' : 'movie';
    if (!query || query.length < 2) {
      res.json({ results: [] });
      return;
    }

    const url = `https://v3-cinemeta.strem.io/catalog/${cinType}/top/search=${encodeURIComponent(query)}.json`;
    try {
      const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 8000);
      if (!response.ok) {
        res.status(response.status).json({ error: `Cinemeta returned HTTP ${response.status}`, results: [] });
        return;
      }
      const data = (await response.json()) as {
        metas?: Array<{
          id?: string;
          name?: string;
          releaseInfo?: string;
          year?: string;
          poster?: string;
          type?: string;
        }>;
      };
      const results = (data.metas || []).slice(0, 10).map((m) => ({
        imdbId: m.id || '',
        title: m.name || 'Untitled',
        year: m.releaseInfo || m.year || '',
        poster: m.poster || '',
        type: cinType === 'series' ? 'tv' : 'movie',
      }));
      res.json({ results });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Cinemeta search failed',
        results: [],
      });
    }
  });

  // Resolve IMDb ID -> TMDB ID via Cinemeta meta endpoint
  app.get('/api/cinemeta/meta', async (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    const rawType = String(req.query.type || 'movie');
    const cinType = rawType === 'tv' || rawType === 'series' ? 'series' : 'movie';
    if (!/^tt\d{5,12}$/.test(id)) {
      res.status(400).json({ error: 'Valid IMDb ID required (e.g. tt0816692)' });
      return;
    }
    try {
      const url = `https://v3-cinemeta.strem.io/meta/${cinType}/${id}.json`;
      const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 8000);
      if (!response.ok) {
        res.status(response.status).json({ error: `Cinemeta HTTP ${response.status}` });
        return;
      }
      const data = (await response.json()) as {
        meta?: {
          name?: string;
          year?: string;
          releaseInfo?: string;
          moviedb_id?: number | string;
          videos?: Array<{ season?: number; episode?: number }>;
        };
      };
      res.json({
        imdbId: id,
        tmdbId: data.meta?.moviedb_id ? String(data.meta.moviedb_id) : '',
        title: data.meta?.name || '',
        year: data.meta?.releaseInfo || data.meta?.year || '',
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Meta lookup failed' });
    }
  });

  // Safe allowlisted HTTP reachability & iframe-header probe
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
      res.status(403).json({ ok: false, error: 'Domain not in allowlist' });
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

      // Drain body quietly without holding socket open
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

  // Mount Vite middleware in dev or serve built SPA in production
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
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
    console.log(`GuruBox for Nuvio running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
