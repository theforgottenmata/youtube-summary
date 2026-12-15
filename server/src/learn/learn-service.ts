import { timestampUrl } from '../domain/youtube.ts';
import type { GeminiClient } from '../gemini/client.ts';
import { extractModelOutput } from '../gemini/response.ts';
import type { ActionRow, ActionStatus, DueCardRow, LearnRepository, NoteForQuestions } from './learn-repository.ts';
import {
  DAILY_REVIEWS,
  FIRST_REVIEW_HOURS,
  RECALL_INSTRUCTIONS,
  RECALL_JSON_SCHEMA,
  parseRecallQuestions,
  questionsFromTerms,
  scheduleReview,
} from './recall.ts';

export class LearnError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Jedno „posezení“ opakování: denní limit se počítá za posledních 12 h (ráno a večer zvlášť). */
const SESSION_MS = 12 * HOUR_MS;
/** Po kolika dnech od „zkusím“ se zeptat, jak to dopadlo. */
export const FOLLOW_UP_DAYS = 7;
/** Body „Vyzkoušej“ se nabízí z videí za posledních 14 dní. */
const OFFER_DAYS = 14;
const OUTCOME_MAX = 1000;

/**
 * Učební smyčka nad zápisky: z každého zápisku pár otázek na opakování (jednou, levně, textem)
 * a body „Vyzkoušej“, ke kterým se aplikace po týdnu vrátí s otázkou, jak to dopadlo.
 */
export class LearnService {
  readonly #repo: LearnRepository;
  readonly #client: GeminiClient | null;
  readonly #now: () => Date;
  readonly #log: (message: string, details?: Record<string, unknown>) => void;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(options: {
    learn: LearnRepository;
    client: GeminiClient | null;
    now?: () => Date;
    log?: (message: string, details?: Record<string, unknown>) => void;
  }) {
    this.#repo = options.learn;
    this.#client = options.client;
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? (() => {});
  }

  // --- otázky ------------------------------------------------------------------------

  /** Na pozadí doplní otázky k zápiskům, které je ještě nemají. */
  schedule(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = this.#loop().finally(() => {
      this.#running = null;
    });
  }

  async whenIdle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  /** Doplní otázky ke všem zápiskům bez nich; vrací počet zpracovaných zápisků. */
  async generateMissing(): Promise<number> {
    let done = 0;
    const failed: string[] = [];
    for (;;) {
      const notes = await this.#repo.notesWithoutQuestions(10, failed);
      if (notes.length === 0) return done;
      for (const note of notes) {
        try {
          await this.#generate(note);
          done++;
        } catch (error) {
          // Dočasná chyba (síť, limit API): zápisek zkusí příští běh; teď ho přeskočit.
          failed.push(note.note_id);
          this.#log('Otázky k zápisku se nepodařilo sestavit', { noteId: note.note_id, error: String(error) });
        }
      }
    }
  }

  async #generate(note: NoteForQuestions): Promise<void> {
    const client = this.#client;
    if (!client) {
      await this.#repo.saveQuestionSet(note.note_id, { source: 'terms', model: null }, questionsFromTerms(note.terms));
      return;
    }
    const line = (i: { text: string; start_s: number | null }) => `- ${i.text}${i.start_s != null ? ` [${i.start_s} s]` : ''}`;
    const material = [
      `Video: ${note.title ?? '(bez názvu)'}`,
      `Shrnutí: ${note.summary}`,
      'Hlavní myšlenky:',
      ...note.takeaways.map(line),
      'Fakta:',
      ...note.facts.map(line),
      'Pojmy:',
      ...note.terms.map((t) => `- ${t.term}: ${t.explanation}`),
    ].join('\n');
    const raw = await client.generate({
      contents: [{ role: 'user', parts: [{ text: `${RECALL_INSTRUCTIONS}\n\nZápisek:\n${material}` }] }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: RECALL_JSON_SCHEMA },
    });
    const extracted = extractModelOutput(raw);
    const questions = parseRecallQuestions(extracted.payload, note.max_end_s);
    if (questions === null) {
      // Nečitelný výstup se nezopakuje donekonečna: záloha z pojmů.
      this.#log('Otázky od modelu nemají očekávaný tvar, použijí se pojmy', { noteId: note.note_id });
      await this.#repo.saveQuestionSet(note.note_id, { source: 'terms', model: client.model }, questionsFromTerms(note.terms));
      return;
    }
    await this.#repo.saveQuestionSet(note.note_id, { source: 'model', model: client.model, usage: extracted.usageMetadata }, questions);
  }

  async #loop(): Promise<void> {
    do {
      this.#again = false;
      try {
        const count = await this.generateMissing();
        if (count > 0) this.#log('Otázky na opakování doplněny', { notes: count });
      } catch (error) {
        this.#log('Otázky na opakování se nepodařilo doplnit', { error: String(error) });
        return;
      }
    } while (this.#again);
  }

  // --- přehled na dnešek ------------------------------------------------------------

  async today(userId: string) {
    const now = this.#now();
    await Promise.all([this.#repo.syncCards(userId, FIRST_REVIEW_HOURS), this.#repo.syncActions(userId)]);
    const reviewed = await this.#repo.countReviewedSince(userId, new Date(now.getTime() - SESSION_MS));
    const remaining = Math.max(0, DAILY_REVIEWS - reviewed);
    const [cards, due, offers, followUps, planned] = await Promise.all([
      this.#repo.dueCards(userId, now, remaining),
      this.#repo.countDue(userId, now),
      this.#repo.openActions(userId, new Date(now.getTime() - OFFER_DAYS * DAY_MS), 5),
      this.#repo.followUps(userId, new Date(now.getTime() - FOLLOW_UP_DAYS * DAY_MS), 3),
      this.#repo.plannedActions(userId, 10),
    ]);
    const followIds = new Set(followUps.map((f) => f.id));
    return {
      recall: { cards: cards.map(cardView), due: due.due, dueFun: due.fun, reviewedThisSession: reviewed, sessionLimit: DAILY_REVIEWS },
      actions: {
        followUps: followUps.map(actionView),
        planned: planned.filter((p) => !followIds.has(p.id)).map(actionView),
        offers: offers.map(actionView),
      },
    };
  }

  async review(userId: string, cardId: string, knew: unknown): Promise<{ box: number; dueAt: Date; retired: boolean }> {
    if (typeof knew !== 'boolean') throw new LearnError('INVALID_REVIEW', 'Pole „knew“ musí být true, nebo false.');
    const card = await this.#repo.findCard(userId, cardId);
    if (!card) throw new LearnError('NOT_FOUND', 'Otázka neexistuje.', 404);
    if (card.retired) throw new LearnError('RETIRED', 'Otázka už je naučená a neopakuje se.', 409);
    const now = this.#now();
    const next = scheduleReview(card.box, knew, now);
    await this.#repo.saveReview(cardId, { ...next, knew, now });
    return next;
  }

  /** „Neopakovat“ otázku, nebo celé video (`scope: 'video'`). Nepočítá se do limitu posezení. */
  async dismiss(userId: string, cardId: string, body: unknown): Promise<{ dismissed: number }> {
    const scope = (body as { scope?: unknown } | null)?.scope ?? 'card';
    if (scope !== 'card' && scope !== 'video') throw new LearnError('INVALID_SCOPE', 'Rozsah musí být card, nebo video.');
    const videoId = await this.#repo.cardVideo(userId, cardId);
    if (!videoId) throw new LearnError('NOT_FOUND', 'Otázka neexistuje.', 404);
    const now = this.#now();
    const dismissed = await this.#repo.dismiss(userId, scope === 'video' ? { videoId } : { cardId }, now);
    return { dismissed };
  }

  async updateAction(userId: string, id: string, body: unknown): Promise<ReturnType<typeof actionView>> {
    const { status, outcome } = (body ?? {}) as { status?: unknown; outcome?: unknown };
    if (status !== 'open' && status !== 'planned' && status !== 'done' && status !== 'skipped') {
      throw new LearnError('INVALID_STATUS', 'Stav musí být open, planned, done, nebo skipped.');
    }
    if (outcome !== undefined && outcome !== null && typeof outcome !== 'string') {
      throw new LearnError('INVALID_OUTCOME', 'Výsledek musí být text.');
    }
    const text = typeof outcome === 'string' ? outcome.trim().slice(0, OUTCOME_MAX) : '';
    const action = await this.#repo.findAction(userId, id);
    if (!action) throw new LearnError('NOT_FOUND', 'Položka neexistuje.', 404);
    const now = this.#now();
    // Výsledek patří jen ke „zkusil jsem“; jiné stavy ho mažou.
    await this.#repo.updateAction(id, { status: status as ActionStatus, outcome: status === 'done' && text ? text : null, now });
    return actionView((await this.#repo.findAction(userId, id))!);
  }
}

function cardView(c: DueCardRow) {
  return {
    id: c.id,
    question: c.question,
    answer: c.answer,
    box: c.box,
    reviews: c.reviews,
    video: { id: c.video_id, title: c.title, youtubeId: c.youtube_id },
    topic: c.topic_label ? { label: c.topic_label, kind: c.topic_kind } : null,
    favorite: c.favorite,
    url: c.start_s != null ? timestampUrl(c.youtube_id, c.start_s) : null,
    startS: c.start_s,
  };
}

function actionView(a: ActionRow) {
  return {
    id: a.id,
    status: a.status,
    text: a.text,
    plannedAt: a.planned_at,
    resolvedAt: a.resolved_at,
    outcome: a.outcome,
    video: { id: a.video_id, title: a.title, youtubeId: a.youtube_id },
    url: a.start_s != null ? timestampUrl(a.youtube_id, a.start_s) : null,
    startS: a.start_s,
  };
}

