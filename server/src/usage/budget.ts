import type { PGlite } from '@electric-sql/pglite';
import { ProviderError } from '../gemini/client.ts';
import type { UsageMetadata } from '../gemini/response.ts';
import { addUsage, price, type Prices, type UsageTotals } from './usage-report.ts';

/**
 * Denní strop útraty za model. Kontroluje se před každým voláním generateContent; po překročení
 * se placená volání (analýzy, náhledy, přínos z řeči, otázky, karty…) do půlnoci odmítnou.
 * Rozběhnutá volání doběhnou, takže strop může být o jedno volání překročen.
 */
export interface BudgetLimits {
  /** Max. tokenů (vstup + výstup) za den; null = bez limitu v tokenech. */
  dailyTokens: number | null;
  /** Max. USD za den (jen s ceníkem PRICE_*); null = bez limitu v penězích. */
  dailyUsd: number | null;
}

export interface BudgetStatus {
  /** Den, za který se počítá (YYYY-MM-DD, místní čas serveru). */
  date: string;
  usedTokens: number;
  limitTokens: number | null;
  usedUsd: number | null;
  limitUsd: number | null;
  calls: number;
  exceeded: boolean;
}

export class BudgetExceededError extends ProviderError {
  constructor(message: string) {
    super('PROVIDER_BUDGET_EXCEEDED', message, 429);
    this.name = 'BudgetExceededError';
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

export class GeminiBudget {
  readonly #db: PGlite;
  readonly #limits: BudgetLimits;
  readonly #prices: Prices | null;
  readonly #now: () => Date;

  constructor(options: { db: PGlite; limits: BudgetLimits; prices: Prices | null; now?: () => Date }) {
    this.#db = options.db;
    this.#prices = options.prices;
    // Limit v penězích bez ceníku nejde spočítat.
    this.#limits = { dailyTokens: options.limits.dailyTokens, dailyUsd: options.prices ? options.limits.dailyUsd : null };
    this.#now = options.now ?? (() => new Date());
  }

  get limits(): BudgetLimits {
    return this.#limits;
  }

  /** Uloží spotřebu jednoho volání. Chyba evidence nesmí shodit volání, které už proběhlo. */
  async record(model: string, usage: UsageMetadata | null | undefined): Promise<void> {
    if (!usage) return;
    try {
      await this.#db.query(`insert into gemini_calls (model, usage) values ($1, $2)`, [model, JSON.stringify(usage)]);
    } catch {
      // Evidence je pomocná; volání samotné proběhlo.
    }
  }

  async status(): Promise<BudgetStatus> {
    const now = this.#now();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const { rows } = await this.#db.query<{ usage: UsageMetadata }>(`select usage from gemini_calls where created_at >= $1`, [midnight]);
    const totals: UsageTotals = { calls: 0, inputTokens: 0, audioTokens: 0, videoTokens: 0, outputTokens: 0, totalTokens: 0, usd: null, czk: null };
    for (const r of rows) addUsage(totals, r.usage);
    const priced = price(totals, this.#prices);
    const { dailyTokens, dailyUsd } = this.#limits;
    const exceeded =
      (dailyTokens !== null && priced.totalTokens >= dailyTokens) || (dailyUsd !== null && priced.usd !== null && priced.usd >= dailyUsd);
    return {
      date: `${midnight.getFullYear()}-${pad(midnight.getMonth() + 1)}-${pad(midnight.getDate())}`,
      usedTokens: priced.totalTokens,
      limitTokens: dailyTokens,
      usedUsd: priced.usd,
      limitUsd: dailyUsd,
      calls: priced.calls,
      exceeded,
    };
  }

  /** Před voláním: po překročení stropu vyhodí BudgetExceededError. */
  async check(): Promise<void> {
    if (this.#limits.dailyTokens === null && this.#limits.dailyUsd === null) return;
    const s = await this.status();
    if (!s.exceeded) return;
    const what =
      s.limitUsd !== null && s.usedUsd !== null && s.usedUsd >= s.limitUsd
        ? `${s.usedUsd.toFixed(2)} z ${s.limitUsd} USD`
        : `${s.usedTokens.toLocaleString('cs-CZ')} z ${s.limitTokens?.toLocaleString('cs-CZ')} tokenů`;
    throw new BudgetExceededError(
      `Denní rozpočet na model je vyčerpaný (${what}). Placené funkce znovu poběží zítra; strop změníš v GEMINI_DAILY_BUDGET_TOKENS / GEMINI_DAILY_BUDGET_USD.`,
    );
  }
}
