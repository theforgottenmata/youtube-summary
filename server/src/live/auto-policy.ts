import type { TextEmbedder } from '../gemini/embeddings.ts';
import type { OverviewRepository } from '../overview/overview-repository.ts';

/**
 * Kdy se video samo analyzuje (analýza stojí kredity, takže jen to, co za to stojí):
 * - patří k tématu, které je pro uživatele učení (podle Přehledu),
 * - živě sledované video: aspoň polovina nebo 10 minut, a délka od 3 minut do limitu.
 */
export interface AutoPolicyOptions {
  overview?: OverviewRepository | null;
  embedder?: TextEmbedder | null;
  /** Nejdelší video k automatické analýze (min); delší jen ručně. */
  maxMinutes?: number;
}

export const MIN_DURATION_S = 180;
const ENOUGH_WATCHED_S = 600;
const MIN_WATCHED_S = 120;

export type SkipReason = 'not_learning' | 'too_short' | 'too_long' | 'not_watched_enough';

export interface WatchProgress {
  watchedSeconds: number;
  durationSeconds: number | null;
}

export class AutoAnalysisPolicy {
  readonly #overview: OverviewRepository | null;
  readonly #embedder: TextEmbedder | null;
  readonly maxSeconds: number;
  /** Výsledek podle videa: průběh se hlásí každou minutu, embedding stačí jednou. */
  readonly #cache = new Map<string, { learning: boolean; topic: string | null }>();

  constructor(options: AutoPolicyOptions = {}) {
    this.#overview = options.overview ?? null;
    this.#embedder = options.embedder ?? null;
    this.maxSeconds = Math.max(1, options.maxMinutes ?? 45) * 60;
  }

  /** Učení podle nejbližšího tématu z Přehledu. Bez Přehledu nebo embeddingů se nerozhoduje (true). */
  async learningTopic(
    userId: string,
    video: { id: string; title: string | null; channel_name: string | null },
  ): Promise<{ learning: boolean; topic: string | null }> {
    const cached = this.#cache.get(video.id);
    if (cached) return cached;
    const result = await this.#classify(userId, video);
    if (this.#cache.size > 500) this.#cache.clear();
    this.#cache.set(video.id, result);
    return result;
  }

  async #classify(userId: string, video: { title: string | null; channel_name: string | null }) {
    if (!this.#overview || !this.#embedder || !video.title) return { learning: true, topic: null };
    const topics = ((await this.#overview.latestProfile(userId))?.topics ?? []).filter((t) => t.kind !== null);
    if (topics.length === 0) return { learning: true, topic: null };
    const text = [video.title, video.channel_name ? `Kanál: ${video.channel_name}` : null].filter(Boolean).join('\n');
    const [vector] = await this.#embedder.embedDocuments([text]);
    let best = topics[0]!;
    let bestSim = -Infinity;
    for (const t of topics) {
      const sim = t.centroid.reduce((s, x, d) => s + x * vector![d]!, 0);
      if (sim > bestSim) [best, bestSim] = [t, sim];
    }
    return { learning: best.kind === 'learn', topic: best.label };
  }

  /** Živé sledování: viděl dost a délka dává smysl? null = ano, jinak důvod. */
  watchCheck(progress: WatchProgress): SkipReason | null {
    const { watchedSeconds, durationSeconds } = progress;
    if (durationSeconds !== null && durationSeconds < MIN_DURATION_S) return 'too_short';
    if (durationSeconds !== null && durationSeconds > this.maxSeconds) return 'too_long';
    const enough = durationSeconds ? Math.min(ENOUGH_WATCHED_S, durationSeconds / 2) : ENOUGH_WATCHED_S;
    if (watchedSeconds < Math.max(MIN_WATCHED_S, enough)) return 'not_watched_enough';
    return null;
  }
}
