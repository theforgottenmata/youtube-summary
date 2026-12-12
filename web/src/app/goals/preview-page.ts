import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { DatePipe, Location } from '@angular/common';
import { ApiService, errorMessage } from '../core/api.service';
import { ago, formatNumber, formatTime, hideImage, views } from '../core/format';
import type { PreviewState } from '../core/api.types';
import { SkipPlayer } from './skip-player';

/**
 * Náhled před puštěním: nejdřív si přečíst, o čem video je (shrnutí, hlavní body s časy,
 * pojmy), a pak ho teprve pustit. Pro videa, kterým by se uživatel jinak vyhnul.
 */
@Component({
  selector: 'app-preview-page',
  imports: [DatePipe, SkipPlayer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="back small" (click)="back()">← Zpět</button>

    @if (state(); as s) {
      <header class="head">
        <a class="thumb" [href]="s.video.url" target="_blank" rel="noopener noreferrer" (click)="played()" tabindex="-1" aria-hidden="true">
          <img [src]="s.video.thumbnailUrl" alt="" (error)="hideImage($event)" />
          @if (s.video.durationS) { <span class="len">{{ minutes(s.video.durationS) }} min</span> }
        </a>
        <div>
          <span class="eyebrow">Nejdřív si přečti, pak pusť</span>
          <h1>{{ s.video.title ?? s.video.youtubeId }}</h1>
          <p class="muted small">
            {{ s.video.channelName ?? '' }}
            @if (s.video.viewCount !== null) { · {{ views(s.video.viewCount) }} zhlédnutí }
            @if (s.video.publishedAt) { · <span [title]="'Vydáno ' + (s.video.publishedAt | date: 'd. M. y')">{{ ago(s.video.publishedAt) }}</span> }
          </p>
        </div>
      </header>

      @if (s.preview; as p) {
        <div class="play top">
          @if (playFrom() === null) {
            <button type="button" class="btn btn-primary big" (click)="play(p.mainStartS)">
              ▶ Pustit od důležitého@if (p.mainStartS > 0) { ({{ time(p.mainStartS) }}) }
            </button>
            <a class="small muted" [href]="p.mainUrl" target="_blank" rel="noopener noreferrer" (click)="played()">nebo otevřít na YouTube</a>
          }
        </div>
        @if (playFrom() !== null) {
          @for (k of [playKey()]; track k) {
            <app-skip-player [youtubeId]="s.video.youtubeId" [startS]="playFrom()!" [skips]="p.skips" (started)="played()" />
          }
        }
        @if (p.skips.length > 0) {
          <p class="skips small">
            <span class="muted">Přeskočím:</span>
            @for (k of p.skips; track $index) {
              <span class="skip">{{ k.label }} <span class="mono muted">{{ time(k.startS) }}–{{ time(k.endS) }}</span></span>
            }
          </p>
        }
        <section class="panel">
          <h2>O čem to je</h2>
          <p class="summary">{{ p.summary }}</p>

          @if (p.points.length > 0) {
            <h2>Hlavní body</h2>
            <ol class="points">
              @for (pt of p.points; track $index) {
                <li>
                  @if (pt.startS !== null) {
                    <button type="button" class="time mono" (click)="play(pt.startS)" [attr.aria-label]="'Pustit od ' + time(pt.startS)">▶ {{ time(pt.startS) }}</button>
                  }
                  <span>{{ pt.text }}</span>
                </li>
              }
            </ol>
          }

          @if (p.terms.length > 0) {
            <h2>Pojmy</h2>
            <dl class="terms">
              @for (t of p.terms; track t.term) {
                <dt>{{ t.term }}</dt>
                <dd>{{ t.explanation }}</dd>
              }
            </dl>
          }
          <p class="muted small">Přehled připravil model z řeči videa; před citací si pasáž pusť.</p>
        </section>

        @if (startedNote()) { <p class="muted small">{{ startedNote() }}</p> }
      } @else if (creating()) {
        <section class="panel loading" aria-live="polite">
          <p><strong>Poslouchám video…</strong></p>
          <p class="muted small">
            Model si projde řeč videa a připraví přehled. Trvá to obvykle 10–30 sekund
            @if (s.estimatedTokens) { (~{{ num(s.estimatedTokens) }} tokenů) }.
          </p>
        </section>
      } @else if (!s.configured) {
        <p class="notice">Náhled potřebuje <span class="mono">GEMINI_API_KEY</span> v prostředí serveru.</p>
      } @else {
        <section class="panel">
          @if (s.needsConfirm) {
            <p>Video je dlouhé ({{ minutes(s.video.durationS!) }} min), přehled stojí víc (~{{ num(s.estimatedTokens) }} tokenů).</p>
          }
          <div class="buttons">
            <button type="button" class="btn btn-primary" (click)="create(true)">Připravit přehled</button>
            <a class="btn" [href]="s.video.url" target="_blank" rel="noopener noreferrer" (click)="played()">Rovnou pustit</a>
          </div>
        </section>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
      @if (state()?.configured && !state()?.preview) {
        <button type="button" class="btn" (click)="create(true)">Zkusit znovu</button>
      }
    }
  `,
  styles: `
    .back { background: none; border: 0; padding: 0; color: var(--muted); cursor: pointer; margin-bottom: 1rem; }
    .back:hover { color: var(--fg); }
    .head { display: grid; grid-template-columns: 240px 1fr; gap: 1.25rem; align-items: start; margin-bottom: 1.25rem; }
    .head h1 { font-size: 1.375rem; margin: 0.25rem 0; line-height: 1.3; }
    .head p { margin: 0; }
    .thumb { position: relative; display: block; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; background: var(--surface-2); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .len { position: absolute; right: 0.375rem; bottom: 0.375rem; font-size: 0.75rem; padding: 0.0625rem 0.375rem; border-radius: 4px; background: rgb(0 0 0 / 0.75); color: #fff; }
    .panel { border: 1px solid var(--border); border-radius: var(--radius); padding: 1.125rem 1.25rem; background: var(--surface); }
    .panel h2 { font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 1.25rem 0 0.5rem; }
    .panel h2:first-child { margin-top: 0; }
    .summary { font-size: 1.0625rem; line-height: 1.55; margin: 0; }
    .points { margin: 0; padding-left: 0; list-style: none; display: grid; gap: 0.625rem; }
    .points li { display: grid; grid-template-columns: 4.25rem 1fr; gap: 0.5rem; align-items: baseline; line-height: 1.5; }
    .time { font-size: 0.8125rem; text-decoration: none; color: var(--muted); padding: 0.0625rem 0.375rem; border-radius: 4px; background: var(--surface-2); justify-self: start; }
    .time:hover { color: var(--accent); }
    .terms { display: grid; grid-template-columns: max-content 1fr; gap: 0.375rem 0.875rem; margin: 0 0 0.75rem; }
    .terms dt { font-weight: 600; }
    .terms dd { margin: 0; }
    .loading p { margin: 0 0 0.25rem; }
    .play { display: flex; align-items: center; gap: 1rem; margin: 1.25rem 0 2rem; flex-wrap: wrap; }
    .play.top { margin: 0 0 1rem; }
    app-skip-player { display: block; margin-bottom: 0.75rem; }
    .skips { display: flex; flex-wrap: wrap; gap: 0.375rem 0.75rem; margin: 0 0 1rem; }
    .skip { padding: 0.125rem 0.5rem; border-radius: 999px; background: var(--surface-2); }
    button.time { border: 0; cursor: pointer; font: inherit; font-size: 0.8125rem; }
    .big { font-size: 1rem; padding: 0.625rem 1.375rem; text-decoration: none; }
    .buttons { display: flex; gap: 0.5rem; flex-wrap: wrap; }
    .buttons .btn { text-decoration: none; }
    @media (max-width: 620px) {
      .head { grid-template-columns: 1fr; }
      .terms { grid-template-columns: 1fr; }
      .terms dd { margin-bottom: 0.375rem; }
    }
  `,
})
export class PreviewPage {
  readonly #api = inject(ApiService);
  readonly #location = inject(Location);
  readonly youtubeId = input.required<string>();
  /** Cíl, ke kterému video patří (query `?goal=`): puštění se započítá jako krok. */
  readonly goal = input<string | undefined>();

  protected readonly state = signal<PreviewState | null>(null);
  protected readonly creating = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly startedNote = signal<string | null>(null);
  /** Od kolikáté sekundy hraje přehrávač v aplikaci (null = zavřený). */
  protected readonly playFrom = signal<number | null>(null);
  /** Nový klíč = nový přehrávač (skok na jiný bod). */
  protected readonly playKey = signal(0);
  protected readonly hideImage = hideImage;
  protected readonly views = views;
  protected readonly ago = ago;
  protected readonly time = formatTime;
  protected readonly num = formatNumber;
  #counted = false;

  constructor() {
    effect(() => {
      const id = this.youtubeId();
      this.state.set(null);
      this.playFrom.set(null);
      this.#counted = false;
      void this.#load(id);
    });
  }

  protected minutes(s: number): number {
    return Math.max(1, Math.round(s / 60));
  }

  protected back(): void {
    this.#location.back();
  }

  async #load(id: string): Promise<void> {
    try {
      const s = await this.#api.preview(id);
      if (id !== this.youtubeId()) return; // mezitím otevřené jiné video
      this.state.set(s);
      this.error.set(null);
      // Krátká a středně dlouhá videa: přehled hned (uživatel si ho chtěl přečíst).
      if (!s.preview && s.configured && !s.needsConfirm) await this.create(false);
    } catch (error) {
      if (id === this.youtubeId()) this.error.set(errorMessage(error));
    }
  }

  protected async create(confirm: boolean): Promise<void> {
    const id = this.youtubeId();
    this.creating.set(true);
    this.error.set(null);
    try {
      const s = await this.#api.createPreview(id, confirm);
      if (id === this.youtubeId()) this.state.set(s);
    } catch (error) {
      if (id === this.youtubeId()) this.error.set(errorMessage(error));
    } finally {
      this.creating.set(false);
    }
  }

  protected play(startS: number): void {
    this.playFrom.set(startS);
    this.playKey.update((k) => k + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Puštění videa: jednou za otevření se započítá jako krok k cíli (když přišel z cíle). */
  protected played(): void {
    const goal = this.goal();
    if (!goal || this.#counted) return;
    this.#counted = true;
    this.#api
      .goalStep(goal, this.youtubeId(), 'started')
      .then(() => this.startedNote.set('Započítáno jako krok k cíli.'))
      .catch(() => undefined);
  }
}
