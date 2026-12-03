export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface Video {
  id: string;
  youtubeId: string;
  url: string;
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string | null;
  currentAnalysisRunId: string | null;
  createdAt: string;
}

export interface LibraryItem extends Video {
  addedAt: string;
  status: RunStatus | null;
  errorCode: string | null;
  segmentCount: number;
}

export interface ValidationIssue {
  code: string;
  path: string;
  message: string;
}

export interface AnalysisRun {
  id: string;
  status: RunStatus;
  provider: string;
  model: string;
  modelVersion: string | null;
  promptVersion: string;
  responseShape: string | null;
  providerState: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  usage: {
    totalTokens: number | null;
    promptTokens: number | null;
    outputTokens: number | null;
    videoTokens: number | null;
  } | null;
  error: { code: string; message: string | null } | null;
  validationIssues: ValidationIssue[];
}

export interface SegmentValues {
  startS: number;
  endS: number;
  topic: string;
  insight: string;
  visualEvidence: string;
}

export interface Segment extends SegmentValues {
  id: string;
  position: number;
  url: string;
  corrected: boolean;
  correctedAt: string | null;
  original: SegmentValues | null;
}

export interface VideoDetail {
  video: Video;
  runs: AnalysisRun[];
  segments: Segment[];
}

export interface ImportResponse {
  outcome: 'reused' | 'in_progress' | 'started';
  video: Video;
  run: AnalysisRun;
}

export interface SearchResult extends SegmentValues {
  segmentId: string;
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string | null;
  corrected: boolean;
  url: string;
  rank: number;
}

export interface SearchResponse {
  query: string;
  terms: string[];
  results: SearchResult[];
}

export interface ApiConfig {
  analyzerConfigured: boolean;
  model: string | null;
}

export interface SegmentCorrection {
  start_s?: number;
  end_s?: number;
  topic?: string;
  insight?: string;
  visual_evidence?: string;
}
