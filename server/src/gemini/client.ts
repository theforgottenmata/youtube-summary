import { buildSegmentsRequest, PROMPT_VERSION } from './request.ts';

/** Rozhraní analyzátoru videa. Import závisí jen na něm, ne na konkrétním poskytovateli. */
/** Hloubka analýzy obrazu; řeč model slyší vždy celou. */
export type AnalysisDepth = 'full' | 'economy';

export interface VideoAnalyzer {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  /**
   * Vrací surový JSON odpovědi poskytovatele; validaci dělá volající.
   * `full` = každý snímek po vteřině (video, které si uživatel vybral), `economy` = `ANALYSIS_FPS`.
   */
  analyze(videoUrl: string, options?: { depth?: AnalysisDepth }): Promise<unknown>;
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
  /** Snímků za sekundu při analýze videa (null = výchozí API, 1 snímek/s). */
  analysisFps?: number | null;
  /**
   * Úroveň přemýšlení pro všechna volání (low/medium/high), pokud si ji požadavek neurčí sám.
   * Použije se jen u modelů Gemini 3 a novějších; null = výchozí modelu.
   */
  thinkingLevel?: string | null;
  /** Denní rozpočet: kontrola před voláním a evidence spotřeby po něm. */
  budget?: {
    check(): Promise<void>;
    record(model: string, usage: Record<string, unknown> | null | undefined): Promise<void>;
  } | null;
}

/** thinkingLevel podporují modely Gemini 3 a novější; starším by požadavek s ním selhal. */
export function supportsThinkingLevel(model: string): boolean {
  const major = /^gemini-(\d+)/.exec(model)?.[1];
  return major !== undefined && Number(major) >= 3;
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
  readonly #analysisFps: number | null;
  readonly #thinkingLevel: string | null;
  readonly #budget: GeminiClientOptions['budget'];

  constructor(options: GeminiClientOptions) {
    if (!options.apiKey) throw new Error('GeminiClient vyžaduje API klíč.');
    this.#apiKey = options.apiKey;
    this.model = options.model;
    this.#baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.#timeoutMs = options.timeoutMs ?? 5 * 60_000;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#analysisFps = options.analysisFps ?? null;
    this.#budget = options.budget ?? null;
    this.#thinkingLevel = options.thinkingLevel && supportsThinkingLevel(options.model) ? options.thinkingLevel : null;
  }

  async analyze(videoUrl: string, options: { depth?: AnalysisDepth } = {}): Promise<unknown> {
    const fps = options.depth === 'full' ? null : this.#analysisFps;
    return this.generate(buildSegmentsRequest(videoUrl, { fps }));
  }

  /** Obecné volání generateContent s vlastním tělem požadavku (např. textové úlohy). */
  async generate(request: Record<string, unknown>): Promise<unknown> {
    if (this.#thinkingLevel) {
      const config = (request['generationConfig'] ?? {}) as Record<string, unknown>;
      if (!config['thinkingConfig']) {
        request = { ...request, generationConfig: { ...config, thinkingConfig: { thinkingLevel: this.#thinkingLevel } } };
      }
    }
    await this.#budget?.check();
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
    await this.#budget?.record(this.model, (body as { usageMetadata?: Record<string, unknown> }).usageMetadata);
    return body;
  }
}
