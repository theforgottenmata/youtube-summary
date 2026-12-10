import type { Repository, SearchRow, SegmentNoveltyRow, SimilarVideoRow } from '../db/repository.ts';
import type { TextEmbedder } from '../gemini/embeddings.ts';
import { classifySegment, summarizeNovelty, type SegmentNovelty, type VideoNovelty } from './novelty.ts';

export type MatchKind = 'text' | 'meaning' | 'both';
export interface HybridResult extends SearchRow {
  match: MatchKind;
}

/** Konstanta Reciprocal Rank Fusion (běžná hodnota z literatury). */
const RRF_K = 60;
/**
 * Pod touto podobností se výsledek jen podle významu nezobrazí (šum). Kalibrace na
 * gemini-embedding-001 (768 rozměrů, česky, 5. 12. 2026): související 0,68–0,74,
 * nesouvisející 0,52–0,64.
 */
const MIN_SIMILARITY = 0.66;

/** Slova dotazu: jen písmena a číslice, max. 8 slov. Nic dalšího nejde do tsquery. */
export function searchTerms(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
}

/**
 * Hybridní hledání: fulltext (přesná slova) + embeddingy (význam), sloučené přes RRF.
 * Bez embedderu, nebo když selže, vrací jen fulltext.
 */
export class SearchService {
  readonly #repo: Repository;
  readonly #embedder: TextEmbedder | null;
  readonly #cache = new Map<string, number[]>();

  constructor(options: { repository: Repository; embedder: TextEmbedder | null }) {
    this.#repo = options.repository;
    this.#embedder = options.embedder;
  }

  get semanticEnabled(): boolean {
    return this.#embedder !== null;
  }

  async search(userId: string, query: string, limit = 30): Promise<{ terms: string[]; semantic: boolean; results: HybridResult[] }> {
    const terms = searchTerms(query);
    const text = query.trim().slice(0, 300);
    const [lexical, semantic] = await Promise.all([
      this.#repo.searchSegments(userId, terms, 50),
      this.#semantic(userId, text),
    ]);

    const merged = new Map<string, { row: SearchRow; score: number; text: boolean; meaning: boolean }>();
    lexical.forEach((row, i) => {
      merged.set(row.segment_id, { row, score: 1 / (RRF_K + i + 1), text: true, meaning: false });
    });
    (semantic ?? [])
      .filter((row) => row.rank >= MIN_SIMILARITY)
      .forEach((row, i) => {
        const existing = merged.get(row.segment_id);
        const score = 1 / (RRF_K + i + 1);
        if (existing) {
          existing.score += score;
          existing.meaning = true;
        } else {
          merged.set(row.segment_id, { row, score, text: false, meaning: true });
        }
      });

    const results = [...merged.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ row, score, text: t, meaning }) => ({
        ...row,
        rank: score,
        match: (t && meaning ? 'both' : t ? 'text' : 'meaning') as MatchKind,
      }));
    return { terms, semantic: semantic !== null, results };
  }

  async similarVideos(userId: string, videoId: string, limit = 6): Promise<SimilarVideoRow[]> {
    if (!this.#embedder) return [];
    return this.#repo.similarVideos(userId, videoId, this.#embedder.model, limit);
  }

  /** Novost segmentů videa proti dřív viděným videím; null = embeddingy vypnuté. */
  async novelty(userId: string, videoId: string): Promise<{ summary: VideoNovelty; segments: Array<SegmentNoveltyRow & { kind: SegmentNovelty }> } | null> {
    if (!this.#embedder) return null;
    const rows = await this.#repo.segmentNovelty(userId, videoId, this.#embedder.model);
    const segments = rows.map((r) => ({ ...r, kind: classifySegment(r.similarity) }));
    return { summary: summarizeNovelty(segments.map((s) => s.kind)), segments };
  }

  async #semantic(userId: string, text: string): Promise<SearchRow[] | null> {
    if (!this.#embedder || text.length < 2) return null;
    try {
      let vector = this.#cache.get(text);
      if (!vector) {
        vector = await this.#embedder.embedQuery(text);
        if (this.#cache.size >= 200) this.#cache.delete(this.#cache.keys().next().value!);
        this.#cache.set(text, vector);
      }
      return await this.#repo.semanticSearch(userId, vector, this.#embedder.model, 50);
    } catch {
      return null;
    }
  }
}
