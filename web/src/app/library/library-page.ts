import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { StatusBadge } from '../core/status-badge';
import type { ApiConfig, LibraryItem } from '../core/api.types';

const POLL_MS = 2000;

@Component({
  selector: 'app-library-page',
  imports: [FormsModule, RouterLink, DatePipe, StatusBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Knihovna</h1>
    <p class="muted lead">Vlož odkaz na veřejné YouTube video. Rozdělíme ho na segmenty s časem, abys poznatek později našel i se zdrojem.</p>

    <form class="import" (ngSubmit)="submit()">
      <label for="url" class="sr-only">Odkaz na YouTube video</label>
      <input id="url" name="url" type="text" inputmode="url" autocomplete="off"
        placeholder="https://www.youtube.com/watch?v=…" [(ngModel)]="url" [disabled]="submitting()" />
      <button class="btn btn-primary" type="submit" [disabled]="submitting() || !url().trim() || config()?.analyzerConfigured === false">
        {{ submitting() ? 'Odesílám…' : 'Importovat' }}
      </button>
    </form>

    @if (config()?.analyzerConfigured === false) {
      <p class="notice">Analýza není nastavená: server nemá <span class="mono">GEMINI_API_KEY</span>. Knihovna a hledání fungují, nový import ne.</p>
    }
    @if (message(); as m) {
      <p class="notice" [class.error]="m.error" role="status">{{ m.text }}</p>
    }

    @if (loading()) {
      <p class="muted">Načítám…</p>
    } @else if (items().length === 0) {
      <div class="empty">
        <p><strong>Zatím tu nic není.</strong></p>
        <p class="muted small">Po importu uvidíš stav analýzy. Přímé volání modelu trvá u desetiminutového videa zhruba půl minuty.</p>
      </div>
    } @else {
      <ul class="list" aria-label="Importovaná videa">
        @for (item of items(); track item.id) {
          <li>
            <a [routerLink]="['/videos', item.id]" class="row">
              <span class="thumb" aria-hidden="true">
                @if (item.thumbnailUrl) { <img [src]="item.thumbnailUrl" alt="" loading="lazy" /> }
              </span>
              <span class="meta">
                <span class="title">{{ item.title ?? item.youtubeId }}</span>
                <span class="muted small">
                  {{ item.channelName ?? 'Neznámý autor' }} · přidáno {{ item.addedAt | date: 'd. M. y H:mm' }}
                  @if (item.segmentCount > 0) { · {{ item.segmentCount }} segmentů }
                </span>
              </span>
              <app-status-badge [status]="item.status" />
            </a>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    .lead { margin: 0 0 1.25rem; max-width: 60ch; }
    .import { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
    .notice { margin: 0 0 1rem; }
    .empty { padding: 2.5rem 1rem; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius); }
    .empty p { margin: 0.25rem 0; }
    .list { list-style: none; margin: 1.5rem 0 0; padding: 0; border-top: 1px solid var(--border); }
    .row {
      display: grid; grid-template-columns: 96px 1fr auto; align-items: center; gap: 0.875rem;
      padding: 0.75rem 0.25rem; border-bottom: 1px solid var(--border); color: inherit; text-decoration: none;
    }
    .row:hover .title { color: var(--accent); }
    .thumb { width: 96px; aspect-ratio: 16 / 9; border-radius: 6px; background: var(--surface-2); overflow: hidden; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .meta { display: flex; flex-direction: column; min-width: 0; }
    .title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    @media (max-width: 520px) {
      .import { flex-direction: column; }
      .row { grid-template-columns: 72px 1fr; }
      .thumb { width: 72px; }
      app-status-badge { grid-column: 2; justify-self: start; }
    }
  `,
})
export class LibraryPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);

  protected readonly url = signal('');
  protected readonly items = signal<LibraryItem[]>([]);
  protected readonly config = signal<ApiConfig | null>(null);
  protected readonly loading = signal(true);
  protected readonly submitting = signal(false);
  protected readonly message = signal<{ text: string; error: boolean } | null>(null);
  protected readonly hasPending = computed(() =>
    this.items().some((i) => i.status === 'queued' || i.status === 'running'),
  );

  #timer: ReturnType<typeof setTimeout> | null = null;
  #destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#stopPolling();
    });
    void this.#api.config().then((c) => this.config.set(c)).catch(() => undefined);
    void this.refresh();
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
        text: result.outcome === 'started' ? 'Import spuštěn.' : 'Toto video se už analyzuje.',
        error: false,
      });
      await this.refresh();
    } catch (error) {
      this.message.set({ text: errorMessage(error), error: true });
    } finally {
      this.submitting.set(false);
    }
  }

  protected async refresh(): Promise<void> {
    this.#stopPolling();
    try {
      this.items.set(await this.#api.library());
    } catch (error) {
      this.message.set({ text: errorMessage(error), error: true });
    } finally {
      this.loading.set(false);
    }
    if (this.hasPending() && !this.#destroyed) this.#timer = setTimeout(() => void this.refresh(), POLL_MS);
  }

  #stopPolling(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
