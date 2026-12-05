import { buildSegmentsRequest, PROMPT_VERSION } from './request.ts';

/** Rozhraní analyzátoru videa. Import závisí jen na něm, ne na konkrétním poskytovateli. */
export interface VideoAnalyzer {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  /** Vrací surový JSON odpovědi poskytovatele; validaci dělá volající. */
  analyze(videoUrl: string): Promise<unknown>;
}

export class ProviderError extends Error {
  readonly code: string;
  readonly httpStatus: number | null;
  constructor(code: string, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface GeminiClientOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Přímé volání `generateContent`. Veřejná YouTube URL jde do `fileData.fileUri`.
 * Klíč se posílá v hlavičce, ne v URL, aby se neobjevil v chybových hláškách ani logu.
 */
export class GeminiClient implements VideoAnalyzer {
  readonly provider = 'google-gemini';
  readonly model: string;
  readonly promptVersion = PROMPT_VERSION;
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: GeminiClientOptions) {
    if (!options.apiKey) throw new Error('GeminiClient vyžaduje API klíč.');
    this.#apiKey = options.apiKey;
    this.model = options.model;
    this.#baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.#timeoutMs = options.timeoutMs ?? 5 * 60_000;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async analyze(videoUrl: string): Promise<unknown> {
    return this.generate(buildSegmentsRequest(videoUrl));
  }

  /** Obecné volání generateContent s vlastním tělem požadavku (např. textové úlohy). */
  async generate(request: Record<string, unknown>): Promise<unknown> {
    const url = `${this.#baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.#apiKey },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new ProviderError(
        timedOut ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE',
        timedOut ? `Poskytovatel neodpověděl do ${Math.round(this.#timeoutMs / 1000)} s.` : 'Poskytovatel není dostupný.',
      );
    }

    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ProviderError('PROVIDER_INVALID_BODY', `Odpověď poskytovatele (HTTP ${response.status}) není JSON.`, response.status);
    }

    if (!response.ok) {
      const err = (body as { error?: { status?: string; message?: string } }).error;
      const status = err?.status ?? `HTTP_${response.status}`;
      const message = (err?.message ?? 'Neznámá chyba').slice(0, 500);
      throw new ProviderError(`PROVIDER_${status}`, `${status}: ${message}`, response.status);
    }
    return body;
  }
}
