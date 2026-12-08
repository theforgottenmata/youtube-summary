import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatTime } from '../core/format';
import type { Ask, AskSource, SearchResponse } from '../core/api.types';

type Part = { text: string } | { source: AskSource };

/** Rozdělí text odpovědi na odstavce a části; [n] se změní na odkaz na zdroj (bez innerHTML). */
function parts(text: string, sources: AskSource[]): Part[][] {
  const byN = new Map(sources.map((s) => [s.n, s]));
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line.split(/(\[\d+\])/).filter(Boolean).map((chunk): Part => {
        const m = /^\[(\d+)\]$/.exec(chunk);
        const source = m ? byN.get(+m[1]!) : undefined;
        return source ? { source } : { text: chunk };
      }),
    );
}

@Component({
  selector: 'app-search-page',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Hledání</span>
    <h1>Hledat a ptát se</h1>
    <p class="muted lead">Hledá v tématech, poznatcích a popisu obrazu všech analyzovaných videí: podle slov i podle významu. „Zeptat se“ složí z nalezených pasáží odpověď s odkazy na konkrétní místa ve videích.</p>

    <form class="search" role="search" (ngSubmit)="submit()">
      <label for="q" class="sr-only">Hledaný výraz</label>
      <input id="q" name="q" type="search" placeholder="např. jak posílit prsty" autofocus [(ngModel)]="query" />
      <button class="btn" type="submit" [disabled]="!query().trim() || loading()">Hledat</button>
      <button class="btn btn-primary" type="button" (click)="askQuestion()" [disabled]="query().trim().length < 3 || asking()">
        {{ asking() ? 'Přemýšlím…' : 'Zeptat se' }}
      </button>
    </form>

    @if (answer(); as a) {
      <section class="answer" aria-labelledby="answer-title">
        <h2 id="answer-title">{{ a.question }}</h2>
        @if (a.coverage !== 'full') {
          <p class="coverage small">{{ a.coverage === 'none' ? 'Knihovna na tohle neodpovídá.' : 'Knihovna odpovídá jen částečně.' }}</p>
        }
        @for (para of answerParts(); track $index) {
          <p>
            @for (part of para; track $index) {
              @if ('source' in part) {
                <a class="cite" [href]="part.source.url" target="_blank" rel="noopener noreferrer"
                   [title]="(part.source.title ?? part.source.youtubeId) + ' · ' + time(part.source.startS)">[{{ part.source.n }}]</a>
              } @else {{{ part.text }}}
            }
          </p>
        }
        @if (a.disagreements.length > 0) {
          <h3>Kde se videa neshodnou</h3>
          <ul>
            @for (d of disagreementParts(); track $index) {
              <li>
                @for (part of d; track $index) {
                  @if ('source' in part) {
                    <a class="cite" [href]="part.source.url" target="_blank" rel="noopener noreferrer"
                       [title]="(part.source.title ?? part.source.youtubeId) + ' · ' + time(part.source.startS)">[{{ part.source.n }}]</a>
                  } @else {{{ part.text }}}
                }
              </li>
            }
          </ul>
        }
        @if (a.sources.length > 0) {
          <h3>Zdroje</h3>
          <ol class="sources">
            @for (src of a.sources; track src.segmentId) {
              <li [value]="src.n">
                <a class="time mono" [href]="src.url" target="_blank" rel="noopener noreferrer">▶ {{ time(src.startS) }}</a>
                <a [routerLink]="['/videos', src.videoId]">{{ src.title ?? src.youtubeId }}</a>
                <span class="muted small"> · {{ src.topic }}</span>
              </li>
            }
          </ol>
        }
        <p class="muted small">Odpověď skládá model jen z pasáží výše. Před citací si pasáž pusť.</p>
      </section>
    }

    @if (askError(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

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

    @if (history().length > 0) {
      <section class="history" aria-labelledby="history-title">
        <h2 id="history-title">Poslední otázky</h2>
        <ul>
          @for (h of history(); track h.id) {
            <li><button type="button" class="link" (click)="show(h)">{{ h.question }}</button></li>
          }
        </ul>
      </section>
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
    .answer { margin: 0 0 2rem; padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); }
    .answer h2 { margin: 0 0 0.5rem; font-size: 1.125rem; }
    .answer h3 { margin: 1rem 0 0.25rem; font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .answer p { margin: 0.5rem 0 0; line-height: 1.55; }
    .coverage { color: var(--warn); }
    .cite { font-size: 0.75rem; vertical-align: super; text-decoration: none; margin: 0 0.0625rem; }
    .sources { margin: 0; padding-left: 1.5rem; }
    .sources li { margin: 0.25rem 0; }
    .history { margin-top: 2rem; }
    .history h2 { font-size: 1rem; margin: 0 0 0.5rem; }
    .history ul { list-style: none; padding: 0; margin: 0; }
    .history li { padding: 0.25rem 0; }
    .link { background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; font: inherit; text-align: left; }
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
  protected readonly answer = signal<Ask | null>(null);
  protected readonly answerParts = computed(() => {
    const a = this.answer();
    return a ? parts(a.answer, a.sources) : [];
  });
  protected readonly disagreementParts = computed(() => {
    const a = this.answer();
    return a ? a.disagreements.map((d) => parts(d, a.sources).flat()) : [];
  });
  protected readonly asking = signal(false);
  protected readonly askError = signal<string | null>(null);
  protected readonly history = signal<Ask[]>([]);

  constructor() {
    void this.#loadHistory();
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

  protected async askQuestion(): Promise<void> {
    const q = this.query().trim();
    if (q.length < 3) return;
    this.asking.set(true);
    this.askError.set(null);
    try {
      const { ask } = await this.#api.ask(q);
      this.answer.set(ask);
      this.history.update((h) => [ask, ...h.filter((x) => x.id !== ask.id)].slice(0, 20));
    } catch (error) {
      this.askError.set(errorMessage(error));
    } finally {
      this.asking.set(false);
    }
  }

  protected show(ask: Ask): void {
    this.answer.set(ask);
    this.query.set(ask.question);
    window.scrollTo({ top: 0 });
  }

  async #loadHistory(): Promise<void> {
    try {
      this.history.set((await this.#api.asks()).items);
    } catch {
      // Bez klíče nebo starý server: historie se prostě neukáže.
    }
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
