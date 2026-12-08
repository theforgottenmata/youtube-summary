import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber } from '../core/format';
import type { OverviewState, Trend } from '../core/api.types';
import { MonthBars } from './month-bars';

export const TREND_LABEL: Record<Trend, string> = {
  new: 'nové',
  rising: 'roste',
  steady: 'stálé',
  fading: 'slábne',
  dormant: 'spí',
};
export const TREND_HINT: Record<Trend, string> = {
  new: 'Začal jsi ho sledovat v posledních 3 měsících',
  rising: 'Poslední 3 měsíce víc než obvykle za předchozí rok',
  steady: 'Sleduješ ho průběžně',
  fading: 'Poslední měsíce méně nebo vůbec',
  dormant: 'Rok ani jedno video',
};

export function year(date: string | null): string {
  return date ? String(new Date(date).getFullYear()) : '—';
}

@Component({
  selector: 'app-overview-page',
  imports: [RouterLink, MonthBars],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Dlouhodobě</span>
    <h1>Můj přehled</h1>
    <p class="muted lead">Čemu se dlouhodobě věnuješ podle celé historie sledování a co sis z toho odnesl. Témata se přepočítávají jednou týdně, znalostní karty po nových zápiscích.</p>

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (state(); as s) {
      @if (s.lastError) {
        <p class="notice error" role="alert">{{ s.lastError }}</p>
      }
      @if (preparingText(s); as p) {
        <p class="notice prep" role="status"><span class="spinner" aria-hidden="true"></span>{{ p }}</p>
      }
      @if (!s.configured.embeddings) {
        <p class="notice">Přehled potřebuje embeddingy názvů: nastav <code>GEMINI_API_KEY</code> na serveru.</p>
      } @else if (!s.profile) {
        <div class="empty">
          <p>Přehled ještě nevznikl. Sestaví se z celé historie sledování (bez videí z YouTube Music); trvá to desítky sekund.</p>
          <button class="btn btn-primary" type="button" (click)="refresh()" [disabled]="busy() || s.running">
            {{ busy() || s.running ? 'Počítám…' : 'Sestavit přehled' }}
          </button>
        </div>
      } @else {
        <div class="stats">
          <div><span class="num">{{ num(s.profile.watchesUsed) }}</span><span class="muted small">zhlédnutí</span></div>
          <div><span class="num">{{ num(s.profile.videosUsed) }}</span><span class="muted small">videí</span></div>
          <div><span class="num">{{ year(s.profile.firstWatchedAt) }}</span><span class="muted small">první zhlédnutí</span></div>
          <div><span class="num">{{ s.topics.length }}</span><span class="muted small">témat</span></div>
        </div>

        <ul class="topics">
          @for (t of s.topics; track t.id) {
            <li>
              <a class="row" [routerLink]="['/overview', t.id]">
                <div class="head">
                  <span class="label">{{ t.label }}</span>
                  <span class="trend" [class]="'trend ' + t.trend" [title]="hint[t.trend]">{{ trend[t.trend] }}</span>
                  @if (t.kind === 'learn') { <span class="learn" title="Vzdělávací téma: ve feedu je aspoň každé třetí video z takových">učení</span> }
                </div>
                <div class="meta small muted">
                  {{ pct(t.share) }} sledování · {{ num(t.watchCount) }} zhlédnutí · od {{ year(t.firstWatchedAt) }}
                  @if (t.channels[0]; as c) { · hlavně {{ c.name }} }
                </div>
                <app-month-bars [months]="s.months" [values]="t.monthly" [tail]="36" [height]="32" />
                <div class="know small">
                  @if (t.card) {
                    <span class="ok">Znalostní karta</span> · {{ t.card.overview }}
                  } @else if (t.notesCount > 0) {
                    <span class="muted">{{ t.notesCount }} {{ t.notesCount === 1 ? 'zápisek' : 'zápisky' }} · karta vznikne od 2 zápisků</span>
                  } @else {
                    <span class="muted">Zatím žádné analyzované video</span>
                  }
                </div>
              </a>
            </li>
          }
        </ul>

        <p class="muted small foot">
          Sloupce: zhlédnutí za měsíc za poslední 3 roky; každé téma má vlastní měřítko.
          @if (unassigned(s); as n) { {{ num(n) }} videí nespadá do žádného tématu (ojedinělá nebo jiná než ostatní). }
          Přepočítáno {{ date(s.profile.createdAt) }}.
          <button class="link" type="button" (click)="refresh()" [disabled]="busy() || s.running">{{ busy() || s.running ? 'Počítám…' : 'Přepočítat teď' }}</button>
          @if (!busy() && !s.running) {
            · <button class="link" type="button" (click)="refresh(true)" title="Témata se při přepočtu drží svých názvů; tohle je nechá pojmenovat úplně znovu">Pojmenovat znovu</button>
          }
        </p>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .prep { display: flex; align-items: center; gap: 0.6rem; }
    .spinner { width: 14px; height: 14px; flex: none; border-radius: 50%; border: 2px solid var(--border-strong); border-top-color: var(--accent); animation: spin 0.9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .lead { margin: 0 0 1.25rem; max-width: 62ch; }
    .empty { padding: 1.5rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow); display: grid; gap: 0.75rem; justify-items: start; }
    .empty p { margin: 0; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); margin-bottom: 2rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow); }
    .stats div { display: grid; padding: 1rem 1.25rem; }
    .stats div + div { border-left: 1px solid var(--border); }
    .stats .small { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.07em; }
    .num { font-size: 1.625rem; font-weight: 650; letter-spacing: -0.025em; font-variant-numeric: tabular-nums; }
    .topics { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.75rem; }
    .row { display: grid; gap: 0.5rem; padding: 1.125rem 1.25rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); color: inherit; text-decoration: none; transition: box-shadow 200ms var(--ease), border-color 200ms var(--ease), transform 200ms var(--ease); }
    .row:hover { border-color: var(--border-strong); box-shadow: var(--shadow-lg); transform: translateY(-1px); }
    .head { display: flex; align-items: baseline; gap: 0.625rem; }
    .label { font-weight: 650; font-size: 1.0625rem; letter-spacing: -0.015em; }
    .trend { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.06em; padding: 0.05rem 0.5rem; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); }
    .trend.rising, .trend.new { color: var(--accent); }
    .learn { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.06em; padding: 0.05rem 0.5rem; border-radius: 999px; color: var(--ok); background: color-mix(in srgb, var(--ok) 12%, transparent); }
    .know { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ok { color: var(--ok); font-weight: 600; }
    .foot { margin-top: 1.25rem; }
    .link { background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; font: inherit; }
    @media (max-width: 640px) { .stats { grid-template-columns: repeat(2, 1fr); } .stats div:nth-child(3) { border-left: 0; } .stats div:nth-child(n+3) { border-top: 1px solid var(--border); } }
  `,
})
export class OverviewPage {
  readonly #api = inject(ApiService);
  protected readonly state = signal<OverviewState | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly trend = TREND_LABEL;
  protected readonly hint = TREND_HINT;
  protected readonly num = formatNumber;
  protected readonly year = year;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    void this.#load();
    inject(DestroyRef).onDestroy(() => this.#timer && clearTimeout(this.#timer));
  }

  protected pct(share: number): string {
    return `${Math.round(share * 100) || '<1'} %`;
  }

  protected date(value: string): string {
    return new Date(value).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  protected async refresh(rename = false): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.set((await this.#api.refreshOverview(rename)).state);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  /** Videa z historie mimo všechna témata (malé skupiny a odlehlá videa). */
  unassigned(s: OverviewState): number {
    return Math.max(0, (s.profile?.videosUsed ?? 0) - s.topics.reduce((sum, t) => sum + t.videoCount, 0));
  }

  /** Text o přípravě dat, nebo null, když je hotovo. */
  preparingText(s: OverviewState): string | null {
    const p = s.preparing;
    if (!p) return null;
    const d = p.details;
    if (d && d.fetched < d.total) {
      return `Doplňuji popisy videí z YouTube: ${this.num(d.fetched)} z ${this.num(d.total)}. Témata pak lépe sednou; přepočet počká, až to doběhne.`;
    }
    if (p.indexing) return 'Počítám obsah videí pro témata a hledání. Přepočet počká, až to doběhne.';
    return null;
  }

  async #load(): Promise<void> {
    try {
      const s = await this.#api.overview();
      this.state.set(s);
      this.error.set(null);
      // Přepočet běží na pozadí (např. po startu serveru): obnovovat, dokud neskončí.
      if (s.running) this.#timer = setTimeout(() => void this.#load(), 3000);
      else if (this.preparingText(s)) this.#timer = setTimeout(() => void this.#load(), 15000);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }
}
