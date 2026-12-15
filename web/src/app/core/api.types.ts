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
  favorite: boolean;
  noteCount: number;
}

export type LibraryFilter = 'all' | 'analyzed' | 'not_analyzed' | 'failed' | 'in_progress' | 'favorites' | 'notes';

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
  favorite: boolean;
  myNotes: PersonalNote[];
}

/** Vlastní poznámka uživatele k videu (volitelně s časem ve videu). */
export interface PersonalNote {
  id: string;
  text: string;
  startS: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface PersonalState {
  videoId: string;
  favorite: boolean;
  myNotes: PersonalNote[];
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

export type SegmentNoveltyKind = 'new' | 'related' | 'known';

export interface SegmentNovelty {
  segmentId: string;
  kind: SegmentNoveltyKind;
  similarity: number | null;
  /** Nejbližší pasáž z dřív viděného videa. */
  nearest: { videoId: string; title: string | null; topic: string; startS: number; url: string } | null;
}

export interface NoveltyResponse {
  enabled: boolean;
  summary: { share: number; level: 'high' | 'some' | 'low'; counts: Record<SegmentNoveltyKind, number> } | null;
  segments: SegmentNovelty[];
}

export interface TodayItem {
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string;
  lastWatchedAt: string;
  watchCount: number;
  /** Z YouTube; null = zatím nestaženo. */
  publishedAt: string | null;
  viewCount: number | null;
  analyzed: boolean;
  lastRunStatus: 'queued' | 'running' | 'succeeded' | 'failed' | null;
  /** Téma z Přehledu a kolik jiných analyzovaných videí v něm už máš. */
  topic: { id: string; label: string | null; kind: 'learn' | 'fun' | null; analyzedVideos: number } | null;
  novelty: NoveltyResponse['summary'];
  /** Věta z popisu na YouTube; `text: null` = popis nic konkrétního neříká; null = zatím nevznikla. */
  takeaway: {
    text: string | null;
    /** description = z popisu na YouTube; speech = z řeči videa (témata učení s prázdným popisem). */
    source: 'description' | 'speech' | null;
    points: Array<{ text: string; startS: number | null; url: string | null }>;
  } | null;
}

export interface TodayResponse {
  hours: number;
  analyzerConfigured: boolean;
  /** Kolik hudebních videí (klipy, koncerty, covery) se do výběru nedostalo. */
  musicSkipped: number;
  /** Kolik vět z popisu se ještě počítá (klient se za chvíli zeptá znovu). */
  takeawaysPending: number;
  items: TodayItem[];
}

export interface RecallCard {
  id: string;
  question: string;
  answer: string;
  box: number;
  reviews: number;
  video: { id: string; title: string | null; youtubeId: string };
  /** Nejbližší téma Přehledu (učení / zábava). */
  topic: { label: string; kind: 'learn' | 'fun' | null } | null;
  favorite: boolean;
  url: string | null;
  startS: number | null;
}

export type ActionStatus = 'open' | 'planned' | 'done' | 'skipped';

export interface ActionItem {
  id: string;
  status: ActionStatus;
  text: string;
  plannedAt: string | null;
  resolvedAt: string | null;
  outcome: string | null;
  video: { id: string; title: string | null; youtubeId: string };
  url: string | null;
  startS: number | null;
}

export interface LearnState {
  recall: { cards: RecallCard[]; due: number; dueFun: number; reviewedThisSession: number; sessionLimit: number };
  actions: { followUps: ActionItem[]; planned: ActionItem[]; offers: ActionItem[] };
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

export type Trend = 'new' | 'rising' | 'steady' | 'fading' | 'dormant';

export interface OverviewTopicSummary {
  id: string;
  label: string;
  videoCount: number;
  watchCount: number;
  share: number;
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  trend: Trend;
  kind: 'learn' | 'fun' | null;
  /** Druh zvolil uživatel. */
  kindManual: boolean;
  /** Zhlédnutí po měsících, zarovnané s `months`. */
  monthly: number[];
  channels: Array<{ name: string; count: number }>;
  analyzedCount: number;
  notesCount: number;
  /** Užší okruhy tématu (jen u větších témat). */
  subtopics: Subtopic[];
}

export interface Subtopic {
  id: string;
  label: string;
  videoCount: number;
  watchCount: number;
  /** Podíl na zhlédnutích tématu. */
  share: number;
}

export interface TopicLink {
  source: string;
  target: string;
  /** 0–1 v rámci zobrazených vazeb. */
  strength: number;
}

export interface TopicVideo {
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  thumbnailUrl: string;
  analyzed: boolean;
  watchCount: number;
  lastWatchedAt: string | null;
  subtopic: string | null;
}

export interface TopicVideos {
  total: number;
  offset: number;
  items: TopicVideo[];
}

export interface TopicRecommendations {
  label: string;
  searchConfigured: boolean;
  searched: { query: string; added: number } | null;
  note: string | null;
  items: FeedItem[];
}

export interface OverviewState {
  configured: { embeddings: boolean; cards: boolean };
  running: boolean;
  /** Příprava dat na pozadí: popisy videí z YouTube a embeddingy. */
  preparing: { details: { fetched: number; total: number } | null; indexing: boolean } | null;
  lastError: string | null;
  profile: {
    createdAt: string;
    videosUsed: number;
    watchesUsed: number;
    firstWatchedAt: string | null;
    lastWatchedAt: string | null;
    labeledBy: string;
  } | null;
  months: string[];
  links: TopicLink[];
  topics: Array<
    OverviewTopicSummary & {
      examples: Array<{ videoId: string; title: string | null }>;
      card: { overview: string; createdAt: string; notesUsed: number } | null;
    }
  >;
}

export interface CardItem {
  text: string;
  sources: number[];
}

export interface CardSource {
  n: number;
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  startS: number | null;
  text: string;
}

export interface KnowledgeCard {
  overview: string;
  principles: CardItem[];
  actions: CardItem[];
  disagreements: CardItem[];
  gaps: string[];
  sources: CardSource[];
  notesUsed: number;
  createdAt: string;
  outdated: boolean;
}

export interface OverviewTopicDetail {
  topic: OverviewTopicSummary & { examples: Array<{ videoId: string; title: string | null; channelName: string | null }> };
  months: string[];
  card: KnowledgeCard | null;
  cardsConfigured: boolean;
  minNotes: number;
  analyzed: Array<{ videoId: string; youtubeId: string; title: string | null; channelName: string | null; hasNote: boolean }>;
  candidates: Array<{ videoId: string; youtubeId: string; title: string | null; channelName: string | null; watchCount: number; lastWatchedAt: string | null }>;
  fill: { max: number; averageTokens: number | null; configured: boolean };
}

export interface FeedItem {
  id: string;
  youtubeId: string;
  source: 'channel' | 'topic' | 'intent';
  title: string;
  channelName: string | null;
  channelId: string | null;
  publishedAt: string | null;
  durationS: number | null;
  viewCount: number | null;
  thumbnailUrl: string;
  url: string;
  score: number;
  learning: boolean;
  reasons: string[];
  status: 'new' | 'opened' | 'liked' | 'dismissed';
}

export interface FeedState {
  configured: { youtube: boolean; embeddings: boolean; intent: boolean };
  running: boolean;
  lastError: string | null;
  refreshedAt: string | null;
  total: number;
  /** Podíl vzdělávacích videí (0 = jen zábava, 1 = jen učení). */
  learnShare: number;
  learningAvailable: number;
  items: FeedItem[];
}

export interface LearningGoal {
  id: string;
  label: string;
  createdAt: string;
}

export interface FeedSettings {
  learnShare: number;
  goals: LearningGoal[];
}

export interface IntentPick {
  itemId: string | null;
  youtubeId: string;
  title: string;
  channelName: string | null;
  durationS: number | null;
  viewCount: number | null;
  publishedAt: string | null;
  thumbnailUrl: string;
  url: string;
  reason: string;
}

export interface Intent {
  id: string;
  request: string;
  summary: string;
  queries: string[];
  picks: IntentPick[];
  note: string | null;
  quotaUsed: number;
  createdAt: string;
}

/** 1 = zajímá mě, 2 = chci víc, 3 = priorita. */
export type GoalWeight = 1 | 2 | 3;

export interface Goal {
  id: string;
  label: string;
  weight: GoalWeight;
  /** Přidaný tlačítkem u videa. */
  fromVideo: boolean;
  /** „Dnes ne“ – k cíli dnes žádný krok. */
  snoozed: boolean;
  /** Za posledních 7 dní: puštěné kroky a kolik z nich opravdu zhlédnuto. */
  week: { started: number; watched: number };
  /** Krátké video (3–15 min) jako nejmenší krok k cíli; `why` = proč právě tohle. */
  step: GoalVideo | null;
  /** Videa k cíli seřazená podle shody s cílem a tvých 👍/👎. */
  videos: GoalVideo[];
  /** Videa, která jsi u cíle označil 👍 (cíl podle nich hledá podobná). */
  liked: Array<{ youtubeId: string; title: string }>;
  dislikedCount: number;
}

export type GoalVideo = FeedItem & { why: string[]; /** Jen u kroku: náhled je připravený. */ previewReady?: boolean };

export interface GoalSearchResult {
  searched: { query: string; added: number } | null;
  note: string | null;
  state: GoalsState;
}

export interface GoalsState {
  configured: { embeddings: boolean; search: boolean };
  goals: Goal[];
}

export interface VideoPreview {
  youtubeId: string;
  summary: string;
  points: Array<{ text: string; startS: number | null; url: string | null }>;
  terms: Array<{ term: string; explanation: string }>;
  /** Kde začíná podstata (po úvodu a sponzorovi). */
  mainStartS: number;
  mainUrl: string;
  /** Části bez obsahu, které přehrávač v aplikaci sám přeskočí. */
  skips: Array<{ startS: number; endS: number; kind: 'intro' | 'sponsor' | 'offtopic' | 'outro' | 'filler'; label: string }>;
  createdAt: string;
}

export interface PreviewState {
  configured: boolean;
  video: {
    youtubeId: string;
    title: string | null;
    channelName: string | null;
    durationS: number | null;
    viewCount: number | null;
    publishedAt: string | null;
    thumbnailUrl: string;
    url: string;
    known: boolean;
  };
  preview: VideoPreview | null;
  needsConfirm: boolean;
  estimatedTokens: number | null;
}

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  audioTokens: number;
  videoTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** null = ceník není v prostředí serveru. */
  usd: number | null;
  czk: number | null;
}
export interface UsageReport {
  days: number;
  priced: boolean;
  total: UsageTotals;
  byKind: Array<{ kind: string; label: string } & UsageTotals>;
  byDay: Array<{ date: string } & UsageTotals>;
  untracked: string[];
  /** Denní strop placených volání (dnešek od místní půlnoci); null = server bez rozpočtu. */
  budget: UsageBudget | null;
}

export interface UsageBudget {
  date: string;
  usedTokens: number;
  limitTokens: number | null;
  usedUsd: number | null;
  limitUsd: number | null;
  calls: number;
  exceeded: boolean;
}

export interface ActivityTotals {
  pageViews: number;
  todayOpens: number;
  todayPicks: number;
  analysesManual: number;
  analysesAuto: number;
  recallKnew: number;
  recallForgot: number;
  actionsPlanned: number;
  actionsDone: number;
  actionsSkipped: number;
  asks: number;
}

/** Jak se aplikace používá (lokální záznam): otevřené stránky, výběry, opakování, vyzkoušej. */
export interface ActivityReport {
  days: number;
  activeDays: number;
  totals: ActivityTotals;
  pages: Array<{ page: string; views: number }>;
  byDay: Array<{ date: string } & ActivityTotals>;
}
