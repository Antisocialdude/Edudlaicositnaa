import { useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Info,
  Loader2,
  Play,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  ALL_QUALITIES,
  QualityOption,
  ServerId,
} from '../shared/nuvioConfig';
import {
  AddonConfig,
  DEFAULT_ADDON_CONFIG,
  buildOrderedServersFromAddonConfig,
} from '../shared/addonConfig';
import { ServerProbeResult } from '../types/probe';

interface AddonConfiguratorViewProps {
  config: AddonConfig;
  onChangeConfig: (next: AddonConfig) => void;
  encodedConfig: string;
  manifestUrl: string;
  stremioInstallUrl: string;
  probeResults: Record<string, ServerProbeResult>;
  probingAll: boolean;
  onProbeAll: () => void;
  onProbeSingle: (serverId: ServerId, url: string) => void;
  onOpenPreview: () => void;
  onOpenPlayer: () => void;
}

export function AddonConfiguratorView({
  config,
  onChangeConfig,
  manifestUrl,
  stremioInstallUrl,
  probeResults,
  probingAll,
  onProbeAll,
  onProbeSingle,
  onOpenPreview,
  onOpenPlayer,
}: AddonConfiguratorViewProps) {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const orderedServers = buildOrderedServersFromAddonConfig(config);

  const handleCopyManifest = async () => {
    try {
      await navigator.clipboard.writeText(manifestUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setCopiedUrl(false);
    }
  };

  const toggleServer = (id: ServerId) => {
    const isOn = config.enabled.includes(id);
    if (isOn && config.enabled.length === 1) return; // keep at least 1 server active
    const nextEnabled = isOn
      ? config.enabled.filter((s) => s !== id)
      : [...config.enabled, id];
    onChangeConfig({ ...config, enabled: nextEnabled });
  };

  const moveServer = (id: ServerId, direction: -1 | 1) => {
    const nextOrder = [...config.order];
    const idx = nextOrder.indexOf(id);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= nextOrder.length) return;
    [nextOrder[idx], nextOrder[target]] = [nextOrder[target], nextOrder[idx]];
    onChangeConfig({ ...config, order: nextOrder });
  };

  const toggleQuality = (q: QualityOption) => {
    const exists = config.qualities.includes(q);
    if (exists && config.qualities.length === 1) return;
    const nextQualities = exists
      ? config.qualities.filter((item) => item !== q)
      : [...config.qualities, q];
    const nextDefault = nextQualities.includes(config.defaultQuality)
      ? config.defaultQuality
      : nextQualities[0];
    onChangeConfig({ ...config, qualities: nextQualities, defaultQuality: nextDefault });
  };

  const enabledCount = config.enabled.length;

  return (
    <div className="mx-auto max-w-[920px] px-4 py-10 sm:px-6 lg:px-8 space-y-10">
      {/* Hero + Stateless Install Bar (PenguPlay-style) */}
      <section className="text-center space-y-5">
        <div className="space-y-3">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[42px] sm:leading-[1.12] text-balance">
            Your multi-server addon for Nuvio and Stremio
          </h1>
          <p className="mx-auto max-w-[60ch] text-sm leading-relaxed text-[#9AA2B1] sm:text-[15px]">
            Pick your servers, quality options, and failover order below. Every change updates your personal manifest URL—no database, no account, and ready to install in one click.
          </p>
        </div>

        {/* Live Manifest Install Box */}
        <div className="mx-auto max-w-[780px] rounded-xl border border-white/[0.1] bg-[#13161C] p-3.5 text-left space-y-3">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3.5 py-2.5">
              <span className="font-mono-tabular block truncate text-xs text-[#E5A93C]">
                {manifestUrl}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopyManifest}
                className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#1A1E26] px-4 py-2.5 text-xs font-semibold text-[#F1F3F5] whitespace-nowrap cursor-pointer transition-colors hover:border-[#E5A93C]/60"
              >
                {copiedUrl ? (
                  <Check className="h-3.5 w-3.5 text-[#34D399]" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedUrl ? 'Copied for Nuvio' : 'Copy for Nuvio'}</span>
              </button>
              <a
                href={stremioInstallUrl}
                className="inline-flex flex-1 sm:flex-initial items-center justify-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2.5 text-xs font-semibold text-[#111318] whitespace-nowrap transition-colors hover:bg-[#F0B954]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Install in Stremio</span>
              </a>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-[#9AA2B1]">
            <span className="tabular-nums">
              {enabledCount} of {orderedServers.length} servers active ·{' '}
              {config.playbackMode === 'inapp'
                ? 'In-app playback'
                : config.playbackMode === 'failover'
                  ? 'In-app + failover page'
                  : 'In-app + embed fallback'}
            </span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={onOpenPreview}
                className="cursor-pointer text-[#F1F3F5] hover:text-[#E5A93C] transition-colors whitespace-nowrap"
              >
                Preview streams
              </button>
              <button
                type="button"
                onClick={onOpenPlayer}
                className="inline-flex items-center gap-1 cursor-pointer text-[#F1F3F5] hover:text-[#E5A93C] transition-colors whitespace-nowrap"
              >
                <Play className="h-3 w-3" />
                <span>Open player</span>
              </button>
              <a
                href={manifestUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-[#F1F3F5] transition-colors whitespace-nowrap"
              >
                View JSON
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 01. Servers & Failover Order */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F1F3F5]">
              01. Servers &amp; Failover Order
            </h2>
            <p className="mt-0.5 text-xs text-[#9AA2B1]">
              Toggle which hosts are included and reorder priority from first choice to fallback.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangeConfig({ ...DEFAULT_ADDON_CONFIG })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-1.5 text-xs font-medium text-[#9AA2B1] whitespace-nowrap cursor-pointer hover:text-[#F1F3F5]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
            <button
              type="button"
              onClick={onProbeAll}
              disabled={probingAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#13161C] px-3 py-1.5 text-xs font-medium text-[#F1F3F5] whitespace-nowrap cursor-pointer hover:border-[#E5A93C]/50 disabled:opacity-50"
            >
              {probingAll ? (
                <Loader2 className="h-3 w-3 animate-spin text-[#E5A93C]" />
              ) : (
                <Activity className="h-3 w-3 text-[#E5A93C]" />
              )}
              <span>Check Servers</span>
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#13161C] divide-y divide-white/[0.06]">
          {orderedServers.map((srv, idx) => {
            const probe = probeResults[srv.id];
            const probeTarget =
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

            return (
              <div
                key={srv.id}
                className={`flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-5 transition-opacity ${
                  srv.enabled ? 'opacity-100' : 'opacity-55'
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <span className="font-mono-tabular w-5 text-xs text-[#687080] shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>

                  <label className="relative inline-flex cursor-pointer items-center shrink-0">
                    <input
                      type="checkbox"
                      checked={srv.enabled}
                      onChange={() => toggleServer(srv.id)}
                      aria-label={`Toggle ${srv.name}`}
                      className="sr-only peer"
                    />
                    <span className="h-5 w-9 rounded-full bg-white/[0.12] transition-colors peer-checked:bg-[#E5A93C] after:content-[''] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
                  </label>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-sm font-semibold text-[#F1F3F5]">
                        {srv.name}
                      </span>
                      <span className="font-mono-tabular text-xs text-[#9AA2B1]">
                        {srv.domain}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[#9AA2B1] flex flex-wrap items-center gap-1.5">
                      <span>{srv.category === 'anime' ? 'Anime' : 'Movies · TV'}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {[
                          srv.acceptsImdb ? 'IMDb' : null,
                          srv.acceptsTmdb ? 'TMDB' : null,
                          srv.acceptsAnilist ? 'AniList' : null,
                          srv.acceptsMal ? 'MAL' : null,
                        ]
                          .filter(Boolean)
                          .join(' / ')}
                      </span>
                      {srv.category === 'anime' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Partner API lookup</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  {probe ? (
                    probe.checking ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-[#9AA2B1]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>Checking</span>
                      </span>
                    ) : probe.ok ? (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-xs text-[#34D399]">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>
                          {probe.status} · {probe.latencyMs}ms
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-xs text-[#F87171]">
                        <XCircle className="h-3.5 w-3.5" />
                        <span>
                          {probe.status ? probe.status : 'Err'} · {probe.latencyMs}ms
                        </span>
                      </span>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => onProbeSingle(srv.id, probeTarget)}
                      className="text-xs text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] whitespace-nowrap"
                    >
                      Check
                    </button>
                  )}

                  <div className="flex items-center rounded-md border border-white/[0.08] bg-[#0B0D11]">
                    <button
                      type="button"
                      onClick={() => moveServer(srv.id, -1)}
                      disabled={idx === 0}
                      aria-label={`Move ${srv.name} up`}
                      className="p-1.5 text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveServer(srv.id, 1)}
                      disabled={idx === orderedServers.length - 1}
                      aria-label={`Move ${srv.name} down`}
                      className="border-l border-white/[0.08] p-1.5 text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 02. Stream Preferences */}
      <section className="space-y-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#F1F3F5]">
            02. Quality &amp; Playback Options
          </h2>
          <p className="mt-0.5 text-xs text-[#9AA2B1]">
            Customize how streams appear and open inside Nuvio and Stremio.
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-6">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {/* Playback Mode */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-[#9AA2B1]">Stream Link Mode</span>
              <div className="grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                {(
                  [
                    { id: 'inapp', label: 'In-App Playback' },
                    { id: 'failover', label: 'Failover Player' },
                    { id: 'direct', label: 'Embed Link' },
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => onChangeConfig({ ...config, playbackMode: mode.id })}
                    className={`rounded-md py-2 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                      config.playbackMode === mode.id
                        ? 'bg-[#E5A93C] text-[#111318]'
                        : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-[#687080] leading-relaxed">
                {config.playbackMode === 'inapp'
                  ? 'Streams play inside Nuvio/Stremio’s own player: built-in .m3u8 extractors (AniPM session API, VidFast token chain, VidSrc data API) resolve each provider’s direct HLS link, proxied with its Referer as a playable .m3u8 URL. If a provider still can’t be resolved, that stream opens the provider’s own player in your browser — never this website — and is labelled as such.'
                  : config.playbackMode === 'failover'
                    ? 'Same in-app playback first. Only if a provider’s direct stream can’t be extracted does the click open our hosted failover page, with 1-click switching across all enabled servers.'
                    : 'Same in-app playback first. Only if a provider’s direct stream can’t be extracted does the click open the raw provider embed page in your browser.'}
              </p>
            </div>

            {/* Enabled Content Types */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-[#9AA2B1]">Catalog Types</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { key: 'includeMovies', label: 'Movies' },
                    { key: 'includeSeries', label: 'TV Shows' },
                    { key: 'includeAnime', label: 'Anime' },
                  ] as const
                ).map((item) => {
                  const active = config[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onChangeConfig({ ...config, [item.key]: !active })}
                      className={`rounded-lg border py-2 text-xs font-medium cursor-pointer transition-colors ${
                        active
                          ? 'border-[#E5A93C] bg-[#E5A93C]/[0.12] text-[#F1F3F5]'
                          : 'border-white/[0.08] bg-[#0B0D11] text-[#9AA2B1] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-[#687080]">
                Supports IMDb (<span className="font-mono-tabular">tt</span>), TMDB, Kitsu, AniList, and MAL IDs automatically.
              </p>
            </div>
          </div>

          <div className="border-t border-white/[0.06] pt-5 grid grid-cols-1 gap-6 md:grid-cols-2">
            {/* Quality Preferences */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-[#9AA2B1]">Quality Options</span>
              <div className="flex flex-wrap gap-2">
                {ALL_QUALITIES.map((q) => {
                  const active = config.qualities.includes(q);
                  return (
                    <button
                      key={q}
                      type="button"
                      onClick={() => toggleQuality(q)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                        active
                          ? 'border-[#E5A93C] bg-[#E5A93C]/[0.12] text-[#F1F3F5]'
                          : 'border-white/[0.08] bg-[#0B0D11] text-[#9AA2B1] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {q}
                    </button>
                  );
                })}
              </div>
              <div className="pt-1 flex items-center gap-2">
                <label htmlFor="default-quality" className="text-[11px] text-[#9AA2B1]">
                  Preferred default:
                </label>
                <select
                  id="default-quality"
                  value={config.defaultQuality}
                  onChange={(e) =>
                    onChangeConfig({ ...config, defaultQuality: e.target.value as QualityOption })
                  }
                  className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1 text-xs text-[#F1F3F5]"
                >
                  {config.qualities.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Anime Sub/Dub & ID Route */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-[#9AA2B1]">Anime (AniPM)</span>
              <div className="grid grid-cols-3 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                {(
                  [
                    { id: 'both', label: 'Sub + Dub' },
                    { id: 'sub', label: 'Sub only' },
                    { id: 'dub', label: 'Dub only' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeConfig({ ...config, audioFilter: opt.id })}
                    className={`rounded-md py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                      config.audioFilter === opt.id
                        ? 'bg-[#E5A93C] text-[#111318]'
                        : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="pt-1 flex flex-wrap items-center gap-4 text-[11px] text-[#9AA2B1]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.partnerApi}
                    onChange={(e) => onChangeConfig({ ...config, partnerApi: e.target.checked })}
                    className="accent-[#E5A93C]"
                  />
                  <span>Verify episodes via AniPM Partner API</span>
                </label>
                <div className="inline-flex items-center gap-1.5">
                  <span>Primary ID:</span>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...config,
                        animeSource: config.animeSource === 'ani' ? 'mal' : 'ani',
                      })
                    }
                    className="font-medium text-[#F1F3F5] cursor-pointer hover:text-[#E5A93C]"
                  >
                    {config.animeSource === 'ani' ? 'AniList' : 'MyAnimeList'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Expandable Advanced Player Parameters */}
          <div className="border-t border-white/[0.06] pt-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5]"
            >
              {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span>Advanced player parameters &amp; direct HLS resolver</span>
            </button>

            {showAdvanced && (
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1.5 block text-[11px] text-[#9AA2B1]">
                    BingeAPI Accent (hex)
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-8 w-8 rounded-md border border-white/[0.12] shrink-0"
                      style={{ backgroundColor: `#${config.bingeColor.replace('#', '')}` }}
                    />
                    <input
                      type="text"
                      value={config.bingeColor}
                      onChange={(e) => onChangeConfig({ ...config, bingeColor: e.target.value })}
                      className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-[11px] text-[#9AA2B1]">
                    VidFast Theme (hex)
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className="h-8 w-8 rounded-md border border-white/[0.12] shrink-0"
                      style={{ backgroundColor: `#${config.vidfastTheme.replace('#', '')}` }}
                    />
                    <input
                      type="text"
                      value={config.vidfastTheme}
                      onChange={(e) => onChangeConfig({ ...config, vidfastTheme: e.target.value })}
                      className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1.5 text-xs text-[#F1F3F5]"
                    />
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-[11px] text-[#9AA2B1]">
                    VidFast AutoPlay
                  </span>
                  <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                    {[true, false].map((val) => (
                      <button
                        key={String(val)}
                        type="button"
                        onClick={() => onChangeConfig({ ...config, vidfastAutoPlay: val })}
                        className={`rounded-md py-1.5 text-xs font-medium cursor-pointer ${
                          config.vidfastAutoPlay === val
                            ? 'bg-white/[0.14] text-[#F1F3F5]'
                            : 'text-[#9AA2B1]'
                        }`}
                      >
                        {val ? 'On' : 'Off'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-[11px] text-[#9AA2B1]">
                    Preferred VOD ID
                  </span>
                  <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                    {(['imdb', 'tmdb'] as const).map((pref) => (
                      <button
                        key={pref}
                        type="button"
                        onClick={() => onChangeConfig({ ...config, videoIdPref: pref })}
                        className={`rounded-md py-1.5 text-xs font-medium cursor-pointer ${
                          config.videoIdPref === pref
                            ? 'bg-white/[0.14] text-[#F1F3F5]'
                            : 'text-[#9AA2B1]'
                        }`}
                      >
                        {pref.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label htmlFor="adv-resolver" className="mb-1.5 block text-[11px] text-[#9AA2B1]">
                    Optional Direct Stream Resolver Endpoint (returns JSON &#123; streamUrl, headers &#125;)
                  </label>
                  <input
                    id="adv-resolver"
                    type="url"
                    value={config.resolverUrl}
                    onChange={(e) => onChangeConfig({ ...config, resolverUrl: e.target.value })}
                    placeholder="https://your-extractor.example.com/resolve"
                    className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Install Steps & Honest Playback Note */}
      <section className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-2">
            <h3 className="text-sm font-semibold text-[#F1F3F5]">Install in Nuvio</h3>
            <p className="text-xs text-[#9AA2B1] leading-relaxed">
              Click <span className="text-[#F1F3F5] font-medium">Copy for Nuvio</span> above, open Nuvio → <span className="text-[#F1F3F5]">Settings → Addons</span>, paste the manifest URL, and confirm. No plugin ZIP needed.
            </p>
          </div>
          <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-2">
            <h3 className="text-sm font-semibold text-[#F1F3F5]">Install in Stremio</h3>
            <p className="text-xs text-[#9AA2B1] leading-relaxed">
              Click <span className="text-[#F1F3F5] font-medium">Install in Stremio</span> to open the app directly, or paste the manifest URL into Stremio’s addon search bar. Click the gear icon anytime to reopen this config.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-[#13161C]/70 px-4 py-3.5 text-xs text-[#9AA2B1] leading-relaxed">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#E5A93C]" />
          <p>
            These six sites serve web embed players, not raw video files — and Nuvio/Stremio only play a stream’s <span className="font-mono-tabular text-[#F1F3F5]">url</span> inside the app, while <span className="font-mono-tabular text-[#F1F3F5]">externalUrl</span> always opens a browser. So the server runs built-in <span className="font-mono-tabular text-[#F1F3F5]">.m3u8</span> extractors per provider — AniPM’s Settlar session API, VidFast’s encrypted-token chain, VidSrc’s data API — and returns the resolved direct HLS link as <span className="font-mono-tabular text-[#F1F3F5]">url</span> through a built-in Referer-aware proxy, which is what makes playback happen inside Nuvio. Providers whose player only reveals its source to executed JavaScript (BingeAPI, VidNext, VidMario) are handled by a generic bundle/API follower and may still fall back to opening the provider’s own player in your browser (see Preview Streams). Your own extractor endpoint can still be plugged in under Advanced and takes precedence.
          </p>
        </div>
      </section>
    </div>
  );
}
