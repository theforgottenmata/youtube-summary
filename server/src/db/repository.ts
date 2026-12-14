import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { Segment, ValidationIssue } from '../domain/segments.ts';
import type { Note } from '../domain/note.ts';
import type { UsageMetadata } from '../gemini/response.ts';
import type { TakeoutParseResult } from '../history/takeout.ts';

type Queryable = PGlite | Transaction;

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface VideoRow {
  id: string;
  youtube_id: string;
  source_url: string;
  title: string | null;
  channel_name: string | null;
  channel_url: string | null;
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
  trigger: RunTrigger;
  created_at: Date;
}

export type RunTrigger = 'manual' | 'auto' | 'live';

/** Sloupce běhu bez surové odpovědi (ta se vrací jen na vyžádání). */
const RUN_COLUMNS = `id, video_id, status, provider, model, model_version, prompt_version, response_shape,
  provider_state, started_at, finished_at, duration_ms, usage_metadata, error_code, error_message,
  validation_issues, trigger, created_at`;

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
  watch_count: number;
  last_watched_at: Date | null;
  favorite: boolean;
  note_count: number;
}

export type LibraryFilter = 'all' | 'analyzed' | 'not_analyzed' | 'failed' | 'in_progress' | 'favorites' | 'notes';

export interface LibraryQuery {
  filter: LibraryFilter;
  /** Hledání v názvu, autorovi a YouTube ID (bez diakritiky). */
  q: string;
  limit: number;
  offset: number;
}

export interface LibrarySummary {
  videos: number;
  analyzed: number;
  watch_events: number;
  first_watched_at: Date | null;
  last_watched_at: Date | null;
}

export interface WatchEventRow {
  watched_at: Date;
  product: string | null;
}

export interface GoogleConnectionRow {
  user_id: string;
  refresh_token_enc: string | null;
  access_token_enc: string | null;
  access_token_expires_at: Date | null;
  scope: string | null;
  access_type: string | null;
  status: 'connected' | 'needs_reconnect';
  connected_at: Date;
  analyze_from: Date;
  last_export_time: Date | null;
  last_sync_at: Date | null;
  next_sync_at: Date | null;
  last_error: string | null;
  updated_at: Date;
}

export interface GoogleConnectionPatch {
  access_token_enc?: string;
  access_token_expires_at?: Date;
  refresh_token_enc?: string;
  access_type?: string | null;
  status?: 'connected' | 'needs_reconnect';
  last_export_time?: Date;
  last_sync_at?: Date;
  next_sync_at?: Date | null;
  last_error?: string | null;
}

export interface PortabilityJobRow {
  id: string;
  user_id: string;
  archive_job_id: string;
  state: string;
  start_time: Date | null;
  export_time: Date | null;
  history_import_id: string | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

export interface HistoryImportRow {
  id: string;
  file_name: string | null;
  entries_total: number;
  events_created: number;
  events_duplicate: number;
  videos_new: number;
  skipped_removed: number;
  skipped_ads: number;
  skipped_invalid: number;
  first_watched_at: Date | null;
  last_watched_at: Date | null;
  created_at: Date;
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

export interface EmbeddingCandidate {
  segment_id: string;
  content: string;
  content_hash: string;
}

export type SegmentEmbeddingKind = 'segment' | 'insight';
const EMBEDDING_TABLE: Record<SegmentEmbeddingKind, string> = {
  segment: 'segment_embeddings',
  insight: 'segment_insight_embeddings',
};

/**
 * Hudba podle názvu (Postgres regex, bez ohledu na velikost písmen): koncerty, covery, remixy,
 * hosté (feat./ft.) a záznamy z O2 areny. „ft“ jen s tečkou, aby nechytal stopy („50 ft wall“).
 */
export const MUSIC_TITLE_PATTERN = String.raw`\m(cover|covers|koncert|koncertu|concert|remix|feat)\M|\mft\.|\mo2 ar[eé]n`;

export interface RecentWatchRow {
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  last_watched_at: Date;
  watch_count: number;
  analyzed: boolean;
  last_run_status: RunStatus | null;
  topic_id: string | null;
  topic_label: string | null;
  topic_kind: 'learn' | 'fun' | null;
  /** Jiná analyzovaná videa ve stejném tématu Přehledu. */
  analyzed_in_topic: number | null;
  /** Přínos z popisu; null = zatím není, nebo popis nic neříká (viz `takeaway_done`). */
  takeaway: string | null;
  takeaway_done: boolean;
  takeaway_source: 'description' | 'speech' | null;
  /** Z YouTube (detaily videa); null = zatím nestaženo nebo neuvedeno. */
  published_at: Date | null;
  view_count: string | number | null;
  /** Hlavní myšlenky (jen u přínosu z řeči). */
  takeaway_points: Array<{ text: string; start_s: number | null }>;
}

export interface SegmentNoveltyRow {
  segment_id: string;
  start_s: number;
  topic: string;
  /** Kosinová podobnost k nejbližšímu dřívějšímu segmentu; null = nic dřívějšího. */
  similarity: number | null;
  nearest_video_id: string | null;
  nearest_youtube_id: string | null;
  nearest_title: string | null;
  nearest_start_s: number | null;
  nearest_topic: string | null;
}

export interface SimilarVideoRow {
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  similarity: number;
  /** Nejpodobnější segment cizího videa (pro odkaz s časem). */
  segment_id: string;
  start_s: number;
  topic: string;
}

export interface NoteRow extends Note {
  source: 'analysis' | 'segments';
  model: string;
  created_at: Date;
}

export interface AskSource {
  n: number;
  segmentId: string;
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  startS: number;
  endS: number;
  topic: string;
}

export interface AskRow {
  id: string;
  question: string;
  answer: string;
  coverage: 'full' | 'partial' | 'none';
  disagreements: string[];
  sources: AskSource[];
  model: string | null;
  created_at: Date;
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

  /**
   * Zhlédnutí nahlášené živě z prohlížeče. Video, knihovna a zhlédnutí v jedné transakci;
   * opakované hlášení stejného videa do 3 hodin (obnovení stránky) nové zhlédnutí nevytvoří.
   */
  async recordLiveWatch(
    userId: string,
    youtubeId: string,
    sourceUrl: string,
    meta: { title: string | null; channelName: string | null; channelUrl: string | null; watchedAt: Date },
  ): Promise<{ video: VideoRow; eventCreated: boolean }> {
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.query<VideoRow>(
        `insert into videos (youtube_id, source_url, title, channel_name, channel_url)
         values ($1, $2, $3, $4, $5)
         on conflict (youtube_id) do update set
           title = coalesce(videos.title, excluded.title),
           channel_name = coalesce(videos.channel_name, excluded.channel_name),
           channel_url = coalesce(videos.channel_url, excluded.channel_url)
         returning *`,
        [youtubeId, sourceUrl, meta.title, meta.channelName, meta.channelUrl],
      );
      const video = rows[0]!;
      await tx.query(
        `insert into library_items (user_id, video_id, added_at) values ($1, $2, $3) on conflict do nothing`,
        [userId, video.id, meta.watchedAt],
      );
      const event = await tx.query(
        `insert into watch_events (user_id, video_id, watched_at, product)
         select $1, $2, $3, 'YouTube'
          where not exists (
            select 1 from watch_events w
             where w.user_id = $1 and w.video_id = $2
               and w.watched_at between $3::timestamptz - interval '3 hours' and $3::timestamptz + interval '3 hours')
         on conflict do nothing`,
        [userId, video.id, meta.watchedAt],
      );
      return { video, eventCreated: (event.affectedRows ?? 0) > 0 };
    });
  }

  async addToLibrary(userId: string, videoId: string): Promise<void> {
    await this.db.query(
      `insert into library_items (user_id, video_id) values ($1, $2) on conflict do nothing`,
      [userId, videoId],
    );
  }

  /** Přínos k videu (z popisu nebo z řeči); text = null, když z popisu nic nevzešlo. */
  async findTakeaway(videoId: string): Promise<{ text: string | null; source: 'description' | 'speech'; points: Array<{ text: string; start_s: number | null }> } | null> {
    const { rows } = await this.db.query<{ text: string | null; source: 'description' | 'speech'; points: Array<{ text: string; start_s: number | null }> }>(
      'select text, source, points from video_takeaways where video_id = $1',
      [videoId],
    );
    return rows[0] ?? null;
  }

  async isInLibrary(userId: string, videoId: string): Promise<boolean> {
    const { rows } = await this.db.query(
      'select 1 from library_items where user_id = $1 and video_id = $2',
      [userId, videoId],
    );
    return rows.length > 0;
  }

  async listLibrary(userId: string, query: LibraryQuery): Promise<{ rows: LibraryRow[]; total: number }> {
    const statusCondition: Record<LibraryFilter, string> = {
      all: 'true',
      analyzed: 'v.current_analysis_run_id is not null',
      not_analyzed: 'v.current_analysis_run_id is null and r.id is null',
      failed: "v.current_analysis_run_id is null and r.status = 'failed'",
      in_progress: "r.status in ('queued', 'running')",
      favorites: 'f.video_id is not null',
      notes: 'coalesce(n.note_count, 0) > 0',
    };
    const like = query.q.trim() ? `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const { rows } = await this.db.query<LibraryRow & { total: number }>(
      `select v.*, li.added_at,
              r.id as latest_run_id, r.status as latest_status, r.error_code as latest_error_code,
              (select count(*)::int from segments s where s.analysis_run_id = v.current_analysis_run_id) as segment_count,
              coalesce(w.watch_count, 0) as watch_count, w.last_watched_at,
              f.video_id is not null as favorite, coalesce(n.note_count, 0) as note_count,
              count(*) over ()::int as total
         from library_items li
         join videos v on v.id = li.video_id
         left join lateral (
           select id, status, error_code from analysis_runs
            where video_id = v.id order by created_at desc limit 1
         ) r on true
         left join lateral (
           select count(*)::int as watch_count, max(watched_at) as last_watched_at
             from watch_events we where we.user_id = li.user_id and we.video_id = v.id
         ) w on true
         left join favorites f on f.user_id = li.user_id and f.video_id = v.id
         left join lateral (
           select count(*)::int as note_count, string_agg(pn.text, ' ') as note_text
             from personal_notes pn where pn.user_id = li.user_id and pn.video_id = v.id
         ) n on true
        where li.user_id = $1
          and ${statusCondition[query.filter]}
          and ($2::text is null or pke_unaccent(concat_ws(' ', v.title, v.channel_name, v.youtube_id, n.note_text)) ilike pke_unaccent($2::text))
        order by coalesce(w.last_watched_at, li.added_at) desc, v.id
        limit $3 offset $4`,
      [userId, like, query.limit, query.offset],
    );
    return { rows, total: rows[0]?.total ?? 0 };
  }

  async librarySummary(userId: string): Promise<LibrarySummary> {
    const { rows } = await this.db.query<LibrarySummary>(
      `select
         (select count(*)::int from library_items where user_id = $1) as videos,
         (select count(*)::int from library_items li join videos v on v.id = li.video_id
            where li.user_id = $1 and v.current_analysis_run_id is not null) as analyzed,
         (select count(*)::int from watch_events where user_id = $1) as watch_events,
         (select min(watched_at) from watch_events where user_id = $1) as first_watched_at,
         (select max(watched_at) from watch_events where user_id = $1) as last_watched_at`,
      [userId],
    );
    return rows[0]!;
  }

  async listWatchEvents(userId: string, videoId: string, limit: number): Promise<WatchEventRow[]> {
    const { rows } = await this.db.query<WatchEventRow>(
      `select watched_at, product from watch_events
        where user_id = $1 and video_id = $2 order by watched_at desc limit $3`,
      [userId, videoId, limit],
    );
    return rows;
  }

  // --- historie sledování -------------------------------------------------------

  /**
   * Uloží historii v jedné transakci: videa (globálně, bez analýzy), knihovnu a zhlédnutí.
   * Opakovaný import stejného exportu nic nezdvojí (unikátní uživatel + video + čas).
   */
  async importWatchHistory(
    userId: string,
    fileName: string | null,
    parsed: TakeoutParseResult,
    source: 'takeout' | 'portability' = 'takeout',
  ): Promise<HistoryImportRow> {
    const input = JSON.stringify(
      parsed.entries.map((e) => ({
        youtube_id: e.youtubeId,
        title: e.title,
        channel_name: e.channelName,
        channel_url: e.channelUrl,
        watched_at: e.watchedAt,
        product: e.product,
      })),
    );
    const recordset = `jsonb_to_recordset($1::jsonb) as x(
      youtube_id text, title text, channel_name text, channel_url text, watched_at timestamptz, product text)`;

    return this.db.transaction(async (tx) => {
      const { rows: created } = await tx.query<{ id: string }>(
        `insert into history_imports (user_id, source, file_name, entries_total, events_created, events_duplicate,
           videos_new, skipped_removed, skipped_ads, skipped_invalid, first_watched_at, last_watched_at)
         values ($1, $9, $2, $3, 0, 0, 0, $4, $5, $6, $7, $8) returning id`,
        [
          userId,
          fileName,
          parsed.stats.total,
          parsed.stats.removed,
          parsed.stats.ads,
          parsed.stats.invalid,
          parsed.firstWatchedAt,
          parsed.lastWatchedAt,
          source,
        ],
      );
      const importId = created[0]!.id;

      // Nejnovější titulek a autor pro každé video; existující údaje se nepřepisují.
      await tx.query(
        `insert into videos (youtube_id, source_url, title, channel_name, channel_url)
         select distinct on (youtube_id) youtube_id, 'https://www.youtube.com/watch?v=' || youtube_id,
                title, channel_name, channel_url
           from ${recordset}
          order by youtube_id, watched_at desc
         on conflict (youtube_id) do update set
           title = coalesce(videos.title, excluded.title),
           channel_name = coalesce(videos.channel_name, excluded.channel_name),
           channel_url = coalesce(videos.channel_url, excluded.channel_url)`,
        [input],
      );

      const library = await tx.query(
        `insert into library_items (user_id, video_id, added_at)
         select $2, v.id, min(x.watched_at)
           from ${recordset}
           join videos v on v.youtube_id = x.youtube_id
          group by v.id
         on conflict (user_id, video_id) do nothing`,
        [input, userId],
      );

      const events = await tx.query(
        `insert into watch_events (user_id, video_id, watched_at, product, history_import_id)
         select $2, v.id, x.watched_at, x.product, $3
           from ${recordset}
           join videos v on v.youtube_id = x.youtube_id
          -- Zhlédnutí už zaznamenané živě z prohlížeče (bez importu) se nezdvojí.
          where not exists (
            select 1 from watch_events w
             where w.user_id = $2 and w.video_id = v.id and w.history_import_id is null
               and w.watched_at between x.watched_at - interval '3 hours' and x.watched_at + interval '3 hours')
         on conflict (user_id, video_id, watched_at) do nothing`,
        [input, userId, importId],
      );

      const eventsCreated = events.affectedRows ?? 0;
      const { rows } = await tx.query<HistoryImportRow>(
        `update history_imports set events_created = $2, events_duplicate = $3, videos_new = $4
          where id = $1 returning *`,
        [importId, eventsCreated, parsed.entries.length - eventsCreated, library.affectedRows ?? 0],
      );
      return rows[0]!;
    });
  }

  async listHistoryImports(userId: string, limit: number): Promise<HistoryImportRow[]> {
    const { rows } = await this.db.query<HistoryImportRow>(
      'select * from history_imports where user_id = $1 order by created_at desc limit $2',
      [userId, limit],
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

  /**
   * Úspěšná analýza stejným modelem → není důvod platit znovu. Starší verze zadání se také
   * použije (např. segments-v1 bez zápisku): zápisek se k ní dopočítá ze segmentů.
   * `_promptVersion` zůstává v podpisu kvůli případnému budoucímu vynucení nové verze.
   */
  async findReusableRun(videoId: string, model: string, _promptVersion?: string): Promise<RunRow | null> {
    const { rows } = await this.db.query<RunRow>(
      `select ${RUN_COLUMNS} from analysis_runs
        where video_id = $1 and status = 'succeeded' and model = $2
        order by created_at desc limit 1`,
      [videoId, model],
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
    trigger: RunTrigger = 'manual',
  ): Promise<{ run: RunRow; created: boolean }> {
    const { rows } = await this.db.query<RunRow>(
      `insert into analysis_runs (video_id, status, provider, model, prompt_version, trigger)
       values ($1, 'queued', $2, $3, $4, $5)
       on conflict (video_id) where status in ('queued', 'running') do nothing
       returning ${RUN_COLUMNS}`,
      [videoId, provider, model, promptVersion, trigger],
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

  // --- připojení Google a automatická analýza ----------------------------------

  async getGoogleConnection(userId: string): Promise<GoogleConnectionRow | null> {
    const { rows } = await this.db.query<GoogleConnectionRow>('select * from google_connections where user_id = $1', [userId]);
    return rows[0] ?? null;
  }

  async listGoogleConnections(): Promise<GoogleConnectionRow[]> {
    const { rows } = await this.db.query<GoogleConnectionRow>(
      "select * from google_connections where status = 'connected'",
    );
    return rows;
  }

  /** Nové připojení. `analyze_from` se nastaví jen poprvé, aby opětovné připojení nespustilo analýzu staré historie. */
  async saveGoogleConnection(
    userId: string,
    tokens: { refreshTokenEnc: string; accessTokenEnc: string; expiresAt: Date; scope: string | null },
    now: Date,
  ): Promise<void> {
    await this.db.query(
      `insert into google_connections (user_id, refresh_token_enc, access_token_enc, access_token_expires_at, scope,
         status, connected_at, analyze_from, next_sync_at, last_error, updated_at)
       values ($1, $2, $3, $4, $5, 'connected', $6, $6, $6, null, $6)
       on conflict (user_id) do update set
         refresh_token_enc = excluded.refresh_token_enc,
         access_token_enc = excluded.access_token_enc,
         access_token_expires_at = excluded.access_token_expires_at,
         scope = excluded.scope,
         status = 'connected',
         connected_at = excluded.connected_at,
         access_type = null,
         next_sync_at = excluded.next_sync_at,
         last_error = null,
         updated_at = excluded.updated_at`,
      [userId, tokens.refreshTokenEnc, tokens.accessTokenEnc, tokens.expiresAt, tokens.scope, now],
    );
  }

  async updateGoogleConnection(userId: string, patch: GoogleConnectionPatch): Promise<void> {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;
    const sets = entries.map(([key], i) => `${key} = $${i + 2}`);
    await this.db.query(
      `update google_connections set ${sets.join(', ')}, updated_at = now() where user_id = $1`,
      [userId, ...entries.map(([, v]) => v)],
    );
  }

  async deleteGoogleConnection(userId: string): Promise<void> {
    await this.db.query('delete from google_connections where user_id = $1', [userId]);
  }

  async findActivePortabilityJob(userId: string): Promise<PortabilityJobRow | null> {
    const { rows } = await this.db.query<PortabilityJobRow>(
      `select * from portability_jobs where user_id = $1 and state = 'IN_PROGRESS' order by created_at desc limit 1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  async listPortabilityJobs(userId: string, limit: number): Promise<PortabilityJobRow[]> {
    const { rows } = await this.db.query<PortabilityJobRow>(
      'select * from portability_jobs where user_id = $1 order by created_at desc limit $2',
      [userId, limit],
    );
    return rows;
  }

  async createPortabilityJob(userId: string, archiveJobId: string, startTime: Date | null): Promise<PortabilityJobRow> {
    const { rows } = await this.db.query<PortabilityJobRow>(
      `insert into portability_jobs (user_id, archive_job_id, state, start_time) values ($1, $2, 'IN_PROGRESS', $3) returning *`,
      [userId, archiveJobId, startTime],
    );
    return rows[0]!;
  }

  async finishPortabilityJob(
    jobId: string,
    patch: { state: string; exportTime?: string | null; historyImportId?: string | null; error?: string | null },
  ): Promise<void> {
    await this.db.query(
      `update portability_jobs set state = $2, export_time = coalesce($3, export_time),
         history_import_id = coalesce($4, history_import_id), error = $5, finished_at = now()
       where id = $1`,
      [jobId, patch.state, patch.exportTime ?? null, patch.historyImportId ?? null, patch.error ?? null],
    );
  }

  /** Počet automatických a live analýz od daného okamžiku (denní limit). */
  async countAutoRunsSince(since: Date): Promise<number> {
    const { rows } = await this.db.query<{ n: number }>(
      `select count(*)::int as n from analysis_runs where trigger <> 'manual' and created_at >= $1`,
      [since],
    );
    return rows[0]?.n ?? 0;
  }

  /**
   * Kandidáti na automatickou analýzu: videa zhlédnutá od `from`, která ještě nikdy
   * analyzovaná nebyla (ani neúspěšně), bez YouTube Music. Nejnovější první.
   */
  async listAutoAnalysisCandidates(userId: string, from: Date, limit: number): Promise<Array<{ video_id: string }>> {
    if (limit <= 0) return [];
    const { rows } = await this.db.query<{ video_id: string }>(
      `select we.video_id
         from watch_events we
        where we.user_id = $1 and we.watched_at >= $2
          and coalesce(we.product, 'YouTube') <> 'YouTube Music'
          and not exists (select 1 from analysis_runs r where r.video_id = we.video_id)
        group by we.video_id
        order by max(we.watched_at) desc
        limit $3`,
      [userId, from, limit],
    );
    return rows;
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

  // --- embeddingy ----------------------------------------------------------------

  /**
   * Platné segmenty (aktuální analýza videa), které embedding nemají, nebo ho mají z jiného
   * modelu či z jiného textu (oprava segmentu, doplněný název videa).
   */
  /**
   * `segment`: celý segment pro hledání (název videa, téma, poznatek, obraz).
   * `insight`: jen poznatek pro detekci novosti.
   */
  async listSegmentsNeedingEmbedding(model: string, limit: number, kind: SegmentEmbeddingKind = 'segment'): Promise<EmbeddingCandidate[]> {
    const content = kind === 'insight'
      ? `se.insight`
      : `concat_ws(E'\\n', 'Video: ' || v.title, 'Téma: ' || se.topic, se.insight, 'Obraz: ' || se.visual_evidence)`;
    const { rows } = await this.db.query<EmbeddingCandidate>(
      `with docs as (
         select se.id as segment_id, ${content} as content
           from segments_effective se
           join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
       )
       select d.segment_id, d.content, md5(d.content) as content_hash
         from docs d
         left join ${EMBEDDING_TABLE[kind]} e on e.segment_id = d.segment_id
        where e.segment_id is null or e.model <> $1 or e.content_hash <> md5(d.content)
        limit $2`,
      [model, limit],
    );
    return rows;
  }

  async saveEmbeddings(
    model: string,
    items: Array<{ segmentId: string; contentHash: string; embedding: number[] }>,
    kind: SegmentEmbeddingKind = 'segment',
  ): Promise<void> {
    if (items.length === 0) return;
    await this.db.query(
      `insert into ${EMBEDDING_TABLE[kind]} (segment_id, model, content_hash, embedding)
       select x.segment_id, $1, x.content_hash, x.embedding::vector
         from jsonb_to_recordset($2::jsonb) as x(segment_id uuid, content_hash text, embedding text)
       on conflict (segment_id) do update set
         model = excluded.model, content_hash = excluded.content_hash,
         embedding = excluded.embedding, created_at = now()`,
      [
        model,
        JSON.stringify(
          items.map((i) => ({ segment_id: i.segmentId, content_hash: i.contentHash, embedding: `[${i.embedding.join(',')}]` })),
        ),
      ],
    );
  }

  async embeddingStats(model: string): Promise<{ embedded: number; total: number }> {
    const { rows } = await this.db.query<{ embedded: number; total: number }>(
      `select count(e.segment_id) filter (where e.model = $1)::int as embedded, count(*)::int as total
         from segments_effective se
         join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
         left join segment_embeddings e on e.segment_id = se.id`,
      [model],
    );
    return rows[0] ?? { embedded: 0, total: 0 };
  }

  /** Segmenty z knihovny uživatele seřazené podle kosinové podobnosti s dotazem. */
  async semanticSearch(userId: string, embedding: number[], model: string, limit: number): Promise<SearchRow[]> {
    const { rows } = await this.db.query<SearchRow>(
      `select se.id as segment_id, se.video_id, v.youtube_id, v.title, v.channel_name, v.thumbnail_url,
              se.start_s, se.end_s, se.topic, se.insight, se.visual_evidence, se.corrected,
              1 - (e.embedding <=> $2::vector) as rank
         from segment_embeddings e
         join segments_effective se on se.id = e.segment_id
         join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
         join library_items li on li.video_id = v.id and li.user_id = $1
        where e.model = $3
        order by e.embedding <=> $2::vector
        limit $4`,
      [userId, `[${embedding.join(',')}]`, model, limit],
    );
    return rows;
  }

  /**
   * Videa z knihovny podobná danému videu: průměr embeddingů jeho segmentů → nejbližší
   * segmenty jiných videí → po videích (nejlepší segment každého).
   */
  async similarVideos(userId: string, videoId: string, model: string, limit: number): Promise<SimilarVideoRow[]> {
    const { rows } = await this.db.query<SimilarVideoRow>(
      `with center as (
         select avg(e.embedding) as c
           from segment_embeddings e
           join segments_effective se on se.id = e.segment_id
           join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
          where se.video_id = $2 and e.model = $3
       ),
       nearest as (
         select se.video_id, se.id as segment_id, se.start_s, se.topic,
                1 - (e.embedding <=> (select c from center)) as similarity
           from segment_embeddings e
           join segments_effective se on se.id = e.segment_id
           join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
           join library_items li on li.video_id = v.id and li.user_id = $1
          where e.model = $3 and se.video_id <> $2 and (select c from center) is not null
          order by e.embedding <=> (select c from center)
          limit 300
       ),
       best as (
         select distinct on (video_id) * from nearest order by video_id, similarity desc
       )
       select b.video_id, v.youtube_id, v.title, v.channel_name, v.thumbnail_url, b.similarity,
              b.segment_id, b.start_s, b.topic
         from best b join videos v on v.id = b.video_id
        order by b.similarity desc
        limit $4`,
      [userId, videoId, model, limit],
    );
    return rows;
  }

  /**
   * Videa zhlédnutá za posledních `hours` hodin, nejnovější první, s tématem z aktuálního
   * Přehledu a počtem jiných analyzovaných videí v tom tématu (kolik k tomu už máš).
   * Bez hudby: YouTube Music, kategorie Music (10) a názvy koncertů, coverů a remixů
   * (ty mívají kategorii „Lidé a blogy“). Kolik hudby se vynechalo, vrací `musicSkipped`.
   */
  async recentWatches(userId: string, hours: number): Promise<{ rows: RecentWatchRow[]; musicSkipped: number }> {
    const { rows } = await this.db.query<RecentWatchRow>(
      `with profile as (
         select id from overview_profiles where user_id = $1 order by created_at desc limit 1
       ),
       watched as (
         select we.video_id, max(we.watched_at) as last_watched_at, count(*)::int as watch_count,
                bool_or(coalesce(we.product, 'YouTube') = 'YouTube Music') as via_music_app
           from watch_events we
          where we.user_id = $1 and we.watched_at >= now() - make_interval(hours => $2)
          group by we.video_id
       ),
       classified as (
         select w.*, (w.via_music_app or coalesce(vd.category_id = '10', false) or coalesce(v.title, '') ~* $3) as is_music
           from watched w
           join videos v on v.id = w.video_id
           left join video_details vd on vd.video_id = w.video_id
       ),
       recent as (select * from classified where not is_music)
       select v.id as video_id, v.youtube_id, v.title, v.channel_name, v.thumbnail_url,
              r.last_watched_at, r.watch_count,
              (v.current_analysis_run_id is not null) as analyzed,
              (select ar.status from analysis_runs ar where ar.video_id = v.id order by ar.created_at desc limit 1) as last_run_status,
              t.id as topic_id, t.label as topic_label, t.kind as topic_kind,
              tk.text as takeaway, (tk.video_id is not null) as takeaway_done,
              tk.source as takeaway_source, coalesce(tk.points, '[]'::jsonb) as takeaway_points,
              vd2.published_at, vd2.view_count,
              (select count(*)::int
                 from overview_topic_videos otv2
                 join videos v2 on v2.id = otv2.video_id and v2.current_analysis_run_id is not null
                 join library_items li2 on li2.video_id = v2.id and li2.user_id = $1
                where otv2.topic_id = t.id and v2.id <> v.id) as analyzed_in_topic
         from recent r
         join videos v on v.id = r.video_id
         left join video_takeaways tk on tk.video_id = v.id
         left join video_details vd2 on vd2.video_id = v.id
         left join lateral (
           select ot.id, ot.label, ot.kind
             from overview_topic_videos otv
             join overview_topics ot on ot.id = otv.topic_id and ot.profile_id = (select id from profile)
            where otv.video_id = v.id
            order by otv.similarity desc
            limit 1
         ) t on true
        order by r.last_watched_at desc`,
      [userId, hours, MUSIC_TITLE_PATTERN],
    );
    const skipped = await this.db.query<{ n: number }>(
      `select count(distinct we.video_id)::int as n
         from watch_events we
         join videos v on v.id = we.video_id
         left join video_details vd on vd.video_id = we.video_id
        where we.user_id = $1 and we.watched_at >= now() - make_interval(hours => $2)
          and (coalesce(we.product, 'YouTube') = 'YouTube Music' or vd.category_id = '10' or coalesce(v.title, '') ~* $3)`,
      [userId, hours, MUSIC_TITLE_PATTERN],
    );
    return { rows, musicSkipped: skipped.rows[0]?.n ?? 0 };
  }

  /**
   * Ke každému segmentu aktuální analýzy videa nejbližší segment z videí, která uživatel
   * měl v knihovně dřív (podle `library_items.added_at`). Bez dřívějšího videa je `nearest_*` null.
   * Porovnávají se embeddingy samotných poznatků (`segment_insight_embeddings`).
   */
  async segmentNovelty(userId: string, videoId: string, model: string): Promise<SegmentNoveltyRow[]> {
    const { rows } = await this.db.query<SegmentNoveltyRow>(
      `with me as (
         select li.added_at from library_items li where li.user_id = $1 and li.video_id = $2
       )
       select se.id as segment_id, se.start_s, se.topic,
              n.similarity, n.video_id as nearest_video_id, n.youtube_id as nearest_youtube_id,
              n.title as nearest_title, n.start_s as nearest_start_s, n.topic as nearest_topic
         from segments_effective se
         join videos v on v.id = se.video_id and v.current_analysis_run_id = se.analysis_run_id
         join segment_insight_embeddings e on e.segment_id = se.id and e.model = $3
         left join lateral (
           select o.video_id, ov.youtube_id, ov.title, o.start_s, o.topic,
                  1 - (oe.embedding <=> e.embedding) as similarity
             from segment_insight_embeddings oe
             join segments_effective o on o.id = oe.segment_id
             join videos ov on ov.id = o.video_id and ov.current_analysis_run_id = o.analysis_run_id
             join library_items oli on oli.video_id = ov.id and oli.user_id = $1
            where oe.model = $3 and o.video_id <> $2 and oli.added_at < (select added_at from me)
            order by oe.embedding <=> e.embedding
            limit 1
         ) n on true
        where se.video_id = $2 and exists (select 1 from me)
        order by se.start_s`,
      [userId, videoId, model],
    );
    return rows;
  }

  // --- zápisky ---------------------------------------------------------------------

  async saveNote(
    runId: string,
    note: Note,
    meta: { source: 'analysis' | 'segments'; model: string; promptVersion: string; usage?: unknown },
  ): Promise<void> {
    await this.db.query(
      `insert into video_notes (analysis_run_id, video_id, source, summary, takeaways, actions, facts, terms, model, prompt_version, usage_metadata)
       select r.id, r.video_id, $2, $3, $4, $5, $6, $7, $8, $9, $10 from analysis_runs r where r.id = $1
       on conflict (analysis_run_id) do nothing`,
      [
        runId,
        meta.source,
        note.summary,
        JSON.stringify(note.takeaways),
        JSON.stringify(note.actions),
        JSON.stringify(note.facts),
        JSON.stringify(note.terms),
        meta.model,
        meta.promptVersion,
        meta.usage === undefined ? null : JSON.stringify(meta.usage),
      ],
    );
  }

  async findNoteForRun(runId: string): Promise<NoteRow | null> {
    const { rows } = await this.db.query<NoteRow>(
      `select summary, takeaways, actions, facts, terms, source, model, created_at from video_notes where analysis_run_id = $1`,
      [runId],
    );
    return rows[0] ?? null;
  }

  /** Aktuální analýzy bez zápisku (k dopočtu ze segmentů). */
  async listRunsWithoutNote(limit: number): Promise<Array<{ run_id: string; video_id: string; title: string | null }>> {
    const { rows } = await this.db.query<{ run_id: string; video_id: string; title: string | null }>(
      `select v.current_analysis_run_id as run_id, v.id as video_id, v.title
         from videos v
        where v.current_analysis_run_id is not null
          and not exists (select 1 from video_notes n where n.analysis_run_id = v.current_analysis_run_id)
        order by v.created_at desc
        limit $1`,
      [limit],
    );
    return rows;
  }

  // --- otázky nad knihovnou ----------------------------------------------------------

  async saveAsk(userId: string, ask: Omit<AskRow, 'id' | 'created_at'>): Promise<AskRow> {
    const { rows } = await this.db.query<AskRow>(
      `insert into asks (user_id, question, answer, coverage, disagreements, sources, model, usage_metadata)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id, question, answer, coverage, disagreements, sources, model, created_at`,
      [
        userId,
        ask.question,
        ask.answer,
        ask.coverage,
        JSON.stringify(ask.disagreements),
        JSON.stringify(ask.sources),
        ask.model,
        null,
      ],
    );
    return rows[0]!;
  }

  async listAsks(userId: string, limit: number): Promise<AskRow[]> {
    const { rows } = await this.db.query<AskRow>(
      `select id, question, answer, coverage, disagreements, sources, model, created_at
         from asks where user_id = $1 order by created_at desc limit $2`,
      [userId, limit],
    );
    return rows;
  }
}
