import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ApiService } from './core/api.service';

/** Cesta routeru → stránka pro záznam používání (bez ID videí a témat). */
function activityPage(url: string): string | null {
  const path = url.split(/[?#]/)[0]!.split('/').filter(Boolean);
  if (path.length === 0) return 'library';
  const map: Record<string, string> = { videos: 'video', overview: path.length > 1 ? 'topic' : 'overview' };
  const page = map[path[0]!] ?? path[0]!;
  return ['today', 'goals', 'feed', 'library', 'map', 'overview', 'topic', 'discover', 'search', 'video', 'preview', 'usage'].includes(page) ? page : null;
}

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <div class="bar">
        <a routerLink="/" class="brand" aria-label="Knowledge Engine – Knihovna">
          <svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 7.5 12 4.5l6 5-3.5 8.5H8.5z" />
            <circle cx="6" cy="7.5" r="2.4" />
            <circle cx="12" cy="4.5" r="1.8" />
            <circle cx="18" cy="9.5" r="2.8" />
            <circle cx="14.5" cy="18" r="2" />
            <circle cx="8.5" cy="18" r="1.6" />
          </svg>
          <span>Knowledge&nbsp;Engine</span>
        </a>
        <nav aria-label="Hlavní navigace">
          <a routerLink="/today" routerLinkActive="active">Dnes</a>
          <a routerLink="/goals" routerLinkActive="active">Cíle</a>
          <a routerLink="/feed" routerLinkActive="active">Pro tebe</a>
          <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">Knihovna</a>
          <a routerLink="/map" routerLinkActive="active">Mapa</a>
          <a routerLink="/overview" routerLinkActive="active">Přehled</a>
          <a routerLink="/discover" routerLinkActive="active">Objevuj</a>
          <a routerLink="/search" routerLinkActive="active">Hledat a ptát se</a>
          <a routerLink="/usage" routerLinkActive="active">Útrata</a>
          @if (authRequired()) { <button type="button" class="logout" (click)="logout()">Odhlásit</button> }
        </nav>
      </div>
    </header>
    <main>
      <router-outlet />
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; }
    .topbar {
      position: sticky; top: 0; z-index: 10;
      background: color-mix(in srgb, var(--bg) 78%, transparent);
      backdrop-filter: saturate(1.6) blur(14px);
      -webkit-backdrop-filter: saturate(1.6) blur(14px);
      border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
    }
    .bar {
      max-width: 1200px; margin: 0 auto;
      display: flex; align-items: center; justify-content: space-between; gap: 1.5rem;
      padding: 0.7rem clamp(1rem, 4vw, 2rem);
    }
    .brand {
      display: flex; align-items: center; gap: 0.55rem;
      font-weight: 650; letter-spacing: -0.015em; color: var(--fg); text-decoration: none;
    }
    .brand-mark { width: 22px; height: 22px; }
    .brand-mark path { fill: none; stroke: var(--border-strong); stroke-width: 1.2; stroke-linejoin: round; }
    .brand-mark circle { fill: var(--fg); }
    .brand-mark circle:nth-of-type(3) { fill: var(--accent); }
    nav {
      display: flex; gap: 0.125rem; padding: 0.25rem;
      background: var(--surface-2); border: 1px solid var(--border); border-radius: 999px;
    }
    nav a {
      padding: 0.35rem 0.8rem; border-radius: 999px; white-space: nowrap;
      color: var(--muted); text-decoration: none; font-size: 0.8125rem; font-weight: 550;
      transition: color 150ms var(--ease), background 150ms var(--ease), box-shadow 150ms var(--ease);
    }
    nav a:hover { color: var(--fg); }
    .logout { border: 0; background: none; font: inherit; color: var(--muted); cursor: pointer; padding: 0.4rem 0.75rem; white-space: nowrap; }
    .logout:hover { color: var(--fg); }
    nav a.active { color: var(--fg); background: var(--surface); box-shadow: var(--shadow-sm), 0 0 0 1px var(--border); }
    @media (max-width: 760px) {
      .bar { flex-wrap: wrap; row-gap: 0.5rem; }
      nav { width: 100%; overflow-x: auto; scrollbar-width: none; }
      nav a { padding: 0.35rem 0.65rem; }
    }
    main { max-width: 880px; margin: 0 auto; padding: clamp(1.5rem, 5vw, 3rem) clamp(1rem, 4vw, 2rem) 4rem; animation: fade-up 320ms var(--ease); }
  `,
})
export class App {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);
  /** Server s heslem: v menu je „Odhlásit“. */
  protected readonly authRequired = signal(false);

  constructor() {
    const api = this.#api;
    void api.authStatus().then((s) => this.authRequired.set(s.required), () => undefined);
    const sub = inject(Router).events.subscribe((e) => {
      if (!(e instanceof NavigationEnd)) return;
      const page = activityPage(e.urlAfterRedirects);
      if (page) api.recordActivity({ kind: 'page', page });
    });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  protected async logout(): Promise<void> {
    await this.#api.logout().catch(() => undefined);
    await this.#router.navigate(['/login']);
  }
}
