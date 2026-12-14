import type { PGlite } from '@electric-sql/pglite';
import type { ImportService } from '../import/import-service.ts';

/**
 * Oblíbená videa a vlastní poznámky uživatele (osobní data, `user_id`). Video se při první
 * hvězdičce nebo poznámce přidá do knihovny (bez analýzy), aby šlo najít a filtrovat.
 */
export interface PersonalNote {
  id: string;
  text: string;
  startS: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export class PersonalError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const MAX_NOTE = 4000;

function cleanText(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new PersonalError('INVALID_NOTE', 'Poznámka je prázdná.');
  if (text.length > MAX_NOTE) throw new PersonalError('INVALID_NOTE', `Poznámka může mít nejvýš ${MAX_NOTE} znaků.`);
  return text;
}

function cleanStart(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new PersonalError('INVALID_NOTE', 'Čas ve videu musí být nezáporné číslo sekund.');
  return Math.floor(n);
}

export class PersonalService {
  readonly #db: PGlite;
  readonly #imports: ImportService;

  constructor(options: { db: PGlite; imports: ImportService }) {
    this.#db = options.db;
    this.#imports = options.imports;
  }

  /** Hvězdička a poznámky k videu (podle ID videa v knihovně). */
  async forVideo(userId: string, videoId: string): Promise<{ favorite: boolean; notes: PersonalNote[] }> {
    const [fav, notes] = await Promise.all([
      this.#db.query(`select 1 from favorites where user_id = $1 and video_id = $2`, [userId, videoId]),
      this.#db.query<{ id: string; text: string; start_s: number | null; created_at: Date; updated_at: Date }>(
        `select id, text, start_s, created_at, updated_at from personal_notes
          where user_id = $1 and video_id = $2 order by start_s nulls last, created_at`,
        [userId, videoId],
      ),
    ]);
    return {
      favorite: fav.rows.length > 0,
      notes: notes.rows.map((r) => ({ id: r.id, text: r.text, startS: r.start_s, createdAt: r.created_at, updatedAt: r.updated_at })),
    };
  }

  async setFavorite(userId: string, youtubeId: string, value: unknown) {
    if (typeof value !== 'boolean') throw new PersonalError('INVALID_VALUE', 'Hodnota musí být true nebo false.');
    const video = await this.#imports.ensureInLibrary(userId, youtubeId);
    if (value) {
      await this.#db.query(`insert into favorites (user_id, video_id) values ($1, $2) on conflict do nothing`, [userId, video.id]);
    } else {
      await this.#db.query(`delete from favorites where user_id = $1 and video_id = $2`, [userId, video.id]);
    }
    return { videoId: video.id, ...(await this.forVideo(userId, video.id)) };
  }

  async addNote(userId: string, youtubeId: string, body: { text?: unknown; startS?: unknown } | null) {
    const text = cleanText(body?.text);
    const startS = cleanStart(body?.startS);
    const video = await this.#imports.ensureInLibrary(userId, youtubeId);
    await this.#db.query(`insert into personal_notes (user_id, video_id, text, start_s) values ($1, $2, $3, $4)`, [userId, video.id, text, startS]);
    return { videoId: video.id, ...(await this.forVideo(userId, video.id)) };
  }

  async updateNote(userId: string, id: string, body: { text?: unknown } | null) {
    const text = cleanText(body?.text);
    const { rows } = await this.#db.query<{ video_id: string }>(
      `update personal_notes set text = $3, updated_at = now() where user_id = $1 and id = $2 returning video_id`,
      [userId, id, text],
    );
    if (!rows[0]) throw new PersonalError('NOT_FOUND', 'Poznámka neexistuje.', 404);
    return { videoId: rows[0].video_id, ...(await this.forVideo(userId, rows[0].video_id)) };
  }

  async deleteNote(userId: string, id: string) {
    const { rows } = await this.#db.query<{ video_id: string }>(
      `delete from personal_notes where user_id = $1 and id = $2 returning video_id`,
      [userId, id],
    );
    if (!rows[0]) throw new PersonalError('NOT_FOUND', 'Poznámka neexistuje.', 404);
    return { videoId: rows[0].video_id, ...(await this.forVideo(userId, rows[0].video_id)) };
  }
}
