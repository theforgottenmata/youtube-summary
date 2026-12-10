import type { Repository } from '../db/repository.ts';
import { EmbeddingError, MAX_BATCH, type TextEmbedder } from '../gemini/embeddings.ts';
import type { DiscoverRepository } from '../discover/discover-repository.ts';
import type { VideoDetailsFetcher } from '../discover/video-details.ts';

/**
 * Dopočítává embeddingy segmentů na pozadí: po startu (stávající analýzy), po každé nové
 * analýze a po opravě segmentu. Běží vždy jen jednou; další podnět během běhu se nezahodí.
 */
export class EmbeddingIndexer {
  readonly #repo: Repository;
  readonly #embedder: TextEmbedder;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  readonly #discover: DiscoverRepository | null;
  readonly #details: VideoDetailsFetcher | null;
  readonly #pauseMs: number;
  readonly #retryDelayMs: number;
  #running: Promise<void> | null = null;
  #again = false;
  lastError: string | null = null;

  constructor(options: {
    repository: Repository;
    embedder: TextEmbedder;
    /** Když je zadané, doplňuje i embeddingy názvů videí z historie (pro Objevuj). */
    discover?: DiscoverRepository | null;
    /** Když je zadané, před embeddingy videí doplní jejich popis a štítky z YouTube. */
    details?: VideoDetailsFetcher | null;
    /** Pauza mezi dávkami (šetrnost k limitům API při prvním doplnění tisíců videí). */
    pauseMs?: number;
    retryDelayMs?: number;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }) {
    this.#repo = options.repository;
    this.#embedder = options.embedder;
    this.#log = options.log ?? (() => {});
    this.#discover = options.discover ?? null;
    this.#details = options.details ?? null;
    this.#pauseMs = options.pauseMs ?? 0;
    this.#retryDelayMs = options.retryDelayMs ?? 65_000;
  }

  get model(): string {
    return this.#embedder.model;
  }

  /** Spustí doplnění na pozadí (nečeká se na něj). */
  get running(): boolean {
    return this.#running !== null;
  }

  schedule(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = this.#loop().finally(() => {
      this.#running = null;
    });
  }

  /** Pro testy a CLI: počká, až je vše doplněné. */
  async whenIdle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  /** Doplní vše, co chybí (segmenty, pak názvy videí). Vrací počet nových embeddingů. */
  async runOnce(): Promise<number> {
    let total = 0;
    // Celé segmenty (hledání), pak samotné poznatky (detekce novosti).
    for (const kind of ['segment', 'insight'] as const) {
      for (;;) {
        const batch = await this.#repo.listSegmentsNeedingEmbedding(this.#embedder.model, MAX_BATCH, kind);
        if (batch.length === 0) break;
        const vectors = await this.#embedWithRetry(batch.map((b) => b.content));
        await this.#repo.saveEmbeddings(
          this.#embedder.model,
          batch.map((b, i) => ({ segmentId: b.segment_id, contentHash: b.content_hash, embedding: vectors[i]! })),
          kind,
        );
        total += batch.length;
        if (batch.length < MAX_BATCH) break;
        await this.#pause();
      }
    }
    if (!this.#discover) return total;
    if (this.#details) {
      // Chyba detailů nesmí zastavit embeddingy: video se pak zakóduje jen z názvu a kanálu.
      try {
        await this.#details.runOnce();
      } catch (error) {
        this.#log('Detaily videí selhaly', { error: error instanceof Error ? error.message : String(error) });
      }
    }
    for (;;) {
      const batch = await this.#discover.listVideosNeedingEmbedding(this.#embedder.model, MAX_BATCH);
      if (batch.length === 0) break;
      const vectors = await this.#embedWithRetry(batch.map((b) => b.content));
      await this.#discover.saveVideoEmbeddings(
        this.#embedder.model,
        batch.map((b, i) => ({ videoId: b.video_id, contentHash: b.content_hash, embedding: vectors[i]! })),
      );
      total += batch.length;
      if (batch.length < MAX_BATCH) break;
      await this.#pause();
    }
    return total;
  }

  /** Při překročení minutového limitu API (429) počkat a zkusit znovu, max. 5×. */
  async #embedWithRetry(texts: string[]): Promise<number[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#embedder.embedDocuments(texts);
      } catch (error) {
        const limited = error instanceof EmbeddingError && (error.httpStatus === 429 || error.code === 'RESOURCE_EXHAUSTED');
        if (!limited || attempt >= 5) throw error;
        this.#log('Limit API pro embeddingy, čekám minutu', { attempt: attempt + 1 });
        await new Promise((r) => setTimeout(r, this.#retryDelayMs));
      }
    }
  }

  #pause(): Promise<void> {
    return this.#pauseMs > 0 ? new Promise((r) => setTimeout(r, this.#pauseMs)) : Promise.resolve();
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false;
      try {
        const count = await this.runOnce();
        this.lastError = null;
        if (count > 0) this.#log('Embeddingy doplněny', { items: count, model: this.#embedder.model });
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.#log('Embeddingy se nepodařilo doplnit', { error: this.lastError });
        return; // Další pokus při příštím podnětu nebo pravidelné kontrole.
      }
    } while (this.#again);
  }
}
