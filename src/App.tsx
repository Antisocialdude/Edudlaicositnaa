/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { TopBar } from './components/TopBar';
import { StreamTesterView } from './components/StreamTesterView';
import { ServersConfigView } from './components/ServersConfigView';
import { AnimeLookupView } from './components/AnimeLookupView';
import { PluginFilesView } from './components/PluginFilesView';
import { InstallGuideView } from './components/InstallGuideView';
import {
  DEFAULT_CONFIG,
  DEFAULT_MEDIA,
  MediaSelection,
  PluginConfig,
  QualityOption,
  ServerId,
  getSortedServers,
  resolveEmbedUrl,
} from './shared/nuvioConfig';
import { ServerProbeResult, WorkspaceTab } from './types/probe';

const STORAGE_KEY = 'gurubox-nuvio-config-v1';

function loadSavedConfig(): PluginConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<PluginConfig>;
    if (!parsed || !Array.isArray(parsed.servers)) return DEFAULT_CONFIG;
    const mergedServers = DEFAULT_CONFIG.servers.map((def) => {
      const saved = parsed.servers?.find((s) => s.id === def.id);
      return saved ? { ...def, ...saved } : def;
    });
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      servers: mergedServers,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('tester');
  const [config, setConfig] = useState<PluginConfig>(() => loadSavedConfig());
  const [media, setMedia] = useState<MediaSelection>(DEFAULT_MEDIA);
  const [activeServerId, setActiveServerId] = useState<ServerId>('guru1_bingeapi');
  const [selectedQuality, setSelectedQuality] = useState<QualityOption>(
    () => loadSavedConfig().defaultQuality
  );
  const [probeResults, setProbeResults] = useState<Record<string, ServerProbeResult>>({});
  const [probingAll, setProbingAll] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [syncingHost, setSyncingHost] = useState(false);
  const [lastSyncedLabel, setLastSyncedLabel] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'error' } | null>(null);

  const originUrl =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const showToast = useCallback((message: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ message, tone });
    window.setTimeout(() => {
      setToast((current) => (current?.message === message ? null : current));
    }, 3200);
  }, []);

  // Persist user configuration to localStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore storage quota errors
    }
  }, [config]);

  // Keep live server manifest mirror in sync quietly after edits
  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetch('/api/plugin/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      }).catch(() => {
        // silent background sync
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [config]);

  const handleSyncLiveHost = useCallback(async () => {
    setSyncingHost(true);
    try {
      const res = await fetch('/api/plugin/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setLastSyncedLabel(`Synced at ${now}`);
      showToast('Live manifest endpoints updated.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to sync endpoints.', 'error');
    } finally {
      setSyncingHost(false);
    }
  }, [config, showToast]);

  const handleDownloadZip = useCallback(async () => {
    setDownloadingZip(true);
    try {
      const res = await fetch('/api/plugin/bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `Failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const safeName = config.pluginId.replace(/[^a-z0-9-_]/gi, '-') || 'gurubox';
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeName}-nuvio-plugin.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('Downloaded Nuvio plugin ZIP bundle.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ZIP download failed.', 'error');
    } finally {
      setDownloadingZip(false);
    }
  }, [config, showToast]);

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
    const ordered = getSortedServers(config);
    await Promise.all(
      ordered.map((srv) => {
        const target =
          srv.category === 'anime'
            ? resolveEmbedUrl(srv, { ...media, kind: 'anime' }).url ||
              'https://anipm.pk/embed/ani/16498/1/sub'
            : resolveEmbedUrl(srv, {
                ...media,
                kind: media.kind === 'anime' ? 'movie' : media.kind,
              }).url || `https://${srv.domain}/`;
        return handleProbeServer(srv.id, target);
      })
    );
    setProbingAll(false);
    showToast('Finished checking all configured servers.');
  }, [config, media, handleProbeServer, showToast]);

  const handleUpdateAutoFailover = (seconds: number) => {
    setConfig((prev) => ({ ...prev, autoFailoverSeconds: seconds }));
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0D11] text-[#F1F3F5]">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onDownloadZip={handleDownloadZip}
        downloading={downloadingZip}
      />

      <main className="flex-1">
        {activeTab === 'tester' && (
          <StreamTesterView
            config={config}
            media={media}
            onChangeMedia={setMedia}
            activeServerId={activeServerId}
            onSelectServer={setActiveServerId}
            selectedQuality={selectedQuality}
            onSelectQuality={setSelectedQuality}
            onUpdateAutoFailover={handleUpdateAutoFailover}
            probeResults={probeResults}
            onProbeServer={handleProbeServer}
            onOpenServersTab={() => setActiveTab('servers')}
          />
        )}

        {activeTab === 'servers' && (
          <ServersConfigView
            config={config}
            media={media}
            onChangeConfig={setConfig}
            probeResults={probeResults}
            onProbeAll={handleProbeAll}
            probingAll={probingAll}
            onProbeSingle={handleProbeServer}
          />
        )}

        {activeTab === 'anime' && (
          <AnimeLookupView
            initialAnilistId={media.anilistId}
            onPlayAnime={({ title, anilistId, malId, episode, audio, source }) => {
              setMedia((prev) => ({
                ...prev,
                kind: 'anime',
                title,
                anilistId,
                malId,
                episode,
                animeAudio: audio,
                animeIdSource: source,
              }));
              setActiveServerId('anime_anipm');
              setActiveTab('tester');
            }}
          />
        )}

        {activeTab === 'files' && (
          <PluginFilesView
            config={config}
            originUrl={originUrl}
            onDownloadZip={handleDownloadZip}
          />
        )}

        {activeTab === 'install' && (
          <InstallGuideView
            config={config}
            originUrl={originUrl}
            onSyncLiveHost={handleSyncLiveHost}
            syncingHost={syncingHost}
            lastSyncedLabel={lastSyncedLabel}
            onDownloadZip={handleDownloadZip}
          />
        )}
      </main>

      <footer className="mt-10 border-t border-white/[0.06] py-5">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 text-xs text-[#687080] sm:px-6 lg:px-8">
          <span>
            {config.pluginName} · {config.servers.filter((s) => s.enabled).length} of{' '}
            {config.servers.length} servers enabled
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('files')}
              className="cursor-pointer hover:text-[#F1F3F5] transition-colors"
            >
              Inspect manifest.json
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('install')}
              className="cursor-pointer hover:text-[#F1F3F5] transition-colors"
            >
              Install Guide
            </button>
          </div>
        </div>
      </footer>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-50 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-lg transition-opacity ${
            toast.tone === 'error'
              ? 'border-red-400/30 bg-[#1B1214] text-[#FCA5A5]'
              : 'border-white/[0.12] bg-[#13161C] text-[#F1F3F5]'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
