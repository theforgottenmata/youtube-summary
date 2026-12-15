import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ApiService, errorMessage } from '../core/api.service';
import { formatTime } from '../core/format';
import type { ActionItem, ActionStatus, LearnState } from '../core/api.types';

/**
 * Učební smyčka nad zápisky: otázky na vybavování (rostoucí pauzy), návrat k tomu,
 * co sis řekl, že zkusíš, a nové body „Vyzkoušej“.
 */
@Component({
  selector: 'app-learn-panel',
  imports: [RouterLink, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }
    @if (state(); as s) {
      @if (card(); as c) {
        <section class="panel recall" aria-labelledby="recall-title" (keydown)="onKey($event)" tabindex="-1" #recall>
          <header>
            <h2 id="recall-title">Připomeň si</h2>
            <span class="muted small" [title]="'Čeká celkem ' + s.recall.due + (s.recall.dueFun ? ' (+ ' + s.recall.dueFun + ' ze zábavy)' : '')">
              {{ s.recall.reviewedThisSession + 1 }} / {{ sessionTotal() }}
            </span>
          </header>
          <p class="context small">
            @if (c.favorite) { <span class="tag fav">⭐ oblíbené</span> }
            @if (c.topic; as t) { <span class="tag" [class.learn]="t.kind === 'learn'">{{ t.label }}</span> }
            <a class="muted" [routerLink]="['/videos', c.video.id]">{{ c.video.title ?? c.video.youtubeId }}</a>
          </p>
          <p class="question">{{ c.question }}</p>
          @if (revealed()) {
            <p class="answer">{{ c.answer }}</p>
            @if (c.url) {
              <p class="muted small source"><a class="mono" [href]="c.url" target="_blank" rel="noopener noreferrer">▶ Pustit pasáž od {{ time(c.startS!) }}</a></p>
            }
            <div class="buttons">
              <button type="button" class="btn btn-primary" (click)="review(true)" [disabled]="busy()" title="Klávesa →">Věděl jsem</button>
              <button type="button" class="btn" (click)="review(false)" [disabled]="busy()" title="Klávesa ←">Nevěděl jsem</button>
            </div>
          } @else {
            <div class="buttons">
              <button type="button" class="btn btn-primary" (click)="reveal()" title="Mezerník">Ukázat odpověď</button>
            </div>
            <p class="muted small">Zkus si nejdřív odpověď vybavit sám. Právě to vybavování ukládá věci do paměti.</p>
          }
          <div class="skip small">
            <button type="button" class="link" (click)="dismiss('card')" [disabled]="busy()">Tohle neopakovat</button>
            <button type="button" class="link" (click)="dismiss('video')" [disabled]="busy()">Nic z tohoto videa</button>
            <span class="muted keys">mezerník = odpověď · → věděl · ← nevěděl</span>
          </div>
        </section>
      } @else if (s.recall.reviewedThisSession > 0) {
        <p class="panel done small">
          <strong>Opakování na teď hotové.</strong>
          @if (s.recall.due > 0) { Dalších {{ s.recall.due }} počká na příště. } @else { Další otázky přijdou s novými videi. }
        </p>
      }

      @for (a of s.actions.followUps; track a.id) {
        <section class="panel follow" aria-label="Zkusil jsi to?">
          <header><h2>Zkusil jsi to?</h2><span class="muted small">před týdnem sis řekl, že zkusíš</span></header>
          <p class="action-text">{{ a.text }}</p>
          <p class="muted small source">
            <a [routerLink]="['/videos', a.video.id]">{{ a.video.title ?? a.video.youtubeId }}</a>
            @if (a.url) { · <a class="mono" [href]="a.url" target="_blank" rel="noopener noreferrer">▶ {{ time(a.startS!) }}</a> }
          </p>
          @if (outcomeFor() === a.id) {
            <label class="outcome">
              <span class="small muted">Jak to dopadlo? Zapíše se do znalostní karty tématu.</span>
              <textarea rows="2" [ngModel]="outcome()" (ngModelChange)="outcome.set($event)" maxlength="1000"
                        placeholder="Např. po dvou týdnech vydržím na liště o 3 s déle."></textarea>
            </label>
            <div class="buttons">
              <button type="button" class="btn btn-primary" (click)="setStatus(a, 'done', outcome())" [disabled]="busy()">Uložit</button>
              <button type="button" class="btn" (click)="outcomeFor.set(null)">Zpět</button>
            </div>
          } @else {
            <div class="buttons">
              <button type="button" class="btn btn-primary" (click)="startOutcome(a)">Zkusil jsem</button>
              <button type="button" class="btn" (click)="setStatus(a, 'planned')" [disabled]="busy()">Ještě zkusím</button>
              <button type="button" class="btn" (click)="setStatus(a, 'skipped')" [disabled]="busy()">Nezkusím</button>
            </div>
          }
        </section>
      }

      @if (s.actions.offers.length > 0) {
        <section class="panel offers" aria-labelledby="offers-title">
          <header><h2 id="offers-title">Vyzkoušej</h2><span class="muted small">z videí posledních dvou týdnů</span></header>
          <ul>
            @for (a of s.actions.offers; track a.id) {
              <li>
                <div>
                  <p class="action-text">{{ a.text }}</p>
                  <p class="muted small source">
                    <a [routerLink]="['/videos', a.video.id]">{{ a.video.title ?? a.video.youtubeId }}</a>
                    @if (a.url) { · <a class="mono" [href]="a.url" target="_blank" rel="noopener noreferrer">▶ {{ time(a.startS!) }}</a> }
                  </p>
                </div>
                <div class="buttons compact">
                  <button type="button" class="btn btn-primary" (click)="setStatus(a, 'planned')" [disabled]="busy()">Zkusím</button>
                  <button type="button" class="link small" (click)="setStatus(a, 'skipped')" [disabled]="busy()">Nezajímá mě</button>
                </div>
              </li>
            }
          </ul>
        </section>
      }

      @if (s.actions.planned.length > 0) {
        <details class="planned small">
          <summary>Plánuješ vyzkoušet ({{ s.actions.planned.length }})</summary>
          <ul>
            @for (a of s.actions.planned; track a.id) {
              <li>
                {{ a.text }}
                <span class="muted">· {{ a.video.title ?? a.video.youtubeId }}</span>
                <button type="button" class="link" (click)="startOutcome(a, true)">Zkusil jsem</button>
              </li>
            }
          </ul>
        </details>
      }
    }
  `,
  styles: `
    :host { display: grid; gap: 0.875rem; margin: 1.25rem 0 0.5rem; }
    :host:empty { display: none; }
    .panel { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.125rem; background: var(--surface); margin: 0; }
    .panel header { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin-bottom: 0.5rem; }
    .panel h2 { font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 0; }
    .recall { border-left: 3px solid var(--accent); }
    .follow { border-left: 3px solid var(--ok); }
    .recall:focus { outline: none; }
    .context { display: flex; flex-wrap: wrap; gap: 0.375rem; align-items: center; margin: 0 0 0.5rem; }
    .context a { color: var(--muted); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .context a:hover { color: var(--fg); text-decoration: underline; }
    .tag { padding: 0.0625rem 0.5rem; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
    .tag.learn { border-color: var(--accent); color: var(--accent); }
    .tag.fav { border-color: #ca8a04; color: #a16207; }
    .question { font-size: 1.125rem; font-weight: 600; margin: 0 0 0.75rem; }
    .skip { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; align-items: center; margin-top: 0.75rem; padding-top: 0.625rem; border-top: 1px solid var(--border); }
    .skip .link { margin-left: 0; }
    .keys { margin-left: auto; }
    @media (hover: none) { .keys { display: none; } }
    .answer { margin: 0 0 0.25rem; }
    .source { margin: 0 0 0.75rem; }
    .source a { color: inherit; }
    .action-text { margin: 0 0 0.25rem; }
    .buttons { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .buttons.compact { flex-wrap: nowrap; white-space: nowrap; }
    .done { color: var(--muted); }
    .offers ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
    .offers li { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; padding-top: 0.75rem; border-top: 1px solid var(--border); }
    .offers li:first-child { border-top: 0; padding-top: 0; }
    .offers .source { margin: 0; }
    .outcome { display: grid; gap: 0.25rem; margin-bottom: 0.625rem; }
    .outcome textarea { width: 100%; font: inherit; padding: 0.5rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); color: var(--fg); box-sizing: border-box; }
    .planned ul { margin: 0.5rem 0 0; padding-left: 1.25rem; display: grid; gap: 0.375rem; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; margin-left: 0.25rem; }
    .link:hover { color: var(--fg); }
    @media (max-width: 520px) {
      .offers li { flex-direction: column; }
    }
  `,
})
export class LearnPanel {
  readonly #api = inject(ApiService);

  protected readonly state = signal<LearnState | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly revealed = signal(false);
  protected readonly outcomeFor = signal<string | null>(null);
  protected readonly outcome = signal('');
  protected readonly card = computed(() => this.state()?.recall.cards[0] ?? null);
  protected readonly sessionTotal = computed(() => {
    const r = this.state()?.recall;
    return r ? r.reviewedThisSession + r.cards.length : 0;
  });
  protected readonly time = formatTime;
  private readonly recallEl = viewChild<ElementRef<HTMLElement>>('recall');

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    try {
      this.state.set(await this.#api.learn());
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  protected reveal(): void {
    this.revealed.set(true);
    // Fokus na kartu, aby šlo pokračovat klávesami.
    queueMicrotask(() => this.recallEl()?.nativeElement.focus({ preventScroll: true }));
  }

  protected async review(knew: boolean): Promise<void> {
    const c = this.card();
    if (!c) return;
    await this.#run(() => this.#api.reviewCard(c.id, knew));
    this.revealed.set(false);
    queueMicrotask(() => this.recallEl()?.nativeElement.focus({ preventScroll: true }));
  }

  protected async dismiss(scope: 'card' | 'video'): Promise<void> {
    const c = this.card();
    if (!c) return;
    if (scope === 'video' && !confirm(`Už neopakovat nic z videa „${c.video.title ?? c.video.youtubeId}“?`)) return;
    await this.#run(() => this.#api.dismissCard(c.id, scope));
    this.revealed.set(false);
  }

  /** Mezerník ukáže odpověď, šipky ohodnotí (jen když je fokus v kartě, ne v textovém poli). */
  protected onKey(event: KeyboardEvent): void {
    if (this.busy() || (event.target as HTMLElement).closest('textarea, input')) return;
    if (!this.revealed() && (event.key === ' ' || event.key === 'Enter')) {
      event.preventDefault();
      this.reveal();
    } else if (this.revealed() && event.key === 'ArrowRight') {
      event.preventDefault();
      void this.review(true);
    } else if (this.revealed() && event.key === 'ArrowLeft') {
      event.preventDefault();
      void this.review(false);
    }
  }

  /** `fromPlanned`: odpověď z rozbaleného seznamu → přesunout položku mezi návraty, kde je pole na výsledek. */
  protected startOutcome(a: ActionItem, fromPlanned = false): void {
    if (fromPlanned) {
      const s = this.state();
      if (s && !s.actions.followUps.some((f) => f.id === a.id)) {
        this.state.set({ ...s, actions: { ...s.actions, followUps: [a, ...s.actions.followUps], planned: s.actions.planned.filter((p) => p.id !== a.id) } });
      }
    }
    this.outcome.set('');
    this.outcomeFor.set(a.id);
  }

  protected async setStatus(a: ActionItem, status: ActionStatus, outcome?: string): Promise<void> {
    await this.#run(() => this.#api.updateAction(a.id, status, outcome));
    this.outcomeFor.set(null);
  }

  async #run(fn: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    try {
      await fn();
      await this.load();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
