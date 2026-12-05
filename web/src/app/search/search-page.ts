import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatTime } from '../core/format';
import type { SearchResponse } from '../core/api.types';

@Component({
  selector: 'app-search-page',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Hledat</h1>
    <p class="muted lead">Hledá v tématech, poznatcích a popisu obrazu všech analyzovaných videí: podle slov i podle významu, takže se můžeš ptát vlastními slovy. Diakritiku psát nemusíš.</p>

    <form class="search" role="search" (ngSubmit)="submit()">
      <label for="q" class="sr-only">Hledaný výraz</label>
      <input id="q" name="q" type="search" placeholder="např. jak posílit prsty" autofocus [(ngModel)]="query" />
      <button class="btn btn-primary" type="submit" [disabled]="!query().trim() || loading()">Hledat</button>
    </form>

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (response(); as r) {
      @if (r.results.length === 0) {
        <p class="notice">Nic nenalezeno pro „{{ r.query }}“.
          @if (r.semantic === false) { Hledání podle významu teď není dostupné (chybí klíč nebo embeddingy), hledá se jen podle slov. }
          Zkus jiný výraz.</p>
      } @else {
        <p class="muted small">{{ r.results.length }} {{ r.results.length === 1 ? 'výsledek' : 'výsledků' }}</p>
        <ul class="results">
          @for (hit of r.results; track hit.segmentId) {
            <li>
              <div class="src small muted">
                <a [routerLink]="['/videos', hit.videoId]">{{ hit.title ?? hit.youtubeId }}</a>
                @if (hit.channelName) { · {{ hit.channelName }} }
              </div>
              <div class="hit-head">
                <a class="time mono" [href]="hit.url" target="_blank" rel="noopener noreferrer">▶ {{ time(hit.startS) }}–{{ time(hit.endS) }}</a>
                <span class="topic">{{ hit.topic }}</span>
                @if (hit.corrected) { <span class="tag">opraveno</span> }
                @if (hit.match === 'meaning') { <span class="tag meaning" title="Neobsahuje hledaná slova, ale význam je podobný">podobný význam</span> }
              </div>
              <p>{{ hit.insight }}</p>
            </li>
          }
        </ul>
      }
    }
  `,
  styles: `
    .lead { margin: 0 0 1.25rem; max-width: 60ch; }
    .search { display: flex; gap: 0.5rem; margin-bottom: 1.5rem; }
    .results { list-style: none; padding: 0; margin: 0; }
    .results li { padding: 1rem 0; border-top: 1px solid var(--border); }
    .src a { color: var(--muted); }
    .src a:hover { color: var(--fg); }
    .hit-head { display: flex; gap: 0.75rem; align-items: baseline; margin-top: 0.25rem; flex-wrap: wrap; }
    .time { text-decoration: none; padding: 0.125rem 0.375rem; border-radius: 4px; background: var(--surface-2); color: var(--fg); }
    .time:hover { color: var(--accent); }
    .topic { font-weight: 600; }
    .tag.meaning { color: var(--muted); }
    .tag { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--warn); }
    p { margin: 0.375rem 0 0; }
  `,
})
export class SearchPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);

  protected readonly query = signal('');
  protected readonly response = signal<SearchResponse | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly time = formatTime;

  constructor() {
    const q = inject(ActivatedRoute).snapshot.queryParamMap.get('q');
    if (q) {
      this.query.set(q);
      void this.#run(q);
    }
  }

  protected submit(): void {
    const q = this.query().trim();
    if (!q) return;
    void this.#router.navigate([], { queryParams: { q }, replaceUrl: true });
    void this.#run(q);
  }

  async #run(q: string): Promise<void> {
    this.loading.set(true);
    try {
      this.response.set(await this.#api.search(q));
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }
}
