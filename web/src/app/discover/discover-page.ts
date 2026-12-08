import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { DatePipe, PercentPipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber, formatTime, hideImage } from '../core/format';
import type { DiscoverState, Recommendation } from '../core/api.types';

@Component({
  selector: 'app-discover-page',
  imports: [DatePipe, PercentPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Nové obzory</span>
    <div class="title-row">
      <h1>Objevuj</h1>
      @if (state()?.configured?.embeddings) {
        <button type="button" class="btn" (click)="refresh()" [disabled]="busy() || state()?.running">
          {{ busy() || state()?.running ? 'Počítám…' : state()?.profile ? 'Obnovit' : 'Sestavit profil' }}
        </button>
      }
    </div>

    @if (state(); as s) {
      <p class="muted lead">
        Témata podle toho, co teď sleduješ, a k nim nová videa, která jsi ještě neviděl.
        Analyzuje se jen to, co si vybereš.
      </p>

      @if (!s.configured.embeddings) {
        <p class="notice">Objevuj potřebuje <span class="mono">GEMINI_API_KEY</span> (embeddingy názvů videí).</p>
      }
      @if (s.configured.embeddings && !s.configured.youtube) {
        <p class="notice">
          Profil zájmů funguje. Pro doporučení nových videí doplň do <span class="mono">server/.env</span>
          <span class="mono">YOUTUBE_API_KEY</span> (postup v README) a restartuj server.
        </p>
      }
      @if (s.titleEmbeddings; as p) {
        @if (p.total > 0 && p.embedded < p.total) {
          <p class="muted small">Připravuji historii: {{ num(p.embedded) }} z {{ num(p.total) }} videí. Profil bude přesnější, až to doběhne.</p>
        }
      }
      @if (error() ?? s.lastError; as e) {
        <p class="notice error" role="alert">{{ e }}</p>
      }

      @if (s.profile; as p) {
        <p class="muted small">
          Z {{ num(p.videosUsed) }} videí
          @if (p.windowDays) { zhlédnutých za posledních {{ p.windowDays }} dní } @else { z celé historie },
          {{ p.createdAt | date: 'd. M. y H:mm' }}. Obnovuje se samo, když sleduješ nová videa (nejčastěji po 6 hodinách).
        </p>
      } @else if (s.configured.embeddings && !busy()) {
        <p class="muted">Profil zatím není. Sestaví se sám, nebo klikni na „Sestavit profil“.</p>
      }

      @for (t of s.topics; track t.id) {
        <section class="topic" [attr.aria-labelledby]="'t-' + t.id">
          <header>
            <h2 [id]="'t-' + t.id">{{ t.label }}</h2>
            <span class="muted small">
              {{ t.weight | percent: '1.0-0' }} sledování
              @if (t.recentShare >= 0.2) { · <span class="hot">tento týden {{ t.recentShare | percent: '1.0-0' }}</span> }
              @else if (t.recentShare < 0.03) { · tento týden skoro nic }
            </span>
          </header>
          <p class="small muted seen">
            Viděl jsi např.:
            @for (e of t.examples; track e.videoId; let last = $last) {
              <a [routerLink]="['/videos', e.videoId]">{{ e.title }}</a>@if (!last) {; }
            }
          </p>

          @if (t.recommendations.length > 0) {
            <ul class="cards">
              @for (r of t.recommendations; track r.id) {
                <li class="card" [class.done]="r.libraryVideoId">
                  <a [href]="r.url" target="_blank" rel="noopener noreferrer" class="thumb" (click)="opened(r)">
                    <img [src]="r.thumbnailUrl" alt="" loading="lazy" (error)="hideImage($event)" />
                    @if (r.durationS) { <span class="dur mono">{{ time(r.durationS) }}</span> }
                  </a>
                  <div class="body">
                    <a [href]="r.url" target="_blank" rel="noopener noreferrer" class="rec-title" (click)="opened(r)">{{ r.title }}</a>
                    <div class="small muted">
                      {{ r.channelName }}
                      @if (r.viewCount) { · {{ num(r.viewCount) }} zhlédnutí }
                      @if (r.publishedAt) { · {{ r.publishedAt | date: 'M/y' }} }
                    </div>
                    @if (r.reason?.title) {
                      <div class="small muted reason">Podobné jako „{{ r.reason!.title }}“</div>
                    }
                    <div class="actions">
                      @if (r.libraryVideoId) {
                        <a class="btn btn-small" [routerLink]="['/videos', r.libraryVideoId]">V knihovně</a>
                      } @else {
                        <button type="button" class="btn btn-small" (click)="analyze(r)" [disabled]="pending() === r.id">
                          {{ pending() === r.id ? 'Odesílám…' : 'Analyzovat' }}
                        </button>
                      }
                      <button type="button" class="link small" (click)="dismiss(r)">Nezajímá mě</button>
                    </div>
                  </div>
                </li>
              }
            </ul>
          } @else if (s.configured.youtube && s.profile) {
            <p class="small muted">K tomuto tématu teď nic nového.</p>
          }

          @if (t.library.length > 0) {
            <p class="small muted lib">
              Z tvé knihovny (analyzováno):
              @for (l of t.library; track l.videoId; let last = $last) {
                <a [routerLink]="['/videos', l.videoId]">{{ l.title ?? l.youtubeId }}</a>@if (!last) {; }
              }
            </p>
          }
        </section>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    } @else {
      <p class="notice error" role="alert">{{ error() }}</p>
    }
  `,
  styles: `
    .title-row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
    .lead { margin: 0 0 1rem; max-width: 62ch; }
    .topic { border-top: 1px solid var(--border); padding: 1.25rem 0; }
    .topic header { display: flex; gap: 0.75rem; align-items: baseline; flex-wrap: wrap; }
    .topic h2 { margin: 0; font-size: 1.125rem; }
    .hot { color: var(--accent); }
    .seen, .lib { margin: 0.375rem 0 0.75rem; }
    .seen a, .lib a { color: var(--muted); }
    .seen a:hover, .lib a:hover { color: var(--fg); }
    .cards { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 1rem; }
    .card { display: flex; flex-direction: column; gap: 0.5rem; }
    .card.done { opacity: 0.7; }
    .thumb { position: relative; display: block; aspect-ratio: 16 / 9; background: var(--surface-2); border-radius: 8px; overflow: hidden; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .dur { position: absolute; right: 6px; bottom: 6px; background: rgb(0 0 0 / 0.75); color: #fff; font-size: 0.75rem; padding: 0 4px; border-radius: 4px; }
    .rec-title { font-weight: 600; color: var(--fg); text-decoration: none; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .rec-title:hover { color: var(--accent); }
    .reason { margin-top: 0.125rem; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
    .actions { display: flex; gap: 0.75rem; align-items: center; margin-top: 0.375rem; }
    .btn-small { padding: 0.25rem 0.625rem; font-size: 0.8125rem; }
    .link { background: none; border: 0; padding: 0; color: var(--muted); cursor: pointer; text-decoration: underline; }
  `,
})
export class DiscoverPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);

  protected readonly state = signal<DiscoverState | null>(null);
  protected readonly busy = signal(false);
  protected readonly pending = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly num = formatNumber;
  protected readonly time = formatTime;
  protected readonly hideImage = hideImage;

  constructor() {
    void this.load();
    // Během prvního doplňování embeddingů (tisíce videí) průběžně ukazovat postup.
    const timer = setInterval(() => {
      const s = this.state();
      const p = s?.titleEmbeddings;
      if (s?.running || (p && p.embedded < p.total)) void this.load();
    }, 10_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      this.state.set(await this.#api.discover());
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  protected async refresh(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.state.set(await this.#api.discoverRefresh());
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected async analyze(r: Recommendation): Promise<void> {
    this.pending.set(r.id);
    try {
      const result = await this.#api.analyzeRecommendation(r.id);
      await this.#router.navigate(['/videos', result.video.id]);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.pending.set(null);
    }
  }

  protected opened(r: Recommendation): void {
    void this.#api.openRecommendation(r.id).catch(() => undefined);
  }

  protected async dismiss(r: Recommendation): Promise<void> {
    this.#removeLocally(r.id);
    try {
      await this.#api.dismissRecommendation(r.id);
    } catch (error) {
      this.error.set(errorMessage(error));
      void this.load();
    }
  }

  #removeLocally(id: string): void {
    const s = this.state();
    if (!s) return;
    this.state.set({ ...s, topics: s.topics.map((t) => ({ ...t, recommendations: t.recommendations.filter((r) => r.id !== id) })) });
  }
}
