import type { PGlite } from '@electric-sql/pglite';
import { localDate } from './usage-report.ts';

/**
 * Záznam vlastního používání (lokálně, nikam se neposílá). Události z webu (otevřená stránka,
 * výběr videa k analýze na Dnes) a ze serveru (odpověď na otázku, změna bodu „vyzkoušej“);
 * analýzy a dotazy se berou z jejich tabulek. Souhrn odpovídá na otázku „používám to, a jak?“.
 */

/** Stránky webu, které se počítají (cesta routeru → klíč). */
export const ACTIVITY_PAGES = ['today', 'goals', 'feed', 'library', 'map', 'overview', 'topic', 'discover', 'search', 'video', 'preview', 'usage'] as const;
export type ActivityPage = (typeof ACTIVITY_PAGES)[number];

export type ActivityKind = 'page' | 'today_pick' | 'recall' | 'action';

export interface ActivityTotals {
  pageViews: number;
  todayOpens: number;
  todayPicks: number;
  analysesManual: number;
  analysesAuto: number;
  recallKnew: number;
  recallForgot: number;
  actionsPlanned: number;
  actionsDone: number;
  actionsSkipped: number;
  asks: number;
}

export interface ActivityReport {
  days: number;
  /** Dny, kdy byla otevřená aspoň jedna stránka. */
  activeDays: number;
  totals: ActivityTotals;
  pages: Array<{ page: string; views: number }>;
  byDay: Array<{ date: string } & ActivityTotals>;
}

const empty = (): ActivityTotals => ({
  pageViews: 0, todayOpens: 0, todayPicks: 0, analysesManual: 0, analysesAuto: 0,
  recallKnew: 0, recallForgot: 0, actionsPlanned: 0, actionsDone: 0, actionsSkipped: 0, asks: 0,
});

export class ActivityLog {
  readonly #db: PGlite;

  constructor(db: PGlite) {
    this.#db = db;
  }

  /** Uloží událost; chyba záznamu nesmí shodit akci, ke které patří. */
  async record(userId: string, kind: ActivityKind, detail: Record<string, unknown> = {}): Promise<void> {
    try {
      await this.#db.query('insert into activity_events (user_id, kind, detail) values ($1, $2, $3)', [userId, kind, JSON.stringify(detail)]);
    } catch {
      /* záznam používání je jen pomocný */
    }
  }

  /** Událost z webu: jen známé druhy a stránky, nic jiného se neukládá. */
  async recordClient(userId: string, body: unknown): Promise<boolean> {
    const b = (body ?? {}) as { kind?: unknown; page?: unknown };
    if (b.kind === 'page' && typeof b.page === 'string' && (ACTIVITY_PAGES as readonly string[]).includes(b.page)) {
      await this.record(userId, 'page', { page: b.page });
      return true;
    }
    if (b.kind === 'today_pick') {
      await this.record(userId, 'today_pick');
      return true;
    }
    return false;
  }

  async report(userId: string, days: number): Promise<ActivityReport> {
    const { rows } = await this.#db.query<{ kind: string; created_at: Date; detail: Record<string, unknown> }>(
      `select kind, created_at, detail from (
         select kind, created_at, detail from activity_events where user_id = $1
         -- Analýzy jsou sdílené (bez uživatele); v aplikaci pro jednoho uživatele to sedí.
         union all select 'analysis', created_at, jsonb_build_object('trigger', trigger) from analysis_runs where status <> 'failed'
         union all select 'ask', created_at, '{}'::jsonb from asks where user_id = $1
       ) e
       where created_at >= now() - make_interval(days => $2)`,
      [userId, days],
    );
    const totals = empty();
    const byDay = new Map<string, ActivityTotals>();
    const pages = new Map<string, number>();
    const active = new Set<string>();
    for (const r of rows) {
      const date = localDate(r.created_at);
      if (!byDay.has(date)) byDay.set(date, empty());
      for (const t of [totals, byDay.get(date)!]) add(t, r.kind, r.detail);
      if (r.kind === 'page') {
        active.add(date);
        const page = String(r.detail['page']);
        pages.set(page, (pages.get(page) ?? 0) + 1);
      }
    }
    return {
      days,
      activeDays: active.size,
      totals,
      pages: [...pages].map(([page, views]) => ({ page, views })).sort((a, b) => b.views - a.views),
      byDay: [...byDay].map(([date, t]) => ({ date, ...t })).sort((a, b) => b.date.localeCompare(a.date)),
    };
  }
}

function add(t: ActivityTotals, kind: string, detail: Record<string, unknown>): void {
  switch (kind) {
    case 'page':
      t.pageViews++;
      if (detail['page'] === 'today') t.todayOpens++;
      break;
    case 'today_pick':
      t.todayPicks++;
      break;
    case 'analysis':
      if (detail['trigger'] === 'manual') t.analysesManual++;
      else t.analysesAuto++;
      break;
    case 'recall':
      if (detail['knew'] === true) t.recallKnew++;
      else t.recallForgot++;
      break;
    case 'action':
      if (detail['status'] === 'planned') t.actionsPlanned++;
      else if (detail['status'] === 'done') t.actionsDone++;
      else if (detail['status'] === 'skipped') t.actionsSkipped++;
      break;
    case 'ask':
      t.asks++;
      break;
  }
}
