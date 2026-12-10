import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, errorMessage } from '../core/api.service';
import type { GoalsState, GoalWeight } from '../core/api.types';
import { WEIGHT_LABEL } from './goal-step';
import { GoalVideos } from './goal-videos';

/**
 * Cíle: čemu se chce uživatel věnovat víc, i když to zatím kvůli odkládání nesleduje.
 * Témata píše sám (nebo je přidá tlačítkem u videa); váha řídí feed i hledání na YouTube.
 */
@Component({
  selector: 'app-goals-page',
  imports: [FormsModule, GoalVideos],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Čemu se chceš věnovat</span>
    <h1>Cíle</h1>
    <p class="muted lead">
      Napiš témata, kterým se chceš věnovat víc, i když se k nim zatím nedostáváš. U každého cíle uvidíš videa:
      označ 👍 ta, která tě zajímají, a cíl se naučí hledat víc takových (i ve feedu Pro tebe), 👎 ty, které ne.
      Na stránce Dnes pak dostaneš vždy jen jeden malý krok: krátké video do 15 minut.
    </p>

    <form class="add" (ngSubmit)="add()">
      <label for="goal-label" class="sr-only">Nové téma</label>
      <input id="goal-label" name="label" type="text" maxlength="80" [ngModel]="label()" (ngModelChange)="label.set($event)"
             placeholder="Např. AI nástroje pro vývoj, novinky ve světě AI" />
      <div class="weights" role="radiogroup" aria-label="Váha">
        @for (w of weights; track w) {
          <button type="button" class="chip" [class.active]="weight() === w" [attr.aria-pressed]="weight() === w" (click)="weight.set(w)">{{ weightLabel[w] }}</button>
        }
      </div>
      <button class="btn btn-primary" type="submit" [disabled]="busy() || label().trim().length < 2">Přidat</button>
    </form>

    @if (error(); as e) { <p class="notice error" role="alert">{{ e }}</p> }

    @if (state(); as s) {
      @if (!s.configured.embeddings) {
        <p class="notice">Cíle potřebují embeddingy (<span class="mono">GEMINI_API_KEY</span>).</p>
      } @else if (s.goals.length === 0) {
        <p class="muted empty">Zatím žádný cíl. Začni jedním tématem, které pořád odkládáš.</p>
      } @else {
        <ul class="goals">
          @for (g of s.goals; track g.id) {
            <li class="goal">
              <header>
                <div>
                  <h2>{{ g.label }}</h2>
                  <p class="muted small">
                    Tento týden:
                    @if (g.week.started === 0) { zatím žádný krok }
                    @else { {{ g.week.started }} {{ g.week.started === 1 ? 'krok' : g.week.started < 5 ? 'kroky' : 'kroků' }}@if (g.week.watched > 0) { , {{ g.week.watched }} dokoukáno } }
                    @if (g.fromVideo) { · přidáno z videa }
                  </p>
                </div>
                <div class="weights small" role="radiogroup" [attr.aria-label]="'Váha cíle ' + g.label">
                  @for (w of weights; track w) {
                    <button type="button" class="chip" [class.active]="g.weight === w" [attr.aria-pressed]="g.weight === w"
                            (click)="setWeight(g.id, w)" [disabled]="busy()">{{ weightLabel[w] }}</button>
                  }
                  <button type="button" class="link" (click)="remove(g.id, g.label)" [disabled]="busy()">Odebrat</button>
                </div>
              </header>
              <app-goal-videos [goal]="g" [searchConfigured]="s.configured.search" (changed)="state.set($event)" />
            </li>
          }
        </ul>
        @if (!s.configured.search) {
          <p class="muted small">Bez <span class="mono">YOUTUBE_API_KEY</span> se k cílům nová videa nehledají; kroky jsou jen z feedu.</p>
        }
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .lead { max-width: 62ch; }
    .add { display: flex; gap: 0.625rem; flex-wrap: wrap; align-items: center; margin: 1.25rem 0; }
    .add input { flex: 1 1 18rem; font: inherit; padding: 0.5rem 0.75rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--fg); }
    .weights { display: flex; gap: 0.375rem; flex-wrap: wrap; align-items: center; }
    .chip {
      border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.25rem 0.75rem;
      font-size: 0.8125rem; color: var(--muted); cursor: pointer;
    }
    .chip:hover { color: var(--fg); }
    .chip.active { color: var(--bg); background: var(--fg); border-color: var(--fg); }
    .goals { list-style: none; margin: 0; padding: 0; display: grid; gap: 1rem; }
    .goal { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.125rem; background: var(--surface); }
    .goal header { display: flex; justify-content: space-between; gap: 1rem; align-items: flex-start; margin-bottom: 0.875rem; flex-wrap: wrap; }
    .goal h2 { font-size: 1.0625rem; margin: 0; }
    .goal header p { margin: 0.125rem 0 0; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; margin-left: 0.5rem; font-size: 0.8125rem; }
    .link:hover { color: var(--fg); }
    .empty { margin-top: 1.5rem; }
  `,
})
export class GoalsPage {
  readonly #api = inject(ApiService);
  protected readonly state = signal<GoalsState | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly label = signal('');
  protected readonly weight = signal<GoalWeight>(2);
  protected readonly weights: GoalWeight[] = [1, 2, 3];
  protected readonly weightLabel = WEIGHT_LABEL;

  constructor() {
    void this.#run(() => this.#api.goals());
  }

  protected async add(): Promise<void> {
    const label = this.label().trim();
    if (await this.#run(() => this.#api.addGoal(label, this.weight()))) this.label.set('');
  }

  protected setWeight(id: string, weight: GoalWeight): Promise<boolean> {
    return this.#run(() => this.#api.setGoalWeight(id, weight));
  }

  protected remove(id: string, label: string): void {
    if (!confirm(`Odebrat cíl „${label}“?`)) return;
    void this.#run(() => this.#api.deleteGoal(id));
  }

  async #run(fn: () => Promise<GoalsState>): Promise<boolean> {
    this.busy.set(true);
    try {
      this.state.set(await fn());
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(errorMessage(error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
