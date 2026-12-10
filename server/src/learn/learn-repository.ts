import type { PGlite } from '@electric-sql/pglite';
import type { TimedItem } from '../domain/note.ts';
import type { RecallQuestion } from './recall.ts';

export interface NoteForQuestions {
  note_id: string;
  title: string | null;
  summary: string;
  takeaways: TimedItem[];
  facts: TimedItem[];
  terms: Array<{ term: string; explanation: string }>;
  /** Konec posledního segmentu (pro kontrolu časů z modelu). */
  max_end_s: number | null;
}

export interface DueCardRow {
  id: string;
  box: number;
  reviews: number;
  question: string;
  answer: string;
  start_s: number | null;
  video_id: string;
  youtube_id: string;
  title: string | null;
}

export type ActionStatus = 'open' | 'planned' | 'done' | 'skipped';

export interface ActionRow {
  id: string;
  status: ActionStatus;
  text: string;
  start_s: number | null;
  planned_at: Date | null;
  resolved_at: Date | null;
  outcome: string | null;
  video_id: string;
  youtube_id: string;
  title: string | null;
}

/** Text a čas akce ze zápisku + video (sdílené sloupce dotazů na akce). */
const ACTION_SELECT = `
  select a.id, a.status, n.actions -> a.position ->> 'text' as text,
         (n.actions -> a.position ->> 'start_s')::int as start_s,
         a.planned_at, a.resolved_at, a.outcome, v.id as video_id, v.youtube_id, v.title
    from action_items a
    join video_notes n on n.id = a.note_id
    join videos v on v.id = n.video_id`;

/** Zápisky aktuálních analýz videí v knihovně uživatele. */
const LIBRARY_NOTES = `
  select n.* from video_notes n
    join videos v on v.id = n.video_id and v.current_analysis_run_id = n.analysis_run_id
    join library_items li on li.video_id = v.id and li.user_id = $1`;

export class LearnRepository {
  readonly #db: PGlite;

  constructor(db: PGlite) {
    this.#db = db;
  }

  // --- otázky (sdílené) ------------------------------------------------------------

  /** Zápisky aktuálních analýz v něčí knihovně, ke kterým ještě nevznikly otázky. */
  async notesWithoutQuestions(limit: number, exclude: string[] = []): Promise<NoteForQuestions[]> {
    const { rows } = await this.#db.query<NoteForQuestions>(
      `select n.id as note_id, v.title, n.summary, n.takeaways, n.facts, n.terms,
              (select max(s.end_s) from segments s where s.analysis_run_id = n.analysis_run_id) as max_end_s
         from video_notes n
         join videos v on v.id = n.video_id and v.current_analysis_run_id = n.analysis_run_id
        where not exists (select 1 from recall_question_sets q where q.note_id = n.id)
          and exists (select 1 from library_items li where li.video_id = v.id)
          and not (n.id = any($2::uuid[]))
        order by n.created_at desc
        limit $1`,
      [limit, exclude],
    );
    return rows;
  }

  async saveQuestionSet(
    noteId: string,
    meta: { source: 'model' | 'terms'; model: string | null; usage?: unknown },
    questions: RecallQuestion[],
  ): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `insert into recall_question_sets (note_id, source, model, usage_metadata) values ($1, $2, $3, $4)
         on conflict (note_id) do nothing returning note_id`,
        [noteId, meta.source, meta.model, meta.usage === undefined ? null : JSON.stringify(meta.usage)],
      );
      if (rows.length === 0) return; // souběžně už vzniklo
      for (const [i, q] of questions.entries()) {
        await tx.query(
          `insert into recall_questions (note_id, position, question, answer, start_s) values ($1, $2, $3, $4, $5)`,
          [noteId, i, q.question, q.answer, q.start_s],
        );
      }
    });
  }

  // --- opakování (osobní) ----------------------------------------------------------

  /** Založí kartičky k otázkám videí v knihovně; poprvé se ukážou `firstReviewHours` po zápisku. */
  async syncCards(userId: string, firstReviewHours: number): Promise<number> {
    const { affectedRows } = await this.#db.query(
      `insert into recall_cards (user_id, question_id, due_at)
       select $1, q.id, n.created_at + make_interval(hours => $2)
         from recall_questions q
         join (${LIBRARY_NOTES}) n on n.id = q.note_id
       on conflict (user_id, question_id) do nothing`,
      [userId, firstReviewHours],
    );
    return affectedRows ?? 0;
  }

  async dueCards(userId: string, now: Date, limit: number): Promise<DueCardRow[]> {
    if (limit <= 0) return [];
    const { rows } = await this.#db.query<DueCardRow>(
      `select c.id, c.box, c.reviews, q.question, q.answer, q.start_s, v.id as video_id, v.youtube_id, v.title
         from recall_cards c
         join recall_questions q on q.id = c.question_id
         join video_notes n on n.id = q.note_id
         join videos v on v.id = n.video_id
        where c.user_id = $1 and not c.retired and c.due_at <= $2
        order by c.due_at, q.position
        limit $3`,
      [userId, now, limit],
    );
    return rows;
  }

  async countDue(userId: string, now: Date): Promise<number> {
    const { rows } = await this.#db.query<{ n: number }>(
      `select count(*)::int as n from recall_cards where user_id = $1 and not retired and due_at <= $2`,
      [userId, now],
    );
    return rows[0]?.n ?? 0;
  }

  async countReviewedSince(userId: string, since: Date): Promise<number> {
    const { rows } = await this.#db.query<{ n: number }>(
      `select count(*)::int as n from recall_cards where user_id = $1 and last_reviewed_at >= $2`,
      [userId, since],
    );
    return rows[0]?.n ?? 0;
  }

  async findCard(userId: string, cardId: string): Promise<{ id: string; box: number; retired: boolean } | null> {
    const { rows } = await this.#db.query<{ id: string; box: number; retired: boolean }>(
      `select id, box, retired from recall_cards where user_id = $1 and id = $2`,
      [userId, cardId],
    );
    return rows[0] ?? null;
  }

  async saveReview(cardId: string, r: { box: number; dueAt: Date; retired: boolean; knew: boolean; now: Date }): Promise<void> {
    await this.#db.query(
      `update recall_cards set box = $2, due_at = $3, retired = $4, reviews = reviews + 1,
              lapses = lapses + case when $5 then 0 else 1 end, last_reviewed_at = $6
        where id = $1`,
      [cardId, r.box, r.dueAt, r.retired, r.knew, r.now],
    );
  }

  // --- vyzkoušej (osobní) ----------------------------------------------------------

  /** Založí položky pro body „Vyzkoušej“ ze zápisků videí v knihovně (čas = vznik zápisku). */
  async syncActions(userId: string): Promise<void> {
    await this.#db.query(
      `insert into action_items (user_id, note_id, position, created_at)
       select $1, n.id, p.i, n.created_at
         from (${LIBRARY_NOTES}) n
         cross join lateral generate_series(0, jsonb_array_length(n.actions) - 1) as p(i)
       on conflict (user_id, note_id, position) do nothing`,
      [userId],
    );
  }

  /**
   * Nabídka: otevřené body ze zápisků od `since`, nejnovější první, nejvýš `perVideo`
   * z jednoho videa (návody s pěti kroky by jinak zabraly celou nabídku).
   */
  async openActions(userId: string, since: Date, limit: number, perVideo = 2): Promise<ActionRow[]> {
    const { rows } = await this.#db.query<ActionRow>(
      `select * from (
         select x.*, row_number() over (partition by x.video_id order by x.position) as rn
           from (${ACTION_SELECT.replace('select a.id,', 'select a.created_at, a.position, a.id,')}
                  where a.user_id = $1 and a.status = 'open' and a.created_at >= $2) x
       ) ranked
        where rn <= $4
        order by created_at desc, position
        limit $3`,
      [userId, since, limit, perVideo],
    );
    return rows;
  }

  /** Návrat: „zkusím“ před víc než `before` – zeptat se, jak to dopadlo. */
  async followUps(userId: string, before: Date, limit: number): Promise<ActionRow[]> {
    const { rows } = await this.#db.query<ActionRow>(
      `${ACTION_SELECT}
        where a.user_id = $1 and a.status = 'planned' and a.planned_at <= $2
        order by a.planned_at
        limit $3`,
      [userId, before, limit],
    );
    return rows;
  }

  async plannedActions(userId: string, limit: number): Promise<ActionRow[]> {
    const { rows } = await this.#db.query<ActionRow>(
      `${ACTION_SELECT}
        where a.user_id = $1 and a.status = 'planned'
        order by a.planned_at desc
        limit $2`,
      [userId, limit],
    );
    return rows;
  }

  async findAction(userId: string, id: string): Promise<ActionRow | null> {
    const { rows } = await this.#db.query<ActionRow>(`${ACTION_SELECT} where a.user_id = $1 and a.id = $2`, [userId, id]);
    return rows[0] ?? null;
  }

  async updateAction(id: string, patch: { status: ActionStatus; outcome: string | null; now: Date }): Promise<void> {
    await this.#db.query(
      `update action_items
          set status = $2,
              outcome = $3,
              planned_at = case when $2 = 'planned' then $4 when $2 = 'open' then null else planned_at end,
              resolved_at = case when $2 in ('done', 'skipped') then $4 else null end
        where id = $1`,
      [id, patch.status, patch.outcome, patch.now],
    );
  }
}
