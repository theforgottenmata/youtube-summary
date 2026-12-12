import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber } from '../core/format';
import type { ActivityReport, UsageBudget, UsageReport, UsageTotals } from '../core/api.types';

const PERIODS = [
  { days: 1, label: 'Dnes' },
  { days: 7, label: 'Týden' },
  { days: 30, label: '30 dní' },
] as const;

const PAGE_LABELS: Record<string, string> = {
  today: 'Dnes', goals: 'Cíle', feed: 'Pro tebe', library: 'Knihovna', map: 'Mapa', overview: 'Přehled', topic: 'Téma',
  discover: 'Objevuj', search: 'Hledat', video: 'Video', preview: 'Náhled', usage: 'Útrata',
};

/**
 * Útrata za volání modelu: tokeny podle druhu a dne (z uložených usageMetadata). Cena jen
 * s ceníkem v prostředí serveru – v kódu není, protože se mění a liší podle modelu.
 */
@Component({
  selector: 'app-usage-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Kolik stojí Gemini a jak aplikaci používám</span>
    <h1>Útrata a používání</h1>

    <div class="filters" role="group" aria-label="Období">
      @for (p of periods; track p.days) {
        <button type="button" class="chip" [class.active]="days() === p.days" [attr.aria-pressed]="days() === p.days" (click)="days.set(p.days)">{{ p.label }}</button>
      }
    </div>

    @if (report(); as r) {
      @if (r.budget; as b) {
        @if (b.exceeded) {
          <p class="notice error" role="alert">Dnešní rozpočet na model je vyčerpaný. Analýzy, přínos z řeči, otázky a karty znovu poběží zítra. Strop změníš v <span class="mono">server/.env</span>.</p>
        }
        @if (budgetShare(b); as pct) {
          <div class="budget" [class.over]="b.exceeded">
            <div class="budget-head">
              <span class="label">Dnešní rozpočet</span>
              <span class="small">{{ budgetText(b) }}</span>
            </div>
            <div class="bar" role="meter" aria-label="Využití dnešního rozpočtu" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="pct"><span [style.width.%]="pct"></span></div>
          </div>
        }
      }
      <div class="tiles">
        <div class="tile">
          <span class="label">Cena</span>
          <span class="value">{{ r.priced ? money(r.total) : '—' }}</span>
          @if (!r.priced) { <span class="small muted">nastav ceník (níže)</span> }
        </div>
        <div class="tile">
          <span class="label">Tokeny</span>
          <span class="value">{{ compact(r.total.totalTokens) }}</span>
          <span class="small muted">z toho video {{ share(r.total.videoTokens, r.total.inputTokens) }} vstupu</span>
        </div>
        <div class="tile">
          <span class="label">Volání modelu</span>
          <span class="value">{{ num(r.total.calls) }}</span>
        </div>
      </div>

      @if (r.total.calls === 0) {
        <p class="muted">Za toto období žádné volání s uloženou spotřebou.</p>
      } @else {
        <h2>Podle druhu</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Co</th><th class="num">Volání</th><th class="num">Vstup</th><th class="num">Výstup</th><th class="num">Celkem</th>@if (r.priced) { <th class="num">Cena</th> }</tr>
            </thead>
            <tbody>
              @for (k of r.byKind; track k.kind) {
                <tr>
                  <td>{{ k.label }}</td>
                  <td class="num">{{ num(k.calls) }}</td>
                  <td class="num" [title]="'z toho video ' + num(k.videoTokens)">{{ compact(k.inputTokens) }}</td>
                  <td class="num">{{ compact(k.outputTokens) }}</td>
                  <td class="num strong">{{ compact(k.totalTokens) }}</td>
                  @if (r.priced) { <td class="num">{{ money(k) }}</td> }
                </tr>
              }
            </tbody>
          </table>
        </div>

        @if (r.byDay.length > 1) {
          <h2>Po dnech</h2>
          <ul class="days">
            @for (d of r.byDay; track d.date) {
              <li>
                <span class="date">{{ day(d.date) }}</span>
                <span class="bar" aria-hidden="true"><span [style.width.%]="(d.totalTokens / maxDay()) * 100"></span></span>
                <span class="num">{{ compact(d.totalTokens) }}@if (r.priced) { · {{ money(d) }} }</span>
              </li>
            }
          </ul>
        }
      }

      @if (activity(); as a) {
        <h2>Jak to používám</h2>
        <div class="tiles">
          <div class="tile">
            <span class="label">Aktivní dny</span>
            <span class="value">{{ a.activeDays }} <span class="of">z {{ a.days }}</span></span>
            <span class="small muted">Dnes otevřeno {{ times(a.totals.todayOpens) }}</span>
          </div>
          <div class="tile">
            <span class="label">Analýzy</span>
            <span class="value">{{ a.totals.analysesManual + a.totals.analysesAuto }}</span>
            <span class="small muted">{{ a.totals.todayPicks }} vybráno na Dnes · {{ a.totals.analysesAuto }} automaticky</span>
          </div>
          <div class="tile">
            <span class="label">Opakování</span>
            <span class="value">{{ a.totals.recallKnew + a.totals.recallForgot }}</span>
            <span class="small muted">{{ a.totals.recallKnew + a.totals.recallForgot ? 'věděl ' + share(a.totals.recallKnew, a.totals.recallKnew + a.totals.recallForgot) : 'zatím žádná odpověď' }}</span>
          </div>
          <div class="tile">
            <span class="label">Vyzkoušej</span>
            <span class="value">{{ a.totals.actionsDone }}</span>
            <span class="small muted">hotovo · {{ a.totals.actionsPlanned }} zkusím · {{ a.totals.actionsSkipped }} vynecháno</span>
          </div>
        </div>

        @if (a.byDay.length) {
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Den</th><th class="num">Stránky</th><th class="num">Otevřeno Dnes</th><th class="num">Analýzy</th><th class="num">Věděl / otázky</th><th class="num">Vyzkoušeno</th><th class="num">Dotazy</th><th class="num">Cena</th></tr>
              </thead>
              <tbody>
                @for (d of a.byDay; track d.date) {
                  <tr>
                    <td>{{ day(d.date) }}</td>
                    <td class="num">{{ d.pageViews }}</td>
                    <td class="num">{{ d.todayOpens }}</td>
                    <td class="num">{{ d.analysesManual + d.analysesAuto }}</td>
                    <td class="num">{{ d.recallKnew }} / {{ d.recallKnew + d.recallForgot }}</td>
                    <td class="num">{{ d.actionsDone }}</td>
                    <td class="num">{{ d.asks }}</td>
                    <td class="num">{{ dayCost(r, d.date) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (a.pages.length) {
            <p class="small muted pages">Nejčastěji otevřené: @for (p of a.pages.slice(0, 6); track p.page) {<span>{{ pageLabel(p.page) }} {{ p.views }}×</span>}</p>
          }
        } @else {
          <p class="muted small">Zatím nic. Záznam běží od posledního restartu serveru a ukládá se jen u tebe.</p>
        }
      }

      <details class="help small">
        <summary>Co se počítá a jak nastavit ceník</summary>
        <p>Počítá se každé volání, které ukládá spotřebu: analýzy, náhledy, přínos z řeči, otázky, zápisky, karty a dotazy. Bez evidence: {{ r.untracked.join(', ') }} (jsou levné).</p>
        <p>Cenu spočítám, když do <span class="mono">server/.env</span> dáš ceny modelu z ceníku Gemini (USD za milion tokenů) a restartuješ server:</p>
        <pre class="mono">PRICE_INPUT_USD_PER_M=…   # vstup (text, obraz, video)
PRICE_AUDIO_USD_PER_M=…   # vstup zvuk – jen když ho Gemini hlásí zvlášť
PRICE_OUTPUT_USD_PER_M=…  # výstup včetně přemýšlení
USD_CZK=…                 # kurz, pak i v korunách</pre>
        <p>Používání: otevřené stránky (bez konkrétních videí), výběr na Dnes, odpovědi na otázky, stav bodů „vyzkoušej“; analýzy a dotazy z jejich záznamů. Zůstává jen v databázi na tomto počítači.</p>
        <p>U odkazů na YouTube Gemini počítá obraz i zvuk dohromady jako video (cena vstupu). Je to odhad z tokenů; skutečnou částku ukáže vyúčtování Google.</p>
      </details>
    } @else if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    } @else {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .filters { display: flex; gap: 0.375rem; margin: 0.5rem 0 1.25rem; }
    .chip {
      border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.25rem 0.75rem;
      font-size: 0.8125rem; color: var(--muted); cursor: pointer;
    }
    .chip:hover { color: var(--fg); }
    .chip.active { color: var(--bg); background: var(--fg); border-color: var(--fg); }
    .chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 0.75rem; margin-bottom: 1.5rem; }
    .tile { border: 1px solid var(--border); border-radius: var(--radius); padding: 0.875rem 1rem; display: grid; gap: 0.125rem; background: var(--surface); }
    .label { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .value { font-size: 1.625rem; font-weight: 650; font-variant-numeric: tabular-nums; }
    h2 { font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 1.5rem 0 0.5rem; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 0.9375rem; }
    th, td { text-align: left; padding: 0.4375rem 0.5rem; border-bottom: 1px solid var(--border); white-space: nowrap; }
    th { font-size: 0.75rem; font-weight: 600; color: var(--muted); }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .strong { font-weight: 600; }
    .days { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.375rem; }
    .days li { display: grid; grid-template-columns: 6.5rem 1fr auto; gap: 0.75rem; align-items: center; font-size: 0.875rem; }
    .date { color: var(--muted); }
    .bar { height: 0.625rem; background: var(--surface-2); border-radius: 999px; overflow: hidden; }
    .bar span { display: block; height: 100%; background: var(--accent); border-radius: 999px; min-width: 2px; }
    .budget { display: grid; gap: 0.375rem; margin-bottom: 1.25rem; }
    .budget-head { display: flex; justify-content: space-between; gap: 1rem; align-items: baseline; }
    .budget .bar { height: 0.5rem; }
    .budget.over .bar span { background: var(--err); }
    .of { font-size: 0.9375rem; font-weight: 500; color: var(--muted); }
    .pages { display: flex; flex-wrap: wrap; gap: 0.25rem 0.75rem; margin-top: 0.75rem; }
    .help { margin-top: 2rem; color: var(--muted); }
    .help summary { cursor: pointer; }
    .help p { margin: 0.5rem 0; }
    .help pre { background: var(--surface-2); padding: 0.75rem; border-radius: var(--radius-sm); overflow-x: auto; color: var(--fg); }
  `,
})
export class UsagePage {
  readonly #api = inject(ApiService);
  protected readonly periods = PERIODS;
  protected readonly days = signal<number>(7);
  protected readonly report = signal<UsageReport | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly activity = signal<ActivityReport | null>(null);
  protected readonly num = formatNumber;
  protected readonly maxDay = computed(() => Math.max(1, ...(this.report()?.byDay.map((d) => d.totalTokens) ?? [1])));

  constructor() {
    effect(() => {
      const days = this.days();
      void this.#load(days);
    });
  }

  async #load(days: number): Promise<void> {
    try {
      const [r, a] = await Promise.all([this.#api.usage(days), this.#api.activity(days).catch(() => null)]);
      if (days !== this.days()) return;
      this.report.set(r);
      this.activity.set(a);
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  /** 1 234 567 → „1,2 mil.“, 45 300 → „45 tis.“ */
  protected compact(n: number): string {
    if (n >= 999_500) return `${(n / 1_000_000).toFixed(1).replace('.', ',')} mil.`;
    if (n >= 1000) return `${Math.round(n / 1000)} tis.`;
    return String(n);
  }

  /** „2026-12-12“ → „so 12. 12.“ (poledne: bez posunu přes půlnoc). */
  protected day(date: string): string {
    return new Date(`${date}T12:00:00`).toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' });
  }

  /** Podíl využitého stropu v % (vyšší z tokenů a USD); null = strop vypnutý. */
  protected budgetShare(b: UsageBudget): number | null {
    const parts: number[] = [];
    if (b.limitTokens) parts.push(b.usedTokens / b.limitTokens);
    if (b.limitUsd && b.usedUsd !== null) parts.push(b.usedUsd / b.limitUsd);
    if (!parts.length) return null;
    return Math.max(1, Math.min(100, Math.round(Math.max(...parts) * 100)));
  }

  protected budgetText(b: UsageBudget): string {
    const parts: string[] = [];
    if (b.limitTokens) parts.push(`${this.compact(b.usedTokens)} z ${this.compact(b.limitTokens)} tokenů`);
    if (b.limitUsd && b.usedUsd !== null) parts.push(`$${b.usedUsd.toFixed(2)} z $${b.limitUsd}`);
    return parts.join(' · ');
  }

  protected times(n: number): string {
    return n === 1 ? '1×' : `${n}×`;
  }

  protected dayCost(r: UsageReport, date: string): string {
    const d = r.byDay.find((x) => x.date === date);
    if (!d) return '—';
    return r.priced ? this.money(d) : this.compact(d.totalTokens);
  }

  protected pageLabel(page: string): string {
    return PAGE_LABELS[page] ?? page;
  }

  protected share(part: number, whole: number): string {
    return whole > 0 ? `${Math.round((part / whole) * 100)} %` : '0 %';
  }

  protected money(t: UsageTotals): string {
    if (t.czk !== null) return `${t.czk.toLocaleString('cs-CZ', { maximumFractionDigits: t.czk < 10 ? 2 : 0 })} Kč`;
    if (t.usd !== null) return `$${t.usd.toLocaleString('en-US', { maximumFractionDigits: t.usd < 1 ? 3 : 2 })}`;
    return '—';
  }
}
