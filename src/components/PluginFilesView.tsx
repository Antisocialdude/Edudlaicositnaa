import { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileJson,
  FileText,
  XCircle,
} from 'lucide-react';
import { PluginConfig } from '../shared/nuvioConfig';
import {
  GeneratedFile,
  generatePluginFiles,
  runHermesCompatibilityCheck,
} from '../shared/pluginGenerator';

interface PluginFilesViewProps {
  config: PluginConfig;
  originUrl: string;
  onDownloadZip: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function PluginFilesView({ config, originUrl, onDownloadZip }: PluginFilesViewProps) {
  const files = useMemo(() => generatePluginFiles(config, originUrl), [config, originUrl]);
  const hermesReport = useMemo(() => runHermesCompatibilityCheck(files), [files]);

  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path || 'manifest.json');
  const [copied, setCopied] = useState(false);

  const activeFile: GeneratedFile | undefined =
    files.find((f) => f.path === selectedPath) || files[0];

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadSingle = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = activeFile.label;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const lines = useMemo(() => (activeFile ? activeFile.content.split('\n') : []), [activeFile]);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F3F5] sm:text-[28px]">
            Generated Plugin Files
          </h1>
          <p className="mt-1 text-sm text-[#9AA2B1] flex flex-wrap items-center gap-2">
            <span className="tabular-nums">{files.length} files</span>
            <span aria-hidden="true">·</span>
            <span>Format: {config.manifestFormat === 'array' ? 'Nuvio Array Manifest' : 'Repo Object Manifest'}</span>
            <span aria-hidden="true">·</span>
            {hermesReport.passed ? (
              <span className="inline-flex items-center gap-1 text-[#34D399]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Hermes check passed ({hermesReport.filesChecked} JS files)</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[#F87171]">
                <XCircle className="h-3.5 w-3.5" />
                <span>{hermesReport.issues.length} Hermes warning(s)</span>
              </span>
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={onDownloadZip}
          className="inline-flex items-center gap-2 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap cursor-pointer hover:bg-[#F0B954] transition-colors"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Download All as ZIP</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)] items-start">
        {/* File Tree */}
        <div className="rounded-xl border border-white/[0.08] bg-[#13161C] p-2 space-y-1">
          {files.map((file) => {
            const isActive = activeFile?.path === file.path;
            const Icon =
              file.language === 'json'
                ? FileJson
                : file.language === 'javascript'
                  ? FileCode2
                  : FileText;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => {
                  setSelectedPath(file.path);
                  setCopied(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-[#E5A93C]/[0.12] text-[#F1F3F5] font-medium'
                    : 'text-[#9AA2B1] hover:bg-white/[0.04] hover:text-[#F1F3F5]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-[#E5A93C]' : 'text-[#687080]'}`}
                  />
                  <span className="font-mono-tabular truncate">{file.path}</span>
                </span>
                <span className="font-mono-tabular text-[11px] text-[#687080] shrink-0">
                  {formatBytes(file.bytes)}
                </span>
              </button>
            );
          })}
        </div>

        {/* Code Viewer */}
        <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#13161C]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-mono-tabular text-xs font-medium text-[#F1F3F5] truncate">
                {activeFile?.path}
              </span>
              <span className="text-xs text-[#687080] tabular-nums shrink-0">
                {lines.length} lines · {formatBytes(activeFile?.bytes || 0)}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#9AA2B1] cursor-pointer hover:text-[#F1F3F5] hover:border-white/[0.18]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#34D399]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadSingle}
                className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] px-2.5 py-1.5 text-xs font-medium text-[#F1F3F5] cursor-pointer hover:border-[#E5A93C]/50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download File</span>
              </button>
            </div>
          </div>

          <div className="max-h-[620px] overflow-auto bg-[#0B0D11] p-4">
            <pre className="font-mono-tabular text-xs leading-5 text-[#DCE1EA]">
              <code>
                {lines.map((line, i) => (
                  <span key={i} className="table-row">
                    <span className="table-cell select-none pr-4 text-right text-[#4E5666] tabular-nums">
                      {i + 1}
                    </span>
                    <span className="table-cell whitespace-pre">{line}</span>
                  </span>
                ))}
              </code>
            </pre>
          </div>
        </div>
      </div>

      {!hermesReport.passed && (
        <div className="rounded-xl border border-red-400/25 bg-red-500/[0.05] p-4 text-xs text-[#FCA5A5]">
          <p className="font-semibold">Hermes Compatibility Issues Detected</p>
          <ul className="mt-2 space-y-1">
            {hermesReport.issues.map((issue, idx) => (
              <li key={idx} className="font-mono-tabular">
                {issue.file}:{issue.line} — {issue.rule}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
