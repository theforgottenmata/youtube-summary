import { z } from 'zod';
import { canonicalVideoUrl, parseYouTubeId } from '../domain/youtube.ts';
import { DEFAULT_SEGMENT_RULES, validateSegmentsPayload, type SegmentRules } from '../domain/segments.ts';
import { ProviderError, type AnalysisDepth, type VideoAnalyzer } from '../gemini/client.ts';
import { extractModelOutput, ResponseFormatError, type ExtractedOutput } from '../gemini/response.ts';
import type { EffectiveSegmentRow, Repository, RunRow, RunTrigger, SegmentCorrection, VideoRow } from '../db/repository.ts';
import type { VideoMetadataFetcher } from './metadata.ts';
import { parseNote } from '../domain/note.ts';

export class ImportError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
    this.status = status;
  }
}

export interface ImportRequestResult {
  video: VideoRow;
  run: RunRow;
  /** `reused`: existující úspěšná analýza, `in_progress`: už běží, `started`: nový běh. */
  outcome: 'reused' | 'in_progress' | 'started';
}

export interface ImportServiceOptions {
  repository: Repository;
  analyzer: VideoAnalyzer | null;
  metadata?: VideoMetadataFetcher | null;
  rules?: SegmentRules;
  now?: () => number;
  log?: (message: string, details?: Record<string, unknown>) => void;
  /** Po uložení analýzy nebo opravě segmentu (např. přepočet embeddingů). */
  onSegmentsChanged?: () => void;
}

const CorrectionSchema = z
  .strictObject({
    start_s: z.number().int().nonnegative().optional(),
    end_s: z.number().int().nonnegative().optional(),
    topic: z.string().trim().min(1).optional(),
    insight: z.string().trim().min(1).optional(),
    visual_evidence: z.string().trim().min(1).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Oprava neobsahuje žádné pole.' });

/**
 * Import jednoho videa: rozpoznání ID, deduplikace, asynchronní analýza, validace a uložení.
 * Zpracování běží ve stejném procesu; stav je v DB, takže ho UI může průběžně číst.
 */
export class ImportService {
  readonly #repo: Repository;
  readonly #analyzer: VideoAnalyzer | null;
  readonly #metadata: VideoMetadataFetcher | null;
  readonly #rules: SegmentRules;
  readonly #now: () => number;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  readonly #pending = new Set<Promise<void>>();
  readonly #onSegmentsChanged: () => void;

  constructor(options: ImportServiceOptions) {
    this.#repo = options.repository;
    this.#analyzer = options.analyzer;
    this.#metadata = options.metadata ?? null;
    this.#rules = options.rules ?? DEFAULT_SEGMENT_RULES;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => {});
    this.#onSegmentsChanged = options.onSegmentsChanged ?? (() => {});
  }

  get analyzerConfigured(): boolean {
    return this.#analyzer !== null;
  }

  async requestImport(userId: string, input: string, options: { force?: boolean } = {}): Promise<ImportRequestResult> {
    const youtubeId = parseYouTubeId(input);
    if (!youtubeId) {
      throw new ImportError('INVALID_URL', 'Odkaz nevypadá jako YouTube video (watch, youtu.be, shorts, embed, live).');
    }

    const analyzer = this.#requireAnalyzer();
    const video = await this.#repo.upsertVideo(youtubeId, canonicalVideoUrl(youtubeId));
    await this.#repo.addToLibrary(userId, video.id);
    if (!video.title) this.#fetchMetadataInBackground(video);

    const active = await this.#repo.findActiveRun(video.id);
    if (active) return { video, run: active, outcome: 'in_progress' };

    if (!options.force) {
      const reusable = await this.#repo.findReusableRun(video.id, analyzer.model, analyzer.promptVersion);
      if (reusable) return { video, run: reusable, outcome: 'reused' };
    }

    return this.#startRun(video, analyzer);
  }

  /** Video do knihovny bez analýzy (oblíbené, poznámka z rozšíření); název se doplní na pozadí. */
  async ensureInLibrary(userId: string, input: string): Promise<VideoRow> {
    const youtubeId = parseYouTubeId(input);
    if (!youtubeId) throw new ImportError('INVALID_URL', 'Odkaz nevypadá jako YouTube video.');
    const video = await this.#repo.upsertVideo(youtubeId, canonicalVideoUrl(youtubeId));
    await this.#repo.addToLibrary(userId, video.id);
    if (!video.title) this.#fetchMetadataInBackground(video);
    return video;
  }

  /**
   * Analýza videa, které už je v knihovně (z historie nebo po chybě). Existující úspěšnou
   * analýzu se stejným modelem a zadáním znovu použije.
   */
  async analyze(userId: string, videoId: string, options: { trigger?: RunTrigger } = {}): Promise<ImportRequestResult> {
    const video = await this.#requireVideoInLibrary(userId, videoId);
    const active = await this.#repo.findActiveRun(video.id);
    if (active) return { video, run: active, outcome: 'in_progress' };
    const analyzer = this.#requireAnalyzer();
    const reusable = await this.#repo.findReusableRun(video.id, analyzer.model, analyzer.promptVersion);
    if (reusable) return { video, run: reusable, outcome: 'reused' };
    return this.#startRun(video, analyzer, options.trigger ?? 'manual');
  }

  /** Běžící nebo znovu použitelná úspěšná analýza (bez spuštění nové). */
  async existingAnalysis(videoId: string): Promise<{ run: RunRow; outcome: 'in_progress' | 'reused' } | null> {
    const active = await this.#repo.findActiveRun(videoId);
    if (active) return { run: active, outcome: 'in_progress' };
    if (!this.#analyzer) return null;
    const reusable = await this.#repo.findReusableRun(videoId, this.#analyzer.model, this.#analyzer.promptVersion);
    return reusable ? { run: reusable, outcome: 'reused' } : null;
  }

  async getVideoDetail(userId: string, videoId: string) {
    const video = await this.#requireVideoInLibrary(userId, videoId);
    const runs = await this.#repo.listRuns(video.id);
    const segments = video.current_analysis_run_id
      ? await this.#repo.listEffectiveSegments(video.current_analysis_run_id)
      : [];
    const watches = await this.#repo.listWatchEvents(userId, video.id, 50);
    const note = video.current_analysis_run_id ? await this.#repo.findNoteForRun(video.current_analysis_run_id) : null;
    return { video, runs, segments, watches, note };
  }

  async correctSegment(userId: string, segmentId: string, body: unknown): Promise<EffectiveSegmentRow> {
    const parsed = CorrectionSchema.safeParse(body);
    if (!parsed.success) {
      throw new ImportError('INVALID_CORRECTION', parsed.error.issues.map((i) => i.message).join(' '));
    }
    const segment = await this.#repo.findEffectiveSegment(segmentId);
    if (!segment) throw new ImportError('NOT_FOUND', 'Segment neexistuje.', 404);
    await this.#requireVideoInLibrary(userId, segment.video_id);

    const correction = parsed.data as SegmentCorrection;
    const start = correction.start_s ?? segment.start_s;
    const end = correction.end_s ?? segment.end_s;
    if (start >= end) {
      throw new ImportError('INVALID_CORRECTION', `Začátek (${start} s) musí být před koncem (${end} s).`);
    }
    const siblings = await this.#repo.listEffectiveSegments(segment.analysis_run_id);
    const prev = siblings.find((s) => s.position === segment.position - 1);
    const next = siblings.find((s) => s.position === segment.position + 1);
    if (prev && start < prev.end_s) {
      throw new ImportError('INVALID_CORRECTION', `Segment by se překrýval s předchozím (konec ${prev.end_s} s).`);
    }
    if (next && end > next.start_s) {
      throw new ImportError('INVALID_CORRECTION', `Segment by se překrýval s následujícím (začátek ${next.start_s} s).`);
    }

    await this.#repo.upsertCorrection(segmentId, correction);
    this.#onSegmentsChanged();
    const updated = await this.#repo.findEffectiveSegment(segmentId);
    if (!updated) throw new ImportError('NOT_FOUND', 'Segment neexistuje.', 404);
    return updated;
  }

  async revertSegment(userId: string, segmentId: string): Promise<EffectiveSegmentRow> {
    const segment = await this.#repo.findEffectiveSegment(segmentId);
    if (!segment) throw new ImportError('NOT_FOUND', 'Segment neexistuje.', 404);
    await this.#requireVideoInLibrary(userId, segment.video_id);
    await this.#repo.deleteCorrection(segmentId);
    this.#onSegmentsChanged();
    const reverted = await this.#repo.findEffectiveSegment(segmentId);
    if (!reverted) throw new ImportError('NOT_FOUND', 'Segment neexistuje.', 404);
    return reverted;
  }

  /** Počká na doběhnutí všech rozběhnutých analýz (testy, CLI, řízené vypnutí). */
  async whenIdle(): Promise<void> {
    while (this.#pending.size > 0) {
      await Promise.allSettled([...this.#pending]);
    }
  }

  // --- interní ---------------------------------------------------------------

  #requireAnalyzer(): VideoAnalyzer {
    if (!this.#analyzer) {
      throw new ImportError(
        'ANALYZER_NOT_CONFIGURED',
        'Analýza není nastavená: chybí GEMINI_API_KEY v prostředí serveru.',
        503,
      );
    }
    return this.#analyzer;
  }

  async #requireVideoInLibrary(userId: string, videoId: string): Promise<VideoRow> {
    const video = z.uuid().safeParse(videoId).success ? await this.#repo.findVideo(videoId) : null;
    if (!video || !(await this.#repo.isInLibrary(userId, video.id))) {
      throw new ImportError('NOT_FOUND', 'Video v knihovně neexistuje.', 404);
    }
    return video;
  }

  async #startRun(video: VideoRow, analyzer: VideoAnalyzer, trigger: RunTrigger = 'manual'): Promise<ImportRequestResult> {
    const { run, created } = await this.#repo.createRunOrGetActive(
      video.id,
      analyzer.provider,
      analyzer.model,
      analyzer.promptVersion,
      trigger,
    );
    if (!created) return { video, run, outcome: 'in_progress' };

    // Ruční spuštění = uživatel si video vybral → plný obraz. Automatické (live/auto) šetří.
    const depth = trigger === 'manual' ? 'full' : 'economy';
    const task = this.#process(video, run, analyzer, depth).catch((error: unknown) => {
      this.#log('Neošetřená chyba při zpracování', { runId: run.id, error: String(error) });
    });
    this.#pending.add(task);
    void task.finally(() => this.#pending.delete(task));
    return { video, run, outcome: 'started' };
  }

  async #process(video: VideoRow, run: RunRow, analyzer: VideoAnalyzer, depth: AnalysisDepth): Promise<void> {
    await this.#repo.markRunning(run.id);
    const started = this.#now();
    const elapsed = () => Math.max(0, Math.round(this.#now() - started));
    this.#log('Analýza spuštěna', { runId: run.id, youtubeId: video.youtube_id, model: analyzer.model });

    let raw: unknown;
    try {
      raw = await analyzer.analyze(video.source_url, { depth });
    } catch (error) {
      const code = error instanceof ProviderError ? error.code : 'PROVIDER_ERROR';
      const message = error instanceof Error ? error.message : String(error);
      await this.#repo.completeRunFailure(run.id, { errorCode: code, errorMessage: message, durationMs: elapsed() });
      this.#log('Analýza selhala u poskytovatele', { runId: run.id, code });
      return;
    }
    const durationMs = elapsed();

    let extracted: ExtractedOutput;
    try {
      extracted = extractModelOutput(raw);
    } catch (error) {
      const code = error instanceof ResponseFormatError ? error.code : 'RESPONSE_FORMAT_ERROR';
      const message = error instanceof Error ? error.message : String(error);
      await this.#repo.completeRunFailure(run.id, {
        errorCode: code,
        errorMessage: message,
        durationMs,
        rawResponse: raw,
      });
      this.#log('Odpověď nemá očekávaný tvar', { runId: run.id, code });
      return;
    }

    const outcome = {
      durationMs,
      modelVersion: extracted.modelVersion,
      responseShape: extracted.shape,
      providerState: extracted.providerState,
      usageMetadata: extracted.usageMetadata,
      rawResponse: raw,
    };

    const validation = validateSegmentsPayload(extracted.payload, this.#rules);
    if (!validation.ok) {
      const first = validation.issues[0];
      await this.#repo.completeRunFailure(run.id, {
        ...outcome,
        errorCode: first?.code === 'SEGMENTS_EMPTY' ? 'SEGMENTS_EMPTY' : 'VALIDATION_FAILED',
        errorMessage: first?.message ?? 'Výstup neprošel validací.',
        validationIssues: validation.issues,
      });
      this.#log('Výstup neprošel validací', { runId: run.id, issues: validation.issues.length });
      return;
    }

    await this.#repo.completeRunSuccess(run.id, outcome, validation.segments);
    // Zápisek je doplněk: když chybí nebo je vadný, analýza platí a zápisek se dopočítá ze segmentů.
    const note = parseNote(
      (extracted.payload as Record<string, unknown> | null)?.['note'],
      Math.max(...validation.segments.map((seg) => seg.end_s)),
    );
    if (note) {
      await this.#repo.saveNote(run.id, note, { source: 'analysis', model: analyzer.model, promptVersion: analyzer.promptVersion });
    }
    this.#onSegmentsChanged();
    this.#log('Analýza uložena', {
      runId: run.id,
      segments: validation.segments.length,
      durationMs,
      totalTokens: extracted.usageMetadata?.totalTokenCount ?? null,
    });
  }

  #fetchMetadataInBackground(video: VideoRow): void {
    const fetcher = this.#metadata;
    if (!fetcher) return;
    const task = fetcher
      .fetch(video.youtube_id)
      .then((meta) => (meta ? this.#repo.updateVideoMetadata(video.id, meta) : undefined))
      .catch(() => undefined);
    this.#pending.add(task);
    void task.finally(() => this.#pending.delete(task));
  }
}
