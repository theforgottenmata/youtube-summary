import type { Repository } from '../db/repository.ts';
import { MAX_BATCH, type TextEmbedder } from '../gemini/embeddings.ts';

/**
 * Dopočítává embeddingy segmentů na pozadí: po startu (stávající analýzy), po každé nové
 * analýze a po opravě segmentu. Běží vždy jen jednou; další podnět během běhu se nezahodí.
 */
export class EmbeddingIndexer {
  readonly #repo: Repository;
  readonly #embedder: TextEmbedder;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  #running: Promise<void> | null = null;
  #again = false;
  lastError: string | null = null;

  constructor(options: {
    repository: Repository;
    embedder: TextEmbedder;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }) {
    this.#repo = options.repository;
    this.#embedder = options.embedder;
    this.#log = options.log ?? (() => {});
  }

  get model(): string {
    return this.#embedder.model;
  }

  /** Spustí doplnění na pozadí (nečeká se na něj). */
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

  /** Doplní vše, co chybí. Vrací počet nových embeddingů. */
  async runOnce(): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await this.#repo.listSegmentsNeedingEmbedding(this.#embedder.model, MAX_BATCH);
      if (batch.length === 0) return total;
      const vectors = await this.#embedder.embedDocuments(batch.map((b) => b.content));
      await this.#repo.saveEmbeddings(
        this.#embedder.model,
        batch.map((b, i) => ({ segmentId: b.segment_id, contentHash: b.content_hash, embedding: vectors[i]! })),
      );
      total += batch.length;
      if (batch.length < MAX_BATCH) return total;
    }
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false;
      try {
        const count = await this.runOnce();
        this.lastError = null;
        if (count > 0) this.#log('Embeddingy doplněny', { segments: count, model: this.#embedder.model });
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.#log('Embeddingy se nepodařilo doplnit', { error: this.lastError });
        return; // Další pokus při příštím podnětu nebo pravidelné kontrole.
      }
    } while (this.#again);
  }
}
