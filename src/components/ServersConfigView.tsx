import { useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Loader2,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  ALL_QUALITIES,
  DEFAULT_CONFIG,
  MediaSelection,
  PluginConfig,
  QualityOption,
  ServerDefinition,
  ServerId,
  getSortedServers,
  resolveEmbedUrl,
} from '../shared/nuvioConfig';
import { ServerProbeResult } from '../types/probe';

interface ServersConfigViewProps {
  config: PluginConfig;
  media: MediaSelection;
  onChangeConfig: (next: PluginConfig) => void;
  probeResults: Record<string, ServerProbeResult>;
  onProbeAll: () => void;
  probingAll: boolean;
  onProbeSingle: (serverId: ServerId, url: string) => void;
}

export function ServersConfigView({
  config,
  media,
  onChangeConfig,
  probeResults,
  onProbeAll,
  probingAll,
  onProbeSingle,
}: ServersConfigViewProps) {
  const [expandedId, setExpandedId] = useState<ServerId | null>('guru1_bingeapi');
  const sorted = getSortedServers(config);

  const updateServer = (id: ServerId, patch: Partial<ServerDefinition>) => {
    onChangeConfig({
      ...config,
      servers: config.servers.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const moveServer = (id: ServerId, direction: -1 | 1) => {
    const list = [...sorted];
    const index = list.findIndex((s) => s.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    const reindexed = list.map((s, idx) => ({ ...s, priority: idx + 1 }));
    onChangeConfig({ ...config, servers: reindexed });
  };

  const toggleQuality = (q: QualityOption) => {
    const exists = config.enabledQualities.includes(q);
    if (exists && config.enabledQualities.length === 1) return;
    const nextQualities = exists
      ? config.enabledQualities.filter((item) => item !== q)
      : [...config.enabledQualities, q];
    const nextDefault = nextQualities.includes(config.defaultQuality)
      ? config.defaultQuality
      : nextQualities[0];
    onChangeConfig({
      ...config,
      enabledQualities: nextQualities,
      defaultQuality: nextDefault,
    });
  };

  const resetDefaults = () => {
    onChangeConfig(DEFAULT_CONFIG);
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px]">
            Servers &amp; Failover Priority
          </h1>
          <p className="mt-1 text-sm text-[#9AA2B1]">
            Configure server order, quality options, player parameters, and export settings for your Nuvio plugin.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetDefaults}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs font-medium text-[#9AA2B1] whitespace-nowrap cursor-pointer hover:text-[#F1F3F5] hover:bg-[#1A1E26] transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            onClick={onProbeAll}
            disabled={probingAll}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954] disabled:opacity-60 transition-colors"
          >
            {probingAll ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            <span>Test All Servers</span>
          </button>
        </div>
      </div>

      {/* Priority Table */}
      <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#13161C]">
        <div className="divide-y divide-white/[0.06]">
          {sorted.map((srv, idx) => {
            const probe = probeResults[srv.id];
            const isExpanded = expandedId === srv.id;
            const probeTarget =
              srv.category === 'anime'
                ? resolveEmbedUrl(srv, { ...media, kind: 'anime' }).url ||
                  'https://anipm.pk/embed/ani/16498/1/sub'
                : resolveEmbedUrl(srv, {
                    ...media,
                    kind: media.kind === 'anime' ? 'movie' : media.kind,
                  }).url || `https://${srv.domain}/`;

            return (
              <div key={srv.id} className="transition-colors hover:bg-white/[0.015]">
                <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <span className="font-mono-tabular text-xs font-medium text-[#687080] w-5 shrink-0">
                      {String(idx + 1).padStart(2, '0')}
                    </span>

                    <label className="relative inline-flex cursor-pointer items-center shrink-0">
                      <input
                        type="checkbox"
                        checked={srv.enabled}
                        onChange={(e) => updateServer(srv.id, { enabled: e.target.checked })}
                        aria-label={`Enable ${srv.name}`}
                        className="sr-only peer"
                      />
                      <span className="h-5 w-9 rounded-full bg-white/[0.12] transition-colors peer-checked:bg-[#E5A93C] after:content-[''] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
                    </label>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#F1F3F5]">
                          {srv.shortLabel} — {srv.name}
                        </span>
                        <span className="font-mono-tabular text-xs text-[#9AA2B1]">
                          {srv.domain}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#9AA2B1] flex flex-wrap items-center gap-2">
                        <span>{srv.supportedTypes.join(' · ')}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          IDs:{' '}
                          {[
                            srv.acceptsImdb ? 'IMDb' : null,
                            srv.acceptsTmdb ? 'TMDB' : null,
                            srv.acceptsAnilist ? 'AniList' : null,
                            srv.acceptsMal ? 'MAL' : null,
                          ]
                            .filter(Boolean)
                            .join(', ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Max {srv.maxQuality}</span>
                      </p>
                    </div>
                  </div>

                  {/* Reachability + Actions */}
                  <div className="flex items-center gap-3 shrink-0">
                    {probe ? (
                      <div className="flex items-center gap-1.5 text-xs">
                        {probe.checking ? (
                          <span className="inline-flex items-center gap-1.5 text-[#9AA2B1]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Checking</span>
                          </span>
                        ) : probe.ok ? (
                          <span className="inline-flex items-center gap-1 text-[#34D399] font-mono-tabular">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>
                              HTTP {probe.status} · {probe.latencyMs}ms
                              {probe.blocksEmbed ? ' · Frame blocked' : ''}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[#F87171] font-mono-tabular">
                            <XCircle className="h-3.5 w-3.5" />
                            <span>
                              {probe.status ? `HTTP ${probe.status}` : 'Unreachable'} · {probe.latencyMs}ms
                            </span>
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-xs text-[#687080]">Not checked</span>
                    )}

                    <button
                      type="button"
                      onClick={() => onProbeSingle(srv.id, probeTarget)}
                      disabled={probe?.checking}
                      className="rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] hover:border-white/[0.18] transition-colors"
                    >
                      Check
                    </button>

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
                        disabled={idx === sorted.length - 1}
                        aria-label={`Move ${srv.name} down`}
                        className="p-1.5 text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] disabled:opacity-30 border-l border-white/[0.08]"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : srv.id)}
                      className="rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#F1F3F5] cursor-pointer hover:border-[#E5A93C]/50 transition-colors"
                    >
                      {isExpanded ? 'Hide' : 'Params'}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-white/[0.06] bg-[#0B0D11]/60 px-5 py-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <label className="mb-1.5 block text-xs text-[#9AA2B1]">
                          Advertised Max Quality
                        </label>
                        <select
                          value={srv.maxQuality}
                          onChange={(e) =>
                            updateServer(srv.id, { maxQuality: e.target.value as QualityOption })
                          }
                          className="w-full rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs text-[#F1F3F5]"
                        >
                          {ALL_QUALITIES.filter((q) => q !== 'Auto').map((q) => (
                            <option key={q} value={q}>
                              {q}
                            </option>
                          ))}
                        </select>
                      </div>

                      {srv.id === 'guru1_bingeapi' && (
                        <div>
                          <label className="mb-1.5 block text-xs text-[#9AA2B1]">
                            Accent Color (?color=hex)
                          </label>
                          <div className="flex items-center gap-2">
                            <span
                              className="h-8 w-8 rounded-md border border-white/[0.14] shrink-0"
                              style={{ backgroundColor: `#${(srv.accentColor || 'e5a93c').replace('#', '')}` }}
                            />
                            <input
                              type="text"
                              value={srv.accentColor || 'e5a93c'}
                              onChange={(e) => updateServer(srv.id, { accentColor: e.target.value })}
                              placeholder="e5a93c"
                              className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs text-[#F1F3F5]"
                            />
                          </div>
                        </div>
                      )}

                      {srv.id === 'guru4_vidfast' && (
                        <>
                          <div>
                            <label className="mb-1.5 block text-xs text-[#9AA2B1]">
                              Theme Color (&amp;theme=hex)
                            </label>
                            <div className="flex items-center gap-2">
                              <span
                                className="h-8 w-8 rounded-md border border-white/[0.14] shrink-0"
                                style={{ backgroundColor: `#${(srv.themeColor || 'ffffff').replace('#', '')}` }}
                              />
                              <input
                                type="text"
                                value={srv.themeColor || 'ffffff'}
                                onChange={(e) => updateServer(srv.id, { themeColor: e.target.value })}
                                placeholder="ffffff"
                                className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#13161C] px-3 py-2 text-xs text-[#F1F3F5]"
                              />
                            </div>
                          </div>
                          <div>
                            <span className="mb-1.5 block text-xs text-[#9AA2B1]">AutoPlay</span>
                            <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#13161C] p-0.5">
                              {[true, false].map((val) => (
                                <button
                                  key={String(val)}
                                  type="button"
                                  onClick={() => updateServer(srv.id, { autoPlay: val })}
                                  className={`rounded-md py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                                    (srv.autoPlay !== false) === val
                                      ? 'bg-[#E5A93C] text-[#111318]'
                                      : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                                  }`}
                                >
                                  {val ? 'True' : 'False'}
                                </button>
                              ))}
                            </div>
                          </div>
                        </>
                      )}

                      {srv.id === 'anime_anipm' && (
                        <>
                          <div>
                            <span className="mb-1.5 block text-xs text-[#9AA2B1]">Default Audio</span>
                            <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#13161C] p-0.5">
                              {(['sub', 'dub'] as const).map((track) => (
                                <button
                                  key={track}
                                  type="button"
                                  onClick={() => updateServer(srv.id, { defaultAudio: track })}
                                  className={`rounded-md py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                                    (srv.defaultAudio || 'sub') === track
                                      ? 'bg-[#E5A93C] text-[#111318]'
                                      : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                                  }`}
                                >
                                  {track.toUpperCase()}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <span className="mb-1.5 block text-xs text-[#9AA2B1]">Preferred ID</span>
                            <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#13161C] p-0.5">
                              {(['ani', 'mal'] as const).map((src) => (
                                <button
                                  key={src}
                                  type="button"
                                  onClick={() => updateServer(srv.id, { preferredAnimeSource: src })}
                                  className={`rounded-md py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                                    (srv.preferredAnimeSource || 'ani') === src
                                      ? 'bg-[#E5A93C] text-[#111318]'
                                      : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                                  }`}
                                >
                                  {src === 'ani' ? 'AniList' : 'MAL'}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <span className="mb-1.5 block text-xs text-[#9AA2B1]">Partner API Check</span>
                            <button
                              type="button"
                              onClick={() =>
                                updateServer(srv.id, {
                                  partnerApiEnabled: srv.partnerApiEnabled === false,
                                })
                              }
                              className={`w-full rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer transition-colors ${
                                srv.partnerApiEnabled !== false
                                  ? 'border-[#E5A93C]/50 bg-[#E5A93C]/[0.1] text-[#F1F3F5]'
                                  : 'border-white/[0.08] bg-[#13161C] text-[#9AA2B1]'
                              }`}
                            >
                              {srv.partnerApiEnabled !== false ? 'Enabled (sub/dub lookup)' : 'Disabled'}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                    <p className="mt-3 text-xs text-[#687080]">{srv.notes}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Plugin Metadata & Quality Settings */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Quality &amp; Stream Preferences</h2>
            <p className="mt-0.5 text-xs text-[#9AA2B1]">
              Choose which quality entries your generated Nuvio plugin emits for switching streams.
            </p>
          </div>

          <div>
            <span className="mb-2 block text-xs text-[#9AA2B1]">Enabled Quality Choices</span>
            <div className="flex flex-wrap gap-2">
              {ALL_QUALITIES.map((q) => {
                const active = config.enabledQualities.includes(q);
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
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="cfg-default-quality" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Default Quality
              </label>
              <select
                id="cfg-default-quality"
                value={config.defaultQuality}
                onChange={(e) =>
                  onChangeConfig({ ...config, defaultQuality: e.target.value as QualityOption })
                }
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              >
                {config.enabledQualities.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="mb-1.5 block text-xs text-[#9AA2B1]">Preferred Movie / TV ID</span>
              <div className="grid grid-cols-2 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5">
                {(['imdb', 'tmdb'] as const).map((pref) => (
                  <button
                    key={pref}
                    type="button"
                    onClick={() => onChangeConfig({ ...config, preferredVideoId: pref })}
                    className={`rounded-md py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                      config.preferredVideoId === pref
                        ? 'bg-[#E5A93C] text-[#111318]'
                        : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                    }`}
                  >
                    {pref.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="cfg-resolver" className="mb-1.5 block text-xs text-[#9AA2B1]">
              Optional Direct Resolver URL (for .m3u8 extraction)
            </label>
            <input
              id="cfg-resolver"
              type="url"
              value={config.customResolverUrl}
              onChange={(e) => onChangeConfig({ ...config, customResolverUrl: e.target.value })}
              placeholder="https://your-resolver.example.com/extract"
              className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#687080]"
            />
            <p className="mt-1.5 text-[11px] text-[#687080]">
              Leave blank to use direct embed URLs with headers. If you host an extractor returning JSON &#123; streamUrl &#125;, the generated plugin calls it automatically.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-[#F1F3F5]">Plugin Manifest Settings</h2>
            <p className="mt-0.5 text-xs text-[#9AA2B1]">
              Metadata written into manifest.json and every exported provider file.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="cfg-name" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Plugin Name
              </label>
              <input
                id="cfg-name"
                type="text"
                value={config.pluginName}
                onChange={(e) => onChangeConfig({ ...config, pluginName: e.target.value })}
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              />
            </div>
            <div>
              <label htmlFor="cfg-id" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Repository ID
              </label>
              <input
                id="cfg-id"
                type="text"
                value={config.pluginId}
                onChange={(e) => onChangeConfig({ ...config, pluginId: e.target.value })}
                className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              />
            </div>
            <div>
              <label htmlFor="cfg-author" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Author
              </label>
              <input
                id="cfg-author"
                type="text"
                value={config.author}
                onChange={(e) => onChangeConfig({ ...config, author: e.target.value })}
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              />
            </div>
            <div>
              <label htmlFor="cfg-version" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Version
              </label>
              <input
                id="cfg-version"
                type="text"
                value={config.version}
                onChange={(e) => onChangeConfig({ ...config, version: e.target.value })}
                className="font-mono-tabular w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="cfg-format" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Manifest Structure
              </label>
              <select
                id="cfg-format"
                value={config.manifestFormat}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    manifestFormat: e.target.value === 'object' ? 'object' : 'array',
                  })
                }
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              >
                <option value="array">Array ([...scrapers]) — Standard</option>
                <option value="object">Object (&#123; scrapers: [...] &#125;)</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-scope" className="mb-1.5 block text-xs text-[#9AA2B1]">
                Provider Modules
              </label>
              <select
                id="cfg-scope"
                value={config.exportScope}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    exportScope: e.target.value as PluginConfig['exportScope'],
                  })
                }
                className="w-full rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5]"
              >
                <option value="both">Combined Failover + Individual</option>
                <option value="combined">Combined Failover Only</option>
                <option value="individual">Individual Sites Only</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
