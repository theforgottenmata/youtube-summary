import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { StatusBadge } from '../core/status-badge';
import { ago, formatTime, hideImage, views } from '../core/format';
import type { TodayItem } from '../core/api.types';
import { LearnPanel } from './learn-panel';
import { TodayGoal } from '../goals/today-goal';
import { GoalButton } from '../goals/goal-button';

const POLL_MS = 4000;
const WINDOWS = [
  { hours: 24, label: 'Dnes' },
  { hours: 72, label: '3 dny' },
  { hours: 168, label: 'Týden' },
] as const;

/**
 * Večerní výběr: co jsi viděl, a které z toho chceš rozebrat do hloubky.
 * Vybraná videa se analyzují s plným obrazem (snímek po vteřině).
 */
@Component({
  selector: 'app-today-page',
  imports: [DatePipe, RouterLink, StatusBadge, LearnPanel, TodayGoal, GoalButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Tvůj den s YouTube</span>
    <h1>Dnes</h1>

    <app-today-goal />
    <app-learn-panel />

    <h2 class="pick-title">Co sis pustil</h2>
    <p class="muted lead small">
      Zaškrtni videa, ze kterých si chceš něco odnést. Analýza je projde celá, snímek po vteřině, a poznatky přidá do zápisků, otázek a znalostních karet.
    </p>
    <div class="toolbar">
      <div class="filters" role="group" aria-label="Období">
        @for (w of windows; track w.hours) {
          <button type="button" class="chip" [class.active]="hours() === w.hours" [attr.aria-pressed]="hours() === w.hours"
                  (click)="setHours(w.hours)">{{ w.label }}</button>
        }
      </div>
      @if (selectable().length > 0) {
        <button type="button" class="link small" (click)="toggleAll()">
          {{ selected().size === selectable().length ? 'Zrušit výběr' : 'Vybrat vše' }}
        </button>
      }
    </div>

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }
    @if (message(); as m) {
      <p class="notice" role="status">{{ m }}</p>
    }

    @if (items() === null) {
      <p class="muted">Načítám…</p>
    } @else if (items()!.length === 0) {
      <p class="muted empty">
        Za toto období tu nic k výběru není. Videa sem přidává rozšíření prohlížeče, jakmile video opravdu sleduješ.
      </p>
    } @else {
      <ul class="list" aria-label="Zhlédnutá videa">
        @for (item of items(); track item.videoId) {
          <li class="row" [class.picked]="selected().has(item.videoId)">
            @if (canSelect(item)) {
              <input type="checkbox" class="pick" [checked]="selected().has(item.videoId)" (change)="toggle(item.videoId)"
                     [attr.aria-label]="'Vybrat k analýze: ' + (item.title ?? item.youtubeId)" />
            } @else {
              <span class="pick" aria-hidden="true"></span>
            }
            <a [routerLink]="['/videos', item.videoId]" class="thumb" tabindex="-1" aria-hidden="true">
              <img [src]="item.thumbnailUrl" alt="" loading="lazy" (error)="hideImage($event)" />
            </a>
            <div class="meta">
              <a [routerLink]="['/videos', item.videoId]" class="title">{{ item.title ?? item.youtubeId }}</a>
              <span class="muted small">
                {{ item.channelName ?? 'Neznámý autor' }}
                @if (item.viewCount !== null) { · {{ views(item.viewCount) }} zhlédnutí }
                @if (item.publishedAt) { · <span [title]="'Vydáno ' + (item.publishedAt | date: 'd. M. y')">vydáno {{ ago(item.publishedAt) }}</span> }
                · <span title="Kdy jsi video viděl">viděl jsi {{ item.lastWatchedAt | date: 'd. M. H:mm' }}</span>@if (item.watchCount > 1) { ({{ item.watchCount }}×) }
              </span>
              @if (item.takeaway?.text; as t) {
                @if (item.takeaway!.source === 'speech') {
                  <span class="takeaway speech">
                    <span class="src">z řeči</span> {{ t }}
                    @if (item.takeaway!.points.length > 0) {
                      <details class="points">
                        <summary>Hlavní myšlenky ({{ item.takeaway!.points.length }})</summary>
                        <ul>
                          @for (p of item.takeaway!.points; track $index) {
                            <li>{{ p.text }} @if (p.url) { <a class="mono" [href]="p.url" target="_blank" rel="noopener noreferrer">▶ {{ time(p.startS!) }}</a> }</li>
                          }
                        </ul>
                      </details>
                    }
                  </span>
                } @else {
                  <span class="takeaway" title="Podle popisu videa na YouTube, ne z analýzy">{{ t }}</span>
                }
              } @else if (item.takeaway) {
                <span class="takeaway none small">Popis nic konkrétního neříká</span>
              } @else if (takeawaysPending() > 0) {
                <span class="takeaway none small">Čtu popis…</span>
              }
              <app-goal-button class="goal-btn" [videoId]="item.videoId" [compact]="true" />
              <span class="hint small">
                @if (item.novelty; as n) {
                  <span class="nv" [class]="'nv lvl-' + n.level">{{ noveltyLabel[n.level] }}</span>
                } @else if (item.topic; as t) {
                  <span>
                    {{ t.label ?? 'Téma' }}@if (t.kind === 'learn') { <span class="tag">učení</span> } ·
                    @if (t.analyzedVideos === 0) { k tématu zatím nemáš žádný rozbor }
                    @else { k tématu už máš {{ t.analyzedVideos }} {{ t.analyzedVideos === 1 ? 'rozbor' : t.analyzedVideos < 5 ? 'rozbory' : 'rozborů' }} }
                  </span>
                } @else {
                  <span class="muted">Mimo témata Přehledu</span>
                }
              </span>
            </div>
            @if (item.lastRunStatus && (item.analyzed || item.lastRunStatus !== 'succeeded')) {
              <app-status-badge [status]="item.lastRunStatus" />
            }
          </li>
        }
      </ul>
    }
    @if (musicSkipped() > 0) {
      <p class="muted small skipped">Hudba se do výběru nepočítá ({{ musicSkipped() }} {{ musicSkipped() === 1 ? 'video' : musicSkipped() < 5 ? 'videa' : 'videí' }}).</p>
    }

    @if (selected().size > 0) {
      <div class="bar" role="region" aria-label="Vybraná videa">
        <span>Vybráno {{ selected().size }}</span>
        <button type="button" class="btn btn-primary" (click)="analyzeSelected()" [disabled]="busy() || !analyzerConfigured()">
          {{ busy() ? 'Spouštím…' : 'Analyzovat do hloubky' }}
        </button>
      </div>
    }
  `,
  styles: `
    .lead { max-width: 60ch; margin: 0; }
    .pick-title { font-size: 1.125rem; margin: 1.75rem 0 0.25rem; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 1rem; margin: 1.25rem 0 0.75rem; flex-wrap: wrap; }
    .filters { display: flex; gap: 0.375rem; }
    .chip {
      border: 1px solid var(--border); background: transparent; border-radius: 999px; padding: 0.25rem 0.75rem;
      font-size: 0.8125rem; color: var(--muted); cursor: pointer;
    }
    .chip:hover { color: var(--fg); }
    .chip.active { color: var(--bg); background: var(--fg); border-color: var(--fg); }
    .chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .link { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; }
    .link:hover { color: var(--fg); }
    .empty { margin-top: 1.5rem; }
    .list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
    .skipped { margin: 0.75rem 0 5rem; }
    .row {
      display: grid; grid-template-columns: 1.25rem 96px 1fr auto; align-items: center; gap: 0.875rem;
      padding: 0.75rem 0.25rem; border-bottom: 1px solid var(--border);
    }
    .row.picked { background: var(--accent-soft); }
    .pick { width: 1.125rem; height: 1.125rem; margin: 0; accent-color: var(--accent); }
    .thumb { width: 96px; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); background: var(--surface-2); overflow: hidden; display: block; }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .meta { display: flex; flex-direction: column; min-width: 0; gap: 0.125rem; }
    .title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; text-decoration: none; }
    .title:hover { color: var(--accent); }
    .hint { color: var(--muted); }
    .goal-btn { order: 10; margin-top: 0.125rem; }
    .takeaway { font-size: 0.875rem; line-height: 1.4; margin: 0.125rem 0; padding-left: 0.625rem; border-left: 2px solid var(--accent); }
    .takeaway.none { color: var(--muted); border-left-color: var(--border); }
    .takeaway.speech { border-left-color: var(--ok); }
    .src { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; color: var(--ok); margin-right: 0.25rem; }
    .points { margin-top: 0.25rem; font-size: 0.8125rem; }
    .points summary { cursor: pointer; color: var(--muted); }
    .points ul { margin: 0.25rem 0 0; padding-left: 1.125rem; display: grid; gap: 0.125rem; }
    .points a { color: var(--muted); text-decoration: none; white-space: nowrap; }
    .points a:hover { color: var(--accent); }
    .tag { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--accent); margin-left: 0.25rem; }
    .nv { font-weight: 600; }
    .nv.lvl-high { color: var(--ok); }
    .nv.lvl-some { color: var(--accent); }
    .nv.lvl-low { color: var(--warn); }
    .bar {
      position: sticky; bottom: 1rem; display: flex; justify-content: space-between; align-items: center; gap: 1rem;
      padding: 0.75rem 1rem; border: 1px solid var(--border); border-radius: var(--radius);
      background: var(--surface); box-shadow: 0 6px 24px color-mix(in srgb, var(--fg) 12%, transparent);
    }
    @media (max-width: 520px) {
      .row { grid-template-columns: 1.25rem 72px 1fr; }
      .thumb { width: 72px; }
      app-status-badge { grid-column: 3; justify-self: start; }
    }
  `,
})
export class TodayPage {
  readonly #api = inject(ApiService);

  protected readonly windows = WINDOWS;
  protected readonly hours = signal<number>(24);
  protected readonly items = signal<TodayItem[] | null>(null);
  protected readonly analyzerConfigured = signal(true);
  protected readonly musicSkipped = signal(0);
  protected readonly takeawaysPending = signal(0);
  #takeawayPolls = 0;
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly message = signal<string | null>(null);
  protected readonly selectable = computed(() => (this.items() ?? []).filter((i) => this.canSelect(i)));
  protected readonly noveltyLabel = { high: 'Většina pro tebe nová', some: 'Část pro tebe nová', low: 'Většinu už znáš' } as const;
  protected readonly hideImage = hideImage;
  protected readonly time = formatTime;
  protected readonly views = views;
  protected readonly ago = ago;

  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.#clearTimer());
    void this.load();
  }

  /** Vybrat jde jen video bez hotové a bez běžící analýzy. */
  protected canSelect(item: TodayItem): boolean {
    return !item.analyzed && item.lastRunStatus !== 'queued' && item.lastRunStatus !== 'running';
  }

  protected setHours(hours: number): void {
    this.#takeawayPolls = 0;
    this.hours.set(hours);
    this.items.set(null);
    this.selected.set(new Set());
    void this.load();
  }

  protected toggle(id: string): void {
    const next = new Set(this.selected());
    if (!next.delete(id)) next.add(id);
    this.selected.set(next);
  }

  protected toggleAll(): void {
    const all = this.selectable().map((i) => i.videoId);
    this.selected.set(this.selected().size === all.length ? new Set() : new Set(all));
  }

  protected async analyzeSelected(): Promise<void> {
    const ids = [...this.selected()];
    this.busy.set(true);
    this.message.set(null);
    let failed = 0;
    for (const id of ids) {
      try {
        await this.#api.analyze(id);
        this.#api.recordActivity({ kind: 'today_pick' });
      } catch (error) {
        failed++;
        this.error.set(errorMessage(error));
      }
    }
    this.busy.set(false);
    this.selected.set(new Set());
    const started = ids.length - failed;
    if (started > 0) this.message.set(`Analýza spuštěna u ${started} ${started === 1 ? 'videa' : 'videí'}. Stránka se sama obnoví.`);
    await this.load();
  }

  protected async load(): Promise<void> {
    this.#clearTimer();
    const hours = this.hours();
    try {
      const res = await this.#api.today(hours);
      if (this.hours() !== hours) return;
      this.items.set(res.items);
      this.musicSkipped.set(res.musicSkipped);
      this.takeawaysPending.set(res.takeawaysPending);
      this.analyzerConfigured.set(res.analyzerConfigured);
      if (!res.analyzerConfigured) this.error.set('Analýza není nastavená: server nemá GEMINI_API_KEY.');
      const analyzing = res.items.some((i) => i.lastRunStatus === 'queued' || i.lastRunStatus === 'running');
      // Věty z popisu vznikají na pozadí (dávka ~ několik sekund); ptát se nejvýš 10× za otevření.
      const reading = res.takeawaysPending > 0 && this.#takeawayPolls++ < 10;
      if (analyzing || reading) this.#timer = setTimeout(() => void this.load(), POLL_MS);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
