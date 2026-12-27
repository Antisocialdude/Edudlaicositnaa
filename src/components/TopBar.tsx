import { Download, Loader2 } from 'lucide-react';
import { WorkspaceTab } from '../types/probe';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onDownloadZip: () => void;
  downloading: boolean;
}

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'tester', label: 'Stream Tester' },
  { id: 'servers', label: 'Servers' },
  { id: 'anime', label: 'Anime Lookup' },
  { id: 'files', label: 'Plugin Files' },
  { id: 'install', label: 'Install Guide' },
];

export function TopBar({ activeTab, onSelectTab, onDownloadZip, downloading }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0B0D11]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3 sm:px-6 lg:px-8">
        {/* Zone 1: Single wordmark */}
        <button
          type="button"
          onClick={() => onSelectTab('tester')}
          className="font-display text-lg font-semibold tracking-tight text-[#F1F3F5] whitespace-nowrap shrink-0 cursor-pointer hover:text-[#E5A93C] transition-colors"
        >
          GuruBox
        </button>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-6 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative py-1.5 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  isActive ? 'text-[#F1F3F5]' : 'text-[#9AA2B1] hover:text-[#F1F3F5]'
                }`}
              >
                {item.label}
                <span
                  aria-hidden="true"
                  className={`absolute inset-x-0 -bottom-[13px] h-[2px] bg-[#E5A93C] transition-opacity ${
                    isActive ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onDownloadZip}
            disabled={downloading}
            className="inline-flex items-center gap-2 rounded-lg bg-[#E5A93C] px-4 py-2 text-xs font-semibold text-[#111318] whitespace-nowrap shrink-0 cursor-pointer transition-colors hover:bg-[#F0B954] disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>Download ZIP</span>
          </button>
        </div>
      </div>

      {/* Compact mobile tab strip */}
      <nav
        aria-label="Mobile navigation"
        className="flex md:hidden items-center gap-4 overflow-x-auto border-t border-white/[0.06] px-4 py-2"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`text-xs font-medium whitespace-nowrap shrink-0 py-1 cursor-pointer transition-colors ${
                isActive ? 'text-[#E5A93C]' : 'text-[#9AA2B1]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
