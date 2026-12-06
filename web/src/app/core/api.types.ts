export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface Video {
  id: string;
  youtubeId: string;
  url: string;
  title: string | null;
  channelName: string | null;
  channelUrl: string | null;
  thumbnailUrl: string | null;
  currentAnalysisRunId: string | null;
  createdAt: string;
}

export interface LibraryItem extends Video {
  addedAt: string;
  status: RunStatus | null;
  errorCode: string | null;
  segmentCount: number;
  watchCount: number;
  lastWatchedAt: string | null;
}

export type LibraryFilter = 'all' | 'analyzed' | 'not_analyzed' | 'failed' | 'in_progress';

export interface LibrarySummary {
  videos: number;
  analyzed: number;
  watchEvents: number;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
}

export interface LibraryPage {
  filter: LibraryFilter;
  q: string;
  limit: number;
  offset: number;
  total: number;
  summary: LibrarySummary;
  items: LibraryItem[];
}

export interface HistoryImport {
  id: string;
  fileName: string | null;
  entriesTotal: number;
  eventsCreated: number;
  eventsDuplicate: number;
  videosNew: number;
  skippedRemoved: number;
  skippedAds: number;
  skippedInvalid: number;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  createdAt: string;
}

export interface WatchEvent {
  watchedAt: string;
  product: string | null;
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
  watches: WatchEvent[];
  note: VideoNote | null;
}

export interface NoteItem {
  text: string;
  startS: number | null;
  url: string | null;
}

/** Stručný zápisek k videu (jen v aplikaci). */
export interface VideoNote {
  summary: string;
  takeaways: NoteItem[];
  actions: NoteItem[];
  facts: NoteItem[];
  terms: Array<{ term: string; explanation: string }>;
  source: 'analysis' | 'segments';
  createdAt: string;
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
  /** text = přesná slova, meaning = podobný význam, both = obojí. */
  match?: 'text' | 'meaning' | 'both';
}

export interface SearchResponse {
  query: string;
  terms: string[];
  semantic?: boolean;
  results: SearchResult[];
}

export interface SimilarVideo {
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string;
  similarity: number;
  segment: { id: string; startS: number; topic: string; url: string };
}

export interface SimilarResponse {
  enabled: boolean;
  items: SimilarVideo[];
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

export interface GoogleJob {
  state: string;
  startTime: string | null;
  exportTime: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  status?: 'connected' | 'needs_reconnect' | null;
  connectedAt?: string | null;
  analyzeFrom?: string | null;
  accessType?: string | null;
  lastSyncAt?: string | null;
  nextSyncAt?: string | null;
  lastExportTime?: string | null;
  lastError?: string | null;
  running?: boolean;
  dailyLimit?: number;
  autoRunsLast24h?: number;
  analyzerConfigured?: boolean;
  jobs?: GoogleJob[];
}

export interface Recommendation {
  id: string;
  youtubeId: string;
  title: string;
  channelName: string | null;
  publishedAt: string | null;
  durationS: number | null;
  viewCount: number | null;
  thumbnailUrl: string;
  url: string;
  score: number;
  status: 'new' | 'opened' | 'dismissed';
  reason: { videoId: string; title: string | null } | null;
  libraryVideoId: string | null;
}

export interface DiscoverTopic {
  id: string;
  label: string;
  queries: string[];
  weight: number;
  recentShare: number;
  videoCount: number;
  examples: Array<{ videoId: string; title: string | null; channelName: string | null }>;
  library: Array<{ videoId: string; youtubeId: string; title: string | null; channelName: string | null }>;
  recommendations: Recommendation[];
}

export interface DiscoverState {
  configured: { embeddings: boolean; youtube: boolean };
  running: boolean;
  lastError: string | null;
  titleEmbeddings: { embedded: number; total: number } | null;
  profile: { createdAt: string; videosUsed: number; labeledBy: string; windowDays: number | null } | null;
  topics: DiscoverTopic[];
}

export interface AskSource {
  n: number;
  segmentId: string;
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  startS: number;
  endS: number;
  topic: string;
  url: string;
}

export interface Ask {
  id: string;
  question: string;
  answer: string;
  coverage: 'full' | 'partial' | 'none';
  disagreements: string[];
  sources: AskSource[];
  createdAt: string;
}
