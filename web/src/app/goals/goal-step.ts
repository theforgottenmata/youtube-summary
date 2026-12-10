import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { ApiService, errorMessage } from '../core/api.service';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ago, hideImage, views } from '../core/format';
import type { Goal, GoalsState, GoalWeight } from '../core/api.types';

export const WEIGHT_LABEL: Record<GoalWeight, string> = { 1: 'Zajímá mě', 2: 'Chci víc', 3: 'Priorita' };

/**
 * Nejmenší krok k cíli: jedno krátké video. „Pustit“ ho otevře a započítá, „Jiné video“
 * nabídne další, „Dnes ne“ cíl do zítřka odloží. Bez výčitek, jen nízký práh začátku.
 */
@Component({
  selector: 'app-goal-step',
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (goal().step; as v) {
      <div class="step">
        <a class="thumb" [href]="v.url" target="_blank" rel="noopener noreferrer" (click)="act('started')" tabindex="-1" aria-hidden="true">
          <img [src]="v.thumbnailUrl" alt="" loading="lazy" (error)="hideImage($event)" />
          @if (v.durationS) { <span class="len">{{ minutes(v.durationS) }} min</span> }
        </a>
        <div class="body">
          @if (showGoal()) {
            <p class="eyebrow-line">Krok k cíli · <strong>{{ goal().label }}</strong></p>
          }
          <a class="title" [href]="v.url" target="_blank" rel="noopener noreferrer" (click)="act('started')">{{ v.title }}</a>
          <p class="muted small">
            {{ v.channelName ?? '' }}
            @if (v.viewCount !== null) { · {{ views(v.viewCount) }} zhlédnutí }
            @if (v.publishedAt) { · <span [title]="'Vydáno ' + (v.publishedAt | date: 'd. M. y')">{{ ago(v.publishedAt) }}</span> }
          </p>
          @if (v.why.length > 0) {
            <p class="why small"><span class="why-label">Proč:</span> {{ v.why.join(' · ') }}</p>
          }
          @if (v.previewReady) {
            <p class="ready small">✓ Přehled je připravený – víš, o čem video je, a pustí se od důležitého.</p>
          }
          <div class="buttons">
            <a class="btn btn-primary" [routerLink]="['/preview', v.youtubeId]" [queryParams]="{ goal: goal().id }">
              {{ v.previewReady ? 'Přečíst přehled' : 'Nejdřív si přečíst' }}
            </a>
            <a class="btn" [href]="v.url" target="_blank" rel="noopener noreferrer" (click)="act('started')">Rovnou pustit</a>
            <button type="button" class="btn" (click)="act('skipped')" [disabled]="busy()">Jiné video</button>
            <button type="button" class="link small" (click)="act('snoozed')" [disabled]="busy()">Dnes ne</button>
          </div>
        </div>
      </div>
    } @else if (goal().snoozed) {
      <p class="muted small">Dnes odloženo. Zítra přijde další krok.</p>
    } @else {
      <p class="muted small">Hledám krátké video k tomuto cíli… Zkus to za chvíli.</p>
    }
    @if (error(); as e) { <p class="notice error small" role="alert">{{ e }}</p> }
  `,
  styles: `
    .step { display: grid; grid-template-columns: 168px 1fr; gap: 1rem; align-items: start; }
    .thumb { position: relative; display: block; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-2); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .len { position: absolute; right: 0.375rem; bottom: 0.375rem; font-size: 0.75rem; padding: 0.0625rem 0.375rem; border-radius: 4px; background: rgb(0 0 0 / 0.75); color: #fff; }
    .body { min-width: 0; }
    .eyebrow-line { margin: 0 0 0.25rem; font-size: 0.8125rem; color: var(--muted); }
    .eyebrow-line strong { color: var(--fg); }
    .title { font-weight: 600; color: inherit; text-decoration: none; display: block; }
    .title:hover { color: var(--accent); }
    .body p { margin: 0.125rem 0 0.375rem; }
    .why { color: var(--fg); }
    .why-label { color: var(--muted); }
    .ready { color: var(--ok); }
    .buttons { margin-top: 0.5rem; }
    .buttons { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    .btn { text-decoration: none; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; margin-left: 0.25rem; }
    .link:hover { color: var(--fg); }
    @media (max-width: 520px) { .step { grid-template-columns: 1fr; } }
  `,
})
export class GoalStep {
  readonly #api = inject(ApiService);
  readonly goal = input.required<Goal>();
  readonly showGoal = input(false);
  readonly changed = output<GoalsState>();

  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly hideImage = hideImage;
  protected readonly views = views;
  protected readonly ago = ago;

  protected minutes(s: number): number {
    return Math.max(1, Math.round(s / 60));
  }

  /** „Pustit“ je odkaz (otevře YouTube); záznam o kroku se pošle vedle něj. */
  protected async act(action: 'started' | 'skipped' | 'snoozed'): Promise<void> {
    const step = this.goal().step;
    if (!step || this.busy()) return;
    this.busy.set(true);
    try {
      this.changed.emit(await this.#api.goalStep(this.goal().id, step.youtubeId, action));
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
