import { MAX_BATCH, type TextEmbedder } from '../gemini/embeddings.ts';
import { dot, normalizeVector, sphericalKMeans } from './clustering.ts';
import type { DiscoverRepository, HistoryVideo, RecommendationInput, TopicInput } from './discover-repository.ts';
import { KeywordTopicLabeler, type TopicLabeler } from './labeler.ts';
import type { YouTubeClient, YouTubeVideo } from './youtube.ts';

const DAY = 86_400_000;
/** Pro shlukování stačí nejvýznamnějších N videí (rychlost; méně významná nic nezmění). */
const MAX_VIDEOS = 3000;
const MAX_TOPICS = 10;
const MIN_TOPIC_SHARE = 0.02;
const PER_TOPIC = 6;
const MIN_DURATION_S = 180;
const MAX_DURATION_S = 4 * 3600;

export class DiscoverError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Poločas váhy podle stáří zhlédnutí: profil má odrážet, co uživatel sleduje teď. */
const HALF_LIFE_DAYS = 14;
/** Okna pro profil: nejdřív aktuální sledování, při malém počtu videí delší období. */
const MIN_VIDEOS = 20;

/** Váha videa: kolikrát (logaritmicky) a jak nedávno ho uživatel sledoval. */
export function videoWeight(v: Pick<HistoryVideo, 'watch_count' | 'last_watched_at'>, now: Date): number {
  const ageDays = Math.max(0, (now.getTime() - v.last_watched_at.getTime()) / DAY);
  return (1 + Math.log1p(v.watch_count)) * (0.1 + 0.9 * 0.5 ** (ageDays / HALF_LIFE_DAYS));
}

/** Shluky → témata seřazená podle váhy (bez pojmenování). */
export function buildTopics(videos: HistoryVideo[], now: Date) {
  const weighted = videos
    .map((v) => ({ v, w: videoWeight(v, now) }))
    .sort((a, b) => b.w - a.w)
    .slice(0, MAX_VIDEOS);
  const k = Math.max(3, Math.min(14, Math.round(Math.sqrt(weighted.length / 8))));
  const { centroids, assignment } = sphericalKMeans(
    weighted.map((x) => x.v.embedding),
    weighted.map((x) => x.w),
    k,
  );
  const totalWeight = weighted.reduce((s, x) => s + x.w, 0);
  const totalRecent = weighted.reduce((s, x) => s + x.v.recent_count, 0);

  return centroids
    .map((centroid, c) => {
      const members = weighted.filter((_, i) => assignment[i] === c);
      const examples = members
        .map((m) => ({ m, sim: dot(m.v.embedding, centroid) }))
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 15)
        .map((x) => x.m.v);
      return {
        centroid,
        weight: members.reduce((s, m) => s + m.w, 0) / (totalWeight || 1),
        recentShare: members.reduce((s, m) => s + m.v.recent_count, 0) / (totalRecent || 1),
        videoCount: members.length,
        examples,
      };
    })
    .filter((t) => t.weight >= MIN_TOPIC_SHARE && t.videoCount >= 3)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_TOPICS);
}

export interface DiscoverServiceOptions {
  discover: DiscoverRepository;
  embedder: TextEmbedder | null;
  youtube: YouTubeClient | null;
  labeler: TopicLabeler | null;
  /** Před sestavením profilu: dopočítat chybějící embeddingy názvů (např. po importu historie). */
  prepare?: () => Promise<void>;
  /** Poslední chyba doplňování embeddingů (zobrazí se na stránce). */
  indexError?: () => string | null;
  /** Profil z posledních N dní sledování (výchozí 30); při málo videích se okno prodlouží. */
  windowDays?: number;
  now?: () => Date;
  log?: (message: string, details?: Record<string, unknown>) => void;
}

export class DiscoverService {
  readonly #repo: DiscoverRepository;
  readonly #embedder: TextEmbedder | null;
  readonly #youtube: YouTubeClient | null;
  readonly #labeler: TopicLabeler;
  readonly #now: () => Date;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  readonly #prepare: () => Promise<void>;
  readonly #indexError: () => string | null;
  readonly windowDays: number;
  #running: Promise<unknown> | null = null;
  lastError: string | null = null;

  constructor(options: DiscoverServiceOptions) {
    this.#repo = options.discover;
    this.#embedder = options.embedder;
    this.#youtube = options.youtube;
    this.#labeler = options.labeler ?? new KeywordTopicLabeler();
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? (() => {});
    this.#prepare = options.prepare ?? (async () => {});
    this.#indexError = options.indexError ?? (() => null);
    this.windowDays = Math.max(1, options.windowDays ?? 30);
  }

  get youtubeConfigured(): boolean {
    return this.#youtube !== null;
  }
  get embeddingsConfigured(): boolean {
    return this.#embedder !== null;
  }
  get running(): boolean {
    return this.#running !== null;
  }

  /** Profil + doporučení. Souběžná volání sdílí jeden běh. */
  refresh(userId: string): Promise<{ topics: number; recommendations: number; quotaUsed: number }> {
    if (this.#running) return this.#running as Promise<{ topics: number; recommendations: number; quotaUsed: number }>;
    const task = (async () => {
      try {
        await this.#prepare();
        const topics = await this.refreshProfile(userId);
        const quotaBefore = this.#youtube?.quotaUsed ?? 0;
        const recommendations = this.#youtube ? await this.refreshRecommendations(userId) : 0;
        this.lastError = null;
        return { topics, recommendations, quotaUsed: (this.#youtube?.quotaUsed ?? 0) - quotaBefore };
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      }
    })().finally(() => {
      this.#running = null;
    });
    this.#running = task;
    return task;
  }

  /**
   * Plánovač: obnovit, když od posledního profilu přibyla zhlédnutí a uplynulo `minAgeMs`
   * (výchozí 6 h, ~4× denně ≈ 8 000 z 10 000 jednotek kvóty YouTube), nebo jednou denně vždy.
   */
  async refreshIfStale(userId: string, minAgeMs = 6 * 3_600_000): Promise<void> {
    if (!this.#embedder || this.#running) return;
    const latest = await this.#repo.latestProfile(userId);
    if (latest) {
      const age = this.#now().getTime() - latest.profile.created_at.getTime();
      if (age < minAgeMs) return;
      if (age < DAY && (await this.#repo.countWatchesSince(userId, latest.profile.created_at)) === 0) return;
    }
    try {
      const result = await this.refresh(userId);
      this.#log('Objevuj obnoveno', result);
    } catch (error) {
      if (!(error instanceof DiscoverError && error.code === 'NOT_ENOUGH_DATA')) {
        this.#log('Objevuj se nepodařilo obnovit', { error: String(error) });
      }
    }
  }

  async refreshProfile(userId: string): Promise<number> {
    const embedder = this.#requireEmbedder();
    const now = this.#now();
    // Aktuální sledování; když je ho málo, delší okno, nakonec celá historie.
    let windowDays: number | null = null;
    let videos: HistoryVideo[] = [];
    for (const days of [this.windowDays, this.windowDays * 3, null]) {
      const since = days === null ? null : new Date(now.getTime() - days * DAY);
      videos = await this.#repo.listHistoryVideos(userId, embedder.model, now, since);
      windowDays = days;
      if (videos.length >= MIN_VIDEOS) break;
    }
    if (videos.length < MIN_VIDEOS) {
      throw new DiscoverError(
        'NOT_ENOUGH_DATA',
        `Na profil zájmů je potřeba aspoň 20 zhlédnutých videí s názvem (teď ${videos.length}). Pokud jsi historii právě nahrál, embeddingy názvů se ještě počítají.`,
      );
    }
    const clusters = buildTopics(videos, now);
    const samples = clusters.map((c) => ({
      titles: c.examples.map((v) => v.title),
      channels: c.examples.map((v) => v.channel_name ?? ''),
    }));
    let labels;
    let labeledBy = this.#labeler.name;
    try {
      labels = await this.#labeler.label(samples);
    } catch (error) {
      this.#log('Pojmenování témat selhalo, použita klíčová slova', { error: String(error) });
      const fallback = new KeywordTopicLabeler();
      labels = await fallback.label(samples);
      labeledBy = fallback.name;
    }
    const topics = mergeSameLabels(
      clusters.map((c, i) => ({
        label: labels[i]!.label,
        queries: labels[i]!.queries,
        weight: c.weight,
        recentShare: c.recentShare,
        videoCount: c.videoCount,
        centroid: c.centroid,
        exampleVideoIds: c.examples.slice(0, 8).map((v) => v.video_id),
      })),
    );
    await this.#repo.saveProfile(userId, embedder.model, videos.length, labeledBy, topics, windowDays);
    return topics.length;
  }

  async refreshRecommendations(userId: string): Promise<number> {
    const embedder = this.#requireEmbedder();
    const youtube = this.#youtube;
    if (!youtube) throw new DiscoverError('YOUTUBE_NOT_CONFIGURED', 'Chybí YOUTUBE_API_KEY v prostředí serveru.', 503);
    const latest = await this.#repo.latestProfile(userId);
    if (!latest) throw new DiscoverError('NO_PROFILE', 'Profil zájmů ještě neexistuje.');

    // 1) Hledání: každé téma 1–2 dotazy (100 jednotek kvóty za dotaz).
    const topicOf = new Map<string, string>();
    for (const topic of latest.topics) {
      for (const q of topic.queries.slice(0, 2)) {
        for (const id of await youtube.search(q, { maxResults: 25 })) if (!topicOf.has(id)) topicOf.set(id, topic.id);
      }
    }
    const excluded = await this.#repo.excludedYoutubeIds(userId, [...topicOf.keys()]);
    const ids = [...topicOf.keys()].filter((id) => !excluded.has(id));

    // 2) Detail: délka (bez Shorts a přenosů), zhlédnutí, popis.
    const details = (await youtube.videos(ids)).filter(
      (v) => !v.live && v.durationS !== null && v.durationS >= MIN_DURATION_S && v.durationS <= MAX_DURATION_S,
    );

    // 3) Řazení podle shody s tématem; důvod = nejpodobnější zhlédnuté video tématu.
    const vectors: number[][] = [];
    for (let i = 0; i < details.length; i += MAX_BATCH) {
      vectors.push(...(await embedder.embedDocuments(details.slice(i, i + MAX_BATCH).map(candidateText))));
    }
    const exampleIds = latest.topics.flatMap((t) => t.example_video_ids);
    const exampleVectors = await this.#repo.videoEmbeddings(exampleIds, embedder.model);
    const topics = new Map(latest.topics.map((t) => [t.id, { ...t, centroid: normalizeVector(t.centroid) }]));

    const scored: RecommendationInput[] = details.map((v, i) => {
      const topic = topics.get(topicOf.get(v.youtubeId)!)!;
      const vec = vectors[i]!;
      let reasonVideoId: string | null = null;
      let reasonSim = -1;
      for (const id of topic.example_video_ids) {
        const ev = exampleVectors.get(id);
        if (!ev) continue;
        const sim = dot(vec, ev);
        if (sim > reasonSim) {
          reasonSim = sim;
          reasonVideoId = id;
        }
      }
      const popularity = v.viewCount ? Math.log10(v.viewCount + 1) / 100 : 0;
      return toInput(v, topic.id, dot(vec, topic.centroid) + popularity, reasonVideoId);
    });

    const perTopic = new Map<string, RecommendationInput[]>();
    for (const r of scored.sort((a, b) => b.score - a.score)) {
      const list = perTopic.get(r.topicId) ?? [];
      // Max. 2 videa od jednoho kanálu na téma, ať doporučení nejsou jen jeden autor.
      if (list.length < PER_TOPIC && list.filter((x) => x.channelId && x.channelId === r.channelId).length < 2) list.push(r);
      perTopic.set(r.topicId, list);
    }
    const chosen = [...perTopic.values()].flat();
    const saved = await this.#repo.replaceRecommendations(userId, chosen);
    this.#log('Doporučení obnovena', { candidates: ids.length, saved, quota: youtube.quotaUsed });
    return saved;
  }

  /** Vše pro stránku Objevuj v jednom (témata, příklady z historie, knihovna, doporučení). */
  async state(userId: string) {
    const [latest, recs, progress] = await Promise.all([
      this.#repo.latestProfile(userId),
      this.#repo.listRecommendations(userId),
      this.#embedder ? this.#repo.videoEmbeddingStats(userId, this.#embedder.model) : Promise.resolve(null),
    ]);
    const topics = latest?.topics ?? [];
    const [titles, library] = await Promise.all([
      this.#repo.videoTitles([...new Set(topics.flatMap((t) => t.example_video_ids.slice(0, 4)))]),
      this.#repo.libraryForTopics(userId, topics.map((t) => t.id), 3),
    ]);
    const recDto = (r: (typeof recs)[number]) => ({
      id: r.id,
      youtubeId: r.youtube_id,
      title: r.title,
      channelName: r.channel_name,
      publishedAt: r.published_at,
      durationS: r.duration_s,
      viewCount: r.view_count === null ? null : Number(r.view_count),
      thumbnailUrl: r.thumbnail_url ?? `https://i.ytimg.com/vi/${r.youtube_id}/mqdefault.jpg`,
      url: `https://www.youtube.com/watch?v=${r.youtube_id}`,
      score: r.score,
      status: r.status,
      reason: r.reason_video_id ? { videoId: r.reason_video_id, title: r.reason_title } : null,
      libraryVideoId: r.library_video_id,
    });
    return {
      configured: { embeddings: this.embeddingsConfigured, youtube: this.youtubeConfigured },
      running: this.running,
      lastError: this.lastError ?? this.#indexError(),
      titleEmbeddings: progress,
      profile: latest
        ? {
            createdAt: latest.profile.created_at,
            videosUsed: latest.profile.videos_used,
            labeledBy: latest.profile.labeled_by,
            windowDays: latest.profile.window_days,
          }
        : null,
      topics: topics.map((t) => ({
        id: t.id,
        label: t.label,
        queries: t.queries,
        weight: t.weight,
        recentShare: t.recent_share,
        videoCount: t.video_count,
        examples: t.example_video_ids.slice(0, 4).map((id) => ({ videoId: id, title: titles.get(id)?.title ?? null, channelName: titles.get(id)?.channel_name ?? null })),
        library: library
          .filter((l) => l.topic_id === t.id)
          .map((l) => ({ videoId: l.video_id, youtubeId: l.youtube_id, title: l.title, channelName: l.channel_name })),
        recommendations: recs.filter((r) => r.topic_id === t.id).map(recDto),
      })),
    };
  }

  async dismiss(userId: string, id: string): Promise<void> {
    if (!(await this.#repo.setRecommendationStatus(userId, id, 'dismissed'))) {
      throw new DiscoverError('NOT_FOUND', 'Doporučení neexistuje.', 404);
    }
  }

  /** Vrací YouTube ID doporučení a označí ho jako otevřené (už se nebude nabízet znovu). */
  async open(userId: string, id: string): Promise<string> {
    const rec = await this.#repo.findRecommendation(userId, id);
    if (!rec) throw new DiscoverError('NOT_FOUND', 'Doporučení neexistuje.', 404);
    await this.#repo.setRecommendationStatus(userId, id, 'opened');
    return rec.youtube_id;
  }

  #requireEmbedder(): TextEmbedder {
    if (!this.#embedder) {
      throw new DiscoverError('EMBEDDINGS_NOT_CONFIGURED', 'Objevuj potřebuje embeddingy: chybí GEMINI_API_KEY, nebo je EMBEDDING_MODEL=off.', 503);
    }
    return this.#embedder;
  }
}

/** Shlukování občas rozdělí jedno téma na dvě; stejně pojmenovaná témata se sloučí. */
export function mergeSameLabels(topics: TopicInput[]): TopicInput[] {
  const merged = new Map<string, TopicInput>();
  for (const t of topics) {
    const key = t.label.trim().toLocaleLowerCase('cs');
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...t, queries: [...t.queries], exampleVideoIds: [...t.exampleVideoIds] });
      continue;
    }
    const total = existing.weight + t.weight;
    existing.centroid = normalizeVector(existing.centroid.map((x, i) => x * existing.weight + t.centroid[i]! * t.weight));
    existing.recentShare += t.recentShare;
    existing.videoCount += t.videoCount;
    existing.weight = total;
    existing.queries = [...new Set([...existing.queries, ...t.queries])].slice(0, 2);
    existing.exampleVideoIds = [...existing.exampleVideoIds.slice(0, 5), ...t.exampleVideoIds.slice(0, 3)];
  }
  return [...merged.values()].sort((a, b) => b.weight - a.weight);
}

function candidateText(v: YouTubeVideo): string {
  return [v.title, v.channelName ? `Kanál: ${v.channelName}` : null, v.description?.slice(0, 300)].filter(Boolean).join('\n');
}

function toInput(v: YouTubeVideo, topicId: string, score: number, reasonVideoId: string | null): RecommendationInput {
  return {
    topicId,
    youtubeId: v.youtubeId,
    title: v.title,
    channelName: v.channelName,
    channelId: v.channelId,
    description: v.description,
    publishedAt: v.publishedAt,
    durationS: v.durationS,
    viewCount: v.viewCount,
    thumbnailUrl: v.thumbnailUrl,
    score,
    reasonVideoId,
  };
}
