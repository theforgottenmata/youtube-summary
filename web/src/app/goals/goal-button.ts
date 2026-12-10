import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import type { GoalWeight } from '../core/api.types';
import { WEIGHT_LABEL } from './goal-step';

/**
 * „Chci se tomu víc věnovat“ u videa: model navrhne název tématu, uživatel ho upraví,
 * zvolí váhu a uloží. Cíl pak vychází z názvu i z obsahu videa.
 */
@Component({
  selector: 'app-goal-button',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (mode()) {
      @case ('idle') {
        <button type="button" class="trigger" [class.compact]="compact()" (click)="open()">＋ Chci se tomu víc věnovat</button>
      }
      @case ('loading') {
        <span class="muted small">Navrhuji téma…</span>
      }
      @case ('form') {
        <form class="form" (ngSubmit)="save()">
          <label class="small muted" [attr.for]="'goal-' + videoId()">Téma, kterému se chceš věnovat</label>
          <input [id]="'goal-' + videoId()" name="label" type="text" maxlength="80" [ngModel]="label()" (ngModelChange)="label.set($event)" />
          <div class="row">
            @for (w of weights; track w) {
              <button type="button" class="chip" [class.active]="weight() === w" [attr.aria-pressed]="weight() === w" (click)="weight.set(w)">{{ weightLabel[w] }}</button>
            }
          </div>
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy() || label().trim().length < 2">Přidat cíl</button>
            <button class="btn" type="button" (click)="mode.set('idle')">Zrušit</button>
          </div>
        </form>
      }
      @case ('done') {
        <span class="small done">✓ Přidáno do <a routerLink="/goals">Cílů</a></span>
      }
    }
    @if (error(); as e) { <p class="notice error small" role="alert">{{ e }}</p> }
  `,
  styles: `
    :host { display: block; }
    .trigger { background: none; border: 1px dashed var(--border); border-radius: 999px; padding: 0.25rem 0.75rem; color: var(--muted); cursor: pointer; font-size: 0.8125rem; }
    .trigger:hover { color: var(--accent); border-color: var(--accent); }
    .trigger.compact { border: 0; padding: 0; text-decoration: underline; font-size: 0.75rem; }
    .form { display: grid; gap: 0.5rem; max-width: 30rem; padding: 0.75rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); }
    .form input { font: inherit; padding: 0.375rem 0.625rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); color: var(--fg); }
    .row { display: flex; gap: 0.375rem; flex-wrap: wrap; }
    .chip { border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.1875rem 0.625rem; font-size: 0.75rem; color: var(--muted); cursor: pointer; }
    .chip.active { color: var(--bg); background: var(--fg); border-color: var(--fg); }
    .done { color: var(--ok); }
    .done a { color: inherit; }
  `,
})
export class GoalButton {
  readonly #api = inject(ApiService);
  readonly videoId = input.required<string>();
  readonly compact = input(false);

  protected readonly mode = signal<'idle' | 'loading' | 'form' | 'done'>('idle');
  protected readonly label = signal('');
  protected readonly weight = signal<GoalWeight>(2);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly weights: GoalWeight[] = [1, 2, 3];
  protected readonly weightLabel = WEIGHT_LABEL;

  protected async open(): Promise<void> {
    this.mode.set('loading');
    this.error.set(null);
    try {
      this.label.set((await this.#api.suggestGoal(this.videoId())).label);
    } catch {
      this.label.set('');
    }
    this.mode.set('form');
  }

  protected async save(): Promise<void> {
    this.busy.set(true);
    try {
      await this.#api.addGoal(this.label().trim(), this.weight(), this.videoId());
      this.mode.set('done');
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
