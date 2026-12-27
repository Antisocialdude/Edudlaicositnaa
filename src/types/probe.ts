import { ServerId } from '../shared/nuvioConfig';

export type WorkspaceTab = 'tester' | 'servers' | 'anime' | 'files' | 'install';

export interface ServerProbeResult {
  serverId: ServerId;
  url: string;
  checking: boolean;
  ok?: boolean;
  status?: number;
  latencyMs?: number;
  xFrameOptions?: string | null;
  frameAncestors?: string | null;
  blocksEmbed?: boolean;
  error?: string;
  checkedAt?: number;
}

export interface CinemetaSearchResult {
  imdbId: string;
  title: string;
  year: string;
  poster: string;
  type: 'movie' | 'tv';
}

export interface AniListSearchResult {
  anilistId: string;
  malId: string;
  title: string;
  year: string;
  episodes: number | null;
  format: string;
  status: string;
  poster: string;
}

export interface AniPmApiResponse {
  ok: boolean;
  status: number;
  latencyMs: number;
  endpoint: string;
  data: Record<string, unknown> | null;
  rawPreview?: string | null;
  error?: string;
}
