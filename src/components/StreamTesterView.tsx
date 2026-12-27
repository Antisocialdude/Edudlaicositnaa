import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  SkipForward,
  WifiOff,
  CheckCircle2,
  ArrowRightLeft,
} from 'lucide-react';
import {
  ALL_QUALITIES,
  MEDIA_PRESETS,
  MediaKind,
  MediaSelection,
  PluginConfig,
  QualityOption,
  ServerId,
  getSortedServers,
  resolveEmbedUrl,
} from '../shared/nuvioConfig';
import {
  AniListSearchResult,
  CinemetaSearchResult,
  ServerProbeResult,
} from '../types/probe';

interface StreamTesterViewProps {
  config: PluginConfig;
  media: MediaSelection;
  onChangeMedia: (next: MediaSelection) => void;
  activeServerId: ServerId;
  onSelectServer: (id: ServerId) => void;
  selectedQuality: QualityOption;
  onSelectQuality: (q: QualityOption) => void;
  onUpdateAutoFailover: (seconds: number) => void;
  probeResults: Record<string, ServerProbeResult>;
  onProbeServer: (serverId: ServerId, url: string) => void;
  onOpenServersTab: () => void;
}

const FAILOVER_OPTIONS = [
  { label: 'Off', value: 0 },
  { label: '8s', value: 8 },
  { label: '12s', value: 12 },
  { label: '20s', value: 20 },
];

export function StreamTesterView({
  config,
  media,
  onChangeMedia,
  activeServerId,
  onSelectServer,
  selectedQuality,
  onSelectQuality,
  onUpdateAutoFailover,
  probeResults,
  onProbeServer,
  onOpenServersTab,
}: StreamTesterViewProps) {
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [failedServerIds, setFailedServerIds] = useState<string[]>([]);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [vodResults, setVodResults] = useState<CinemetaSearchResult[]>([]);
  const [animeResults, setAnimeResults] = useState<AniListSearchResult[]>([]);
  const [resolvingTmdb, setResolvingTmdb] = useState(false);

  const timerRef = useRef<number | null>(null);

  const eligibleServers = useMemo(
    () => getSortedServers(config, media.kind),
    [config, media.kind]
  );

  const enabledServers = useMemo(
    () => eligibleServers.filter((s) => s.enabled),
    [eligibleServers]
  );

  const activeServer = useMemo(() => {
    const found = eligibleServers.find((s) => s.id === activeServerId);
    if (found) return found;
    return enabledServers[0] || eligibleServers[0] || null;
  }, [eligibleServers, enabledServers, activeServerId]);

  const resolved = useMemo(() => {
    if (!activeServer) return null;
    return resolveEmbedUrl(activeServer, media);
  }, [activeServer, media]);

  const activeProbe = activeServer ? probeResults[activeServer.id] : undefined;

  // Keep active server valid when switching media kind
  useEffect(() => {
    if (!eligibleServers.some((s) => s.id === activeServerId)) {
      const next = enabledServers[0] || eligibleServers[0];
      if (next) onSelectServer(next.id);
    }
  }, [eligibleServers, enabledServers, activeServerId, onSelectServer]);

  // Reset iframe loaded state when URL or server changes
  useEffect(() => {
    setIframeLoaded(false);
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (!resolved?.url || config.autoFailoverSeconds <= 0 || enabledServers.length <= 1) {
      setCountdown(null);
      return;
    }

    let remaining = config.autoFailoverSeconds;
    setCountdown(remaining);
    timerRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setCountdown(null);
        handleFailoverNext('Auto-failover timer elapsed before player reported ready.');
      } else {
        setCountdown(remaining);
      }
    }, 1000);

    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved?.url, iframeKey, config.autoFailoverSeconds, media.kind]);

  const clearAutoTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setCountdown(null);
  };

  const handleFailoverNext = (reason?: string) => {
    if (!activeServer) return;
    const pool = enabledServers.length > 0 ? enabledServers : eligibleServers;
    if (pool.length === 0) return;

    const currentUrl = resolved?.url;
    setFailedServerIds((prev) =>
      prev.includes(activeServer.id) ? prev : [...prev, activeServer.id]
    );

    if (pool.length === 1 && media.kind === 'anime') {
      // Flip AniList <-> MAL or Sub <-> Dub as intelligent anime fallback
      if (media.animeIdSource === 'ani' && media.malId) {
        onChangeMedia({ ...media, animeIdSource: 'mal' });
        setFailoverNotice(reason || 'Switched AniPM from AniList ID to MyAnimeList ID.');
      } else if (media.animeIdSource === 'mal' && media.anilistId) {
        onChangeMedia({ ...media, animeIdSource: 'ani' });
        setFailoverNotice(reason || 'Switched AniPM from MyAnimeList ID to AniList ID.');
      } else {
        const nextAudio = media.animeAudio === 'sub' ? 'dub' : 'sub';
        onChangeMedia({ ...media, animeAudio: nextAudio });
        setFailoverNotice(`Switched AniPM audio track to ${nextAudio.toUpperCase()}.`);
      }
      setIframeKey((k) => k + 1);
      return;
    }

    const idx = pool.findIndex((s) => s.id === activeServer.id);
    // Find next server that can actually resolve a URL and hasn't failed yet (or wrap around)
    let nextServer = pool[(idx + 1) % pool.length];
    for (let offset = 1; offset <= pool.length; offset++) {
      const candidate = pool[(idx + offset) % pool.length];
      const check = resolveEmbedUrl(candidate, media);
      if (check.url && !failedServerIds.includes(candidate.id) && candidate.id !== activeServer.id) {
        nextServer = candidate;
        break;
      }
    }

    onSelectServer(nextServer.id);
    setIframeKey((k) => k + 1);
    setFailoverNotice(
      reason
        ? `${reason} Switched from ${activeServer.shortLabel} to ${nextServer.shortLabel} (${nextServer.domain}).`
        : `Switched from ${activeServer.shortLabel} (${currentUrl ? 'marked failed' : 'missing ID'}) to ${nextServer.shortLabel} (${nextServer.domain}).`
    );
  };

  const handleManualServerSelect = (id: ServerId) => {
    setFailoverNotice(null);
    onSelectServer(id);
    setIframeKey((k) => k + 1);
  };

  const handleResetFailures = () => {
    setFailedServerIds([]);
    setFailoverNotice(null);
  };

  const handleCopyUrl = async () => {
    if (!resolved?.url) return;
    try {
      await navigator.clipboard.writeText(resolved.url);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setCopiedUrl(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q.length < 2) return;
    setSearching(true);
    setSearchError(null);
    try {
      if (media.kind === 'anime') {
        const res = await fetch(`/api/anilist/search?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Anime search failed');
        setAnimeResults(data.results || []);
        setVodResults([]);
      } else {
        const res = await fetch(
          `/api/cinemeta/search?type=${media.kind === 'tv' ? 'series' : 'movie'}&q=${encodeURIComponent(q)}`
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Search failed');
        setVodResults(data.results || []);
        setAnimeResults([]);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Lookup failed');
    } finally {
      setSearching(false);
    }
  };

  const lookupTmdbFromImdb = async (imdbId: string, kind: MediaKind) => {
    if (!/^tt\d{5,12}$/.test(imdbId.trim())) return '';
    setResolvingTmdb(true);
    try {
      const res = await fetch(
        `/api/cinemeta/meta?type=${kind === 'tv' ? 'series' : 'movie'}&id=${encodeURIComponent(imdbId.trim())}`
      );
      if (!res.ok) return '';
      const data = await res.json();
      return typeof data.tmdbId === 'string' ? data.tmdbId : '';
    } catch {
      return '';
    } finally {
      setResolvingTmdb(false);
    }
  };

  const handleSelectVodResult = async (item: CinemetaSearchResult) => {
    setFailedServerIds([]);
    setFailoverNotice(null);
    const updated: MediaSelection = {
      ...media,
      kind: item.type,
      title: item.title,
      year: item.year,
      imdbId: item.imdbId,
      tmdbId: '',
      season: 1,
      episode: 1,
    };
    onChangeMedia(updated);
    setSearchQuery('');
    setVodResults([]);

    const tmdb = await lookupTmdbFromImdb(item.imdbId, item.type);
    if (tmdb) {
      onChangeMedia({ ...updated, tmdbId: tmdb });
    }
  };

  const handleSelectAnimeResult = (item: AniListSearchResult) => {
    setFailedServerIds([]);
    setFailoverNotice(null);
    onChangeMedia({
      ...media,
      kind: 'anime',
      title: item.title,
      year: item.year,
      anilistId: item.anilistId,
      malId: item.malId,
      episode: 1,
    });
    setSearchQuery('');
    setAnimeResults([]);
  };

  const handleKindSwitch = (kind: MediaKind) => {
    setVodResults([]);
    setAnimeResults([]);
    setSearchError(null);
    setFailedServerIds([]);
    setFailoverNotice(null);
    if (kind === media.kind) return;

    const matchingPreset = MEDIA_PRESETS.find((p) => p.kind === kind);
    if (matchingPreset && !((kind === 'movie' || kind === 'tv') && (media.imdbId || media.tmdbId))) {
      onChangeMedia({
        ...media,
        kind,
        title: matchingPreset.title,
        year: matchingPreset.year,
        imdbId: matchingPreset.imdbId || media.imdbId,
        tmdbId: matchingPreset.tmdbId || media.tmdbId,
        season: matchingPreset.season || 1,
        episode: matchingPreset.episode || 1,
        anilistId: matchingPreset.anilistId || media.anilistId,
        malId: matchingPreset.malId || media.malId,
        animeAudio: matchingPreset.animeAudio || media.animeAudio,
      });
    } else if (kind === 'tv') {
      const tvPreset = MEDIA_PRESETS.find((p) => p.kind === 'tv');
      onChangeMedia({
        ...media,
        kind: 'tv',
        title: tvPreset?.title || media.title,
        year: tvPreset?.year || media.year,
        imdbId: tvPreset?.imdbId || media.imdbId,
        tmdbId: tvPreset?.tmdbId || media.tmdbId,
        season: 1,
        episode: 1,
      });
    } else if (kind === 'movie') {
      const moviePreset = MEDIA_PRESETS.find((p) => p.kind === 'movie');
      onChangeMedia({
        ...media,
        kind: 'movie',
        title: moviePreset?.title || media.title,
        year: moviePreset?.year || media.year,
        imdbId: moviePreset?.imdbId || media.imdbId,
        tmdbId: moviePreset?.tmdbId || media.tmdbId,
      });
    } else {
      const aniPreset = MEDIA_PRESETS.find((p) => p.kind === 'anime');
      onChangeMedia({
        ...media,
        kind: 'anime',
        title: aniPreset?.title || media.title,
        year: aniPreset?.year || media.year,
        anilistId: aniPreset?.anilistId || media.anilistId,
        malId: aniPreset?.malId || media.malId,
        episode: 1,
      });
    }
  };

  const applyPreset = (presetId: string) => {
    const preset = MEDIA_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setFailedServerIds([]);
    setFailoverNotice(null);
    onChangeMedia({
      ...media,
      kind: preset.kind,
      title: preset.title,
      year: preset.year,
      imdbId: preset.imdbId || media.imdbId,
      tmdbId: preset.tmdbId || media.tmdbId,
      season: preset.season || 1,
      episode: preset.episode || 1,
      anilistId: preset.anilistId || media.anilistId,
      malId: preset.malId || media.malId,
      animeAudio: preset.animeAudio || media.animeAudio,
    });
    setIframeKey((k) => k + 1);
  };

  const availablePresets = useMemo(
    () => MEDIA_PRESETS.filter((p) => p.kind === media.kind),
    [media.kind]
  );

  const canSwitchIdFormat =
    media.kind === 'anime'
      ? Boolean(media.anilistId && media.malId)
      : Boolean(activeServer?.acceptsImdb && activeServer?.acceptsTmdb && media.imdbId && media.tmdbId);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Compact Page Intro */}
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px] text-balance">
            {media.title || 'Stream Tester'}
          </h1>
          <p className="mt-1 text-xs text-[#9AA2B1] flex flex-wrap items-center gap-2">
            <span>{media.kind === 'movie' ? 'Movie' : media.kind === 'tv' ? 'TV Show' : 'Anime'}</span>
            {media.year && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{media.year}</span>
              </>
            )}
            {media.kind === 'tv' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Season {media.season} · Episode {media.episode}
                </span>
              </>
            )}
            {media.kind === 'anime' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Episode {media.episode}</span>
                <span aria-hidden="true">·</span>
                <span>{media.animeAudio.toUpperCase()}</span>
              </>
            )}
            {activeServer && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {activeServer.shortLabel} ({activeServer.domain})
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleFailoverNext()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#F1F3F5] whitespace-nowrap shrink-0 cursor-pointer transition-colors hover:border-[#E5A93C]/60 hover:bg-[#1A1E26]"
          >
            <SkipForward className="h-3.5 w-3.5 text-[#E5A93C]" />
            <span>Switch Next Server</span>
          </button>
          <button
            type="button"
            onClick={() => setIframeKey((k) => k + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#9AA2B1] whitespace-nowrap shrink-0 cursor-pointer transition-colors hover:text-[#F1F3F5] hover:bg-[#1A1E26]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {/* Main Split Grid: Player Stage (Left) + Media Controls (Right) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px] items-start">
        {/* Focal Anchor: Player Stage + Switcher */}
        <div className="min-w-0 space-y-4">
          {/* 16:9 Live Embed Frame */}
          <div className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-[#07080B]">
            <div className="relative aspect-video w-full">
              {resolved?.url ? (
                <>
                  <iframe
                    key={`${resolved.url}-${iframeKey}`}
                    src={resolved.url}
                    title={`${activeServer?.name || 'Stream'} embed player`}
                    className="h-full w-full border-0 bg-black"
                    allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                    allowFullScreen
                    referrerPolicy="origin"
                    onLoad={() => {
                      setIframeLoaded(true);
                      clearAutoTimer();
                    }}
                  />
                  {/* Subtle top bar overlay when loading before iframe reports load */}
                  {!iframeLoaded && (
                    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/40 to-transparent px-4 py-3 text-xs text-[#F1F3F5]">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                        <span>
                          Loading {activeServer?.shortLabel} · {activeServer?.domain}
                        </span>
                      </span>
                      {countdown !== null && (
                        <span className="font-mono-tabular text-[#E5A93C]">
                          Auto-failover in {countdown}s
                        </span>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center">
                  <WifiOff className="h-8 w-8 text-[#687080]" />
                  <p className="mt-3 text-sm font-medium text-[#F1F3F5]">
                    {resolved?.missingReason || 'No stream URL resolved'}
                  </p>
                  <p className="mt-1 max-w-md text-xs text-[#9AA2B1]">
                    Enter the required ID in the panel on the right, or switch to another server in your fallback queue.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleFailoverNext('Missing required ID.')}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] cursor-pointer hover:bg-[#F0B954] transition-colors"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    <span>Try Next Server</span>
                  </button>
                </div>
              )}
            </div>

            {/* Player Footer Bar: Resolved URL + External Open + Copy */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#13161C] px-4 py-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="text-xs text-[#9AA2B1] shrink-0">Embed URL</span>
                <span className="font-mono-tabular truncate text-xs text-[#F1F3F5]">
                  {resolved?.url || '—'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {resolved?.url && activeServer && (
                  <button
                    type="button"
                    onClick={() => onProbeServer(activeServer.id, resolved.url!)}
                    disabled={activeProbe?.checking}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#9AA2B1] whitespace-nowrap cursor-pointer hover:text-[#F1F3F5] hover:border-white/[0.18] transition-colors"
                  >
                    {activeProbe?.checking ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    <span>Check Host</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  disabled={!resolved?.url}
                  className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#9AA2B1] whitespace-nowrap cursor-pointer hover:text-[#F1F3F5] hover:border-white/[0.18] disabled:opacity-40 transition-colors"
                >
                  {copiedUrl ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
                </button>
                {resolved?.url && (
                  <a
                    href={resolved.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#F1F3F5] whitespace-nowrap hover:border-[#E5A93C]/50 hover:text-[#E5A93C] transition-colors"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Open Direct</span>
                  </a>
                )}
              </div>
            </div>
          </div>

          {/* Failover / Probe Status Notice */}
          {(failoverNotice || activeProbe?.blocksEmbed || (activeProbe && activeProbe.ok === false)) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/25 bg-amber-500/[0.06] px-4 py-3 text-xs text-[#F3D9A4]">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93C]" />
                <div className="space-y-0.5">
                  {failoverNotice && <p>{failoverNotice}</p>}
                  {activeProbe?.blocksEmbed && (
                    <p>
                      {activeServer?.domain} returned frame-blocking headers ({activeProbe.xFrameOptions || activeProbe.frameAncestors}). Use Open Direct or switch servers; inside Nuvio it opens via WebView or external player.
                    </p>
                  )}
                  {activeProbe && activeProbe.ok === false && (
                    <p>
                      Host check returned {activeProbe.status ? `HTTP ${activeProbe.status}` : activeProbe.error || 'no response'} ({activeProbe.latencyMs}ms).
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleFailoverNext('Switched after warning.')}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#111318] whitespace-nowrap shrink-0 cursor-pointer hover:bg-[#F0B954] transition-colors"
              >
                <SkipForward className="h-3 w-3" />
                <span>Next Server</span>
              </button>
            </div>
          )}

          {/* Server Switcher Strip */}
          <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.06]">
              <div>
                <h2 className="text-sm font-semibold text-[#F1F3F5]">Servers &amp; Failover Queue</h2>
                <p className="mt-0.5 text-xs text-[#9AA2B1]">
                  Ordered by priority. If a stream fails or stalls, click another server or press Switch Next Server.
                </p>
              </div>
              <div className="flex items-center gap-3">
                {failedServerIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleResetFailures}
                    className="text-xs font-medium text-[#E5A93C] cursor-pointer hover:underline whitespace-nowrap"
                  >
                    Clear failed ({failedServerIds.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenServersTab}
                  className="text-xs font-medium text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] whitespace-nowrap"
                >
                  Reorder priorities
                </button>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {eligibleServers.map((srv, idx) => {
                const isActive = activeServer?.id === srv.id;
                const isFailed = failedServerIds.includes(srv.id);
                const probe = probeResults[srv.id];
                const checkUrl = resolveEmbedUrl(srv, media).url;

                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => handleManualServerSelect(srv.id)}
                    className={`flex flex-col items-start gap-1 rounded-lg border px-3.5 py-2.5 text-left cursor-pointer transition-colors ${
                      isActive
                        ? 'border-[#E5A93C] bg-[#E5A93C]/[0.09] text-[#F1F3F5]'
                        : isFailed
                          ? 'border-red-400/30 bg-red-500/[0.04] text-[#9AA2B1] hover:border-red-400/50'
                          : 'border-white/[0.08] bg-[#0B0D11]/60 text-[#F1F3F5] hover:border-white/[0.2] hover:bg-[#1A1E26]'
                    } ${!srv.enabled ? 'opacity-50' : ''}`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">
                        {idx + 1}. {srv.shortLabel} — {srv.name}
                      </span>
                      <span className="text-[11px] text-[#9AA2B1] shrink-0">
                        {isActive
                          ? 'Active'
                          : isFailed
                            ? 'Failed'
                            : !srv.enabled
                              ? 'Disabled'
                              : srv.maxQuality}
                      </span>
                    </div>
                    <div className="flex w-full items-center gap-1.5 text-[11px] text-[#9AA2B1] truncate">
                      <span className="font-mono-tabular truncate">{srv.domain}</span>
                      {probe && !probe.checking && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-mono-tabular shrink-0 ${
                              probe.ok ? 'text-[#34D399]' : 'text-[#F87171]'
                            }`}
                          >
                            {probe.status ? `${probe.status}` : 'Err'} {probe.latencyMs}ms
                          </span>
                        </>
                      )}
                      {!checkUrl && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-400 shrink-0">Needs ID</span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Quality, Audio, ID Mode, Auto-Failover controls */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.06] pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#9AA2B1] mr-1">Quality</span>
                <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                  {ALL_QUALITIES.filter((q) => config.enabledQualities.includes(q) || q === selectedQuality).map((q) => {
                    const active = selectedQuality === q;
                    return (
                      <button
                        key={q}
                        type="button"
                        onClick={() => onSelectQuality(q)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#E5A93C] text-[#111318]'
                            : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {q}
                      </button>
                    );
                  })}
                </div>
                {activeServer && selectedQuality !== 'Auto' && (
                  <span className="text-[11px] text-[#687080]">
                    Server max {activeServer.maxQuality} · passed as Nuvio stream label
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {media.kind === 'anime' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#9AA2B1]">Audio</span>
                    <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                      {(['sub', 'dub'] as const).map((track) => (
                        <button
                          key={track}
                          type="button"
                          onClick={() => onChangeMedia({ ...media, animeAudio: track })}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                            media.animeAudio === track
                              ? 'bg-[#E5A93C] text-[#111318]'
                              : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                          }`}
                        >
                          {track.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {canSwitchIdFormat && (
                  <button
                    type="button"
                    onClick={() => {
                      if (media.kind === 'anime') {
                        onChangeMedia({
                          ...media,
                          animeIdSource: media.animeIdSource === 'ani' ? 'mal' : 'ani',
                        });
                      } else {
                        onChangeMedia({
                          ...media,
                          preferredVideoId: media.preferredVideoId === 'imdb' ? 'tmdb' : 'imdb',
                        });
                      }
                      setIframeKey((k) => k + 1);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1.5 text-xs font-medium text-[#F1F3F5] whitespace-nowrap cursor-pointer hover:border-[#E5A93C]/50 transition-colors"
                  >
                    <ArrowRightLeft className="h-3 w-3 text-[#E5A93C]" />
                    <span>
                      Using{' '}
                      {media.kind === 'anime'
                        ? resolved?.usedIdType === 'mal'
                          ? 'MAL'
                          : 'AniList'
                        : resolved?.usedIdType === 'tmdb'
                          ? 'TMDB'
                          : 'IMDb'}
                    </span>
                  </button>
                )}

                <div className="flex items-center gap-2">
                  <span className="text-xs text-[#9AA2B1]">Auto-failover</span>
                  <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                    {FAILOVER_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => onUpdateAutoFailover(opt.value)}
                        className={`rounded-md px-2 py-1 text-xs font-medium tabular-nums whitespace-nowrap cursor-pointer transition-colors ${
                          config.autoFailoverSeconds === opt.value
                            ? 'bg-white/[0.14] text-[#F1F3F5]'
                            : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Sidebar: Media Type, Search & IDs */}
        <aside className="rounded-xl border border-white/[0.08] bg-[#13161C] p-4 space-y-5">
          {/* Segmented Media Kind Control */}
          <div>
            <p className="mb-2 text-xs font-medium text-[#9AA2B1]">Media Type</p>
            <div className="grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
              {(
                [
                  { id: 'movie', label: 'Movie' },
                  { id: 'tv', label: 'TV Show' },
                  { id: 'anime', label: 'Anime' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleKindSwitch(tab.id)}
                  className={`rounded-md py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    media.kind === tab.id
                      ? 'bg-[#E5A93C] text-[#111318]'
                      : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Live Search via Cinemeta / AniList */}
          <div>
            <label htmlFor="media-search" className="mb-2 block text-xs font-medium text-[#9AA2B1]">
              {media.kind === 'anime' ? 'Search AniList' : `Search ${media.kind === 'tv' ? 'TV Shows' : 'Movies'}`}
            </label>
            <form onSubmit={handleSearch} className="flex gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687080]" />
                <input
                  id="media-search"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={media.kind === 'anime' ? 'e.g. Solo Leveling' : 'e.g. The Dark Knight'}
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] py-2 pl-8 pr-3 text-xs text-[#F1F3F5] placeholder:text-[#687080] focus:border-[#E5A93C]"
                />
              </div>
              <button
                type="submit"
                disabled={searching || searchQuery.trim().length < 2}
                className="rounded-lg border border-white/[0.12] bg-[#1A1E26] px-3 py-2 text-xs font-medium text-[#F1F3F5] whitespace-nowrap cursor-pointer hover:border-[#E5A93C]/60 disabled:opacity-40 transition-colors"
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Search'}
              </button>
            </form>

            {searchError && (
              <p className="mt-2 text-xs text-[#F87171]">{searchError}</p>
            )}

            {vodResults.length > 0 && (
              <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0D11]">
                {vodResults.map((item) => (
                  <button
                    key={item.imdbId}
                    type="button"
                    onClick={() => handleSelectVodResult(item)}
                    className="flex w-full items-center gap-2.5 p-2 text-left cursor-pointer hover:bg-white/[0.05] transition-colors"
                  >
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="h-10 w-7 rounded object-cover shrink-0 bg-[#1A1E26]"
                      />
                    ) : (
                      <div className="h-10 w-7 rounded bg-[#1A1E26] shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-[#F1F3F5]">{item.title}</p>
                      <p className="font-mono-tabular text-[11px] text-[#9AA2B1]">
                        {item.year || '—'} · {item.imdbId}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {animeResults.length > 0 && (
              <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0D11]">
                {animeResults.map((item) => (
                  <button
                    key={item.anilistId}
                    type="button"
                    onClick={() => handleSelectAnimeResult(item)}
                    className="flex w-full items-center gap-2.5 p-2 text-left cursor-pointer hover:bg-white/[0.05] transition-colors"
                  >
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="h-10 w-7 rounded object-cover shrink-0 bg-[#1A1E26]"
                      />
                    ) : (
                      <div className="h-10 w-7 rounded bg-[#1A1E26] shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-[#F1F3F5]">{item.title}</p>
                      <p className="font-mono-tabular text-[11px] text-[#9AA2B1]">
                        AL {item.anilistId}
                        {item.malId ? ` · MAL ${item.malId}` : ''}
                        {item.episodes ? ` · ${item.episodes} ep` : ''}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-white/[0.06] pt-4 space-y-3">
            <p className="text-xs font-medium text-[#9AA2B1]">Identifiers</p>

            {media.kind !== 'anime' ? (
              <>
                <div>
                  <label htmlFor="input-imdb" className="mb-1 block text-[11px] text-[#9AA2B1]">
                    IMDb ID (Guru 1–5)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="input-imdb"
                      type="text"
                      value={media.imdbId}
                      onChange={(e) => onChangeMedia({ ...media, imdbId: e.target.value })}
                      placeholder="tt0816692"
                      className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                    />
                    <button
                      type="button"
                      disabled={resolvingTmdb || !/^tt\d{5,12}$/.test(media.imdbId.trim())}
                      onClick={async () => {
                        const tmdb = await lookupTmdbFromImdb(media.imdbId, media.kind);
                        if (tmdb) onChangeMedia({ ...media, tmdbId: tmdb });
                      }}
                      className="rounded-lg border border-white/[0.08] bg-[#1A1E26] px-2.5 py-2 text-[11px] font-medium text-[#9AA2B1] whitespace-nowrap cursor-pointer hover:text-[#F1F3F5] disabled:opacity-40"
                    >
                      {resolvingTmdb ? '...' : 'Get TMDB'}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="input-tmdb" className="mb-1 block text-[11px] text-[#9AA2B1]">
                    TMDB ID (Guru 3–5)
                  </label>
                  <input
                    id="input-tmdb"
                    type="text"
                    value={media.tmdbId}
                    onChange={(e) => onChangeMedia({ ...media, tmdbId: e.target.value })}
                    placeholder="157336"
                    className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                  />
                </div>

                {media.kind === 'tv' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="input-season" className="mb-1 block text-[11px] text-[#9AA2B1]">
                        Season
                      </label>
                      <input
                        id="input-season"
                        type="number"
                        min={1}
                        value={media.season}
                        onChange={(e) =>
                          onChangeMedia({ ...media, season: Math.max(1, Number(e.target.value) || 1) })
                        }
                        className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                      />
                    </div>
                    <div>
                      <label htmlFor="input-episode" className="mb-1 block text-[11px] text-[#9AA2B1]">
                        Episode
                      </label>
                      <input
                        id="input-episode"
                        type="number"
                        min={1}
                        value={media.episode}
                        onChange={(e) =>
                          onChangeMedia({ ...media, episode: Math.max(1, Number(e.target.value) || 1) })
                        }
                        className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                      />
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
                <div>
                  <label htmlFor="input-anilist" className="mb-1 block text-[11px] text-[#9AA2B1]">
                    AniList ID
                  </label>
                  <input
                    id="input-anilist"
                    type="text"
                    value={media.anilistId}
                    onChange={(e) => onChangeMedia({ ...media, anilistId: e.target.value })}
                    placeholder="16498"
                    className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                  />
                </div>
                <div>
                  <label htmlFor="input-mal" className="mb-1 block text-[11px] text-[#9AA2B1]">
                    MyAnimeList ID
                  </label>
                  <input
                    id="input-mal"
                    type="text"
                    value={media.malId}
                    onChange={(e) => onChangeMedia({ ...media, malId: e.target.value })}
                    placeholder="16498"
                    className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="input-ani-ep" className="mb-1 block text-[11px] text-[#9AA2B1]">
                      Episode
                    </label>
                    <input
                      id="input-ani-ep"
                      type="number"
                      min={1}
                      value={media.episode}
                      onChange={(e) =>
                        onChangeMedia({ ...media, episode: Math.max(1, Number(e.target.value) || 1) })
                      }
                      className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                    />
                  </div>
                  <div>
                    <span className="mb-1 block text-[11px] text-[#9AA2B1]">ID Route</span>
                    <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                      {(['ani', 'mal'] as const).map((src) => (
                        <button
                          key={src}
                          type="button"
                          onClick={() => onChangeMedia({ ...media, animeIdSource: src })}
                          className={`rounded-md py-1.5 text-[11px] font-medium cursor-pointer transition-colors ${
                            media.animeIdSource === src
                              ? 'bg-[#E5A93C] text-[#111318]'
                              : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                          }`}
                        >
                          {src === 'ani' ? 'AniList' : 'MAL'}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Quick Test Presets */}
          <div className="border-t border-white/[0.06] pt-4">
            <p className="mb-2 text-xs font-medium text-[#9AA2B1]">Quick Test Titles</p>
            <div className="space-y-1.5">
              {availablePresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs cursor-pointer transition-colors hover:bg-white/[0.05]"
                >
                  <span className="font-medium text-[#F1F3F5] truncate">{preset.title}</span>
                  <span className="font-mono-tabular text-[11px] text-[#9AA2B1] shrink-0">
                    {preset.year} · {preset.imdbId || `AL ${preset.anilistId}`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
