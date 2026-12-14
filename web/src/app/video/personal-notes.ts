import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import { ApiService, errorMessage } from '../core/api.service';
import { formatTime } from '../core/format';
import type { PersonalNote, PersonalState } from '../core/api.types';

/**
 * ⭐ Oblíbené a vlastní poznámky k videu. Poznámky s časem (přidané z bočního panelu při
 * sledování) mají odkaz na dané místo na YouTube.
 */
@Component({
  selector: 'app-personal-notes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="personal" aria-label="Moje poznámky">
      <div class="top">
        <h2>Moje poznámky</h2>
        <button type="button" class="fav" [class.on]="favorite()" [attr.aria-pressed]="favorite()" (click)="toggleFavorite()" [disabled]="busy()">
          {{ favorite() ? '⭐ V oblíbených' : '☆ Do oblíbených' }}
        </button>
      </div>

      @if (notes().length > 0) {
        <ul class="notes">
          @for (n of notes(); track n.id) {
            <li>
              @if (n.startS !== null) {
                <a class="time mono" [href]="'https://www.youtube.com/watch?v=' + youtubeId() + '&t=' + n.startS + 's'" target="_blank" rel="noopener noreferrer">{{ time(n.startS) }}</a>
              } @else {
                <span></span>
              }
              @if (editing() === n.id) {
                <form class="edit" (submit)="$event.preventDefault(); save(n, editText.value)">
                  <textarea #editText rows="2" [value]="n.text" aria-label="Upravit poznámku"></textarea>
                  <div class="row">
                    <button type="submit" class="btn btn-primary small-btn" [disabled]="busy()">Uložit</button>
                    <button type="button" class="link small" (click)="editing.set(null)">Zrušit</button>
                  </div>
                </form>
              } @else {
                <span class="text">{{ n.text }}</span>
                <span class="actions">
                  <button type="button" class="link small" (click)="editing.set(n.id)">Upravit</button>
                  <button type="button" class="link small" (click)="remove(n)" [disabled]="busy()">Smazat</button>
                </span>
              }
            </li>
          }
        </ul>
      } @else {
        <p class="muted small">Zatím žádné. Při sledování je přidáš i v bočním panelu na YouTube – s časem, kde jsi byl.</p>
      }

      <form class="add" (submit)="$event.preventDefault(); add(newText)">
        <textarea #newText rows="2" placeholder="Co si chceš zapamatovat nebo vyzkoušet…" aria-label="Nová poznámka"></textarea>
        <button type="submit" class="btn" [disabled]="busy()">Přidat poznámku</button>
      </form>
      @if (error(); as e) { <p class="notice error small" role="alert">{{ e }}</p> }
    </section>
  `,
  styles: `
    .personal { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem 1.125rem; margin: 1rem 0 1.5rem; background: var(--surface); }
    .top { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin-bottom: 0.5rem; }
    h2 { font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 0; }
    .fav { border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.25rem 0.75rem; cursor: pointer; font: inherit; font-size: 0.875rem; color: var(--fg); }
    .fav.on { border-color: #ca8a04; background: color-mix(in srgb, #facc15 18%, transparent); }
    .notes { list-style: none; margin: 0 0 0.75rem; padding: 0; display: grid; gap: 0.5rem; }
    .notes li { display: grid; grid-template-columns: 4rem 1fr auto; gap: 0.5rem; align-items: baseline; }
    .time { font-size: 0.8125rem; color: var(--muted); text-decoration: none; padding: 0.0625rem 0.375rem; border-radius: 4px; background: var(--surface-2); justify-self: start; }
    .time:hover { color: var(--accent); }
    .text { white-space: pre-line; line-height: 1.5; }
    .actions { display: flex; gap: 0.625rem; }
    .edit { grid-column: 2 / -1; display: grid; gap: 0.375rem; }
    .row { display: flex; gap: 0.75rem; align-items: center; }
    textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 0.5rem 0.625rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--fg); resize: vertical; }
    .add { display: grid; gap: 0.5rem; justify-items: start; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; }
    .link:hover { color: var(--fg); }
    .small-btn { font-size: 0.8125rem; padding: 0.3125rem 0.75rem; }
    @media (max-width: 620px) {
      .notes li { grid-template-columns: 3.5rem 1fr; }
      .actions { grid-column: 2; }
    }
  `,
})
export class PersonalNotes {
  readonly #api = inject(ApiService);
  readonly youtubeId = input.required<string>();
  readonly initialFavorite = input(false);
  readonly initialNotes = input<PersonalNote[]>([]);

  protected readonly favorite = signal(false);
  protected readonly notes = signal<PersonalNote[]>([]);
  protected readonly editing = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly time = formatTime;

  constructor() {
    effect(() => {
      this.favorite.set(this.initialFavorite());
      this.notes.set(this.initialNotes());
    });
  }

  protected toggleFavorite(): Promise<void> {
    return this.#run(() => this.#api.setFavorite(this.youtubeId(), !this.favorite()));
  }

  protected async add(field: HTMLTextAreaElement): Promise<void> {
    const text = field.value.trim();
    if (!text) return;
    await this.#run(() => this.#api.addNote(this.youtubeId(), text));
    if (!this.error()) field.value = '';
  }

  protected save(note: PersonalNote, text: string): Promise<void> {
    return this.#run(() => this.#api.updateNote(note.id, text)).then(() => {
      if (!this.error()) this.editing.set(null);
    });
  }

  protected remove(note: PersonalNote): Promise<void> {
    if (!confirm('Smazat poznámku?')) return Promise.resolve();
    return this.#run(() => this.#api.deleteNote(note.id));
  }

  async #run(fn: () => Promise<PersonalState>): Promise<void> {
    this.busy.set(true);
    try {
      const state = await fn();
      this.favorite.set(state.favorite);
      this.notes.set(state.myNotes);
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
