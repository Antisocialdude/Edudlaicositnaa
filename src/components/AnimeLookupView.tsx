import { useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  Search,
} from 'lucide-react';
import { AniListSearchResult, AniPmApiResponse } from '../types/probe';
import { AnimeAudio, AnimeIdSource, MEDIA_PRESETS } from '../shared/nuvioConfig';

interface AnimeLookupViewProps {
  initialAnilistId: string;
  onPlayAnime: (params: {
    title: string;
    anilistId: string;
    malId: string;
    episode: number;
    audio: AnimeAudio;
    source: AnimeIdSource;
  }) => void;
}

export function AnimeLookupView({ initialAnilistId, onPlayAnime }: AnimeLookupViewProps) {
  const [anilistId, setAnilistId] = useState(initialAnilistId || '16498');
  const [malId, setMalId] = useState('16498');
  const [selectedTitle, setSelectedTitle] = useState('Attack on Titan');
  const [episode, setEpisode] = useState(1);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [apiResponse, setApiResponse] = useState<AniPmApiResponse | null>(null);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<AniListSearchResult[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);

  const animePresets = MEDIA_PRESETS.filter((p) => p.kind === 'anime');
  const partnerEndpoint = `https://anipm.pk/api/partner/v1/series/${anilistId.trim() || '{anilistId}'}`;

  const runPartnerLookup = async (idToFetch: string) => {
    const clean = idToFetch.trim();
    if (!/^\d+$/.test(clean)) return;
    setLoadingLookup(true);
    try {
      const res = await fetch(`/api/anipm/series/${encodeURIComponent(clean)}`);
      const data = (await res.json()) as AniPmApiResponse;
      setApiResponse(data);
    } catch (err) {
      setApiResponse({
        ok: false,
        status: 0,
        latencyMs: 0,
        endpoint: `https://anipm.pk/api/partner/v1/series/${clean}`,
        data: null,
        error: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setLoadingLookup(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim().length < 2) return;
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(`/api/anilist/search?q=${encodeURIComponent(searchQuery.trim())}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Search failed');
      setSearchResults(data.results || []);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const handleCopyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(partnerEndpoint);
      setCopiedEndpoint(true);
      window.setTimeout(() => setCopiedEndpoint(false), 1800);
    } catch {
      setCopiedEndpoint(false);
    }
  };

  const aniSubUrl = `https://anipm.pk/embed/ani/${anilistId || '16498'}/${episode}/sub`;
  const aniDubUrl = `https://anipm.pk/embed/ani/${anilistId || '16498'}/${episode}/dub`;
  const malSubUrl = malId ? `https://anipm.pk/embed/mal/${malId}/${episode}/sub` : null;
  const malDubUrl = malId ? `https://anipm.pk/embed/mal/${malId}/${episode}/dub` : null;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px]">
          Anime Lookup (AniPM)
        </h1>
        <p className="mt-1 text-sm text-[#9AA2B1]">
          Search AniList for anime IDs, query the live AniPM Partner API for episode and dub data, and jump straight into playback.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_minmax(0,1fr)] items-start">
        {/* Search + Presets Column */}
        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-5">
          <form onSubmit={handleSearch} className="space-y-2">
            <label htmlFor="ani-search-box" className="block text-xs font-medium text-[#9AA2B1]">
              Search AniList Database
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#687080]" />
                <input
                  id="ani-search-box"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="e.g. Demon Slayer, One Piece"
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] py-2 pl-8 pr-3 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                />
              </div>
              <button
                type="submit"
                disabled={searching || searchQuery.trim().length < 2}
                className="rounded-lg bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954] disabled:opacity-50"
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Search'}
              </button>
            </div>
          </form>

          {searchError && <p className="text-xs text-[#F87171]">{searchError}</p>}

          {searchResults.length > 0 && (
            <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0D11]">
              {searchResults.map((item) => (
                <button
                  key={item.anilistId}
                  type="button"
                  onClick={() => {
                    setSelectedTitle(item.title);
                    setAnilistId(item.anilistId);
                    setMalId(item.malId);
                    setEpisode(1);
                    runPartnerLookup(item.anilistId);
                  }}
                  className="flex w-full items-center gap-3 p-2.5 text-left cursor-pointer hover:bg-white/[0.05] transition-colors"
                >
                  {item.poster ? (
                    <img
                      src={item.poster}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      className="h-12 w-8 rounded object-cover shrink-0 bg-[#1A1E26]"
                    />
                  ) : (
                    <div className="h-12 w-8 rounded bg-[#1A1E26] shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[#F1F3F5]">{item.title}</p>
                    <p className="font-mono-tabular mt-0.5 text-[11px] text-[#9AA2B1]">
                      AniList {item.anilistId}
                      {item.malId ? ` · MAL ${item.malId}` : ''}
                    </p>
                    <p className="text-[11px] text-[#687080]">
                      {item.format} {item.year ? `· ${item.year}` : ''} {item.episodes ? `· ${item.episodes} eps` : ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="border-t border-white/[0.06] pt-4 space-y-2">
            <p className="text-xs font-medium text-[#9AA2B1]">Popular Presets</p>
            {animePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setSelectedTitle(preset.title);
                  setAnilistId(preset.anilistId || '');
                  setMalId(preset.malId || '');
                  setEpisode(preset.episode || 1);
                  if (preset.anilistId) runPartnerLookup(preset.anilistId);
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs cursor-pointer hover:bg-white/[0.05] transition-colors"
              >
                <span className="font-medium text-[#F1F3F5]">{preset.title}</span>
                <span className="font-mono-tabular text-[11px] text-[#9AA2B1]">
                  AL {preset.anilistId}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Partner API Inspector + Embed Links */}
        <div className="space-y-5 min-w-0">
          <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#F1F3F5]">{selectedTitle}</h2>
                <p className="font-mono-tabular mt-0.5 text-xs text-[#9AA2B1]">{partnerEndpoint}</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyEndpoint}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-2 text-xs font-medium text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5]"
                >
                  {copiedEndpoint ? <Check className="h-3.5 w-3.5 text-[#34D399]" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedEndpoint ? 'Copied' : 'Copy API URL'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => runPartnerLookup(anilistId)}
                  disabled={loadingLookup || !/^\d+$/.test(anilistId.trim())}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] cursor-pointer hover:bg-[#F0B954] disabled:opacity-50"
                >
                  {loadingLookup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Query Partner API</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="lookup-ani" className="mb-1 block text-[11px] text-[#9AA2B1]">
                  AniList ID
                </label>
                <input
                  id="lookup-ani"
                  type="text"
                  value={anilistId}
                  onChange={(e) => setAnilistId(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                />
              </div>
              <div>
                <label htmlFor="lookup-mal" className="mb-1 block text-[11px] text-[#9AA2B1]">
                  MyAnimeList ID
                </label>
                <input
                  id="lookup-mal"
                  type="text"
                  value={malId}
                  onChange={(e) => setMalId(e.target.value)}
                  className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                />
              </div>
              <div>
                <label htmlFor="lookup-ep" className="mb-1 block text-[11px] text-[#9AA2B1]">
                  Episode
                </label>
                <input
                  id="lookup-ep"
                  type="number"
                  min={1}
                  value={episode}
                  onChange={(e) => setEpisode(Math.max(1, Number(e.target.value) || 1))}
                  className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
                />
              </div>
            </div>

            {/* Direct Launch Matrix */}
            <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0D11]">
              {[
                { label: 'AniList · SUB', url: aniSubUrl, source: 'ani' as AnimeIdSource, audio: 'sub' as AnimeAudio },
                { label: 'AniList · DUB', url: aniDubUrl, source: 'ani' as AnimeIdSource, audio: 'dub' as AnimeAudio },
                ...(malSubUrl
                  ? [{ label: 'MyAnimeList · SUB', url: malSubUrl, source: 'mal' as AnimeIdSource, audio: 'sub' as AnimeAudio }]
                  : []),
                ...(malDubUrl
                  ? [{ label: 'MyAnimeList · DUB', url: malDubUrl, source: 'mal' as AnimeIdSource, audio: 'dub' as AnimeAudio }]
                  : []),
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-semibold text-[#F1F3F5]">{row.label}</span>
                    <p className="font-mono-tabular truncate text-[11px] text-[#9AA2B1]">{row.url}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={row.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs text-[#9AA2B1] hover:text-[#F1F3F5]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>Open</span>
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        onPlayAnime({
                          title: selectedTitle,
                          anilistId,
                          malId,
                          episode,
                          audio: row.audio,
                          source: row.source,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-[#E5A93C] px-2.5 py-1.5 text-xs font-semibold text-[#111318] cursor-pointer hover:bg-[#F0B954]"
                    >
                      <Play className="h-3 w-3" />
                      <span>Play</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Live Partner API Response Box */}
          <div className="rounded-xl border border-white/[0.08] bg-[#13161C] overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3">
              <span className="text-xs font-semibold text-[#F1F3F5]">Partner API Response</span>
              {apiResponse && (
                <span className="font-mono-tabular text-xs text-[#9AA2B1]">
                  {apiResponse.status ? `HTTP ${apiResponse.status}` : 'Error'} · {apiResponse.latencyMs}ms
                </span>
              )}
            </div>
            <div className="p-4">
              {!apiResponse ? (
                <p className="text-xs text-[#9AA2B1]">
                  Click <span className="text-[#F1F3F5] font-medium">Query Partner API</span> to fetch live episode and dub availability from <span className="font-mono-tabular">anipm.pk/api/partner/v1/series/&#123;anilistId&#125;</span>.
                </p>
              ) : apiResponse.data ? (
                <pre className="font-mono-tabular max-h-96 overflow-auto rounded-lg bg-[#0B0D11] p-4 text-xs leading-relaxed text-[#E2E6EC]">
                  {JSON.stringify(apiResponse.data, null, 2)}
                </pre>
              ) : (
                <div className="rounded-lg border border-red-400/20 bg-red-500/[0.05] p-3.5 text-xs text-[#FCA5A5]">
                  <p className="font-medium">
                    {apiResponse.error || `Partner API returned HTTP ${apiResponse.status}`}
                  </p>
                  {apiResponse.rawPreview && (
                    <pre className="font-mono-tabular mt-2 overflow-auto text-[11px] text-[#9AA2B1]">
                      {apiResponse.rawPreview}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
