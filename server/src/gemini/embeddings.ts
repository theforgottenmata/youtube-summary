/**
 * Textové embeddingy přes Gemini API (batchEmbedContents / embedContent, v1beta).
 * Tvar volání ověřený z discovery dokumentu (revize 20261204). Model je konfigurovatelný
 * (EMBEDDING_MODEL); `npm run embeddings -- --check` ověří model se skutečným klíčem.
 */
export interface TextEmbedder {
  readonly model: string;
  readonly dimensions: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export class EmbeddingError extends Error {
  readonly code: string;
  readonly httpStatus: number | null;
  constructor(code: string, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'EmbeddingError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
/** batchEmbedContents přijme nejvýš 100 požadavků. */
export const MAX_BATCH = 100;

/** Zkrácení (Matryoshka) a normalizace na jednotkovou délku, aby šlo porovnávat kosinem. */
export function normalize(values: number[], dimensions: number): number[] {
  if (values.length < dimensions) {
    throw new EmbeddingError('DIMENSION_MISMATCH', `Embedding má ${values.length} rozměrů, očekáváno ${dimensions}.`);
  }
  const cut = values.slice(0, dimensions);
  const norm = Math.sqrt(cut.reduce((sum, v) => sum + v * v, 0));
  if (!Number.isFinite(norm) || norm === 0) throw new EmbeddingError('INVALID_EMBEDDING', 'Embedding je nulový.');
  return cut.map((v) => v / norm);
}

export class GeminiEmbedder implements TextEmbedder {
  readonly model: string;
  readonly dimensions: number;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;

  constructor(options: { apiKey: string; model: string; dimensions?: number; baseUrl?: string; fetchImpl?: typeof fetch }) {
    this.#apiKey = options.apiKey;
    this.model = options.model;
    this.dimensions = options.dimensions ?? 768;
    this.#baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (texts.length > MAX_BATCH) throw new EmbeddingError('BATCH_TOO_LARGE', `Nejvýš ${MAX_BATCH} textů naráz.`);
    const body = await this.#call('batchEmbedContents', {
      requests: texts.map((text) => this.#request(text, 'RETRIEVAL_DOCUMENT')),
    });
    const embeddings = Array.isArray(body['embeddings']) ? body['embeddings'] : [];
    if (embeddings.length !== texts.length) {
      throw new EmbeddingError('UNEXPECTED_BATCH_SIZE', `Vráceno ${embeddings.length} embeddingů pro ${texts.length} textů.`);
    }
    return embeddings.map((e) => normalize(values(e), this.dimensions));
  }

  async embedQuery(text: string): Promise<number[]> {
    const body = await this.#call('embedContent', this.#request(text, 'RETRIEVAL_QUERY'));
    return normalize(values(body['embedding']), this.dimensions);
  }

  #request(text: string, taskType: string) {
    return {
      model: `models/${this.model}`,
      content: { parts: [{ text }] },
      taskType,
      outputDimensionality: this.dimensions,
    };
  }

  async #call(method: string, payload: unknown): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/models/${encodeURIComponent(this.model)}:${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.#apiKey },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new EmbeddingError('PROVIDER_UNREACHABLE', 'Služba pro embeddingy není dostupná.');
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = (json['error'] ?? {}) as { status?: string; message?: string };
      const code = error.status ?? `HTTP_${response.status}`;
      throw new EmbeddingError(code, `${code}: ${(error.message ?? '').slice(0, 300)}`, response.status);
    }
    return json;
  }
}

function values(embedding: unknown): number[] {
  const v = (embedding as { values?: unknown } | null)?.values;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'number')) {
    throw new EmbeddingError('INVALID_EMBEDDING', 'Odpověď neobsahuje hodnoty embeddingu.');
  }
  return v;
}
