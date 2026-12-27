export type MediaKind = 'movie' | 'tv' | 'anime';
export type QualityOption = 'Auto' | '4K' | '1080p' | '720p' | '480p';
export type AnimeAudio = 'sub' | 'dub';
export type AnimeIdSource = 'ani' | 'mal';
export type VideoIdPreference = 'imdb' | 'tmdb';
export type ManifestFormat = 'array' | 'object';
export type ExportScope = 'both' | 'combined' | 'individual';

export type ServerId =
  | 'guru1_bingeapi'
  | 'guru2_vidsrc'
  | 'guru3_vidnext'
  | 'guru4_vidfast'
  | 'guru5_vidmario'
  | 'anime_anipm';

export interface ServerDefinition {
  id: ServerId;
  shortLabel: string;
  name: string;
  domain: string;
  category: 'vod' | 'anime';
  supportedTypes: MediaKind[];
  acceptsImdb: boolean;
  acceptsTmdb: boolean;
  acceptsAnilist: boolean;
  acceptsMal: boolean;
  enabled: boolean;
  priority: number;
  notes: string;
  maxQuality: QualityOption;
  // Optional provider-specific params
  accentColor?: string; // bingeapi.st ?color=e5a93c
  autoPlay?: boolean; // vidfast.vc ?autoPlay=true
  themeColor?: string; // vidfast.vc &theme=ffffff
  defaultAudio?: AnimeAudio; // anipm.pk sub|dub
  preferredAnimeSource?: AnimeIdSource; // anipm.pk ani|mal
  partnerApiEnabled?: boolean; // anipm.pk partner API lookup
}

export interface PluginConfig {
  pluginName: string;
  pluginId: string;
  version: string;
  author: string;
  description: string;
  manifestFormat: ManifestFormat;
  exportScope: ExportScope;
  defaultQuality: QualityOption;
  enabledQualities: QualityOption[];
  preferredVideoId: VideoIdPreference;
  includeFailoverHints: boolean;
  autoFailoverSeconds: number; // 0 = off
  customResolverUrl: string;
  servers: ServerDefinition[];
}

export interface MediaSelection {
  kind: MediaKind;
  title: string;
  year?: string;
  imdbId: string;
  tmdbId: string;
  season: number;
  episode: number;
  anilistId: string;
  malId: string;
  animeAudio: AnimeAudio;
  animeIdSource: AnimeIdSource;
  preferredVideoId: VideoIdPreference;
}

export interface MediaPreset {
  id: string;
  kind: MediaKind;
  title: string;
  year: string;
  imdbId?: string;
  tmdbId?: string;
  season?: number;
  episode?: number;
  anilistId?: string;
  malId?: string;
  animeAudio?: AnimeAudio;
}

export const ALL_QUALITIES: QualityOption[] = ['Auto', '4K', '1080p', '720p', '480p'];

export const ALLOWED_CHECK_DOMAINS = [
  'bingeapi.st',
  'vidsrc.sh',
  'vidnext.pro',
  'vidfast.vc',
  'player.vidmario.net',
  'anipm.pk',
] as const;

export const DEFAULT_SERVERS: ServerDefinition[] = [
  {
    id: 'guru1_bingeapi',
    shortLabel: 'BingeAPI',
    name: 'BingeAPI',
    domain: 'bingeapi.st',
    category: 'vod',
    supportedTypes: ['movie', 'tv'],
    acceptsImdb: true,
    acceptsTmdb: false,
    acceptsAnilist: false,
    acceptsMal: false,
    enabled: true,
    priority: 1,
    notes: 'Uses IMDb ID with customizable amber player accent.',
    maxQuality: '1080p',
    accentColor: 'e5a93c',
  },
  {
    id: 'guru2_vidsrc',
    shortLabel: 'VidSrc',
    name: 'VidSrc',
    domain: 'vidsrc.sh',
    category: 'vod',
    supportedTypes: ['movie', 'tv'],
    acceptsImdb: true,
    acceptsTmdb: false,
    acceptsAnilist: false,
    acceptsMal: false,
    enabled: true,
    priority: 2,
    notes: 'Uses IMDb ID for direct movie and episode embeds.',
    maxQuality: '1080p',
  },
  {
    id: 'guru3_vidnext',
    shortLabel: 'VidNext',
    name: 'VidNext',
    domain: 'vidnext.pro',
    category: 'vod',
    supportedTypes: ['movie', 'tv'],
    acceptsImdb: true,
    acceptsTmdb: true,
    acceptsAnilist: false,
    acceptsMal: false,
    enabled: true,
    priority: 3,
    notes: 'Accepts either TMDB ID or IMDb ID.',
    maxQuality: '1080p',
  },
  {
    id: 'guru4_vidfast',
    shortLabel: 'VidFast',
    name: 'VidFast',
    domain: 'vidfast.vc',
    category: 'vod',
    supportedTypes: ['movie', 'tv'],
    acceptsImdb: true,
    acceptsTmdb: true,
    acceptsAnilist: false,
    acceptsMal: false,
    enabled: true,
    priority: 4,
    notes: 'Accepts TMDB or IMDb ID with autoPlay and theme hex.',
    maxQuality: '4K',
    autoPlay: true,
    themeColor: 'ffffff',
  },
  {
    id: 'guru5_vidmario',
    shortLabel: 'VidMario',
    name: 'VidMario',
    domain: 'player.vidmario.net',
    category: 'vod',
    supportedTypes: ['movie', 'tv'],
    acceptsImdb: true,
    acceptsTmdb: true,
    acceptsAnilist: false,
    acceptsMal: false,
    enabled: true,
    priority: 5,
    notes: 'Accepts TMDB or IMDb ID as final movie/TV fallback.',
    maxQuality: '1080p',
  },
  {
    id: 'anime_anipm',
    shortLabel: 'AniPM',
    name: 'AniPM',
    domain: 'anipm.pk',
    category: 'anime',
    supportedTypes: ['anime'],
    acceptsImdb: false,
    acceptsTmdb: false,
    acceptsAnilist: true,
    acceptsMal: true,
    enabled: true,
    priority: 6,
    notes: 'Supports AniList and MyAnimeList IDs, sub/dub tracks, and Partner API lookup.',
    maxQuality: '1080p',
    defaultAudio: 'sub',
    preferredAnimeSource: 'ani',
    partnerApiEnabled: true,
  },
];

export const DEFAULT_CONFIG: PluginConfig = {
  pluginName: 'GuruBox Multi-Server',
  pluginId: 'gurubox-multi',
  version: '1.0.0',
  author: 'GuruBox',
  description:
    'Multi-server Nuvio plugin bundling BingeAPI, VidSrc, VidNext, VidFast, VidMario, and AniPM with quality selection, sub/dub lookup, and failover ordering.',
  manifestFormat: 'array',
  exportScope: 'both',
  defaultQuality: '1080p',
  enabledQualities: ['Auto', '4K', '1080p', '720p'],
  preferredVideoId: 'imdb',
  includeFailoverHints: true,
  autoFailoverSeconds: 0,
  customResolverUrl: '',
  servers: DEFAULT_SERVERS,
};

export const MEDIA_PRESETS: MediaPreset[] = [
  {
    id: 'fight-club',
    kind: 'movie',
    title: 'Fight Club',
    year: '1999',
    imdbId: 'tt0137523',
    tmdbId: '550',
  },
  {
    id: 'interstellar',
    kind: 'movie',
    title: 'Interstellar',
    year: '2014',
    imdbId: 'tt0816692',
    tmdbId: '157336',
  },
  {
    id: 'dune-2',
    kind: 'movie',
    title: 'Dune: Part Two',
    year: '2024',
    imdbId: 'tt15239678',
    tmdbId: '693134',
  },
  {
    id: 'breaking-bad',
    kind: 'tv',
    title: 'Breaking Bad',
    year: '2008',
    imdbId: 'tt0903747',
    tmdbId: '1396',
    season: 1,
    episode: 1,
  },
  {
    id: 'severance',
    kind: 'tv',
    title: 'Severance',
    year: '2022',
    imdbId: 'tt11280740',
    tmdbId: '95396',
    season: 1,
    episode: 1,
  },
  {
    id: 'aot',
    kind: 'anime',
    title: 'Attack on Titan',
    year: '2013',
    anilistId: '16498',
    malId: '16498',
    episode: 1,
    animeAudio: 'sub',
  },
  {
    id: 'jjk',
    kind: 'anime',
    title: 'Jujutsu Kaisen',
    year: '2020',
    anilistId: '113415',
    malId: '40748',
    episode: 1,
    animeAudio: 'sub',
  },
];

export const DEFAULT_MEDIA: MediaSelection = {
  kind: 'movie',
  title: 'Interstellar',
  year: '2014',
  imdbId: 'tt0816692',
  tmdbId: '157336',
  season: 1,
  episode: 1,
  anilistId: '16498',
  malId: '16498',
  animeAudio: 'sub',
  animeIdSource: 'ani',
  preferredVideoId: 'imdb',
};

export function sanitizeHex(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  const cleaned = value.replace(/[^0-9a-fA-F]/g, '').slice(0, 6);
  return cleaned.length === 3 || cleaned.length === 6 ? cleaned.toLowerCase() : fallback;
}

export function pickVodId(
  server: ServerDefinition,
  imdbId: string,
  tmdbId: string,
  preferred: VideoIdPreference
): { id: string; usedType: 'imdb' | 'tmdb' | 'missing' } {
  const cleanImdb = imdbId.trim();
  const cleanTmdb = tmdbId.trim();

  if (server.acceptsImdb && !server.acceptsTmdb) {
    return cleanImdb ? { id: cleanImdb, usedType: 'imdb' } : { id: '', usedType: 'missing' };
  }

  if (server.acceptsTmdb && !server.acceptsImdb) {
    return cleanTmdb ? { id: cleanTmdb, usedType: 'tmdb' } : { id: '', usedType: 'missing' };
  }

  if (preferred === 'tmdb') {
    if (cleanTmdb) return { id: cleanTmdb, usedType: 'tmdb' };
    if (cleanImdb) return { id: cleanImdb, usedType: 'imdb' };
  } else {
    if (cleanImdb) return { id: cleanImdb, usedType: 'imdb' };
    if (cleanTmdb) return { id: cleanTmdb, usedType: 'tmdb' };
  }

  return { id: '', usedType: 'missing' };
}

export interface ResolvedStream {
  server: ServerDefinition;
  url: string | null;
  partnerApiUrl?: string | null;
  usedIdType: 'imdb' | 'tmdb' | 'ani' | 'mal' | 'missing';
  usedIdValue: string;
  missingReason?: string;
}

export function resolveEmbedUrl(
  server: ServerDefinition,
  media: MediaSelection
): ResolvedStream {
  const s = Math.max(1, Number(media.season) || 1);
  const e = Math.max(1, Number(media.episode) || 1);

  if (media.kind === 'anime') {
    if (server.id !== 'anime_anipm') {
      return {
        server,
        url: null,
        usedIdType: 'missing',
        usedIdValue: '',
        missingReason: 'Supports movies and TV shows',
      };
    }

    const audio: AnimeAudio = media.animeAudio || server.defaultAudio || 'sub';
    const source: AnimeIdSource = media.animeIdSource || server.preferredAnimeSource || 'ani';
    const aniId = media.anilistId.trim();
    const malId = media.malId.trim();
    const partnerApiUrl = aniId
      ? `https://anipm.pk/api/partner/v1/series/${encodeURIComponent(aniId)}`
      : null;

    if (source === 'mal' && malId) {
      return {
        server,
        url: `https://anipm.pk/embed/mal/${encodeURIComponent(malId)}/${e}/${audio}`,
        partnerApiUrl,
        usedIdType: 'mal',
        usedIdValue: malId,
      };
    }
    if (source === 'ani' && aniId) {
      return {
        server,
        url: `https://anipm.pk/embed/ani/${encodeURIComponent(aniId)}/${e}/${audio}`,
        partnerApiUrl,
        usedIdType: 'ani',
        usedIdValue: aniId,
      };
    }
    if (aniId) {
      return {
        server,
        url: `https://anipm.pk/embed/ani/${encodeURIComponent(aniId)}/${e}/${audio}`,
        partnerApiUrl,
        usedIdType: 'ani',
        usedIdValue: aniId,
      };
    }
    if (malId) {
      return {
        server,
        url: `https://anipm.pk/embed/mal/${encodeURIComponent(malId)}/${e}/${audio}`,
        partnerApiUrl,
        usedIdType: 'mal',
        usedIdValue: malId,
      };
    }
    return {
      server,
      url: null,
      partnerApiUrl: null,
      usedIdType: 'missing',
      usedIdValue: '',
      missingReason: 'Enter an AniList ID or MAL ID',
    };
  }

  // Movie / TV
  if (server.id === 'anime_anipm') {
    return {
      server,
      url: null,
      usedIdType: 'missing',
      usedIdValue: '',
      missingReason: 'Anime only',
    };
  }

  const picked = pickVodId(server, media.imdbId, media.tmdbId, media.preferredVideoId);
  if (!picked.id) {
    return {
      server,
      url: null,
      usedIdType: 'missing',
      usedIdValue: '',
      missingReason:
        server.acceptsImdb && !server.acceptsTmdb
          ? 'Requires an IMDb ID (e.g. tt0816692)'
          : 'Requires an IMDb or TMDB ID',
    };
  }

  const encId = encodeURIComponent(picked.id);
  switch (server.id) {
    case 'guru1_bingeapi': {
      const color = sanitizeHex(server.accentColor, 'e5a93c');
      return {
        server,
        url:
          media.kind === 'movie'
            ? `https://bingeapi.st/embed/movie/${encId}?color=${color}`
            : `https://bingeapi.st/embed/tv/${encId}/${s}/${e}?color=${color}`,
        usedIdType: picked.usedType,
        usedIdValue: picked.id,
      };
    }
    case 'guru2_vidsrc':
      return {
        server,
        url:
          media.kind === 'movie'
            ? `https://vidsrc.sh/embed/movie/${encId}`
            : `https://vidsrc.sh/embed/tv/${encId}/${s}/${e}`,
        usedIdType: picked.usedType,
        usedIdValue: picked.id,
      };
    case 'guru3_vidnext':
      return {
        server,
        url:
          media.kind === 'movie'
            ? `https://vidnext.pro/movie/${encId}`
            : `https://vidnext.pro/tv/${encId}/${s}/${e}`,
        usedIdType: picked.usedType,
        usedIdValue: picked.id,
      };
    case 'guru4_vidfast': {
      const autoPlay = server.autoPlay !== false ? 'true' : 'false';
      const theme = sanitizeHex(server.themeColor, 'ffffff');
      return {
        server,
        url:
          media.kind === 'movie'
            ? `https://vidfast.vc/movie/${encId}?autoPlay=${autoPlay}&theme=${theme}`
            : `https://vidfast.vc/tv/${encId}/${s}/${e}?autoPlay=${autoPlay}&theme=${theme}`,
        usedIdType: picked.usedType,
        usedIdValue: picked.id,
      };
    }
    case 'guru5_vidmario':
      return {
        server,
        url:
          media.kind === 'movie'
            ? `https://player.vidmario.net/embed/movie/${encId}`
            : `https://player.vidmario.net/embed/tv/${encId}/${s}/${e}`,
        usedIdType: picked.usedType,
        usedIdValue: picked.id,
      };
    default:
      return {
        server,
        url: null,
        usedIdType: 'missing',
        usedIdValue: '',
        missingReason: 'Unsupported server',
      };
  }
}

export function getSortedServers(config: PluginConfig, kind?: MediaKind): ServerDefinition[] {
  return [...config.servers]
    .sort((a, b) => a.priority - b.priority)
    .filter((s) => (kind ? s.supportedTypes.includes(kind) : true));
}
