import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber } from '../core/format';
import type { OverviewState } from '../core/api.types';
import { MonthBars } from '../overview/month-bars';
import { TREND_HINT, TREND_LABEL } from '../overview/overview-page';
import { forceLayout } from './layout';

type Topic = OverviewState['topics'][number];

interface MapNode {
  topic: Topic;
  x: number;
  y: number;
  r: number;
  label: string;
}

const PAD = 16;
const LABEL_MAX = 24;

@Component({
  selector: 'app-map-page',
  imports: [RouterLink, MonthBars],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Mapa témat</h1>
    <p class="muted lead">Co sleduješ a jak to spolu souvisí. Velikost bubliny = podíl na tvém sledování, čáry spojují příbuzná témata.
      Klikni na téma pro detail, druhým klikem otevřeš jeho videa a doporučení.</p>

    @if (error(); as e) { <p class="notice error" role="alert">{{ e }}</p> }

    @if (state(); as s) {
      @if (s.topics.length === 0) {
        <p class="muted">Mapa vznikne z tvého <a routerLink="/overview">Přehledu</a>: nahraj historii a nech témata spočítat.</p>
      } @else {
        <div class="legend small" aria-label="Legenda">
          <span><i class="sw learn"></i>učení</span>
          <span><i class="sw fun"></i>zábava</span>
          <span><i class="sw none"></i>nezařazeno</span>
          <a routerLink="/overview" class="muted">Seznam témat</a>
        </div>
        <div class="layout">
          <div class="canvas" (mouseleave)="hover.set(null)">
            <svg [attr.viewBox]="view().box" role="group" aria-label="Mapa témat" preserveAspectRatio="xMidYMid meet">
              @for (l of view().links; track l.key) {
                <line [attr.x1]="l.x1" [attr.y1]="l.y1" [attr.x2]="l.x2" [attr.y2]="l.y2"
                      class="link" [class.hot]="l.hot" [attr.stroke-width]="1 + l.strength * 2" />
              }
              @for (n of view().nodes; track n.topic.id) {
                <g class="node" [class.selected]="selectedId() === n.topic.id" [class.dim]="dimmed(n.topic.id)"
                   tabindex="0" role="button" [attr.aria-label]="n.topic.label + ', ' + pct(n.topic.share) + ' sledování'"
                   [attr.aria-pressed]="selectedId() === n.topic.id"
                   (click)="activate(n.topic)" (keydown.enter)="activate(n.topic)" (keydown.space)="activate(n.topic); $event.preventDefault()"
                   (mouseenter)="hover.set(n)" (focus)="hover.set(n)" (blur)="hover.set(null)">
                  <circle class="hit" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r + 6" />
                  <circle class="under" [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r" />
                  <circle [attr.cx]="n.x" [attr.cy]="n.y" [attr.r]="n.r" [class]="'dot ' + kindClass(n.topic)" />
                  @if (n.r >= 22) {
                    <text [attr.x]="n.x" [attr.y]="n.y + 4" class="pct">{{ pct(n.topic.share) }}</text>
                  }
                  <text [attr.x]="n.x" [attr.y]="n.y + n.r + 14" class="label">{{ n.label }}</text>
                </g>
              }
            </svg>
            @if (hover(); as h) {
              <div class="tip small" [style.left.%]="tipX(h)" [style.top.%]="tipY(h)" role="tooltip">
                <b>{{ h.topic.label }}</b><br />
                {{ pct(h.topic.share) }} sledování · {{ num(h.topic.videoCount) }} videí · {{ trend[h.topic.trend] }}
              </div>
            }
          </div>

          <aside class="panel" aria-live="polite">
            @if (selected(); as t) {
              <h2>{{ t.label }}</h2>
              <p class="big"><b>{{ pct(t.share) }}</b>&nbsp;<span class="muted small">tvého sledování</span></p>
              <p class="small muted">
                {{ num(t.videoCount) }} videí · {{ num(t.watchCount) }} zhlédnutí ·
                <span [title]="hint[t.trend]">{{ trend[t.trend] }}</span> ·
                <span [class]="'kind ' + kindClass(t)">{{ t.kind === 'learn' ? 'učení' : t.kind === 'fun' ? 'zábava' : 'nezařazeno' }}</span>
              </p>
              <app-month-bars [months]="s.months" [values]="t.monthly" [height]="48" />
              @if (t.subtopics.length > 0) {
                <h3 class="small">Z čeho se skládá</h3>
                <ul class="subs">
                  @for (sub of t.subtopics; track sub.id) {
                    <li>
                      <a [routerLink]="['/overview', t.id]" [queryParams]="{ subtopic: sub.id }">
                        <span class="sub-label">{{ sub.label }}</span>
                        <span class="muted small">{{ pct(sub.share) }}</span>
                      </a>
                      <span class="bar" aria-hidden="true"><i [class]="kindClass(t)" [style.width.%]="sub.share * 100"></i></span>
                    </li>
                  }
                </ul>
              }
              @if (neighbors().length > 0) {
                <p class="small"><span class="muted">Souvisí s:</span>&nbsp;
                  @for (nb of neighbors(); track nb.id; let last = $last) {
                    <button type="button" class="link" (click)="select(nb.id)">{{ nb.label }}</button>{{ last ? '' : ', ' }}
                  }
                </p>
              }
              <a class="btn btn-primary" [routerLink]="['/overview', t.id]">Videa a doporučení →</a>
            } @else {
              <p class="muted">Vyber téma v mapě.</p>
              <p class="small muted">Největší: @for (t of s.topics.slice(0, 3); track t.id; let last = $last) {
                <button type="button" class="link" (click)="select(t.id)">{{ t.label }}</button>{{ last ? '' : ', ' }} }</p>
            }
          </aside>
        </div>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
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
    }
    @media (prefers-color-scheme: dark) {
      :host { --c-learn: #0fa89a; --c-fun: #818cf8; --c-none: #71717a; }
    }
    .lead { max-width: 46rem; }
    .legend { display: flex; gap: 1rem; align-items: center; flex-wrap: wrap; margin: 0.5rem 0 0.75rem; }
    .legend span { display: inline-flex; align-items: center; gap: 0.375rem; }
    .sw { width: 0.75rem; height: 0.75rem; border-radius: 50%; display: inline-block; }
    .sw.learn, .bar i.learn { background: var(--c-learn); }
    .sw.fun, .bar i.fun { background: var(--c-fun); }
    .sw.none, .bar i.none { background: var(--c-none); }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 20rem; gap: 1rem; align-items: start; }
    .canvas { position: relative; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
    svg { display: block; width: 100%; height: auto; max-height: 75vh; }
    .link { stroke: var(--border); stroke-linecap: round; }
    .link.hot { stroke: var(--muted); }
    .node { cursor: pointer; outline: none; }
    .hit { fill: transparent; }
    .dot { stroke: var(--surface); stroke-width: 2; transition: opacity 0.15s; }
    .dot.learn { fill: var(--c-learn); }
    .dot.fun { fill: var(--c-fun); }
    .dot.none { fill: var(--c-none); }
    .node:hover .dot, .node:focus-visible .dot { stroke: var(--fg); }
    .node.selected .dot { stroke: var(--fg); stroke-width: 3; }
    .under { fill: var(--surface); }
    .node.dim .dot { opacity: 0.3; }
    .node.dim .label { fill: var(--muted); }
    .pct { text-anchor: middle; font-size: 11px; font-weight: 600; fill: #fff; pointer-events: none; }
    .label { text-anchor: middle; font-size: 12px; fill: var(--fg); paint-order: stroke; stroke: var(--surface); stroke-width: 4px; stroke-linejoin: round; pointer-events: none; }
    .node.selected .label { font-weight: 600; }
    .tip { position: absolute; transform: translate(-50%, calc(-100% - 12px)); pointer-events: none; background: var(--fg); color: var(--bg); padding: 0.375rem 0.5rem; border-radius: 6px; max-width: 16rem; line-height: 1.35; z-index: 1; }
    .panel { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; position: sticky; top: 1rem; }
    .panel h2 { margin: 0 0 0.25rem; font-size: 1.125rem; }
    .panel h3 { margin: 1rem 0 0.375rem; }
    .big { margin: 0; font-size: 1.5rem; }
    .kind.learn { color: var(--c-learn); }
    .kind.fun { color: var(--c-fun); }
    .subs { list-style: none; margin: 0 0 0.75rem; padding: 0; display: grid; gap: 0.375rem; }
    .subs a { display: flex; justify-content: space-between; gap: 0.5rem; text-decoration: none; }
    .sub-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bar { display: block; height: 4px; background: var(--surface-2); border-radius: 2px; margin-top: 0.125rem; }
    .bar i { display: block; height: 100%; border-radius: 2px; }
    .link-btn, .link { background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; font: inherit; }
    .btn { margin-top: 0.75rem; display: inline-block; text-decoration: none; }
    @media (max-width: 800px) {
      .layout { grid-template-columns: 1fr; }
      .panel { position: static; }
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
  protected readonly trend = TREND_LABEL;
  protected readonly hint = TREND_HINT;

  protected readonly view = computed(() => {
    const s = this.state();
    if (!s || s.topics.length === 0) return { box: '0 0 100 100', nodes: [] as MapNode[], links: [], bounds: { x: 0, y: 0, w: 100, h: 100 } };
    const max = Math.max(...s.topics.map((t) => t.share));
    const sized = s.topics.map((t) => ({
      id: t.id,
      r: 14 + 46 * Math.sqrt(t.share / max),
      labelWidth: Math.min(t.label.length, LABEL_MAX) * 6.6,
    }));
    const placed = forceLayout(sized, s.links);
    const nodes: MapNode[] = s.topics.map((t, i) => ({
      topic: t,
      ...placed.get(t.id)!,
      r: sized[i]!.r,
      label: t.label.length > LABEL_MAX ? `${t.label.slice(0, LABEL_MAX - 1)}…` : t.label,
    }));
    const byId = new Map(nodes.map((n) => [n.topic.id, n]));
    const sel = this.selectedId();
    const links = s.links
      .filter((l) => byId.has(l.source) && byId.has(l.target))
      .map((l) => {
        const a = byId.get(l.source)!;
        const b = byId.get(l.target)!;
        return { key: `${l.source}-${l.target}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, strength: l.strength, hot: sel !== null && (l.source === sel || l.target === sel) };
      });
    const minX = Math.min(...nodes.map((n) => n.x - Math.max(n.r, n.label.length * 3.4))) - PAD;
    const maxX = Math.max(...nodes.map((n) => n.x + Math.max(n.r, n.label.length * 3.4))) + PAD;
    const minY = Math.min(...nodes.map((n) => n.y - n.r)) - PAD;
    const maxY = Math.max(...nodes.map((n) => n.y + n.r + 20)) + PAD;
    const bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    return { box: `${minX} ${minY} ${bounds.w} ${bounds.h}`, nodes, links, bounds };
  });

  protected readonly selected = computed(() => this.state()?.topics.find((t) => t.id === this.selectedId()) ?? null);

  protected readonly neighbors = computed(() => {
    const s = this.state();
    const id = this.selectedId();
    if (!s || !id) return [];
    const ids = s.links.filter((l) => l.source === id || l.target === id).map((l) => (l.source === id ? l.target : l.source));
    return ids.map((x) => s.topics.find((t) => t.id === x)).filter((t): t is Topic => !!t).map((t) => ({ id: t.id, label: t.label }));
  });

  constructor() {
    void this.#load();
  }

  protected pct(share: number): string {
    return `${Math.round(share * 100) || '<1'} %`;
  }

  protected kindClass(t: Topic): string {
    return t.kind ?? 'none';
  }

  /** Při vybraném tématu ztlumit nesouvisející. */
  protected dimmed(id: string): boolean {
    const sel = this.selectedId();
    if (!sel || sel === id) return false;
    return !this.neighbors().some((n) => n.id === id);
  }

  protected tipX(n: MapNode): number {
    const b = this.view().bounds;
    return ((n.x - b.x) / b.w) * 100;
  }

  protected tipY(n: MapNode): number {
    const b = this.view().bounds;
    return ((n.y - n.r - b.y) / b.h) * 100;
  }

  protected select(id: string): void {
    this.selectedId.set(id);
  }

  /** První klik vybere, druhý otevře téma. */
  protected activate(t: Topic): void {
    if (this.selectedId() === t.id) void this.#router.navigate(['/overview', t.id]);
    else this.selectedId.set(t.id);
  }

  async #load(): Promise<void> {
    try {
      this.state.set(await this.#api.overview());
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }
}
