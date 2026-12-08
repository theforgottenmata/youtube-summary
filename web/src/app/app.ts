import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="topbar">
      <a routerLink="/" class="brand" aria-label="Knihovna">
        <span class="brand-mark" aria-hidden="true"></span>
        <span>Knowledge Engine</span>
      </a>
      <nav aria-label="Hlavní navigace">
        <a routerLink="/feed" routerLinkActive="active">Pro tebe</a>
        <a routerLink="/" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: true }">Knihovna</a>
        <a routerLink="/map" routerLinkActive="active">Mapa</a>
        <a routerLink="/overview" routerLinkActive="active">Přehled</a>
        <a routerLink="/discover" routerLinkActive="active">Objevuj</a>
        <a routerLink="/search" routerLinkActive="active">Hledat a ptát se</a>
      </nav>
    </header>
    <main>
      <router-outlet />
    </main>
  `,
  styles: `
    :host { display: block; min-height: 100dvh; }
    .topbar {
      position: sticky; top: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 1rem;
      padding: 0.75rem clamp(1rem, 4vw, 2rem);
      background: color-mix(in srgb, var(--bg) 85%, transparent);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 0.5rem; font-weight: 600; color: var(--fg); text-decoration: none; }
    .brand-mark { width: 14px; height: 14px; border-radius: 4px; background: var(--accent); }
    nav { display: flex; gap: 0.25rem; }
    nav a {
      padding: 0.375rem 0.75rem; border-radius: 6px; color: var(--muted); text-decoration: none; font-size: 0.875rem;
    }
    nav a:hover { color: var(--fg); background: var(--surface-2); }
    nav a.active { color: var(--fg); background: var(--surface-2); }
    nav a { white-space: nowrap; }
    @media (max-width: 640px) {
      .topbar { flex-wrap: wrap; row-gap: 0.375rem; }
      nav { width: 100%; overflow-x: auto; scrollbar-width: none; margin: 0 -0.5rem; }
      nav a { padding: 0.375rem 0.5rem; }
    }
    main { max-width: 860px; margin: 0 auto; padding: clamp(1rem, 4vw, 2rem); }
  `,
})
export class App {}
