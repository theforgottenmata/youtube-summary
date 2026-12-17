import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  Ask,
  FeedState,
  FeedSettings,
  TopicRecommendations,
  TopicVideos,
  Intent,
  OverviewState,
  OverviewTopicDetail,
  ApiConfig,
  ImportResponse,
  DiscoverState,
  GoogleStatus,
  HistoryImport,
  LibraryFilter,
  LibraryPage,
  SearchResponse,
  Segment,
  SegmentCorrection,
  ActionItem,
  ActionStatus,
  GoalSearchResult,
  PreviewState,
  GoalWeight,
  GoalsState,
  LearnState,
  NoveltyResponse,
  SimilarResponse,
  TodayResponse,
  VideoDetail,
  UsageReport,
  PersonalState,
  ActivityReport,
} from './api.types';

@Injectable({ providedIn: 'root' })
export class ApiService {
  readonly #http = inject(HttpClient);

  /** Přihlášení heslem; server nastaví cookie relace. */
  login(password: string): Promise<void> {
    return firstValueFrom(this.#http.post('/api/auth/login', { password })).then(() => undefined);
  }

  logout(): Promise<void> {
    return firstValueFrom(this.#http.post('/api/auth/logout', {})).then(() => undefined);
  }

  authStatus(): Promise<{ required: boolean; authenticated: boolean }> {
    return firstValueFrom(this.#http.get<{ required: boolean; authenticated: boolean }>('/api/auth/status'));
  }

  config(): Promise<ApiConfig> {
    return firstValueFrom(this.#http.get<ApiConfig>('/api/config'));
  }

  library(query: { filter: LibraryFilter; q: string; limit: number; offset: number }): Promise<LibraryPage> {
    const params = new HttpParams()
      .set('filter', query.filter)
      .set('q', query.q)
      .set('limit', query.limit)
      .set('offset', query.offset);
    return firstValueFrom(this.#http.get<LibraryPage>('/api/library', { params }));
  }

  /** Soubor se posílá tak, jak je (JSON z Takeout), bez načítání do paměti prohlížeče. */
  importHistory(file: File): Promise<HistoryImport> {
    return firstValueFrom(
      this.#http.post<{ import: HistoryImport }>('/api/history-imports', file, {
        headers: { 'content-type': 'application/json', 'x-file-name': encodeURIComponent(file.name) },
      }),
    ).then((r) => r.import);
  }

  importVideo(url: string): Promise<ImportResponse> {
    return firstValueFrom(this.#http.post<ImportResponse>('/api/imports', { url }));
  }

  video(id: string): Promise<VideoDetail> {
    return firstValueFrom(this.#http.get<VideoDetail>(`/api/videos/${encodeURIComponent(id)}`));
  }

  learn(): Promise<LearnState> {
    return firstValueFrom(this.#http.get<LearnState>('/api/learn'));
  }

  /** „Neopakovat“ jednu otázku, nebo všechny otázky z jejího videa. */
  dismissCard(id: string, scope: 'card' | 'video'): Promise<{ dismissed: number }> {
    return firstValueFrom(this.#http.post<{ dismissed: number }>(`/api/learn/cards/${encodeURIComponent(id)}/dismiss`, { scope }));
  }

  reviewCard(id: string, knew: boolean): Promise<unknown> {
    return firstValueFrom(this.#http.post(`/api/learn/cards/${encodeURIComponent(id)}/review`, { knew }));
  }

  updateAction(id: string, status: ActionStatus, outcome?: string): Promise<ActionItem> {
    return firstValueFrom(this.#http.post<ActionItem>(`/api/learn/actions/${encodeURIComponent(id)}`, { status, outcome }));
  }

  today(hours = 24): Promise<TodayResponse> {
    return firstValueFrom(this.#http.get<TodayResponse>(`/api/today?hours=${hours}`));
  }

  novelty(id: string): Promise<NoveltyResponse> {
    return firstValueFrom(this.#http.get<NoveltyResponse>(`/api/videos/${encodeURIComponent(id)}/novelty`));
  }

  similar(id: string): Promise<SimilarResponse> {
    return firstValueFrom(this.#http.get<SimilarResponse>(`/api/videos/${encodeURIComponent(id)}/similar`));
  }

  analyze(id: string): Promise<ImportResponse> {
    return firstValueFrom(this.#http.post<ImportResponse>(`/api/videos/${encodeURIComponent(id)}/analyze`, {}));
  }

  correctSegment(id: string, correction: SegmentCorrection): Promise<Segment> {
    return firstValueFrom(
      this.#http.put<{ segment: Segment }>(`/api/segments/${encodeURIComponent(id)}/correction`, correction),
    ).then((r) => r.segment);
  }

  revertSegment(id: string): Promise<Segment> {
    return firstValueFrom(
      this.#http.delete<{ segment: Segment }>(`/api/segments/${encodeURIComponent(id)}/correction`),
    ).then((r) => r.segment);
  }

  googleStatus(): Promise<GoogleStatus> {
    return firstValueFrom(this.#http.get<GoogleStatus>('/api/google/status'));
  }

  googleSync(): Promise<GoogleStatus> {
    return firstValueFrom(this.#http.post<{ status: GoogleStatus }>('/api/google/sync', {})).then((r) => r.status);
  }

  googleDisconnect(): Promise<GoogleStatus> {
    return firstValueFrom(this.#http.post<GoogleStatus>('/api/google/disconnect', {}));
  }

  discover(): Promise<DiscoverState> {
    return firstValueFrom(this.#http.get<DiscoverState>('/api/discover'));
  }

  discoverRefresh(): Promise<DiscoverState> {
    return firstValueFrom(this.#http.post<{ state: DiscoverState }>('/api/discover/refresh', {})).then((r) => r.state);
  }

  dismissRecommendation(id: string): Promise<void> {
    return firstValueFrom(this.#http.post<void>(`/api/discover/recommendations/${encodeURIComponent(id)}/dismiss`, {}));
  }

  openRecommendation(id: string): Promise<void> {
    return firstValueFrom(this.#http.post<void>(`/api/discover/recommendations/${encodeURIComponent(id)}/open`, {}));
  }

  analyzeRecommendation(id: string): Promise<ImportResponse> {
    return firstValueFrom(this.#http.post<ImportResponse>(`/api/discover/recommendations/${encodeURIComponent(id)}/analyze`, {}));
  }

  feed(): Promise<FeedState> {
    return firstValueFrom(this.#http.get<FeedState>('/api/feed'));
  }

  refreshFeed(): Promise<{ feed: FeedState }> {
    return firstValueFrom(this.#http.post<{ feed: FeedState }>('/api/feed/refresh', {}));
  }

  saveFeedSettings(learnShare: number): Promise<{ feed: FeedState }> {
    return firstValueFrom(this.#http.put<{ feed: FeedState }>('/api/feed/settings', { learnShare }));
  }

  feedSettings(): Promise<FeedSettings> {
    return firstValueFrom(this.#http.get<FeedSettings>('/api/feed/settings'));
  }

  /** Záznam vlastního používání; chyba se ignoruje (nesmí rušit práci v aplikaci). */
  recordActivity(event: { kind: 'page'; page: string } | { kind: 'today_pick' }): void {
    this.#http.post('/api/activity', event).subscribe({ error: () => undefined });
  }

  activity(days: number): Promise<ActivityReport> {
    return firstValueFrom(this.#http.get<ActivityReport>('/api/activity', { params: new HttpParams().set('days', days) }));
  }

  setFavorite(youtubeId: string, favorite: boolean): Promise<PersonalState> {
    return firstValueFrom(this.#http.post<PersonalState>(`/api/youtube/${encodeURIComponent(youtubeId)}/favorite`, { favorite }));
  }

  addNote(youtubeId: string, text: string, startS: number | null = null): Promise<PersonalState> {
    return firstValueFrom(this.#http.post<PersonalState>(`/api/youtube/${encodeURIComponent(youtubeId)}/notes`, { text, startS }));
  }

  updateNote(id: string, text: string): Promise<PersonalState> {
    return firstValueFrom(this.#http.patch<PersonalState>(`/api/notes/${encodeURIComponent(id)}`, { text }));
  }

  deleteNote(id: string): Promise<PersonalState> {
    return firstValueFrom(this.#http.delete<PersonalState>(`/api/notes/${encodeURIComponent(id)}`));
  }

  usage(days: number): Promise<UsageReport> {
    return firstValueFrom(this.#http.get<UsageReport>('/api/usage', { params: new HttpParams().set('days', days) }));
  }

  preview(youtubeId: string): Promise<PreviewState> {
    return firstValueFrom(this.#http.get<PreviewState>(`/api/previews/${encodeURIComponent(youtubeId)}`));
  }

  createPreview(youtubeId: string, confirm = false): Promise<PreviewState> {
    return firstValueFrom(this.#http.post<PreviewState>(`/api/previews/${encodeURIComponent(youtubeId)}`, { confirm }));
  }

  goals(): Promise<GoalsState> {
    return firstValueFrom(this.#http.get<GoalsState>('/api/goals'));
  }

  addGoal(label: string, weight: GoalWeight, videoId?: string): Promise<GoalsState> {
    return firstValueFrom(this.#http.post<GoalsState>('/api/goals', { label, weight, videoId }));
  }

  setGoalWeight(id: string, weight: GoalWeight): Promise<GoalsState> {
    return firstValueFrom(this.#http.patch<GoalsState>(`/api/goals/${encodeURIComponent(id)}`, { weight }));
  }

  deleteGoal(id: string): Promise<GoalsState> {
    return firstValueFrom(this.#http.delete<GoalsState>(`/api/goals/${encodeURIComponent(id)}`));
  }

  suggestGoal(videoId: string): Promise<{ label: string }> {
    return firstValueFrom(this.#http.get<{ label: string }>(`/api/goals/suggest?videoId=${encodeURIComponent(videoId)}`));
  }

  rateGoalVideo(goalId: string, itemId: string, value: 'like' | 'dislike' | 'clear'): Promise<GoalsState> {
    return firstValueFrom(this.#http.post<GoalsState>(`/api/goals/${encodeURIComponent(goalId)}/videos/${encodeURIComponent(itemId)}`, { value }));
  }

  searchGoal(goalId: string): Promise<GoalSearchResult> {
    return firstValueFrom(this.#http.post<GoalSearchResult>(`/api/goals/${encodeURIComponent(goalId)}/search`, {}));
  }

  goalStep(goalId: string, youtubeId: string, action: 'started' | 'skipped' | 'snoozed'): Promise<GoalsState> {
    return firstValueFrom(this.#http.post<GoalsState>(`/api/goals/${encodeURIComponent(goalId)}/step`, { youtubeId, action }));
  }

  addLearningGoal(label: string): Promise<FeedSettings> {
    return firstValueFrom(this.#http.post<FeedSettings>('/api/feed/goals', { label }));
  }

  deleteLearningGoal(id: string): Promise<FeedSettings> {
    return firstValueFrom(this.#http.delete<FeedSettings>(`/api/feed/goals/${encodeURIComponent(id)}`));
  }

  topicVideos(id: string, options: { subtopic?: string | null; offset?: number; limit?: number } = {}): Promise<TopicVideos> {
    const params: Record<string, string> = { offset: String(options.offset ?? 0), limit: String(options.limit ?? 30) };
    if (options.subtopic) params['subtopic'] = options.subtopic;
    return firstValueFrom(this.#http.get<TopicVideos>(`/api/overview/topics/${encodeURIComponent(id)}/videos`, { params }));
  }

  topicRecommendations(id: string, subtopic: string | null): Promise<TopicRecommendations> {
    const params: Record<string, string> = subtopic ? { subtopic } : {};
    return firstValueFrom(this.#http.get<TopicRecommendations>(`/api/overview/topics/${encodeURIComponent(id)}/recommendations`, { params }));
  }

  searchTopicRecommendations(id: string, subtopic: string | null): Promise<TopicRecommendations> {
    return firstValueFrom(this.#http.post<TopicRecommendations>(`/api/overview/topics/${encodeURIComponent(id)}/recommendations/search`, { subtopic }));
  }

  setTopicKind(id: string, kind: 'learn' | 'fun'): Promise<OverviewState> {
    return firstValueFrom(this.#http.put<OverviewState>(`/api/overview/topics/${encodeURIComponent(id)}/kind`, { kind }));
  }

  feedAction(id: string, action: 'open' | 'like' | 'unlike' | 'dismiss' | 'block-channel'): Promise<{ ok: true }> {
    return firstValueFrom(this.#http.post<{ ok: true }>(`/api/feed/items/${encodeURIComponent(id)}/${action}`, {}));
  }

  findVideo(request: string): Promise<{ intent: Intent }> {
    return firstValueFrom(this.#http.post<{ intent: Intent }>('/api/feed/intent', { request }));
  }

  intents(): Promise<{ items: Intent[] }> {
    return firstValueFrom(this.#http.get<{ items: Intent[] }>('/api/feed/intent'));
  }

  overview(): Promise<OverviewState> {
    return firstValueFrom(this.#http.get<OverviewState>('/api/overview'));
  }

  refreshOverview(rename = false): Promise<{ topics: number; state: OverviewState }> {
    return firstValueFrom(this.#http.post<{ topics: number; state: OverviewState }>(`/api/overview/refresh${rename ? '?rename=1' : ''}`, {}));
  }

  overviewTopic(id: string): Promise<OverviewTopicDetail> {
    return firstValueFrom(this.#http.get<OverviewTopicDetail>(`/api/overview/topics/${encodeURIComponent(id)}`));
  }

  refreshCard(id: string): Promise<OverviewTopicDetail> {
    return firstValueFrom(this.#http.post<OverviewTopicDetail>(`/api/overview/topics/${encodeURIComponent(id)}/card`, {}));
  }

  fillTopic(id: string, count: number): Promise<{ started: number; videoIds: string[] }> {
    return firstValueFrom(this.#http.post<{ started: number; videoIds: string[] }>(`/api/overview/topics/${encodeURIComponent(id)}/fill`, { count }));
  }

  ask(question: string): Promise<{ ask: Ask }> {
    return firstValueFrom(this.#http.post<{ ask: Ask }>('/api/ask', { question }));
  }

  asks(): Promise<{ configured: boolean; items: Ask[] }> {
    return firstValueFrom(this.#http.get<{ configured: boolean; items: Ask[] }>('/api/ask'));
  }

  search(q: string): Promise<SearchResponse> {
    return firstValueFrom(this.#http.get<SearchResponse>('/api/search', { params: new HttpParams().set('q', q) }));
  }
}

/** Čitelná hláška z chyby API (server vrací `{ error: { code, message } }`). */
export function errorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const message = (error.error as { error?: { message?: string } } | null)?.error?.message;
    if (message) return message;
    if (error.status === 0) return 'Server není dostupný.';
    return `Chyba ${error.status}.`;
  }
  return error instanceof Error ? error.message : 'Neznámá chyba.';
}
