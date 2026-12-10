import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { ago, hideImage, views } from '../core/format';
import type { Goal, GoalsState, GoalVideo } from '../core/api.types';

/**
 * Videa k cíli: 👍 „zajímá mě“ = víc takových a podobných (i bez cíle v názvu, i ve feedu),
 * 👎 „nezajímá“ = takové u cíle ne. „Najít další“ hledá na YouTube podle cíle a 👍 videí.
 */
@Component({
  selector: 'app-goal-videos',
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (goal().videos.length > 0) {
      <ul class="videos">
        @for (v of goal().videos; track v.id) {
          <li class="video">
            <a class="thumb" [href]="v.url" target="_blank" rel="noopener noreferrer" tabindex="-1" aria-hidden="true">
              <img [src]="v.thumbnailUrl" alt="" loading="lazy" (error)="hideImage($event)" />
              @if (v.durationS) { <span class="len">{{ minutes(v.durationS) }} min</span> }
            </a>
            <div class="body">
              <a class="title" [routerLink]="['/preview', v.youtubeId]" [queryParams]="{ goal: goal().id }">{{ v.title }}</a>
              <p class="muted small meta">
                {{ v.channelName ?? '' }}
                @if (v.viewCount !== null) { · {{ views(v.viewCount) }} zhlédnutí }
                @if (v.publishedAt) { · <span [title]="'Vydáno ' + (v.publishedAt | date: 'd. M. y')">{{ ago(v.publishedAt) }}</span> }
              </p>
              @if (v.why.length > 0) { <p class="why small">{{ v.why.join(' · ') }}</p> }
            </div>
            <div class="rate">
              <a class="link small" [routerLink]="['/preview', v.youtubeId]" [queryParams]="{ goal: goal().id }">Přečíst, o čem je</a>
              <button type="button" class="btn small-btn" (click)="rate(v, 'like')" [disabled]="busy()" title="Zajímá mě – víc takových">👍 Zajímá mě</button>
              <button type="button" class="link small" (click)="rate(v, 'dislike')" [disabled]="busy()" title="Takové k tomuto cíli ne">👎 Nezajímá</button>
            </div>
          </li>
        }
      </ul>
    } @else {
      <p class="muted small">K cíli zatím nemám videa. Najdi je tlačítkem níže; hledání chvíli trvá.</p>
    }

    <div class="footer">
      @if (goal().liked.length > 0) {
        <details class="liked small">
          <summary>Zajímá tě ({{ goal().liked.length }}) – podle nich hledám podobná</summary>
          <ul>
            @for (l of goal().liked; track l.youtubeId) {
              <li><a [href]="'https://www.youtube.com/watch?v=' + l.youtubeId" target="_blank" rel="noopener noreferrer">{{ l.title }}</a></li>
            }
          </ul>
        </details>
      } @else {
        <span class="muted small">Označ 👍 videa, která tě zajímají – cíl se podle nich naučí, co hledat.</span>
      }
      @if (searchConfigured()) {
        <button type="button" class="btn" (click)="search()" [disabled]="busy()">{{ searching() ? 'Hledám…' : 'Najít další videa' }}</button>
      }
    </div>
    @if (note(); as n) { <p class="muted small note">{{ n }}</p> }
    @if (error(); as e) { <p class="notice error small" role="alert">{{ e }}</p> }
  `,
  styles: `
    .videos { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
    .video { display: grid; grid-template-columns: 136px 1fr auto; gap: 0.875rem; align-items: start; padding-top: 0.75rem; border-top: 1px solid var(--border); }
    .video:first-child { border-top: 0; padding-top: 0; }
    .thumb { position: relative; display: block; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-2); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .len { position: absolute; right: 0.25rem; bottom: 0.25rem; font-size: 0.6875rem; padding: 0 0.3125rem; border-radius: 4px; background: rgb(0 0 0 / 0.75); color: #fff; }
    .body { min-width: 0; }
    .title { font-weight: 600; color: inherit; text-decoration: none; display: block; line-height: 1.35; }
    .title:hover { color: var(--accent); }
    .meta { margin: 0.125rem 0; }
    .why { margin: 0; color: var(--fg); opacity: 0.85; }
    .rate { display: flex; flex-direction: column; gap: 0.375rem; align-items: flex-end; white-space: nowrap; }
    .small-btn { font-size: 0.8125rem; padding: 0.3125rem 0.75rem; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; }
    .link:hover { color: var(--fg); }
    .footer { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-top: 1rem; flex-wrap: wrap; }
    .liked summary { cursor: pointer; color: var(--muted); }
    .liked ul { margin: 0.375rem 0 0; padding-left: 1.125rem; display: grid; gap: 0.125rem; }
    .liked a { color: inherit; }
    .note { margin: 0.5rem 0 0; }
    @media (max-width: 620px) {
      .video { grid-template-columns: 112px 1fr; }
      .rate { grid-column: 1 / -1; flex-direction: row; align-items: center; justify-content: flex-start; }
    }
  `,
})
export class GoalVideos {
  readonly #api = inject(ApiService);
  readonly goal = input.required<Goal>();
  readonly searchConfigured = input(true);
  readonly changed = output<GoalsState>();

  protected readonly busy = signal(false);
  protected readonly searching = signal(false);
  protected readonly note = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly hideImage = hideImage;
  protected readonly views = views;
  protected readonly ago = ago;

  protected minutes(s: number): number {
    return Math.max(1, Math.round(s / 60));
  }

  protected rate(v: GoalVideo, value: 'like' | 'dislike'): Promise<void> {
    return this.#run(async () => {
      this.changed.emit(await this.#api.rateGoalVideo(this.goal().id, v.id, value));
      this.note.set(value === 'like' ? `Přidáno mezi „Zajímá tě“ – podobná videa půjdou nahoru.` : null);
    });
  }

  protected search(): Promise<void> {
    this.searching.set(true);
    return this.#run(async () => {
      const res = await this.#api.searchGoal(this.goal().id);
      this.changed.emit(res.state);
      this.note.set(
        res.note ?? (res.searched ? `Hledal jsem „${res.searched.query}“: ${res.searched.added} nových videí.` : null),
      );
    }).finally(() => this.searching.set(false));
  }

  async #run(fn: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
