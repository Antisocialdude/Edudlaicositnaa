import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRightLeft,
  ExternalLink,
  Loader2,
  RefreshCw,
  SkipForward,
  WifiOff,
} from 'lucide-react';
import {
  AnimeAudio,
  AnimeIdSource,
  MediaSelection,
  ServerId,
  resolveEmbedUrl,
} from '../shared/nuvioConfig';
import {
  AddonConfig,
  buildOrderedServersFromAddonConfig,
} from '../shared/addonConfig';

interface WatchPlayerViewProps {
  config: AddonConfig;
  initialMedia: MediaSelection;
  initialServerId?: ServerId;
  standalone?: boolean;
  onBackToConfigurator: () => void;
}

const TIMER_OPTIONS = [
  { label: 'Off', value: 0 },
  { label: '10s', value: 10 },
  { label: '15s', value: 15 },
  { label: '25s', value: 25 },
];

export function WatchPlayerView({
  config,
  initialMedia,
  initialServerId,
  standalone = false,
  onBackToConfigurator,
}: WatchPlayerViewProps) {
  const [media, setMedia] = useState<MediaSelection>(initialMedia);
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [autoSeconds, setAutoSeconds] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);

  const servers = useMemo(() => {
    const ordered = buildOrderedServersFromAddonConfig(config);
    const matching = ordered.filter((s) =>
      media.kind === 'anime' ? s.category === 'anime' : s.category === 'vod'
    );
    const enabled = matching.filter((s) => s.enabled);
    return enabled.length > 0 ? enabled : matching;
  }, [config, media.kind]);

  const [activeServerId, setActiveServerId] = useState<ServerId>(() => {
    if (initialServerId && servers.some((s) => s.id === initialServerId)) {
      return initialServerId;
    }
    return servers[0]?.id || 'guru1_bingeapi';
  });

  useEffect(() => {
    if (!servers.some((s) => s.id === activeServerId) && servers[0]) {
      setActiveServerId(servers[0].id);
    }
  }, [servers, activeServerId]);

  const activeServer = servers.find((s) => s.id === activeServerId) || servers[0];
  const resolved = activeServer ? resolveEmbedUrl(activeServer, media) : null;

  useEffect(() => {
    setIframeLoaded(false);
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (!resolved?.url || autoSeconds <= 0) {
      setCountdown(null);
      return;
    }
    let left = autoSeconds;
    setCountdown(left);
    timerRef.current = window.setInterval(() => {
      left -= 1;
      if (left <= 0) {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setCountdown(null);
        handleNextServer('Auto-failover timer expired.');
      } else {
        setCountdown(left);
      }
    }, 1000);
    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved?.url, iframeKey, autoSeconds]);

  const handleNextServer = (reason?: string) => {
    if (!activeServer) return;
    if (media.kind === 'anime') {
      // Toggle AniList <-> MAL or Sub <-> Dub
      if (media.animeIdSource === 'ani' && media.malId) {
        setMedia((m) => ({ ...m, animeIdSource: 'mal' }));
        setNotice(reason || 'Switched AniPM to MyAnimeList ID route.');
      } else if (media.animeIdSource === 'mal' && media.anilistId) {
        setMedia((m) => ({ ...m, animeIdSource: 'ani' }));
        setNotice(reason || 'Switched AniPM to AniList ID route.');
      } else {
        const nextAudio: AnimeAudio = media.animeAudio === 'sub' ? 'dub' : 'sub';
        setMedia((m) => ({ ...m, animeAudio: nextAudio }));
        setNotice(`Switched AniPM to ${nextAudio.toUpperCase()}.`);
      }
      setIframeKey((k) => k + 1);
      return;
    }

    setFailedIds((prev) => (prev.includes(activeServer.id) ? prev : [...prev, activeServer.id]));
    const idx = servers.findIndex((s) => s.id === activeServer.id);
    const next = servers[(idx + 1) % servers.length];
    if (next) {
      setActiveServerId(next.id);
      setNotice(
        reason
          ? `${reason} Switched to ${next.name} (${next.domain}).`
          : `Switched from ${activeServer.name} to ${next.name} (${next.domain}).`
      );
      setIframeKey((k) => k + 1);
    }
  };

  return (
    <div className={standalone ? 'min-h-screen flex flex-col bg-[#07080B]' : 'mx-auto max-w-[1280px] px-4 py-6 sm:px-6 lg:px-8 space-y-4'}>
      {/* Player Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 ${
          standalone ? 'border-b border-white/[0.08] bg-[#0B0D11] px-4 py-3 sm:px-6' : ''
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToConfigurator}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#13161C] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] cursor-pointer hover:border-[#E5A93C]/50 whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Addon</span>
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-sm sm:text-base font-semibold text-[#F1F3F5] truncate">
              {media.title || media.imdbId || `AniList ${media.anilistId}`}
            </h1>
            <p className="font-mono-tabular text-[11px] text-[#9AA2B1] truncate">
              {activeServer?.name} · {activeServer?.domain}
              {media.kind === 'tv' ? ` · S${media.season}E${media.episode}` : ''}
              {media.kind === 'anime' ? ` · Ep ${media.episode} · ${media.animeAudio.toUpperCase()}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleNextServer()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-1.5 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954]"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>Next Server</span>
          </button>
          <button
            type="button"
            onClick={() => setIframeKey((k) => k + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#13161C] px-2.5 py-1.5 text-xs text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {resolved?.url && (
            <a
              href={resolved.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#13161C] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] whitespace-nowrap hover:border-[#E5A93C]/50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>Open Direct</span>
            </a>
          )}
        </div>
      </div>

      {/* Video Stage */}
      <div className={standalone ? 'flex-1 flex flex-col' : 'space-y-4'}>
        <div
          className={`relative bg-black overflow-hidden ${
            standalone ? 'flex-1 min-h-[55vh]' : 'aspect-video rounded-xl border border-white/[0.08]'
          }`}
        >
          {resolved?.url ? (
            <>
              <iframe
                key={`${resolved.url}-${iframeKey}`}
                src={resolved.url}
                title={`${activeServer?.name || 'Stream'} player`}
                className={standalone ? 'h-full min-h-[55vh] w-full border-0' : 'h-full w-full border-0'}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
                referrerPolicy="origin"
                onLoad={() => {
                  setIframeLoaded(true);
                  if (timerRef.current) {
                    window.clearInterval(timerRef.current);
                    timerRef.current = null;
                  }
                  setCountdown(null);
                }}
              />
              {!iframeLoaded && (
                <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 py-3 text-xs text-[#F1F3F5]">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
                    <span>Loading {activeServer?.domain}</span>
                  </span>
                  {countdown !== null && (
                    <span className="font-mono-tabular text-[#E5A93C]">Switching in {countdown}s</span>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-6 text-center">
              <WifiOff className="h-8 w-8 text-[#687080]" />
              <p className="mt-3 text-sm font-medium text-[#F1F3F5]">
                {resolved?.missingReason || 'Could not build embed URL'}
              </p>
              <button
                type="button"
                onClick={() => handleNextServer('Missing required ID.')}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] cursor-pointer hover:bg-[#F0B954]"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Try Next Server</span>
              </button>
            </div>
          )}
        </div>

        {/* Bottom Switcher Bar */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            standalone
              ? 'border-t border-white/[0.08] bg-[#0B0D11] px-4 py-3 sm:px-6'
              : 'rounded-xl border border-white/[0.08] bg-[#13161C] px-4 py-3'
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            {servers.map((srv) => {
              const isActive = srv.id === activeServer?.id;
              const isFailed = failedIds.includes(srv.id);
              return (
                <button
                  key={srv.id}
                  type="button"
                  onClick={() => {
                    setActiveServerId(srv.id);
                    setNotice(null);
                    setIframeKey((k) => k + 1);
                  }}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    isActive
                      ? 'border-[#E5A93C] bg-[#E5A93C]/[0.14] text-[#F1F3F5]'
                      : isFailed
                        ? 'border-red-400/30 bg-red-500/[0.06] text-[#9AA2B1]'
                        : 'border-white/[0.08] bg-[#0B0D11] text-[#9AA2B1] hover:text-[#F1F3F5]'
                  }`}
                >
                  {srv.name}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {media.kind === 'anime' && (
              <>
                <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                  {(['sub', 'dub'] as const).map((track) => (
                    <button
                      key={track}
                      type="button"
                      onClick={() => {
                        setMedia((m) => ({ ...m, animeAudio: track }));
                        setIframeKey((k) => k + 1);
                      }}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                        media.animeAudio === track
                          ? 'bg-[#E5A93C] text-[#111318]'
                          : 'text-[#9AA2B1]'
                      }`}
                    >
                      {track.toUpperCase()}
                    </button>
                  ))}
                </div>
                {media.anilistId && media.malId && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextSrc: AnimeIdSource = media.animeIdSource === 'ani' ? 'mal' : 'ani';
                      setMedia((m) => ({ ...m, animeIdSource: nextSrc }));
                      setIframeKey((k) => k + 1);
                    }}
                    className="inline-flex items-center gap-1 text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5]"
                  >
                    <ArrowRightLeft className="h-3 w-3 text-[#E5A93C]" />
                    <span>{media.animeIdSource === 'ani' ? 'AniList' : 'MAL'}</span>
                  </button>
                )}
              </>
            )}

            <div className="flex items-center gap-1.5">
              <span className="text-[#9AA2B1]">Auto-switch:</span>
              {TIMER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAutoSeconds(opt.value)}
                  className={`rounded px-2 py-1 text-xs tabular-nums cursor-pointer ${
                    autoSeconds === opt.value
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

        {notice && (
          <p className={`text-xs text-[#E5A93C] ${standalone ? 'bg-[#0B0D11] px-6 pb-3' : 'px-1'}`}>
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
