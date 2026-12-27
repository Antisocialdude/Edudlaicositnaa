/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AddonTab, TopBar } from './components/TopBar';
import { AddonConfiguratorView } from './components/AddonConfiguratorView';
import { AddonPreviewView } from './components/AddonPreviewView';
import { WatchPlayerView } from './components/WatchPlayerView';
import {
  AnimeAudio,
  AnimeIdSource,
  DEFAULT_MEDIA,
  MediaKind,
  MediaSelection,
  ServerId,
} from './shared/nuvioConfig';
import {
  AddonConfig,
  DEFAULT_ADDON_CONFIG,
  buildOrderedServersFromAddonConfig,
  decodeAddonConfig,
  encodeAddonConfig,
} from './shared/addonConfig';
import { ServerProbeResult } from './types/probe';

const STORAGE_KEY = 'gurubox-addon-config-v2';

function parseInitialRoute(): {
  isStandaloneWatch: boolean;
  initialConfig: AddonConfig;
  initialMedia: MediaSelection;
  initialServerId?: ServerId;
} {
  if (typeof window === 'undefined') {
    return {
      isStandaloneWatch: false,
      initialConfig: DEFAULT_ADDON_CONFIG,
      initialMedia: DEFAULT_MEDIA,
    };
  }

  const pathname = window.location.pathname;
  const search = new URLSearchParams(window.location.search);

  // Standalone /watch route launched from Stremio or Nuvio stream clicks
  if (pathname === '/watch' || pathname.startsWith('/watch/')) {
    const rawC = search.get('c');
    const cfg = decodeAddonConfig(rawC);
    const rawType = search.get('type');
    const kind: MediaKind =
      rawType === 'anime' ? 'anime' : rawType === 'tv' || rawType === 'series' ? 'tv' : 'movie';
    const media: MediaSelection = {
      kind,
      title: search.get('title') || '',
      imdbId: search.get('imdb') || '',
      tmdbId: search.get('tmdb') || '',
      season: Math.max(1, Number(search.get('s')) || 1),
      episode: Math.max(1, Number(search.get('ep')) || 1),
      anilistId: search.get('ani') || '',
      malId: search.get('mal') || '',
      animeAudio: (search.get('audio') === 'dub' ? 'dub' : 'sub') as AnimeAudio,
      animeIdSource: (search.get('src') === 'mal' ? 'mal' : 'ani') as AnimeIdSource,
      preferredVideoId: cfg.videoIdPref,
    };
    const startId = search.get('start') as ServerId | null;
    return {
      isStandaloneWatch: true,
      initialConfig: cfg,
      initialMedia: media,
      initialServerId: startId || undefined,
    };
  }

  // /:config/configure route opened when clicking the gear icon inside Stremio/Nuvio
  const cfgMatch = pathname.match(/^\/([^/]+)\/configure\/?$/);
  if (cfgMatch && cfgMatch[1] && cfgMatch[1] !== 'api') {
    return {
      isStandaloneWatch: false,
      initialConfig: decodeAddonConfig(decodeURIComponent(cfgMatch[1])),
      initialMedia: DEFAULT_MEDIA,
    };
  }

  // Restore last local configurator state
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      return {
        isStandaloneWatch: false,
        initialConfig: decodeAddonConfig(saved),
        initialMedia: DEFAULT_MEDIA,
      };
    }
  } catch {
    // ignore storage errors
  }

  return {
    isStandaloneWatch: false,
    initialConfig: DEFAULT_ADDON_CONFIG,
    initialMedia: DEFAULT_MEDIA,
  };
}

export default function App() {
  const initial = useMemo(() => parseInitialRoute(), []);
  const [standaloneWatch, setStandaloneWatch] = useState(initial.isStandaloneWatch);
  const [activeTab, setActiveTab] = useState<AddonTab>('configure');
  const [config, setConfig] = useState<AddonConfig>(initial.initialConfig);
  const [watchMedia, setWatchMedia] = useState<MediaSelection>(initial.initialMedia);
  const [watchStartServer, setWatchStartServer] = useState<ServerId | undefined>(
    initial.initialServerId
  );

  const [probeResults, setProbeResults] = useState<Record<string, ServerProbeResult>>({});
  const [probingAll, setProbingAll] = useState(false);

  const originUrl =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const encodedConfig = useMemo(() => encodeAddonConfig(config), [config]);

  const manifestUrl = `${originUrl.replace(/\/$/, '')}/${encodedConfig}/manifest.json`;
  const stremioInstallUrl = manifestUrl.replace(/^https?:\/\//i, 'stremio://');

  // Persist locally
  useEffect(() => {
    if (standaloneWatch) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, encodedConfig);
    } catch {
      // ignore storage errors
    }
  }, [encodedConfig, standaloneWatch]);

  const handleProbeServer = useCallback(async (serverId: ServerId, url: string) => {
    setProbeResults((prev) => ({
      ...prev,
      [serverId]: { serverId, url, checking: true },
    }));
    try {
      const res = await fetch(`/api/check-server?url=${encodeURIComponent(url)}`);
      const data = await res.json();
      setProbeResults((prev) => ({
        ...prev,
        [serverId]: {
          serverId,
          url,
          checking: false,
          ok: Boolean(data.ok),
          status: data.status,
          latencyMs: data.latencyMs,
          xFrameOptions: data.xFrameOptions,
          frameAncestors: data.frameAncestors,
          blocksEmbed: Boolean(data.blocksEmbed),
          error: data.error,
          checkedAt: Date.now(),
        },
      }));
    } catch (err) {
      setProbeResults((prev) => ({
        ...prev,
        [serverId]: {
          serverId,
          url,
          checking: false,
          ok: false,
          error: err instanceof Error ? err.message : 'Probe error',
          checkedAt: Date.now(),
        },
      }));
    }
  }, []);

  const handleProbeAll = useCallback(async () => {
    setProbingAll(true);
    const servers = buildOrderedServersFromAddonConfig(config);
    await Promise.all(
      servers.map((srv) => {
        const target =
          srv.id === 'anime_anipm'
            ? 'https://anipm.pk/api/partner/v1/series/16498'
            : srv.id === 'guru1_bingeapi'
              ? `https://bingeapi.st/embed/movie/tt0816692?color=${config.bingeColor || 'e5a93c'}`
              : srv.id === 'guru2_vidsrc'
                ? 'https://vidsrc.sh/embed/movie/tt0816692'
                : srv.id === 'guru3_vidnext'
                  ? 'https://vidnext.pro/movie/tt0816692'
                  : srv.id === 'guru4_vidfast'
                    ? `https://vidfast.vc/movie/tt0816692?autoPlay=${config.vidfastAutoPlay ? 'true' : 'false'}&theme=${config.vidfastTheme || 'ffffff'}`
                    : 'https://player.vidmario.net/embed/movie/tt0816692';
        return handleProbeServer(srv.id, target);
      })
    );
    setProbingAll(false);
  }, [config, handleProbeServer]);

  const handleLaunchWatchFromPreview = (watchUrl: string) => {
    try {
      const parsed = new URL(watchUrl, originUrl);
      const q = parsed.searchParams;
      const rawType = q.get('type');
      const kind: MediaKind =
        rawType === 'anime' ? 'anime' : rawType === 'tv' || rawType === 'series' ? 'tv' : 'movie';
      setWatchMedia({
        kind,
        title: q.get('title') || '',
        imdbId: q.get('imdb') || '',
        tmdbId: q.get('tmdb') || '',
        season: Math.max(1, Number(q.get('s')) || 1),
        episode: Math.max(1, Number(q.get('ep')) || 1),
        anilistId: q.get('ani') || '',
        malId: q.get('mal') || '',
        animeAudio: (q.get('audio') === 'dub' ? 'dub' : 'sub') as AnimeAudio,
        animeIdSource: (q.get('src') === 'mal' ? 'mal' : 'ani') as AnimeIdSource,
        preferredVideoId: config.videoIdPref,
      });
      const start = q.get('start') as ServerId | null;
      setWatchStartServer(start || undefined);
      setActiveTab('watch');
    } catch {
      setActiveTab('watch');
    }
  };

  // Dedicated standalone full-screen player when opened via /watch?c=... from Nuvio or Stremio
  if (standaloneWatch) {
    return (
      <WatchPlayerView
        config={config}
        initialMedia={watchMedia}
        initialServerId={watchStartServer}
        standalone
        onBackToConfigurator={() => {
          window.history.pushState({}, '', `/${encodedConfig}/configure`);
          setStandaloneWatch(false);
          setActiveTab('configure');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0D11] text-[#F1F3F5]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        stremioInstallUrl={stremioInstallUrl}
      />

      <main className="flex-1">
        {activeTab === 'configure' && (
          <AddonConfiguratorView
            config={config}
            onChangeConfig={setConfig}
            encodedConfig={encodedConfig}
            manifestUrl={manifestUrl}
            stremioInstallUrl={stremioInstallUrl}
            probeResults={probeResults}
            probingAll={probingAll}
            onProbeAll={handleProbeAll}
            onProbeSingle={handleProbeServer}
            onOpenPreview={() => setActiveTab('preview')}
            onOpenPlayer={() => setActiveTab('watch')}
          />
        )}

        {activeTab === 'preview' && (
          <AddonPreviewView
            encodedConfig={encodedConfig}
            originUrl={originUrl}
            onLaunchWatch={handleLaunchWatchFromPreview}
          />
        )}

        {activeTab === 'watch' && (
          <WatchPlayerView
            config={config}
            initialMedia={watchMedia}
            initialServerId={watchStartServer}
            onBackToConfigurator={() => setActiveTab('configure')}
          />
        )}
      </main>

      <footer className="mt-10 border-t border-white/[0.06] py-5">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-4 px-4 text-xs text-[#687080] sm:px-6 lg:px-8">
          <span>GuruBox Addon · Compatible with Nuvio &amp; Stremio</span>
          <a
            href={manifestUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono-tabular hover:text-[#F1F3F5] transition-colors"
          >
            /{encodedConfig.slice(0, 14)}…/manifest.json
          </a>
        </div>
      </footer>
    </div>
  );
}
