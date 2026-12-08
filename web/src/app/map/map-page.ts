import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber } from '../core/format';
import type { OverviewState } from '../core/api.types';
import { MonthBars } from '../overview/month-bars';
import { TREND_HINT, TREND_LABEL, year } from '../overview/overview-page';
import { forceLayout } from './layout';

type Topic = OverviewState['topics'][number];
type Kind = 'learn' | 'fun' | 'none';

interface Arc {
  key: string;
  d: string;
  title: string;
}

interface MapNode {
  topic: Topic;
  x: number;
  y: number;
  r: number;
  label: string;
  /** Prstenec podtémat kolem uzlu (prázdný, když téma podtémata nemá). */
  arcs: Arc[];
  delay: number;
}

const PAD = 28;
const LABEL_MAX = 24;
const RING_GAP = 7;
const TARGET_ASPECT = 1.5;
const KIND_LABEL: Record<Kind, string> = { learn: 'učení', fun: 'zábava', none: 'nezařazeno' };

/** Oblouk kružnice (úhly v radiánech, 0 = nahoře, po směru hodin). */
function arcPath(cx: number, cy: number, radius: number, from: number, to: number): string {
  const p = (a: number) => `${(cx + radius * Math.sin(a)).toFixed(2)} ${(cy - radius * Math.cos(a)).toFixed(2)}`;
  return `M ${p(from)} A ${radius} ${radius} 0 ${to - from > Math.PI ? 1 : 0} 1 ${p(to)}`;
}

@Component({
  selector: 'app-map-page',
  imports: [RouterLink, MonthBars],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'selectedId.set(null)' },
  template: `
    <header class="page-head">
      <div>
        <span class="eyebrow">Znalostní mapa</span>
        <h1>Mapa témat</h1>
        <p class="lead">Co sleduješ a jak to spolu souvisí. Velikost bubliny je podíl na tvém sledování, čáry vedou mezi příbuznými tématy
          a prstenec ukazuje, z čeho se téma skládá.</p>
      </div>
      @if (state(); as s) {
        @if (s.topics.length > 0) {
          <dl class="summary">
            <div><dt>témat</dt><dd>{{ s.topics.length }}</dd></div>
            @if (s.profile; as p) {
              <div><dt>zhlédnutí</dt><dd>{{ num(p.watchesUsed) }}</dd></div>
              <div><dt>od roku</dt><dd>{{ year(p.firstWatchedAt) }}</dd></div>
            }
          </dl>
        }
      }
    </header>

    @if (error(); as e) { <p class="notice error" role="alert">{{ e }}</p> }

    @if (state(); as s) {
      @if (s.topics.length === 0) {
        <div class="empty surface">
          <p><b>Mapa zatím nemá z čeho vzniknout.</b></p>
          <p class="muted">Vznikne z tvého <a routerLink="/overview">Přehledu</a>: nahraj historii sledování a nech témata spočítat.</p>
        </div>
      } @else {
        <div class="layout">
          <div class="canvas" (mouseleave)="hover.set(null)">
            <svg [attr.viewBox]="view().box" role="group" aria-label="Mapa témat" preserveAspectRatio="xMidYMid meet"
                 (click)="selectedId.set(null)">
              <defs>
                <radialGradient id="map-glow">
                  <stop offset="0%" stop-color="currentColor" stop-opacity="0.22" />
                  <stop offset="100%" stop-color="currentColor" stop-opacity="0" />
                </radialGradient>
              </defs>
              <g class="links" [class.focus]="selectedId() !== null">
                @for (l of view().links; track l.key) {
                  <path [attr.d]="l.d" [class]="l.hot ? 'link hot ' + l.kind : 'link'"
                        [attr.stroke-width]="l.hot ? 1.5 + l.strength * 1.5 : 0.75 + l.strength * 1.25" pathLength="1" />
                }
              </g>
              @for (n of view().nodes; track n.topic.id) {
                <g [class]="'node ' + kindClass(n.topic)"
                   [class.selected]="selectedId() === n.topic.id" [class.hovered]="hover()?.topic?.id === n.topic.id"
                   [class.dim]="dimmed(n.topic.id)" [style.animation-delay.ms]="n.delay"
                   tabindex="0" role="button" [attr.aria-label]="n.topic.label + ', ' + pct(n.topic.share) + ' sledování'"
                   [attr.aria-pressed]="selectedId() === n.topic.id"
                   (click)="activate(n.topic); $event.stopPropagation()" (keydown.enter)="activate(n.topic)"
                   (keydown.space)="activate(n.topic); $event.preventDefault()"
                   (mouseenter)="hover.set(n)" (focus)="hover.set(n)" (blur)="hover.set(null)">
                  <circle class="glow" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r * 1.9" fill="url(#map-glow)" />
                  <circle class="hit" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r + RING_GAP + 6" />
                  @for (a of n.arcs; track a.key) {
                    <path class="arc" [attr.d]="a.d"><title>{{ a.title }}</title></path>
                  }
                  <circle class="disc" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r" />
                  @if (n.r >= 20) {
                    <text [attr.x]="n.x" [attr.y]="n.y" class="pct" [style.font-size.px]="pctSize(n.r)">{{ pctShort(n.topic.share) }}<tspan class="pct-unit">%</tspan></text>
                  }
                  <text [attr.x]="n.x" [attr.y]="n.y + n.r + (n.arcs.length ? RING_GAP + 16 : 17)" class="label">{{ n.label }}</text>
                </g>
              }
            </svg>

            <div class="overlay top small">
              @if (selected()) {
                <span>Klikni znovu nebo stiskni Enter pro videa · Esc zruší výběr</span>
              } @else {
                <span>Najeď na téma pro detail, klikni pro výběr</span>
              }
            </div>
            <div class="overlay bottom legend small" aria-label="Legenda">
              <span><i class="sw learn"></i>učení</span>
              <span><i class="sw fun"></i>zábava</span>
              <span><i class="sw none"></i>nezařazeno</span>
              <span class="sep" aria-hidden="true"></span>
              <span><i class="sw ring"></i>podtémata</span>
            </div>

            @if (hover(); as h) {
              <div class="tip small" [style.left.%]="tipX(h)" [style.top.%]="tipY(h)" role="tooltip">
                <span class="tip-title"><i [class]="'sw ' + kindClass(h.topic)"></i>{{ h.topic.label }}</span>
                <span class="tip-meta">{{ pct(h.topic.share) }} sledování · {{ num(h.topic.videoCount) }} videí · {{ trend[h.topic.trend] }}</span>
                @if (h.topic.subtopics.length > 0) {
                  <span class="tip-subs">{{ subtopicNames(h.topic) }}</span>
                }
              </div>
            }
          </div>

          <aside class="panel" aria-live="polite">
            @if (selected(); as t) {
              <div class="p-head">
                <span [class]="'pill ' + kindClass(t)"><i [class]="'sw ' + kindClass(t)"></i>{{ kindLabel(t) }}</span>
                <span class="pill" [title]="hint[t.trend]">{{ trend[t.trend] }}</span>
                <button type="button" class="close" (click)="selectedId.set(null)" aria-label="Zrušit výběr">×</button>
              </div>
              <h2>{{ t.label }}</h2>
              <p class="hero"><span class="hero-num">{{ pctShort(t.share) }}</span><span class="hero-unit">%</span>
                <span class="hero-cap">tvého sledování</span></p>

              <dl class="stats">
                <div><dt>videí</dt><dd>{{ num(t.videoCount) }}</dd></div>
                <div><dt>zhlédnutí</dt><dd>{{ num(t.watchCount) }}</dd></div>
                <div><dt>od roku</dt><dd>{{ year(t.firstWatchedAt) }}</dd></div>
              </dl>

              <div class="spark" [style.--accent]="'var(--c-' + kindClass(t) + ')'">
                <app-month-bars [months]="s.months" [values]="t.monthly" [height]="44" [tail]="36" [axis]="true" />
              </div>

              @if (t.subtopics.length > 0) {
                <h3>Z čeho se skládá</h3>
                <ul class="subs">
                  @for (sub of t.subtopics; track sub.id) {
                    <li>
                      <a [routerLink]="['/overview', t.id]" [queryParams]="{ subtopic: sub.id }">
                        <span class="sub-row">
                          <span class="sub-label">{{ sub.label }}</span>
                          <span class="sub-pct">{{ pct(sub.share) }}</span>
                        </span>
                        <span class="bar" aria-hidden="true"><i [class]="kindClass(t)" [style.width.%]="sub.share * 100"></i></span>
                      </a>
                    </li>
                  }
                </ul>
              }

              @if (neighbors().length > 0) {
                <h3>Souvisí s</h3>
                <div class="chips">
                  @for (nb of neighbors(); track nb.id) {
                    <button type="button" class="chip" (click)="select(nb.id)"><i [class]="'sw ' + nb.kind"></i>{{ nb.label }}</button>
                  }
                </div>
              }

              <a class="btn btn-primary cta" [routerLink]="['/overview', t.id]">Videa a doporučení <span aria-hidden="true">→</span></a>
            } @else {
              <h3 class="first">Největší témata</h3>
              <ol class="rank">
                @for (t of s.topics.slice(0, 7); track t.id; let i = $index) {
                  <li>
                    <button type="button" (click)="select(t.id)" (mouseenter)="hoverTopic(t.id)" (mouseleave)="hover.set(null)">
                      <span class="rank-n">{{ i + 1 }}</span>
                      <span class="rank-body">
                        <span class="sub-row"><span class="sub-label">{{ t.label }}</span><span class="sub-pct">{{ pct(t.share) }}</span></span>
                        <span class="bar" aria-hidden="true"><i [class]="kindClass(t)" [style.width.%]="(t.share / maxShare()) * 100"></i></span>
                      </span>
                    </button>
                  </li>
                }
              </ol>
              <a routerLink="/overview" class="all small">Všechna témata v Přehledu →</a>
            }
          </aside>
        </div>
      }
    } @else if (!error()) {
      <div class="canvas loading" aria-busy="true"><span class="muted small">Načítám mapu…</span></div>
    }
  `,
  styles: `
    :host {
      display: block;
      width: min(1200px, calc(100vw - 2rem));
      position: relative;
      left: 50%;
      transform: translateX(-50%);
      --c-learn: #0d9488;
      --c-fun: #6366f1;
      --c-none: #a1a1aa;
      --on-c: #ffffff;
    }
    @media (prefers-color-scheme: dark) {
      :host { --c-learn: #0fa89a; --c-fun: #818cf8; --c-none: #71717a; --on-c: #0c0c0e; }
    }

    .page-head { display: flex; justify-content: space-between; align-items: flex-end; gap: 2rem; flex-wrap: wrap; margin-bottom: 1.5rem; }
    .page-head .lead { margin: 0; }
    .summary { display: flex; margin: 0; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-sm); }
    .summary div { padding: 0.6rem 1.1rem; display: grid; gap: 0.1rem; }
    .summary div + div { border-left: 1px solid var(--border); }
    .summary dt { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.07em; color: var(--muted); order: 2; }
    .summary dd { margin: 0; font-size: 1.25rem; font-weight: 650; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }

    .empty { padding: 2rem; }
    .empty p { margin: 0 0 0.25rem; }

    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 21rem; gap: 1.25rem; align-items: start; }

    /* Plátno: jemná tečkovaná mřížka, která k okrajům mizí. */
    .canvas {
      position: relative; overflow: hidden;
      border: 1px solid var(--border); border-radius: var(--radius-lg);
      background:
        radial-gradient(ellipse 70% 60% at 50% 50%, transparent 30%, var(--surface) 100%),
        radial-gradient(circle, color-mix(in srgb, var(--fg) 13%, transparent) 1px, transparent 1.3px) 0 0 / 22px 22px,
        var(--surface);
      box-shadow: var(--shadow);
    }
    .canvas.loading { display: grid; place-items: center; min-height: 420px; }
    svg { display: block; width: 100%; height: auto; max-height: 76vh; min-height: 420px; }

    .overlay { position: absolute; left: 1rem; display: flex; align-items: center; gap: 0.875rem; flex-wrap: wrap; pointer-events: none; color: var(--muted); }
    .overlay.top { top: 0.875rem; }
    .overlay.bottom { bottom: 0.875rem; }
    .legend {
      padding: 0.35rem 0.75rem; border-radius: 999px;
      background: color-mix(in srgb, var(--surface) 82%, transparent); backdrop-filter: blur(8px);
      border: 1px solid var(--border);
    }
    .legend span { display: inline-flex; align-items: center; gap: 0.375rem; }
    .legend .sep { width: 1px; height: 0.875rem; background: var(--border); }
    .sw { width: 0.625rem; height: 0.625rem; border-radius: 50%; display: inline-block; flex: none; }
    .sw.learn { background: var(--c-learn); }
    .sw.fun { background: var(--c-fun); }
    .sw.none { background: var(--c-none); }
    .sw.ring { background: none; border: 2px solid var(--muted); border-right-color: transparent; transform: rotate(-45deg); }

    /* Vazby: zakřivené, tenké; při výběru se zvýrazní vazby vybraného tématu. */
    .link {
      fill: none; stroke: color-mix(in srgb, var(--fg) 16%, transparent); stroke-linecap: round;
      stroke-dasharray: 1; stroke-dashoffset: 1; animation: draw 900ms var(--ease) 250ms forwards;
      transition: stroke 200ms var(--ease), opacity 200ms var(--ease);
    }
    .links.focus .link:not(.hot) { opacity: 0.35; }
    .link.hot.learn { stroke: var(--c-learn); }
    .link.hot.fun { stroke: var(--c-fun); }
    .link.hot.none { stroke: var(--c-none); }
    @keyframes draw { to { stroke-dashoffset: 0; } }

    /* Uzly: tónovaný disk s ostrým obrysem; vybraný je plný. */
    .node { cursor: pointer; outline: none; animation: pop 600ms var(--ease) backwards; transform-box: fill-box; transform-origin: center; transition: opacity 220ms var(--ease); }
    @keyframes pop { from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: none; } }
    .node.learn { --c: var(--c-learn); }
    .node.fun { --c: var(--c-fun); }
    .node.none { --c: var(--c-none); }
    .hit { fill: transparent; }
    .glow { color: var(--c); opacity: 0; transition: opacity 220ms var(--ease); pointer-events: none; }
    .node.hovered .glow, .node.selected .glow, .node:focus-visible .glow { opacity: 1; }
    .disc {
      fill: color-mix(in srgb, var(--c) 15%, var(--surface)); stroke: var(--c); stroke-width: 1.5;
      transition: fill 200ms var(--ease), stroke-width 200ms var(--ease);
    }
    .node.hovered .disc, .node:focus-visible .disc { fill: color-mix(in srgb, var(--c) 26%, var(--surface)); stroke-width: 2; }
    .node.selected .disc { fill: var(--c); stroke: var(--surface); stroke-width: 2; }
    .arc { fill: none; stroke: var(--c); stroke-width: 2; stroke-linecap: round; opacity: 0.35; transition: opacity 200ms var(--ease), stroke-width 200ms var(--ease); }
    .node.hovered .arc, .node.selected .arc, .node:focus-visible .arc { opacity: 0.95; stroke-width: 3.5; }
    .node.dim { opacity: 0.22; }
    .node.dim.hovered { opacity: 0.7; }
    .pct {
      text-anchor: middle; dominant-baseline: central; font-weight: 650; letter-spacing: -0.02em;
      fill: var(--fg); pointer-events: none; font-variant-numeric: tabular-nums;
    }
    .pct-unit { font-size: 0.7em; font-weight: 500; fill-opacity: 0.6; }
    .node.selected .pct { fill: var(--on-c); }
    .node.selected .pct-unit { fill-opacity: 0.8; }
    .label {
      text-anchor: middle; font-size: 12.5px; font-weight: 550; letter-spacing: -0.005em; fill: var(--fg-2);
      paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; pointer-events: none;
    }
    .node.selected .label, .node.hovered .label { fill: var(--fg); font-weight: 650; }

    .tip {
      position: absolute; translate: -50% calc(-100% - 14px); pointer-events: none; z-index: 2;
      display: grid; gap: 0.2rem; width: max-content; max-width: 18rem; padding: 0.6rem 0.75rem; line-height: 1.35;
      background: color-mix(in srgb, var(--surface) 92%, transparent); backdrop-filter: blur(10px);
      border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow-lg);
      animation: tip-in 160ms var(--ease);
    }
    @keyframes tip-in { from { opacity: 0; } }
    .tip-title { display: flex; align-items: center; gap: 0.45rem; font-weight: 650; }
    .tip-meta { color: var(--muted); font-variant-numeric: tabular-nums; }
    .tip-subs { color: var(--fg-2); font-size: 0.75rem; }

    /* Panel s detailem. */
    .panel {
      position: sticky; top: 5rem; padding: 1.25rem;
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow);
    }
    .p-head { display: flex; align-items: center; gap: 0.375rem; }
    .pill {
      display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.15rem 0.6rem; border-radius: 999px;
      font-size: 0.75rem; font-weight: 550; background: var(--surface-2); color: var(--fg-2); border: 1px solid var(--border);
    }
    .close {
      margin-left: auto; width: 1.75rem; height: 1.75rem; border-radius: 50%; border: 0; background: none;
      color: var(--muted); font-size: 1.25rem; line-height: 1; cursor: pointer;
    }
    .close:hover { background: var(--surface-2); color: var(--fg); }
    .panel h2 { margin: 0.875rem 0 0; font-size: 1.375rem; line-height: 1.2; letter-spacing: -0.02em; font-weight: 650; text-wrap: balance; }
    .hero { margin: 0.5rem 0 0; display: flex; align-items: baseline; gap: 0.125rem; flex-wrap: wrap; }
    .hero-num { font-size: 3rem; line-height: 1; font-weight: 650; letter-spacing: -0.045em; font-variant-numeric: tabular-nums; }
    .hero-unit { font-size: 1.5rem; font-weight: 550; color: var(--muted); margin-right: 0.5rem; }
    .hero-cap { color: var(--muted); font-size: 0.875rem; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); margin: 1rem 0 0; border-block: 1px solid var(--border); }
    .stats div { padding: 0.625rem 0; display: grid; }
    .stats div + div { padding-left: 0.875rem; border-left: 1px solid var(--border); }
    .stats dt { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.07em; color: var(--muted); order: 2; }
    .stats dd { margin: 0; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
    .spark { margin-top: 1.25rem; }
    .panel h3 { margin: 1.375rem 0 0.625rem; font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); font-weight: 600; }
    .panel h3.first { margin-top: 0.25rem; }

    .subs { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.125rem; }
    .subs a { display: grid; gap: 0.3rem; padding: 0.4rem 0.5rem; margin: 0 -0.5rem; border-radius: var(--radius-sm); color: var(--fg); text-decoration: none; }
    .subs a:hover { background: var(--surface-2); }
    .sub-row { display: flex; justify-content: space-between; gap: 0.75rem; font-size: 0.875rem; }
    .sub-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub-pct { color: var(--muted); font-variant-numeric: tabular-nums; flex: none; }
    .bar { display: block; height: 4px; background: var(--surface-2); border-radius: 2px; overflow: hidden; }
    .bar i { display: block; height: 100%; border-radius: 2px; transition: width 400ms var(--ease); }
    .bar i.learn { background: var(--c-learn); }
    .bar i.fun { background: var(--c-fun); }
    .bar i.none { background: var(--c-none); }

    .chips { display: flex; flex-wrap: wrap; gap: 0.375rem; }
    .chip {
      display: inline-flex; align-items: center; gap: 0.4rem; padding: 0.3rem 0.7rem; border-radius: 999px;
      border: 1px solid var(--border); background: var(--surface); color: var(--fg); font-size: 0.8125rem; cursor: pointer;
      transition: border-color 150ms var(--ease), background 150ms var(--ease);
    }
    .chip:hover { border-color: var(--border-strong); background: var(--surface-2); }
    .cta { width: 100%; margin-top: 1.5rem; padding: 0.7rem 1rem; }

    .rank { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.125rem; }
    .rank button {
      display: grid; grid-template-columns: 1.25rem 1fr; align-items: center; gap: 0.5rem;
      padding: 0.5rem; margin: 0 -0.5rem; width: calc(100% + 1rem); border: 0; border-radius: var(--radius-sm);
      background: none; text-align: left; cursor: pointer; color: var(--fg);
    }
    .rank button:hover { background: var(--surface-2); }
    .rank-n { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    .rank-body { display: grid; gap: 0.3rem; min-width: 0; }
    .all { display: inline-block; margin-top: 1rem; text-decoration: none; }

    @media (max-width: 900px) {
      .layout { grid-template-columns: 1fr; }
      .panel { position: static; }
      svg { min-height: 300px; }
      .overlay.top { display: none; }
      .overlay.bottom { position: static; margin: 0 0.75rem 0.75rem; justify-content: center; border-radius: var(--radius); }
      .legend { gap: 0.25rem 0.75rem; }
      .legend .sep { display: none; }
    }
  `,
})
export class MapPage {
  readonly #api = inject(ApiService);
  readonly #router = inject(Router);
  protected readonly state = signal<OverviewState | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly hover = signal<MapNode | null>(null);
  protected readonly num = formatNumber;
  protected readonly year = year;
  protected readonly trend = TREND_LABEL;
  protected readonly hint = TREND_HINT;
  protected readonly RING_GAP = RING_GAP;

  protected readonly maxShare = computed(() => Math.max(1e-9, ...(this.state()?.topics.map((t) => t.share) ?? [])));

  protected readonly view = computed(() => {
    const s = this.state();
    if (!s || s.topics.length === 0) return { box: '0 0 100 100', nodes: [] as MapNode[], links: [], bounds: { x: 0, y: 0, w: 100, h: 100 } };
    const max = this.maxShare();
    const sized = s.topics.map((t) => ({
      id: t.id,
      r: 16 + 48 * Math.sqrt(t.share / max),
      labelWidth: Math.min(t.label.length, LABEL_MAX) * 7,
    }));
    // Prstenec podtémat je pro rozložení součástí uzlu.
    const placed = forceLayout(
      sized.map((n, i) => ({ ...n, r: n.r + (s.topics[i]!.subtopics.length > 1 ? RING_GAP + 2 : 0) })),
      s.links,
      400,
      30,
      1.5,
    );
    // Roztáhnout do šířky plátna: jen zvětšuje vzdálenosti, takže nevzniknou nové překryvy.
    const pts = [...placed.values()];
    const spanX = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)) || 1;
    const spanY = Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y)) || 1;
    const stretch = Math.min(1.8, Math.max(1, (TARGET_ASPECT * spanY) / spanX));
    const nodes: MapNode[] = s.topics.map((t, i) => {
      const p = placed.get(t.id)!;
      const x = p.x * stretch;
      const y = p.y;
      const r = sized[i]!.r;
      return {
        topic: t,
        x,
        y,
        r,
        label: t.label.length > LABEL_MAX ? `${t.label.slice(0, LABEL_MAX - 1)}…` : t.label,
        arcs: this.#arcs(t, x, y, r + RING_GAP),
        delay: i * 35,
      };
    });
    const byId = new Map(nodes.map((n) => [n.topic.id, n]));
    const sel = this.selectedId();
    const selKind = this.kindClass(sel ? byId.get(sel)?.topic : null);
    const links = s.links
      .filter((l) => byId.has(l.source) && byId.has(l.target))
      .map((l) => {
        const a = byId.get(l.source)!;
        const b = byId.get(l.target)!;
        // Mírný oblouk: kontrolní bod kolmo od středu spojnice.
        const bend = 0.14;
        const cx = (a.x + b.x) / 2 - (b.y - a.y) * bend;
        const cy = (a.y + b.y) / 2 + (b.x - a.x) * bend;
        const d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
        const hot = sel !== null && (l.source === sel || l.target === sel);
        return { key: `${l.source}-${l.target}`, d, strength: l.strength, hot, kind: selKind };
      });
    const extent = (n: MapNode) => n.r + (n.arcs.length ? RING_GAP + 3 : 0);
    const minX = Math.min(...nodes.map((n) => n.x - Math.max(extent(n), n.label.length * 3.6))) - PAD;
    const maxX = Math.max(...nodes.map((n) => n.x + Math.max(extent(n), n.label.length * 3.6))) + PAD;
    const minY = Math.min(...nodes.map((n) => n.y - extent(n))) - PAD - 24;
    const maxY = Math.max(...nodes.map((n) => n.y + extent(n) + 22)) + PAD + 44;
    const bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    return { box: `${minX.toFixed(1)} ${minY.toFixed(1)} ${bounds.w.toFixed(1)} ${bounds.h.toFixed(1)}`, nodes, links, bounds };
  });

  protected readonly selected = computed(() => this.state()?.topics.find((t) => t.id === this.selectedId()) ?? null);

  protected readonly neighbors = computed(() => {
    const s = this.state();
    const id = this.selectedId();
    if (!s || !id) return [];
    const ids = s.links.filter((l) => l.source === id || l.target === id).map((l) => (l.source === id ? l.target : l.source));
    return ids
      .map((x) => s.topics.find((t) => t.id === x))
      .filter((t): t is Topic => !!t)
      .map((t) => ({ id: t.id, label: t.label, kind: this.kindClass(t) }));
  });

  constructor() {
    void this.#load();
  }

  protected pct(share: number): string {
    return `${this.pctShort(share)} %`;
  }

  protected pctShort(share: number): string {
    return String(Math.round(share * 100) || '<1');
  }

  protected pctSize(r: number): number {
    return Math.max(11, Math.min(20, r * 0.36));
  }

  protected kindClass(t: Topic | undefined | null): Kind {
    return t?.kind ?? 'none';
  }

  protected kindLabel(t: Topic): string {
    return KIND_LABEL[this.kindClass(t)];
  }

  protected subtopicNames(t: Topic): string {
    return t.subtopics.map((s) => s.label).join(' · ');
  }

  /** Při vybraném tématu ztlumit nesouvisející. */
  protected dimmed(id: string): boolean {
    const sel = this.selectedId();
    if (!sel || sel === id) return false;
    return !this.neighbors().some((n) => n.id === id);
  }

  protected tipX(n: MapNode): number {
    const b = this.view().bounds;
    return Math.min(80, Math.max(20, ((n.x - b.x) / b.w) * 100));
  }

  protected tipY(n: MapNode): number {
    const b = this.view().bounds;
    return ((n.y - n.r - (n.arcs.length ? RING_GAP : 0) - b.y) / b.h) * 100;
  }

  protected hoverTopic(id: string): void {
    this.hover.set(this.view().nodes.find((n) => n.topic.id === id) ?? null);
  }

  protected select(id: string): void {
    this.selectedId.set(id);
  }

  /** První klik vybere, druhý otevře téma. */
  protected activate(t: Topic): void {
    if (this.selectedId() === t.id) void this.#router.navigate(['/overview', t.id]);
    else this.selectedId.set(t.id);
  }

  /** Segmenty prstence podle podílu podtémat, s mezerami. */
  #arcs(t: Topic, cx: number, cy: number, radius: number): Arc[] {
    if (t.subtopics.length < 2) return [];
    const total = t.subtopics.reduce((sum, s) => sum + s.share, 0) || 1;
    const gap = Math.min(0.14, 6 / radius);
    let angle = 0;
    return t.subtopics.map((s) => {
      const span = (s.share / total) * Math.PI * 2;
      const from = angle + gap / 2;
      const to = Math.max(from + 0.01, angle + span - gap / 2);
      angle += span;
      return { key: s.id, d: arcPath(cx, cy, radius, from, to), title: `${s.label}: ${this.pct(s.share)} tématu` };
    });
  }

  async #load(): Promise<void> {
    try {
      this.state.set(await this.#api.overview());
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }
}
