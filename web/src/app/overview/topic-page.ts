import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber, formatTime } from '../core/format';
import type { CardItem, CardSource, OverviewTopicDetail } from '../core/api.types';
import { MonthBars } from './month-bars';
import { TREND_HINT, TREND_LABEL, year } from './overview-page';

interface ResolvedItem {
  text: string;
  sources: Array<CardSource & { url: string; tip: string }>;
}

function sourceUrl(s: CardSource): string {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(s.youtubeId)}${s.startS !== null ? `&t=${s.startS}s` : ''}`;
}

@Component({
  selector: 'app-topic-page',
  imports: [RouterLink, MonthBars, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a routerLink="/overview" class="back small muted">← Přehled</a>

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (detail(); as d) {
      <h1>{{ d.topic.label }} <span class="trend" [title]="hint[d.topic.trend]">{{ trend[d.topic.trend] }}</span></h1>
      <p class="muted">
        {{ num(d.topic.watchCount) }} zhlédnutí · {{ num(d.topic.videoCount) }} videí · {{ pct(d.topic.share) }} sledování ·
        {{ year(d.topic.firstWatchedAt) }}–{{ year(d.topic.lastWatchedAt) }}
      </p>

      <section aria-labelledby="time-title">
        <h2 id="time-title" class="sr-only">Zhlédnutí v čase</h2>
        <app-month-bars [months]="d.months" [values]="d.topic.monthly" [height]="90" [axis]="true" />
      </section>

      @if (d.topic.channels.length > 0) {
        <p class="small channels"><span class="muted">Hlavní kanály:</span>
          @for (c of d.topic.channels; track c.name; let last = $last) { {{ c.name }} ({{ c.count }}){{ last ? '' : ',' }} }
        </p>
      }

      <section class="card" aria-labelledby="card-title">
        <div class="card-head">
          <h2 id="card-title">Co si z toho odnáším</h2>
          @if (d.card && d.cardsConfigured) {
            <button class="btn" type="button" (click)="refreshCard()" [disabled]="cardBusy() || !d.card.outdated"
                    [title]="d.card.outdated ? 'Přibyly zápisky, které karta ještě nezahrnuje' : 'Karta zahrnuje všechny zápisky'">
              {{ cardBusy() ? 'Aktualizuji…' : d.card.outdated ? 'Aktualizovat kartu' : 'Aktuální' }}
            </button>
          }
        </div>

        @if (d.card; as c) {
          <p class="overview">{{ c.overview }}</p>
          @if (principles().length > 0) {
            <h3>Hlavní principy</h3>
            <ul>
              @for (item of principles(); track $index) {
                <li>{{ item.text }} @for (s of item.sources; track s.n) {<a class="cite" [href]="s.url" target="_blank" rel="noopener noreferrer" [title]="s.tip">[{{ s.n }}]</a>}</li>
              }
            </ul>
          }
          @if (actions().length > 0) {
            <h3>Vyzkoušej</h3>
            <ul>
              @for (item of actions(); track $index) {
                <li>{{ item.text }} @for (s of item.sources; track s.n) {<a class="cite" [href]="s.url" target="_blank" rel="noopener noreferrer" [title]="s.tip">[{{ s.n }}]</a>}</li>
              }
            </ul>
          }
          @if (disagreements().length > 0) {
            <h3>Kde se videa rozcházejí</h3>
            <ul>
              @for (item of disagreements(); track $index) {
                <li>{{ item.text }} @for (s of item.sources; track s.n) {<a class="cite" [href]="s.url" target="_blank" rel="noopener noreferrer" [title]="s.tip">[{{ s.n }}]</a>}</li>
              }
            </ul>
          }
          @if (c.gaps.length > 0) {
            <h3>Sleduješ, ale ještě nemáš v zápiscích</h3>
            <ul>
              @for (g of c.gaps; track $index) { <li>{{ g }}</li> }
            </ul>
          }
          <p class="muted small">Z {{ c.notesUsed }} zápisků, sestaveno {{ date(c.createdAt) }}. Odkazy [n] vedou na místo ve videu, odkud bod pochází.</p>
        } @else if (!d.cardsConfigured) {
          <p class="muted">Znalostní karty potřebují <code>GEMINI_API_KEY</code> na serveru.</p>
        } @else if (d.topic.notesCount >= d.minNotes) {
          <p class="muted">Karta se právě sestavuje ze {{ d.topic.notesCount }} zápisků.</p>
          <button class="btn" type="button" (click)="refreshCard()" [disabled]="cardBusy()">{{ cardBusy() ? 'Sestavuji…' : 'Sestavit hned' }}</button>
        } @else {
          <p class="muted">Karta vznikne, až budou analyzovaná aspoň {{ d.minNotes }} videa z tématu (teď {{ d.topic.notesCount }}). Pomůže „Doplnit znalosti“ níže.</p>
        }
      </section>

      @if (d.candidates.length > 0 && d.fill.configured) {
        <section class="fill" aria-labelledby="fill-title">
          <h2 id="fill-title">Doplnit znalosti</h2>
          <p class="muted small">Analyzuje videa z tématu, která jsi viděl, ale nemáš analyzovaná: nejdřív ta, ke kterým ses vracel, a nejtypičtější.
            @if (d.fill.averageTokens) { Jedna analýza u tebe stojí v průměru {{ num(d.fill.averageTokens) }} tokenů. }</p>
          <ol class="cands">
            @for (c of d.candidates.slice(0, fillCount()); track c.videoId) {
              <li><a [routerLink]="['/videos', c.videoId]">{{ c.title ?? c.youtubeId }}</a>
                <span class="muted small">@if (c.channelName) { · {{ c.channelName }} } @if (c.watchCount > 1) { · viděno {{ c.watchCount }}× }</span></li>
            }
          </ol>
          <div class="fill-row">
            <label for="fill-count" class="small">Počet videí</label>
            <select id="fill-count" [ngModel]="fillCount()" (ngModelChange)="fillCount.set(+$event)">
              @for (n of counts(); track n) { <option [value]="n">{{ n }}</option> }
            </select>
            <button class="btn btn-primary" type="button" (click)="fill()" [disabled]="filling()">
              {{ filling() ? 'Spouštím…' : 'Analyzovat ' + fillCount() + (fillCount() === 1 ? ' video' : fillCount() < 5 ? ' videa' : ' videí') }}
            </button>
            @if (d.fill.averageTokens) { <span class="muted small">≈ {{ num(d.fill.averageTokens * fillCount()) }} tokenů</span> }
          </div>
          @if (fillMessage(); as m) { <p class="notice" role="status">{{ m }}</p> }
        </section>
      }

      @if (d.analyzed.length > 0) {
        <section aria-labelledby="an-title">
          <h2 id="an-title">Analyzovaná videa · {{ d.analyzed.length }}</h2>
          <ul class="plain">
            @for (a of d.analyzed; track a.videoId) {
              <li><a [routerLink]="['/videos', a.videoId]">{{ a.title ?? a.youtubeId }}</a>
                <span class="muted small">@if (a.channelName) { · {{ a.channelName }} } @if (!a.hasNote) { · bez zápisku }</span></li>
            }
          </ul>
        </section>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .back { display: inline-block; margin-bottom: 0.75rem; text-decoration: none; }
    h1 { display: flex; align-items: baseline; gap: 0.625rem; flex-wrap: wrap; margin-bottom: 0.25rem; }
    .trend { font-size: 0.75rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em; padding: 0.125rem 0.375rem; border-radius: 4px; background: var(--surface-2); color: var(--muted); }
    section { margin-top: 1.5rem; }
    h2 { font-size: 1.0625rem; margin: 0 0 0.5rem; }
    .channels { margin: 0.75rem 0 0; }
    .card { padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
    .card-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
    .card-head h2 { margin: 0; }
    .card h3 { margin: 1rem 0 0.25rem; font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .card ul { margin: 0; padding-left: 1.25rem; }
    .card li { margin: 0.3rem 0; line-height: 1.5; }
    .overview { font-size: 1.0625rem; margin: 0.75rem 0 0; line-height: 1.55; }
    .cite { font-size: 0.75rem; vertical-align: super; text-decoration: none; margin-left: 0.125rem; }
    .fill { padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: var(--radius); }
    .fill p { margin: 0 0 0.5rem; }
    .cands { margin: 0 0 0.75rem; padding-left: 1.5rem; }
    .cands li { margin: 0.2rem 0; }
    .fill-row { display: flex; align-items: center; gap: 0.625rem; flex-wrap: wrap; }
    select { font: inherit; padding: 0.375rem 0.5rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--fg); }
    .plain { list-style: none; padding: 0; margin: 0; }
    .plain li { padding: 0.3rem 0; border-top: 1px solid var(--border); }
  `,
})
export class TopicPage {
  readonly #api = inject(ApiService);
  readonly id = input.required<string>();
  protected readonly detail = signal<OverviewTopicDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly cardBusy = signal(false);
  protected readonly filling = signal(false);
  protected readonly fillMessage = signal<string | null>(null);
  protected readonly fillCount = signal(3);
  protected readonly trend = TREND_LABEL;
  protected readonly hint = TREND_HINT;
  protected readonly num = formatNumber;
  protected readonly year = year;

  readonly #resolve = (items: CardItem[]): ResolvedItem[] => {
    const byN = new Map((this.detail()?.card?.sources ?? []).map((s) => [s.n, s]));
    return items.map((i) => ({
      text: i.text,
      sources: i.sources
        .map((n) => byN.get(n))
        .filter((s): s is CardSource => !!s)
        .map((s) => ({ ...s, url: sourceUrl(s), tip: `${s.title ?? s.youtubeId}${s.startS !== null ? ` · ${formatTime(s.startS)}` : ''}: ${s.text}` })),
    }));
  };
  protected readonly principles = computed(() => this.#resolve(this.detail()?.card?.principles ?? []));
  protected readonly actions = computed(() => this.#resolve(this.detail()?.card?.actions ?? []));
  protected readonly disagreements = computed(() => this.#resolve(this.detail()?.card?.disagreements ?? []));
  protected readonly counts = computed(() => {
    const d = this.detail();
    const max = Math.min(d?.fill.max ?? 5, d?.candidates.length ?? 0);
    return Array.from({ length: max }, (_, i) => i + 1);
  });

  constructor() {
    effect(() => void this.#load(this.id()));
  }

  protected pct(share: number): string {
    return `${Math.round(share * 100) || '<1'} %`;
  }

  protected date(value: string): string {
    return new Date(value).toLocaleDateString('cs-CZ');
  }

  protected async refreshCard(): Promise<void> {
    this.cardBusy.set(true);
    this.error.set(null);
    try {
      this.detail.set(await this.#api.refreshCard(this.id()));
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.cardBusy.set(false);
    }
  }

  protected async fill(): Promise<void> {
    this.filling.set(true);
    this.fillMessage.set(null);
    try {
      const { started } = await this.#api.fillTopic(this.id(), this.fillCount());
      this.fillMessage.set(
        `Spuštěno ${started} ${started === 1 ? 'analýza' : started < 5 ? 'analýzy' : 'analýz'}. Zápisky přibudou během pár minut; pak tu dej „Aktualizovat kartu“.`,
      );
      await this.#load(this.id());
    } catch (error) {
      this.fillMessage.set(errorMessage(error));
    } finally {
      this.filling.set(false);
    }
  }

  async #load(id: string): Promise<void> {
    try {
      const d = await this.#api.overviewTopic(id);
      this.detail.set(d);
      this.fillCount.set(Math.min(this.fillCount(), Math.max(1, Math.min(d.fill.max, d.candidates.length))));
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }
}
