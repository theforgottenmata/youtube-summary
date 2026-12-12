import type { PGlite } from '@electric-sql/pglite';
import type { UsageMetadata } from '../gemini/response.ts';

/**
 * Útrata za volání modelu: tokeny z uložených `usageMetadata` (analýzy, náhledy, přínos z řeči,
 * otázky, zápisky, karty, dotazy). Ceník není v kódu (mění se a liší podle modelu): cena se
 * spočítá, jen když jsou v prostředí ceny za milion tokenů.
 */
export interface Prices {
  /** USD za 1 M vstupních tokenů (text, obraz, video). */
  inputPerM: number;
  /** USD za 1 M vstupních tokenů zvuku (často dražší). */
  audioPerM: number;
  /** USD za 1 M výstupních tokenů (včetně přemýšlení). */
  outputPerM: number;
  /** Kurz pro přepočet na koruny; null = jen USD. */
  usdToCzk: number | null;
}

export const USAGE_KINDS = {
  analysis: 'Analýza videa',
  preview: 'Náhled před puštěním',
  speech: 'Přínos z řeči',
  questions: 'Otázky na opakování',
  notes: 'Zápisky',
  cards: 'Znalostní karty',
  ask: 'Dotazy na knihovnu',
} as const;
export type UsageKind = keyof typeof USAGE_KINDS;

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  audioTokens: number;
  videoTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** null = ceny nejsou nastavené. */
  usd: number | null;
  czk: number | null;
}

export interface UsageReport {
  days: number;
  priced: boolean;
  total: UsageTotals;
  byKind: Array<{ kind: UsageKind; label: string } & UsageTotals>;
  /** Po dnech (YYYY-MM-DD, místní čas serveru), nejnovější první; jen dny s voláním. */
  byDay: Array<{ date: string } & UsageTotals>;
  /** Volání, která útratu mají, ale neukládají ji (pro úplnost ve výpisu). */
  untracked: string[];
}

function empty(): UsageTotals {
  return { calls: 0, inputTokens: 0, audioTokens: 0, videoTokens: 0, outputTokens: 0, totalTokens: 0, usd: null, czk: null };
}

function modality(usage: UsageMetadata, name: string): number {
  return usage.promptTokensDetails?.find((d) => d.modality === name)?.tokenCount ?? 0;
}

/** Přičte jedno volání k součtům (cena až na konci, z tokenů). */
export function addUsage(totals: UsageTotals, usage: UsageMetadata): void {
  const input = usage.promptTokenCount ?? 0;
  const output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  totals.calls += 1;
  totals.inputTokens += input;
  totals.audioTokens += modality(usage, 'AUDIO');
  totals.videoTokens += modality(usage, 'VIDEO');
  totals.outputTokens += output;
  totals.totalTokens += usage.totalTokenCount ?? input + output;
}

export function price(totals: UsageTotals, prices: Prices | null): UsageTotals {
  if (!prices) return totals;
  const nonAudio = Math.max(0, totals.inputTokens - totals.audioTokens);
  const usd = (nonAudio * prices.inputPerM + totals.audioTokens * prices.audioPerM + totals.outputTokens * prices.outputPerM) / 1_000_000;
  return { ...totals, usd, czk: prices.usdToCzk === null ? null : usd * prices.usdToCzk };
}

export function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export async function usageReport(db: PGlite, options: { days: number; prices: Prices | null }): Promise<UsageReport> {
  const { rows } = await db.query<{ kind: UsageKind; created_at: Date; usage: UsageMetadata }>(
    `select kind, created_at, usage from (
       select 'analysis' as kind, created_at, usage_metadata as usage from analysis_runs
       union all select 'preview', created_at, usage_metadata from video_previews
       union all select 'speech', created_at, usage_metadata from video_takeaways where source = 'speech'
       union all select 'questions', created_at, usage_metadata from recall_question_sets
       union all select 'notes', created_at, usage_metadata from video_notes
       union all select 'cards', created_at, usage_metadata from knowledge_cards
       union all select 'ask', created_at, usage_metadata from asks
     ) u
     where usage is not null and created_at >= now() - make_interval(days => $1)
     order by created_at desc`,
    [options.days],
  );
  const total = empty();
  const kinds = new Map<UsageKind, UsageTotals>();
  const days = new Map<string, UsageTotals>();
  for (const r of rows) {
    addUsage(total, r.usage);
    if (!kinds.has(r.kind)) kinds.set(r.kind, empty());
    addUsage(kinds.get(r.kind)!, r.usage);
    const date = localDate(r.created_at);
    if (!days.has(date)) days.set(date, empty());
    addUsage(days.get(date)!, r.usage);
  }
  return {
    days: options.days,
    priced: options.prices !== null,
    total: price(total, options.prices),
    byKind: [...kinds]
      .map(([kind, t]) => ({ kind, label: USAGE_KINDS[kind], ...price(t, options.prices) }))
      .sort((a, b) => b.totalTokens - a.totalTokens),
    byDay: [...days].map(([date, t]) => ({ date, ...price(t, options.prices) })).sort((a, b) => b.date.localeCompare(a.date)),
    untracked: ['věta z popisu (dávky po 15 videích)', 'pojmenování témat Přehledu', 'návrhy dotazů a názvů cílů', 'embeddingy'],
  };
}
