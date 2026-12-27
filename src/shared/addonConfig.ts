import {
  type AnimeAudio,
  type AnimeIdSource,
  DEFAULT_SERVERS,
  type QualityOption,
  type ServerDefinition,
  type ServerId,
  type VideoIdPreference,
  sanitizeHex,
} from './nuvioConfig.ts';

/**
 * - 'inapp':    extract a direct HLS/mp4 URL server-side and return it as the
 *               stream's `url` (via our HLS proxy) so Nuvio/Stremio play it in
 *               their built-in player. Falls back to the browser /watch page
 *               only when a provider's direct stream cannot be extracted.
 * - 'failover': legacy saved configs. Also tries in-app playback first, and
 *               falls back to the hosted /watch failover player page.
 * - 'direct':   legacy saved configs. Also tries in-app playback first, and
 *               falls back to the raw provider embed URL in the browser.
 */
export type PlaybackMode = 'inapp' | 'failover' | 'direct';
export type AudioFilter = 'both' | 'sub' | 'dub';

export interface AddonConfig {
  /** Ordered list of enabled server IDs in failover priority order */
  order: ServerId[];
  enabled: ServerId[];
  /** Selected quality filter labels emitted in stream cards */
  qualities: QualityOption[];
  defaultQuality: QualityOption;
  /** Preferred ID format for movie/TV providers that support both */
  videoIdPref: VideoIdPreference;
  /** Anime audio filter for anipm.pk */
  audioFilter: AudioFilter;
  /** Anime ID route preference */
  animeSource: AnimeIdSource;
  /** Whether to query anipm.pk Partner API for episode & sub/dub availability */
  partnerApi: boolean;
  /** 'failover' routes externalUrl through /watch with 1-click switching; 'direct' returns raw embed URL */
  playbackMode: PlaybackMode;
  /** bingeapi.st ?color=hex */
  bingeColor: string;
  /** vidfast.vc ?autoPlay=bool&theme=hex */
  vidfastAutoPlay: boolean;
  vidfastTheme: string;
  /** Include media types in addon manifest */
  includeMovies: boolean;
  includeSeries: boolean;
  includeAnime: boolean;
  /** Optional custom resolver URL returning { streamUrl } for direct HLS playback */
  resolverUrl: string;
}

export const DEFAULT_ADDON_CONFIG: AddonConfig = {
  order: [
    'guru1_bingeapi',
    'guru2_vidsrc',
    'guru3_vidnext',
    'guru4_vidfast',
    'guru5_vidmario',
    'anime_anipm',
  ],
  enabled: [
    'guru1_bingeapi',
    'guru2_vidsrc',
    'guru3_vidnext',
    'guru4_vidfast',
    'guru5_vidmario',
    'anime_anipm',
  ],
  qualities: ['Auto', '4K', '1080p', '720p'],
  defaultQuality: '1080p',
  videoIdPref: 'imdb',
  audioFilter: 'both',
  animeSource: 'ani',
  partnerApi: true,
  playbackMode: 'inapp',
  bingeColor: 'e5a93c',
  vidfastAutoPlay: true,
  vidfastTheme: 'ffffff',
  includeMovies: true,
  includeSeries: true,
  includeAnime: true,
  resolverUrl: '',
};

const ALL_SERVER_IDS: ServerId[] = [
  'guru1_bingeapi',
  'guru2_vidsrc',
  'guru3_vidnext',
  'guru4_vidfast',
  'guru5_vidmario',
  'anime_anipm',
];

const SERVER_SHORT_CODES: Record<ServerId, string> = {
  guru1_bingeapi: 'g1',
  guru2_vidsrc: 'g2',
  guru3_vidnext: 'g3',
  guru4_vidfast: 'g4',
  guru5_vidmario: 'g5',
  anime_anipm: 'ap',
};

const SHORT_CODE_TO_SERVER: Record<string, ServerId> = {
  g1: 'guru1_bingeapi',
  g2: 'guru2_vidsrc',
  g3: 'guru3_vidnext',
  g4: 'guru4_vidfast',
  g5: 'guru5_vidmario',
  ap: 'anime_anipm',
};

const VALID_QUALITIES = new Set<QualityOption>(['Auto', '4K', '1080p', '720p', '480p']);

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Compact URL-safe stateless config encoding (just like PenguPlay / Torrentio):
 * https://<host>/<encoded>/manifest.json
 */
export function encodeAddonConfig(cfg: AddonConfig): string {
  const compact: Record<string, unknown> = {
    o: cfg.order.map((id) => SERVER_SHORT_CODES[id]),
    e: cfg.enabled.map((id) => SERVER_SHORT_CODES[id]),
    q: cfg.qualities,
    dq: cfg.defaultQuality,
    vp: cfg.videoIdPref,
    af: cfg.audioFilter,
    as: cfg.animeSource,
    pa: cfg.partnerApi ? 1 : 0,
    pm: cfg.playbackMode,
    bc: sanitizeHex(cfg.bingeColor, 'e5a93c'),
    fa: cfg.vidfastAutoPlay ? 1 : 0,
    ft: sanitizeHex(cfg.vidfastTheme, 'ffffff'),
    t: [cfg.includeMovies ? 1 : 0, cfg.includeSeries ? 1 : 0, cfg.includeAnime ? 1 : 0],
  };
  if (cfg.resolverUrl.trim()) {
    compact.ru = cfg.resolverUrl.trim();
  }
  return toBase64Url(JSON.stringify(compact));
}

export function decodeAddonConfig(encoded: string | undefined | null): AddonConfig {
  if (!encoded || encoded === 'default') return { ...DEFAULT_ADDON_CONFIG };
  try {
    const parsed = JSON.parse(fromBase64Url(encoded)) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ADDON_CONFIG };

    const decodeServerList = (val: unknown, fallback: ServerId[]): ServerId[] => {
      if (!Array.isArray(val)) return fallback;
      const mapped = val
        .map((c) => (typeof c === 'string' ? SHORT_CODE_TO_SERVER[c] : undefined))
        .filter((x): x is ServerId => Boolean(x));
      return mapped.length > 0 ? Array.from(new Set(mapped)) : fallback;
    };

    const rawOrder = decodeServerList(parsed.o, DEFAULT_ADDON_CONFIG.order);
    // Ensure every known server exists in order list
    const order: ServerId[] = [
      ...rawOrder,
      ...ALL_SERVER_IDS.filter((id) => !rawOrder.includes(id)),
    ];

    const enabled = Array.isArray(parsed.e)
      ? parsed.e
          .map((c) => (typeof c === 'string' ? SHORT_CODE_TO_SERVER[c] : undefined))
          .filter((x): x is ServerId => Boolean(x))
      : DEFAULT_ADDON_CONFIG.enabled;

    const qualities = Array.isArray(parsed.q)
      ? (parsed.q.filter((q): q is QualityOption => typeof q === 'string' && VALID_QUALITIES.has(q as QualityOption)))
      : DEFAULT_ADDON_CONFIG.qualities;
    const safeQualities = qualities.length > 0 ? qualities : DEFAULT_ADDON_CONFIG.qualities;

    const defaultQuality =
      typeof parsed.dq === 'string' && VALID_QUALITIES.has(parsed.dq as QualityOption)
        ? (parsed.dq as QualityOption)
        : safeQualities[0];

    const types = Array.isArray(parsed.t) ? parsed.t : [1, 1, 1];
    const resolverUrl =
      typeof parsed.ru === 'string' && /^https?:\/\//i.test(parsed.ru.trim())
        ? parsed.ru.trim().slice(0, 240)
        : '';

    return {
      order,
      enabled,
      qualities: safeQualities,
      defaultQuality: safeQualities.includes(defaultQuality) ? defaultQuality : safeQualities[0],
      videoIdPref: parsed.vp === 'tmdb' ? 'tmdb' : 'imdb',
      audioFilter: parsed.af === 'sub' || parsed.af === 'dub' ? parsed.af : 'both',
      animeSource: parsed.as === 'mal' ? 'mal' : 'ani',
      partnerApi: parsed.pa !== 0,
      // Legacy configs encoded 'failover'/'direct'; both now also attempt
      // in-app playback and only differ in their browser fallback target.
      playbackMode: parsed.pm === 'direct' ? 'direct' : parsed.pm === 'failover' ? 'failover' : 'inapp',
      bingeColor: sanitizeHex(typeof parsed.bc === 'string' ? parsed.bc : undefined, 'e5a93c'),
      vidfastAutoPlay: parsed.fa !== 0,
      vidfastTheme: sanitizeHex(typeof parsed.ft === 'string' ? parsed.ft : undefined, 'ffffff'),
      includeMovies: types[0] !== 0,
      includeSeries: types[1] !== 0,
      includeAnime: types[2] !== 0,
      resolverUrl,
    };
  } catch {
    return { ...DEFAULT_ADDON_CONFIG };
  }
}

export function buildOrderedServersFromAddonConfig(cfg: AddonConfig): ServerDefinition[] {
  const result: ServerDefinition[] = [];
  for (let idx = 0; idx < cfg.order.length; idx++) {
    const id = cfg.order[idx];
    const base = DEFAULT_SERVERS.find((s) => s.id === id);
    if (!base) continue;
    result.push({
      ...base,
      priority: idx + 1,
      enabled: cfg.enabled.includes(id),
      accentColor: id === 'guru1_bingeapi' ? sanitizeHex(cfg.bingeColor, 'e5a93c') : base.accentColor,
      autoPlay: id === 'guru4_vidfast' ? cfg.vidfastAutoPlay : base.autoPlay,
      themeColor: id === 'guru4_vidfast' ? sanitizeHex(cfg.vidfastTheme, 'ffffff') : base.themeColor,
      defaultAudio: id === 'anime_anipm' ? ((cfg.audioFilter === 'dub' ? 'dub' : 'sub') as AnimeAudio) : base.defaultAudio,
      preferredAnimeSource: id === 'anime_anipm' ? cfg.animeSource : base.preferredAnimeSource,
      partnerApiEnabled: id === 'anime_anipm' ? cfg.partnerApi : base.partnerApiEnabled,
    });
  }
  return result;
}

export function buildStremioManifestFromAddonConfig(
  cfg: AddonConfig,
  baseUrl: string,
  encodedConfig: string
): Record<string, unknown> {
  const types: string[] = [];
  if (cfg.includeMovies) types.push('movie');
  if (cfg.includeSeries) types.push('series');
  if (cfg.includeAnime) types.push('anime');
  if (types.length === 0) types.push('movie', 'series');

  const enabledNames = buildOrderedServersFromAddonConfig(cfg)
    .filter((s) => s.enabled)
    .map((s) => s.name);

  const cleanBase = baseUrl.replace(/\/$/, '');

  return {
    id: `uk.gurubox.addon.${encodedConfig.slice(0, 12).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`,
    version: '1.2.11',
    name: 'GuruBox',
    description:
      enabledNames.length > 0
        ? `Multi-server streaming addon (${enabledNames.join(', ')}) with quality options and stream failover for Stremio & Nuvio.`
        : 'Configurable multi-server streaming addon for Stremio & Nuvio.',
    resources: ['stream'],
    types,
    idPrefixes: ['tt', 'tmdb:', 'anilist:', 'mal:', 'kitsu:'],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
    ...(cleanBase ? { configUrl: `${cleanBase}/${encodedConfig}/configure` } : {}),
  };
}
