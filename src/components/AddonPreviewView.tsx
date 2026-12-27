import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Loader2, Play, Search } from 'lucide-react';
import { MEDIA_PRESETS, MediaKind } from '../shared/nuvioConfig';
import { AniListSearchResult, CinemetaSearchResult } from '../types/probe';

interface PreviewStream {
  name: string;
  title: string;
  url?: string;
  externalUrl?: string;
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
    playback?: 'in-app' | 'browser';
    upstreamUrl?: string;
    proxiedUrl?: string;
  };
}

interface PreviewResponse {
  streams: PreviewStream[];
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
}

interface AddonPreviewViewProps {
  encodedConfig: string;
  originUrl: string;
  onLaunchWatch: (watchQueryUrl: string) => void;
}

export function AddonPreviewView({
  encodedConfig,
  originUrl,
  onLaunchWatch,
}: AddonPreviewViewProps) {
  const [kind, setKind] = useState<MediaKind>('movie');
  const [idInput, setIdInput] = useState('tt0816692');
  const [season, setSeason] = useState(1);
  const [episode, setEpisode] = useState(1);
  const [titleLabel, setTitleLabel] = useState('Interstellar');

  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedJsonUrl, setCopiedJsonUrl] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [vodResults, setVodResults] = useState<CinemetaSearchResult[]>([]);
  const [animeResults, setAnimeResults] = useState<AniListSearchResult[]>([]);

  const stremioType = kind === 'tv' ? 'series' : kind;
  const stremioId =
    kind === 'movie'
      ? idInput.trim()
      : kind === 'tv'
        ? `${idInput.trim()}:${season}:${episode}`
        : idInput.includes(':')
          ? idInput.trim()
          : `anilist:${idInput.trim()}:${episode}`;

  const rawJsonUrl = `${originUrl.replace(/\/$/, '')}/${encodedConfig}/stream/${stremioType}/${stremioId}.json`;

  const fetchPreview = async (targetType: string, targetId: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/addon/preview-streams?config=${encodeURIComponent(encodedConfig)}&type=${encodeURIComponent(targetType)}&id=${encodeURIComponent(targetId)}`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as PreviewResponse;
      setPreview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load stream preview');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!idInput.trim()) return;
    fetchPreview(stremioType, stremioId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [encodedConfig, kind, idInput, season, episode]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim().length < 2) return;
    setSearching(true);
    try {
      if (kind === 'anime') {
        const res = await fetch(`/api/anilist/search?q=${encodeURIComponent(searchQuery.trim())}`);
        const data = await res.json();
        setAnimeResults(data.results || []);
        setVodResults([]);
      } else {
        const res = await fetch(
          `/api/cinemeta/search?type=${kind === 'tv' ? 'series' : 'movie'}&q=${encodeURIComponent(searchQuery.trim())}`
        );
        const data = await res.json();
        setVodResults(data.results || []);
        setAnimeResults([]);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleKindChange = (nextKind: MediaKind) => {
    setKind(nextKind);
    setVodResults([]);
    setAnimeResults([]);
    const preset = MEDIA_PRESETS.find((p) => p.kind === nextKind);
    if (preset) {
      setTitleLabel(preset.title);
      if (nextKind === 'anime') {
        setIdInput(preset.anilistId || '16498');
        setEpisode(preset.episode || 1);
      } else {
        setIdInput(preset.imdbId || 'tt0816692');
        setSeason(preset.season || 1);
        setEpisode(preset.episode || 1);
      }
    }
  };

  const handleCopyJsonUrl = async () => {
    try {
      await navigator.clipboard.writeText(rawJsonUrl);
      setCopiedJsonUrl(true);
      window.setTimeout(() => setCopiedJsonUrl(false), 1800);
    } catch {
      setCopiedJsonUrl(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1040px] px-4 py-8 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px]">
            Preview Addon Streams
          </h1>
          <p className="mt-1 text-sm text-[#9AA2B1]">
            See the exact stream list Stremio and Nuvio receive from your configured addon URL.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyJsonUrl}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#F1F3F5] cursor-pointer hover:border-[#E5A93C]/60"
          >
            {copiedJsonUrl ? <Check className="h-3.5 w-3.5 text-[#34D399]" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedJsonUrl ? 'Copied JSON URL' : 'Copy Stream JSON URL'}</span>
          </button>
          <a
            href={rawJsonUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#9AA2B1] hover:text-[#F1F3F5]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open JSON</span>
          </a>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-4 space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[220px_minmax(0,1fr)]">
          <div className="grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
            {(
              [
                { id: 'movie', label: 'Movie' },
                { id: 'tv', label: 'TV' },
                { id: 'anime', label: 'Anime' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => handleKindChange(t.id)}
                className={`rounded-md py-2 text-xs font-medium cursor-pointer transition-colors ${
                  kind === t.id ? 'bg-[#E5A93C] text-[#111318]' : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687080]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  kind === 'anime'
                    ? 'Search AniList (e.g. Jujutsu Kaisen)...'
                    : `Search ${kind === 'tv' ? 'TV shows' : 'movies'} via Cinemeta...`
                }
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] py-2 pl-9 pr-3 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
              />
            </div>
            <button
              type="submit"
              disabled={searching || searchQuery.trim().length < 2}
              className="rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954] disabled:opacity-50"
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Search'}
            </button>
          </form>
        </div>

        {(vodResults.length > 0 || animeResults.length > 0) && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4 border-t border-white/[0.06] pt-3">
            {vodResults.map((item) => (
              <button
                key={item.imdbId}
                type="button"
                onClick={() => {
                  setTitleLabel(item.title);
                  setIdInput(item.imdbId);
                  setSeason(1);
                  setEpisode(1);
                  setVodResults([]);
                  setSearchQuery('');
                }}
                className="flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-2 text-left cursor-pointer hover:border-[#E5A93C]/60"
              >
                {item.poster && (
                  <img
                    src={item.poster}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className="h-11 w-8 rounded object-cover shrink-0 bg-[#1A1E26]"
                  />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-[#F1F3F5]">{item.title}</p>
                  <p className="font-mono-tabular text-[11px] text-[#9AA2B1]">
                    {item.year} · {item.imdbId}
                  </p>
                </div>
              </button>
            ))}
            {animeResults.map((item) => (
              <button
                key={item.anilistId}
                type="button"
                onClick={() => {
                  setTitleLabel(item.title);
                  setIdInput(item.anilistId);
                  setEpisode(1);
                  setAnimeResults([]);
                  setSearchQuery('');
                }}
                className="flex items-center gap-2.5 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-2 text-left cursor-pointer hover:border-[#E5A93C]/60"
              >
                {item.poster && (
                  <img
                    src={item.poster}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    className="h-11 w-8 rounded object-cover shrink-0 bg-[#1A1E26]"
                  />
                )}
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-[#F1F3F5]">{item.title}</p>
                  <p className="font-mono-tabular text-[11px] text-[#9AA2B1]">
                    AL {item.anilistId}
                    {item.episodes ? ` · ${item.episodes} ep` : ''}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.06] pt-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#9AA2B1]">
              {kind === 'anime' ? 'AniList ID' : 'IMDb / TMDB'}
            </span>
            <input
              type="text"
              value={idInput}
              onChange={(e) => setIdInput(e.target.value)}
              className="font-mono-tabular w-36 rounded-md border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
            />
          </div>

          {kind === 'tv' && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#9AA2B1]">Season</span>
              <input
                type="number"
                min={1}
                value={season}
                onChange={(e) => setSeason(Math.max(1, Number(e.target.value) || 1))}
                className="font-mono-tabular w-16 rounded-md border border-white/[0.08] bg-[#0B0D11] px-2 py-1.5 text-xs text-[#F1F3F5]"
              />
            </div>
          )}

          {(kind === 'tv' || kind === 'anime') && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-[#9AA2B1]">Episode</span>
              <input
                type="number"
                min={1}
                value={episode}
                onChange={(e) => setEpisode(Math.max(1, Number(e.target.value) || 1))}
                className="font-mono-tabular w-16 rounded-md border border-white/[0.08] bg-[#0B0D11] px-2 py-1.5 text-xs text-[#F1F3F5]"
              />
            </div>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {MEDIA_PRESETS.filter((p) => p.kind === kind).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setTitleLabel(preset.title);
                  setIdInput(kind === 'anime' ? preset.anilistId || '' : preset.imdbId || '');
                  setSeason(preset.season || 1);
                  setEpisode(preset.episode || 1);
                }}
                className="text-xs text-[#9AA2B1] cursor-pointer hover:text-[#E5A93C] whitespace-nowrap"
              >
                {preset.title}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Resolved Header */}
      {preview && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9AA2B1] px-1">
          <span>
            Showing <strong className="text-[#F1F3F5]">{preview.streams.length}</strong> stream(s) for{' '}
            <strong className="text-[#F1F3F5]">{preview.resolvedInfo.title || titleLabel}</strong>
            {preview.resolvedInfo.imdbId && ` · IMDb ${preview.resolvedInfo.imdbId}`}
            {preview.resolvedInfo.tmdbId && ` · TMDB ${preview.resolvedInfo.tmdbId}`}
            {preview.resolvedInfo.anilistId && ` · AniList ${preview.resolvedInfo.anilistId}`}
            {preview.resolvedInfo.malId && ` · MAL ${preview.resolvedInfo.malId}`}
          </span>
          {preview.resolvedInfo.anipmSummary && (
            <span className="font-mono-tabular text-[#E5A93C]">
              AniPM verified: {preview.resolvedInfo.anipmSummary.totalEpisodes ?? '?'} total ·{' '}
              {preview.resolvedInfo.anipmSummary.subEpisodes ?? '?'} sub ·{' '}
              {preview.resolvedInfo.anipmSummary.dubEpisodes ?? '?'} dub
            </span>
          )}
        </div>
      )}

      {/* Stremio/Nuvio Style Stream Cards */}
      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-white/[0.08] bg-[#13161C] py-16 text-sm text-[#9AA2B1]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#E5A93C]" />
          <span>Resolving streams…</span>
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-400/25 bg-red-500/[0.05] p-5 text-sm text-[#FCA5A5]">
          {error}
        </div>
      ) : preview && preview.streams.length === 0 ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-10 text-center text-sm text-[#9AA2B1]">
          No streams returned for this ID with your current enabled servers.
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#13161C] divide-y divide-white/[0.06]">
          {preview?.streams.map((stream, i) => (
            <div
              key={`${stream.name}-${i}`}
              className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-white/[0.02] transition-colors"
            >
              <div className="flex items-start gap-4 min-w-0 flex-1">
                <div className="w-28 shrink-0 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-2 text-center">
                  {stream.name.split('\n').map((line, li) => (
                    <span
                      key={li}
                      className={`block whitespace-nowrap truncate ${
                        li === 0 ? 'text-xs font-semibold text-[#F1F3F5]' : 'font-mono-tabular text-[11px] text-[#E5A93C] mt-0.5'
                      }`}
                    >
                      {line}
                    </span>
                  ))}
                </div>
                <div className="min-w-0 flex-1">
                  {stream.title.split('\n').map((line, li) => (
                    <p
                      key={li}
                      className={`truncate ${
                        li === 0 ? 'text-sm font-medium text-[#F1F3F5]' : 'font-mono-tabular mt-0.5 text-xs text-[#9AA2B1]'
                      }`}
                    >
                      {line}
                    </p>
                  ))}
                  {(stream.meta?.playback || (stream.url ? 'in-app' : 'browser')) === 'in-app' ? (
                    <p className="mt-0.5 text-[11px] font-medium text-[#34D399]">
                      ▶ Plays inside Nuvio/Stremio
                      {stream.meta?.upstreamUrl ? (
                        <span className="font-mono-tabular font-normal text-[#687080]">
                          {' '}· {stream.meta.upstreamUrl}
                        </span>
                      ) : null}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[11px] text-[#E5A93C]">
                      No direct stream found — opens in browser
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {stream.meta?.directEmbedUrl && (
                  <a
                    href={stream.meta.directEmbedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-2 text-xs font-medium text-[#9AA2B1] hover:text-[#F1F3F5] hover:border-white/[0.2]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Direct</span>
                  </a>
                )}
                {stream.meta?.watchUrl && (
                  <button
                    type="button"
                    onClick={() => onLaunchWatch(stream.meta!.watchUrl)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#111318] cursor-pointer hover:bg-[#F0B954]"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Play</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
