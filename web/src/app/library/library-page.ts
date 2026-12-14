import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { StatusBadge } from '../core/status-badge';
import { formatNumber, hideImage } from '../core/format';
import { HistoryImportPanel } from './history-import';
import { GoogleConnectionPanel } from './google-connection';
import type { ApiConfig, LibraryFilter, LibraryItem, LibrarySummary } from '../core/api.types';

const POLL_MS = 2000;
const PAGE_SIZE = 50;

const FILTERS: Array<{ value: LibraryFilter; label: string }> = [
  { value: 'all', label: 'Vše' },
  { value: 'analyzed', label: 'Analyzované' },
  { value: 'not_analyzed', label: 'Bez analýzy' },
  { value: 'in_progress', label: 'Probíhá' },
  { value: 'failed', label: 'Chyba' },
  { value: 'favorites', label: '⭐ Oblíbené' },
  { value: 'notes', label: '📝 S poznámkou' },
];

@Component({
  selector: 'app-library-page',
  imports: [FormsModule, RouterLink, DatePipe, StatusBadge, HistoryImportPanel, GoogleConnectionPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Tvoje sbírka</span>
    <h1>Knihovna</h1>
    @if (summary(); as s) {
      @if (s.videos > 0) {
        <p class="muted stats">
          {{ num(s.videos) }} videí · {{ num(s.analyzed) }} analyzovaných
          @if (s.watchEvents > 0) {
            · {{ num(s.watchEvents) }} zhlédnutí
            @if (s.firstWatchedAt && s.lastWatchedAt) { ({{ s.firstWatchedAt | date: 'd. M. y' }} – {{ s.lastWatchedAt | date: 'd. M. y' }}) }
          }
        </p>
      }
    }

    @if (summary()?.videos === 0) {
      <p class="muted lead">
        Začni importem historie sledování, nebo vlož odkaz na jedno video. U analyzovaných videí pak najdeš poznatky i s časem ve videu.
      </p>
    }

    <app-google-connection (changed)="reload()" />

    <app-history-import [prominent]="summary()?.watchEvents === 0" (imported)="reload()" />

    <form class="import" (ngSubmit)="submit()">
      <label for="url" class="sr-only">Odkaz na YouTube video</label>
      <input id="url" name="url" type="text" inputmode="url" autocomplete="off"
        placeholder="Analyzovat jedno video: https://www.youtube.com/watch?v=…" [(ngModel)]="url" [disabled]="submitting()" />
      <button class="btn btn-primary" type="submit" [disabled]="submitting() || !url().trim() || config()?.analyzerConfigured === false">
        {{ submitting() ? 'Odesílám…' : 'Analyzovat' }}
      </button>
    </form>

    @if (config()?.analyzerConfigured === false) {
      <p class="notice">Analýza není nastavená: server nemá <span class="mono">GEMINI_API_KEY</span>. Import historie, knihovna a hledání fungují.</p>
    }
    @if (message(); as m) {
      <p class="notice" [class.error]="m.error" role="status">{{ m.text }}</p>
    }

    @if ((summary()?.videos ?? 0) > 0) {
      <div class="toolbar">
        <div class="filters" role="group" aria-label="Filtr podle stavu analýzy">
          @for (f of filters; track f.value) {
            <button type="button" class="chip" [class.active]="filter() === f.value" [attr.aria-pressed]="filter() === f.value"
              (click)="setFilter(f.value)">{{ f.label }}</button>
          }
        </div>
        <label for="lib-q" class="sr-only">Filtrovat podle názvu nebo autora</label>
        <input id="lib-q" type="search" placeholder="Název nebo autor" [ngModel]="q()" (ngModelChange)="onQuery($event)" />
      </div>
    }

    @if (loading() && items().length === 0) {
      <p class="muted">Načítám…</p>
    } @else if (items().length === 0 && (summary()?.videos ?? 0) > 0) {
      <p class="muted empty-filter">Žádné video neodpovídá filtru.</p>
    } @else if (items().length > 0) {
      <p class="muted small count">{{ num(total()) }} {{ total() === 1 ? 'video' : 'videí' }}</p>
      <ul class="list" aria-label="Videa v knihovně">
        @for (item of items(); track item.id) {
          <li>
            <a [routerLink]="['/videos', item.id]" class="row">
              <span class="thumb" aria-hidden="true">
                @if (item.thumbnailUrl) { <img [src]="item.thumbnailUrl" alt="" loading="lazy" (error)="hideImage($event)" /> }
              </span>
              <span class="meta">
                <span class="title">@if (item.favorite) { <span class="star" aria-label="Oblíbené">⭐</span> }{{ item.title ?? item.youtubeId }}</span>
                <span class="muted small">
                  {{ item.channelName ?? 'Neznámý autor' }} ·
                  @if (item.lastWatchedAt) {
                    zhlédnuto {{ item.lastWatchedAt | date: 'd. M. y' }}@if (item.watchCount > 1) { ({{ item.watchCount }}×) }
                  } @else {
                    přidáno {{ item.addedAt | date: 'd. M. y' }}
                  }
                  @if (item.segmentCount > 0) { · {{ item.segmentCount }} segmentů }
                  @if (item.noteCount > 0) { · 📝 {{ item.noteCount }} {{ item.noteCount === 1 ? 'poznámka' : item.noteCount < 5 ? 'poznámky' : 'poznámek' }} }
                </span>
              </span>
              <app-status-badge [status]="item.status" />
            </a>
          </li>
        }
      </ul>
      @if (items().length < total()) {
        <div class="more">
          <button class="btn" type="button" (click)="loadMore()" [disabled]="loading()">
            {{ loading() ? 'Načítám…' : 'Načíst další' }}
          </button>
        </div>
      }
    }
  `,
  styles: `
    .stats { margin: 0 0 0.5rem; font-size: 0.875rem; }
    .lead { margin: 0.25rem 0 0; max-width: 60ch; }
    .import { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
    .notice { margin: 0 0 1rem; }
    .toolbar { display: flex; gap: 0.75rem; align-items: center; justify-content: space-between; margin-top: 1.5rem; flex-wrap: wrap; }
    .toolbar input { max-width: 240px; padding: 0.4rem 0.65rem; font-size: 0.875rem; }
    .filters { display: flex; gap: 0.25rem; flex-wrap: wrap; }
    .star { margin-right: 0.25rem; }
    .chip {
      padding: 0.3rem 0.65rem; border-radius: 999px; border: 1px solid var(--border); background: none;
      font-size: 0.8125rem; color: var(--muted); cursor: pointer;
    }
    .chip:hover { color: var(--fg); }
    .chip.active { color: var(--bg); background: var(--fg); border-color: var(--fg); }
    .chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .count { margin: 1rem 0 0.25rem; }
    .empty-filter { margin-top: 1.5rem; }
    .list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
    .row {
      display: grid; grid-template-columns: 96px 1fr auto; align-items: center; gap: 0.875rem;
      padding: 0.75rem 0.25rem; border-bottom: 1px solid var(--border); color: inherit; text-decoration: none;
    }
    .row:hover .title { color: var(--accent); }
    .thumb { width: 96px; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); background: var(--surface-2); overflow: hidden; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .meta { display: flex; flex-direction: column; min-width: 0; }
    .title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .more { display: flex; justify-content: center; margin: 1rem 0; }
    @media (max-width: 520px) {
      .import { flex-direction: column; }
      .toolbar input { max-width: none; }
      .row { grid-template-columns: 72px 1fr; }
      .thumb { width: 72px; }
      app-status-badge { grid-column: 2; justify-self: start; }
    }
  `,
})
export class LibraryPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);

  protected readonly filters = FILTERS;
  protected readonly url = signal('');
  protected readonly filter = signal<LibraryFilter>('all');
  protected readonly q = signal('');
  protected readonly items = signal<LibraryItem[]>([]);
  protected readonly total = signal(0);
  protected readonly summary = signal<LibrarySummary | null>(null);
  protected readonly config = signal<ApiConfig | null>(null);
  protected readonly loading = signal(true);
  protected readonly submitting = signal(false);
  protected readonly message = signal<{ text: string; error: boolean } | null>(null);
  protected readonly hasPending = computed(() =>
    this.items().some((i) => i.status === 'queued' || i.status === 'running'),
  );
  protected readonly num = formatNumber;
  protected readonly hideImage = hideImage;

  #timer: ReturnType<typeof setTimeout> | null = null;
  #queryTimer: ReturnType<typeof setTimeout> | null = null;
  #destroyed = false;
  #requestId = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#stopPolling();
      if (this.#queryTimer) clearTimeout(this.#queryTimer);
    });
    void this.#api.config().then((c) => this.config.set(c)).catch(() => undefined);
    void this.reload();
  }

  protected setFilter(filter: LibraryFilter): void {
    if (this.filter() === filter) return;
    this.filter.set(filter);
    void this.reload();
  }

  protected onQuery(value: string): void {
    this.q.set(value);
    if (this.#queryTimer) clearTimeout(this.#queryTimer);
    this.#queryTimer = setTimeout(() => void this.reload(), 250);
  }

  protected async submit(): Promise<void> {
    const url = this.url().trim();
    if (!url) return;
    this.submitting.set(true);
    this.message.set(null);
    try {
      const result = await this.#api.importVideo(url);
      this.url.set('');
      if (result.outcome === 'reused') {
        await this.#router.navigate(['/videos', result.video.id]);
        return;
      }
      this.message.set({
        text: result.outcome === 'started' ? 'Analýza spuštěna.' : 'Toto video se už analyzuje.',
        error: false,
      });
      await this.reload();
    } catch (error) {
      this.message.set({ text: errorMessage(error), error: true });
    } finally {
      this.submitting.set(false);
    }
  }

  /** Načte první stránku znovu (po změně filtru, hledání nebo importu). */
  async reload(): Promise<void> {
    await this.#load(0, PAGE_SIZE);
  }

  protected async loadMore(): Promise<void> {
    await this.#load(this.items().length, PAGE_SIZE, true);
  }

  async #load(offset: number, limit: number, append = false): Promise<void> {
    this.#stopPolling();
    const requestId = ++this.#requestId;
    this.loading.set(true);
    try {
      const page = await this.#api.library({ filter: this.filter(), q: this.q(), limit, offset });
      if (requestId !== this.#requestId) return; // mezitím přišel novější dotaz
      this.items.set(append ? [...this.items(), ...page.items] : page.items);
      this.total.set(page.total);
      this.summary.set(page.summary);
    } catch (error) {
      if (requestId === this.#requestId) this.message.set({ text: errorMessage(error), error: true });
    } finally {
      if (requestId === this.#requestId) this.loading.set(false);
    }
    if (requestId === this.#requestId && this.hasPending() && !this.#destroyed) {
      // Při čekání na analýzu obnoví vše, co je načtené (server vrací nejvýš 200 položek).
      const visible = Math.min(200, Math.max(PAGE_SIZE, this.items().length));
      this.#timer = setTimeout(() => void this.#load(0, visible), POLL_MS);
    }
  }

  #stopPolling(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
