import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { Segment, ValidationIssue } from '../domain/segments.ts';
import type { UsageMetadata } from '../gemini/response.ts';

type Queryable = PGlite | Transaction;

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface VideoRow {
  id: string;
  youtube_id: string;
  source_url: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  current_analysis_run_id: string | null;
  created_at: Date;
}

export interface RunRow {
  id: string;
  video_id: string;
  status: RunStatus;
  provider: string;
  model: string;
  model_version: string | null;
  prompt_version: string;
  response_shape: string | null;
  provider_state: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  duration_ms: number | null;
  usage_metadata: UsageMetadata | null;
  error_code: string | null;
  error_message: string | null;
  validation_issues: ValidationIssue[] | null;
  created_at: Date;
}

/** Sloupce běhu bez surové odpovědi (ta se vrací jen na vyžádání). */
const RUN_COLUMNS = `id, video_id, status, provider, model, model_version, prompt_version, response_shape,
  provider_state, started_at, finished_at, duration_ms, usage_metadata, error_code, error_message,
  validation_issues, created_at`;

export interface EffectiveSegmentRow {
  id: string;
  analysis_run_id: string;
  video_id: string;
  position: number;
  start_s: number;
  end_s: number;
  topic: string;
  insight: string;
  visual_evidence: string;
  corrected: boolean;
  corrected_at: Date | null;
  model_start_s: number;
  model_end_s: number;
  model_topic: string;
  model_insight: string;
  model_visual_evidence: string;
}

export interface LibraryRow extends VideoRow {
  added_at: Date;
  latest_run_id: string | null;
  latest_status: RunStatus | null;
  latest_error_code: string | null;
  segment_count: number;
}

export interface SearchRow {
  segment_id: string;
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  start_s: number;
  end_s: number;
  topic: string;
  insight: string;
  visual_evidence: string;
  corrected: boolean;
  rank: number;
}

export interface RunOutcome {
  modelVersion: string | null;
  responseShape: string | null;
  providerState: string | null;
  durationMs: number;
  usageMetadata: UsageMetadata | null;
  rawResponse: unknown;
}

export interface SegmentCorrection {
  start_s?: number;
  end_s?: number;
  topic?: string;
  insight?: string;
  visual_evidence?: string;
}

function json(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

export class Repository {
  readonly db: PGlite;

  constructor(db: PGlite) {
    this.db = db;
  }

  // --- videa a knihovna ------------------------------------------------------

  async upsertVideo(youtubeId: string, sourceUrl: string): Promise<VideoRow> {
    await this.db.query(
      `insert into videos (youtube_id, source_url) values ($1, $2) on conflict (youtube_id) do nothing`,
      [youtubeId, sourceUrl],
    );
    const video = await this.findVideoByYoutubeId(youtubeId);
    if (!video) throw new Error(`Video ${youtubeId} se nepodařilo uložit.`);
    return video;
  }

  async findVideoByYoutubeId(youtubeId: string): Promise<VideoRow | null> {
    const { rows } = await this.db.query<VideoRow>('select * from videos where youtube_id = $1', [youtubeId]);
    return rows[0] ?? null;
  }

  async findVideo(videoId: string): Promise<VideoRow | null> {
    const { rows } = await this.db.query<VideoRow>('select * from videos where id = $1', [videoId]);
    return rows[0] ?? null;
  }

  async updateVideoMetadata(
    videoId: string,
    meta: { title: string | null; channelName: string | null; thumbnailUrl: string | null },
  ): Promise<void> {
    await this.db.query(
      `update videos set
         title = coalesce($2, title),
         channel_name = coalesce($3, channel_name),
         thumbnail_url = coalesce($4, thumbnail_url)
       where id = $1`,
      [videoId, meta.title, meta.channelName, meta.thumbnailUrl],
    );
  }

  async addToLibrary(userId: string, videoId: string): Promise<void> {
    await this.db.query(
      `insert into library_items (user_id, video_id) values ($1, $2) on conflict do nothing`,
      [userId, videoId],
    );
  }

  async isInLibrary(userId: string, videoId: string): Promise<boolean> {
    const { rows } = await this.db.query(
      'select 1 from library_items where user_id = $1 and video_id = $2',
      [userId, videoId],
    );
    return rows.length > 0;
  }

  async listLibrary(userId: string): Promise<LibraryRow[]> {
    const { rows } = await this.db.query<LibraryRow>(
      `select v.*, li.added_at,
              r.id as latest_run_id, r.status as latest_status, r.error_code as latest_error_code,
              (select count(*)::int from segments s where s.analysis_run_id = v.current_analysis_run_id) as segment_count
         from library_items li
         join videos v on v.id = li.video_id
         left join lateral (
           select id, status, error_code from analysis_runs
            where video_id = v.id order by created_at desc limit 1
         ) r on true
        where li.user_id = $1
        order by li.added_at desc`,
      [userId],
    );
    return rows;
  }

  // --- běhy analýzy ----------------------------------------------------------

  async findActiveRun(videoId: string): Promise<RunRow | null> {
    const { rows } = await this.db.query<RunRow>(
      `select ${RUN_COLUMNS} from analysis_runs where video_id = $1 and status in ('queued', 'running')`,
      [videoId],
    );
    return rows[0] ?? null;
  }

  /** Úspěšná analýza se stejným modelem a verzí zadání → není důvod ji opakovat. */
  async findReusableRun(videoId: string, model: string, promptVersion: string): Promise<RunRow | null> {
    const { rows } = await this.db.query<RunRow>(
      `select ${RUN_COLUMNS} from analysis_runs
        where video_id = $1 and status = 'succeeded' and model = $2 and prompt_version = $3
        order by created_at desc limit 1`,
      [videoId, model, promptVersion],
    );
    return rows[0] ?? null;
  }

  /**
   * Založí běh ve stavu `queued`. Pokud už pro video jiný běh probíhá, vrátí ten
   * (unikátní index zaručí, že dva souběžné požadavky nezaloží dva běhy).
   */
  async createRunOrGetActive(
    videoId: string,
    provider: string,
    model: string,
    promptVersion: string,
  ): Promise<{ run: RunRow; created: boolean }> {
    const { rows } = await this.db.query<RunRow>(
      `insert into analysis_runs (video_id, status, provider, model, prompt_version)
       values ($1, 'queued', $2, $3, $4)
       on conflict (video_id) where status in ('queued', 'running') do nothing
       returning ${RUN_COLUMNS}`,
      [videoId, provider, model, promptVersion],
    );
    if (rows[0]) return { run: rows[0], created: true };
    const active = await this.findActiveRun(videoId);
    if (!active) throw new Error('Běh analýzy se nepodařilo založit.');
    return { run: active, created: false };
  }

  async markRunning(runId: string): Promise<void> {
    await this.db.query(
      `update analysis_runs set status = 'running', started_at = now() where id = $1 and status = 'queued'`,
      [runId],
    );
  }

  async completeRunSuccess(runId: string, outcome: RunOutcome, segments: Segment[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query<{ video_id: string }>(
        `update analysis_runs set
           status = 'succeeded', finished_at = now(), duration_ms = $2, model_version = $3,
           response_shape = $4, provider_state = $5, usage_metadata = $6, raw_response = $7
         where id = $1 and status = 'running'
         returning video_id`,
        [
          runId,
          outcome.durationMs,
          outcome.modelVersion,
          outcome.responseShape,
          outcome.providerState,
          json(outcome.usageMetadata),
          json(outcome.rawResponse),
        ],
      );
      const videoId = rows[0]?.video_id;
      if (!videoId) throw new Error(`Běh ${runId} není ve stavu running.`);

      for (const [position, s] of segments.entries()) {
        await tx.query(
          `insert into segments (analysis_run_id, video_id, position, start_s, end_s, topic, insight, visual_evidence)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [runId, videoId, position, s.start_s, s.end_s, s.topic, s.insight, s.visual_evidence],
        );
      }
      await tx.query('update videos set current_analysis_run_id = $2 where id = $1', [videoId, runId]);
    });
  }

  async completeRunFailure(
    runId: string,
    failure: Partial<RunOutcome> & { errorCode: string; errorMessage: string; validationIssues?: ValidationIssue[] },
  ): Promise<void> {
    await this.db.query(
      `update analysis_runs set
         status = 'failed', finished_at = now(), duration_ms = $2, model_version = $3,
         response_shape = $4, provider_state = $5, usage_metadata = $6, raw_response = $7,
         error_code = $8, error_message = $9, validation_issues = $10
       where id = $1 and status in ('queued', 'running')`,
      [
        runId,
        failure.durationMs ?? null,
        failure.modelVersion ?? null,
        failure.responseShape ?? null,
        failure.providerState ?? null,
        json(failure.usageMetadata),
        json(failure.rawResponse),
        failure.errorCode,
        failure.errorMessage,
        json(failure.validationIssues),
      ],
    );
  }

  /** Po restartu serveru: běhy, které nedoběhly, označí jako přerušené, aby šly zopakovat. */
  async failInterruptedRuns(): Promise<number> {
    const { affectedRows } = await this.db.query(
      `update analysis_runs set status = 'failed', finished_at = now(),
         error_code = 'INTERRUPTED', error_message = 'Zpracování přerušil restart serveru.'
       where status in ('queued', 'running')`,
    );
    return affectedRows ?? 0;
  }

  async listRuns(videoId: string): Promise<RunRow[]> {
    const { rows } = await this.db.query<RunRow>(
      `select ${RUN_COLUMNS} from analysis_runs where video_id = $1 order by created_at desc`,
      [videoId],
    );
    return rows;
  }

  async getRawResponse(runId: string): Promise<unknown> {
    const { rows } = await this.db.query<{ raw_response: unknown }>(
      'select raw_response from analysis_runs where id = $1',
      [runId],
    );
    return rows[0]?.raw_response ?? null;
  }

  // --- segmenty ---------------------------------------------------------------

  async listEffectiveSegments(analysisRunId: string, q: Queryable = this.db): Promise<EffectiveSegmentRow[]> {
    const { rows } = await q.query<EffectiveSegmentRow>(
      'select * from segments_effective where analysis_run_id = $1 order by position',
      [analysisRunId],
    );
    return rows;
  }

  async findEffectiveSegment(segmentId: string): Promise<EffectiveSegmentRow | null> {
    const { rows } = await this.db.query<EffectiveSegmentRow>('select * from segments_effective where id = $1', [
      segmentId,
    ]);
    return rows[0] ?? null;
  }

  async upsertCorrection(segmentId: string, correction: SegmentCorrection): Promise<void> {
    await this.db.query(
      `insert into segment_corrections (segment_id, start_s, end_s, topic, insight, visual_evidence)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (segment_id) do update set
         start_s = coalesce(excluded.start_s, segment_corrections.start_s),
         end_s = coalesce(excluded.end_s, segment_corrections.end_s),
         topic = coalesce(excluded.topic, segment_corrections.topic),
         insight = coalesce(excluded.insight, segment_corrections.insight),
         visual_evidence = coalesce(excluded.visual_evidence, segment_corrections.visual_evidence),
         corrected_at = now()`,
      [
        segmentId,
        correction.start_s ?? null,
        correction.end_s ?? null,
        correction.topic ?? null,
        correction.insight ?? null,
        correction.visual_evidence ?? null,
      ],
    );
  }

  async deleteCorrection(segmentId: string): Promise<void> {
    await this.db.query('delete from segment_corrections where segment_id = $1', [segmentId]);
  }

  // --- vyhledávání ------------------------------------------------------------

  /**
   * Fulltext nad aktuálními (případně opravenými) segmenty videí v knihovně uživatele.
   * Bez ohledu na diakritiku a velikost písmen; každé slovo dotazu se hledá jako prefix.
   */
  async searchSegments(userId: string, terms: string[], limit: number): Promise<SearchRow[]> {
    if (terms.length === 0) return [];
    const tsquery = terms.map((t) => `${t}:*`).join(' & ');
    const { rows } = await this.db.query<SearchRow>(
      `with q as (select to_tsquery('simple', pke_unaccent($2)) as query),
       docs as (
         select se.*, v.youtube_id, v.title, v.channel_name, v.thumbnail_url,
                setweight(to_tsvector('simple', pke_unaccent(se.topic)), 'A') ||
                setweight(to_tsvector('simple', pke_unaccent(se.insight)), 'B') ||
                setweight(to_tsvector('simple', pke_unaccent(se.visual_evidence)), 'C') ||
                setweight(to_tsvector('simple', pke_unaccent(coalesce(v.title, ''))), 'C') as doc
           from segments_effective se
           join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
           join library_items li on li.video_id = v.id and li.user_id = $1
       )
       select docs.id as segment_id, docs.video_id, docs.youtube_id, docs.title, docs.channel_name,
              docs.thumbnail_url, docs.start_s, docs.end_s, docs.topic, docs.insight, docs.visual_evidence,
              docs.corrected, ts_rank(docs.doc, q.query) as rank
         from docs, q
        where docs.doc @@ q.query
        order by rank desc, docs.youtube_id, docs.start_s
        limit $3`,
      [userId, tsquery, limit],
    );
    return rows;
  }
}
