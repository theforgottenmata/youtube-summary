import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import type { GoalsState } from '../core/api.types';
import { GoalStep } from './goal-step';

/** Na stránce Dnes jen jeden krok: k nejdůležitějšímu cíli, který ho dnes má. */
@Component({
  selector: 'app-today-goal',
  imports: [RouterLink, GoalStep],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (goal(); as g) {
      <section class="panel" aria-labelledby="goal-title">
        <header>
          <h2 id="goal-title">Dnes jen jeden krok</h2>
          <a class="muted small" routerLink="/goals">Cíle ({{ count() }})</a>
        </header>
        <app-goal-step [goal]="g" [showGoal]="true" (changed)="state.set($event)" />
      </section>
    } @else if (state() && count() === 0) {
      <p class="hint small muted">Máš téma, ke kterému se pořád nedostáváš? <a routerLink="/goals">Přidej si cíl</a> a dostaneš k němu každý den jeden krátký krok.</p>
    }
  `,
  styles: `
    :host { display: block; margin: 1.25rem 0 0; }
    .panel { border: 1px solid var(--border); border-left: 3px solid var(--warn); border-radius: var(--radius); padding: 1rem 1.125rem; background: var(--surface); }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin-bottom: 0.75rem; }
    h2 { font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 0; }
    header a { text-decoration: none; }
    .hint { margin: 0; }
    .hint a { color: inherit; }
  `,
})
export class TodayGoal {
  readonly #api = inject(ApiService);
  protected readonly state = signal<GoalsState | null>(null);
  protected readonly goal = computed(() => this.state()?.goals.find((g) => g.step) ?? null);
  protected readonly count = computed(() => this.state()?.goals.length ?? 0);

  constructor() {
    this.#api.goals().then((s) => this.state.set(s)).catch(() => undefined); // doplňková sekce
  }
}
