import { useState } from 'react';
import { Check, Copy, Download, RefreshCw, Loader2, Info } from 'lucide-react';
import { PluginConfig, getSortedServers } from '../shared/nuvioConfig';

interface InstallGuideViewProps {
  config: PluginConfig;
  originUrl: string;
  onSyncLiveHost: () => Promise<void>;
  syncingHost: boolean;
  lastSyncedLabel: string | null;
  onDownloadZip: () => void;
}

export function InstallGuideView({
  config,
  originUrl,
  onSyncLiveHost,
  syncingHost,
  lastSyncedLabel,
  onDownloadZip,
}: InstallGuideViewProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const cleanOrigin = originUrl.replace(/\/$/, '');

  const endpoints = [
    {
      key: 'nuvio-manifest',
      label: 'Nuvio Repository Manifest URL',
      url: `${cleanOrigin}/manifest.json`,
      note: 'Paste into Nuvio → Settings → Developer → Plugin Tester (or Settings → Plugins).',
    },
    {
      key: 'stremio-manifest',
      label: 'Stremio / Nuvio Addon URL',
      url: `${cleanOrigin}/stremio/manifest.json`,
      note: 'Serves ranked externalUrl stream entries for movie, series, and anime IDs.',
    },
    {
      key: 'sample-stream',
      label: 'Sample Movie Stream Endpoint (Interstellar)',
      url: `${cleanOrigin}/stremio/stream/movie/tt0816692.json`,
      note: 'Inspect the live JSON stream list returned in your configured failover order.',
    },
    {
      key: 'anipm-proxy',
      label: 'AniPM Partner API Lookup Proxy',
      url: `${cleanOrigin}/api/anipm/series/16498`,
      note: 'CORS-safe proxy for https://anipm.pk/api/partner/v1/series/{anilistId}.',
    },
  ];

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setCopiedKey(null);
    }
  };

  const ordered = getSortedServers(config).filter((s) => s.enabled);

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px]">
            Install in Nuvio
          </h1>
          <p className="mt-1 text-sm text-[#9AA2B1]">
            Push your plugin configuration to the live endpoint, or download the ZIP bundle to host on GitHub.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSyncLiveHost}
            disabled={syncingHost}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#13161C] px-3.5 py-2 text-xs font-medium text-[#F1F3F5] whitespace-nowrap cursor-pointer hover:border-[#E5A93C]/60"
          >
            {syncingHost ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E5A93C]" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-[#E5A93C]" />
            )}
            <span>Sync Live Endpoint</span>
          </button>
          <button
            type="button"
            onClick={onDownloadZip}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download ZIP</span>
          </button>
        </div>
      </div>

      {lastSyncedLabel && (
        <p className="text-xs text-[#34D399]">
          Live manifest endpoints synced · {lastSyncedLabel}
        </p>
      )}

      {/* Live Endpoints */}
      <div className="rounded-xl border border-white/[0.08] bg-[#13161C] divide-y divide-white/[0.06]">
        {endpoints.map((ep) => (
          <div key={ep.key} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-[#F1F3F5]">{ep.label}</p>
              <p className="font-mono-tabular mt-1 truncate text-xs text-[#E5A93C]">{ep.url}</p>
              <p className="mt-1 text-xs text-[#9AA2B1]">{ep.note}</p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy(ep.key, ep.url)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] px-3 py-2 text-xs font-medium text-[#F1F3F5] shrink-0 cursor-pointer hover:border-[#E5A93C]/60"
            >
              {copiedKey === ep.key ? (
                <Check className="h-3.5 w-3.5 text-[#34D399]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copiedKey === ep.key ? 'Copied' : 'Copy URL'}</span>
            </button>
          </div>
        ))}
      </div>

      {/* Step-by-step */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-3">
          <h2 className="text-base font-semibold text-[#F1F3F5]">01. GitHub Repository Setup</h2>
          <ol className="list-decimal list-inside space-y-2 text-sm text-[#9AA2B1] leading-relaxed">
            <li>
              Click <span className="text-[#F1F3F5] font-medium">Download ZIP</span> and unzip the folder.
            </li>
            <li>
              Create a public GitHub repository and upload <span className="font-mono-tabular text-[#F1F3F5] text-xs">manifest.json</span> and the <span className="font-mono-tabular text-[#F1F3F5] text-xs">providers/</span> folder.
            </li>
            <li>
              Open <span className="font-mono-tabular text-[#F1F3F5] text-xs">manifest.json</span> on GitHub, click <span className="text-[#F1F3F5] font-medium">Raw</span>, and copy the URL.
            </li>
            <li>
              In Nuvio, go to <span className="text-[#F1F3F5] font-medium">Settings → Plugins → Add Repository</span> and paste the raw URL.
            </li>
          </ol>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-3">
          <h2 className="text-base font-semibold text-[#F1F3F5]">02. Quality &amp; Failover Order</h2>
          <p className="text-sm text-[#9AA2B1] leading-relaxed">
            When you open a title in Nuvio, your plugin returns ranked stream choices starting with your default quality (<span className="text-[#F1F3F5] font-medium">{config.defaultQuality}</span>). If a server fails or buffers, back out and pick the next server below it:
          </p>
          <ul className="space-y-1.5 text-xs text-[#F1F3F5] pt-1">
            {ordered.map((srv, i) => (
              <li key={srv.id} className="flex items-center justify-between border-b border-white/[0.05] pb-1.5 last:border-b-0">
                <span>
                  {i + 1}. {srv.shortLabel} — {srv.name}
                </span>
                <span className="font-mono-tabular text-[#9AA2B1]">
                  {srv.domain} · {srv.maxQuality}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Honest technical note */}
      <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 flex items-start gap-3">
        <Info className="h-4 w-4 text-[#E5A93C] shrink-0 mt-0.5" />
        <div className="space-y-1.5 text-xs text-[#9AA2B1] leading-relaxed">
          <p className="font-semibold text-[#F1F3F5]">How embed hosts work inside Nuvio</p>
          <p>
            The six sites configured here (<span className="font-mono-tabular">bingeapi.st</span>, <span className="font-mono-tabular">vidsrc.sh</span>, <span className="font-mono-tabular">vidnext.pro</span>, <span className="font-mono-tabular">vidfast.vc</span>, <span className="font-mono-tabular">player.vidmario.net</span>, and <span className="font-mono-tabular">anipm.pk</span>) return web embed player pages rather than direct <span className="font-mono-tabular">.m3u8</span>/<span className="font-mono-tabular">.mp4</span> files. Every generated provider includes <span className="font-mono-tabular">Referer</span> and <span className="font-mono-tabular">Origin</span> headers, <span className="font-mono-tabular">externalUrl</span> fallback hints, and Hermes-safe Promise chains. If you want native in-player HLS playback without opening WebView, add your own extractor endpoint under <span className="text-[#F1F3F5]">Servers → Optional Direct Resolver URL</span>.
          </p>
        </div>
      </div>
    </div>
  );
}
