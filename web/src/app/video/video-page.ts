import { PersonalNotes } from './personal-notes';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../core/api.service';
import { StatusBadge } from '../core/status-badge';
import { GoalButton } from '../goals/goal-button';
import { formatDuration, formatNumber, formatTime, hideImage } from '../core/format';
import type { NoveltyResponse, Segment, SegmentCorrection, SegmentNoveltyKind, SimilarVideo, VideoDetail } from '../core/api.types';

const POLL_MS = 2000;

interface Draft {
  start: number;
  end: number;
  topic: string;
  insight: string;
  visualEvidence: string;
}

@Component({
  selector: 'app-video-page',
  imports: [DatePipe, FormsModule, RouterLink, StatusBadge, GoalButton, PersonalNotes],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a routerLink="/" class="back small">← Knihovna</a>

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (detail(); as d) {
      <header class="head">
        @if (d.video.thumbnailUrl) {
          <img class="thumb" [src]="d.video.thumbnailUrl" alt="" (error)="hideImage($event)" />
        }
        <div>
          <h1>{{ d.video.title ?? d.video.youtubeId }}</h1>
          <p class="muted small">
            @if (d.video.channelUrl) {
              <a class="channel" [href]="d.video.channelUrl" target="_blank" rel="noopener noreferrer">{{ d.video.channelName ?? 'Kanál' }}</a>
            } @else {
              {{ d.video.channelName ?? 'Neznámý autor' }}
            } ·
            <a [href]="d.video.url" target="_blank" rel="noopener noreferrer">Otevřít na YouTube</a>
          </p>
          <app-goal-button class="goal-btn" [videoId]="d.video.id" />
        </div>
      </header>

      <app-personal-notes [youtubeId]="d.video.youtubeId" [initialFavorite]="d.favorite" [initialNotes]="d.myNotes" />

      @if (latest(); as run) {
        <section class="run" aria-label="Poslední analýza">
          <div class="run-head">
            <app-status-badge [status]="run.status" />
            @if (run.status === 'failed') {
              <button class="btn" type="button" (click)="analyze()" [disabled]="busy()">Zkusit znovu</button>
            }
          </div>
          <dl>
            <div><dt>Model</dt><dd class="mono">{{ run.model }}@if (run.modelVersion && run.modelVersion !== run.model) { ({{ run.modelVersion }}) }</dd></div>
            <div><dt>Zadání</dt><dd class="mono">{{ run.promptVersion }}</dd></div>
            <div><dt>Doba běhu</dt><dd>{{ duration(run.durationMs) }}</dd></div>
            <div><dt>Tokeny</dt><dd>{{ num(run.usage?.totalTokens) }} <span class="muted">(video {{ num(run.usage?.videoTokens) }})</span></dd></div>
            <div><dt>Spuštěno</dt><dd>{{ run.createdAt | date: 'd. M. y H:mm:ss' }}</dd></div>
            @if (run.providerState) { <div><dt>Stav poskytovatele</dt><dd class="mono">{{ run.providerState }}</dd></div> }
          </dl>
          @if (run.error) {
            <div class="notice error">
              <strong class="mono">{{ run.error.code }}</strong> — {{ run.error.message }}
              @if (run.validationIssues.length > 1) {
                <ul>
                  @for (issue of run.validationIssues; track $index) {
                    <li><span class="mono">{{ issue.path }}</span>: {{ issue.message }}</li>
                  }
                </ul>
              }
            </div>
          }
          @if (run.status === 'queued' || run.status === 'running') {
            <p class="muted small">Analýza běží. Stránka se sama obnoví.</p>
          }
        </section>
      } @else {
        <section class="run pending" aria-label="Analýza">
          <div>
            <p><strong>Video zatím není analyzované.</strong></p>
            <p class="muted small">Analýza pošle video modelu a rozdělí ho na segmenty s časem. U desetiminutového videa to trvá zhruba půl minuty a stojí řádově desítky tisíc tokenů.</p>
          </div>
          <button class="btn btn-primary" type="button" (click)="analyze()" [disabled]="busy()">
            {{ busy() ? 'Spouštím…' : 'Analyzovat' }}
          </button>
        </section>
      }

      @if (d.note; as n) {
        <section class="note" aria-labelledby="note-title">
          <h2 id="note-title">Zápisek</h2>
          <p class="note-summary">{{ n.summary }}</p>
          <h3>Hlavní myšlenky</h3>
          <ul>
            @for (item of n.takeaways; track $index) {
              <li>{{ item.text }} @if (item.url) { <a class="t mono" [href]="item.url" target="_blank" rel="noopener noreferrer">▶ {{ time(item.startS!) }}</a> }</li>
            }
          </ul>
          @if (n.actions.length > 0) {
            <h3>Vyzkoušej</h3>
            <ul class="actions">
              @for (item of n.actions; track $index) {
                <li>{{ item.text }} @if (item.url) { <a class="t mono" [href]="item.url" target="_blank" rel="noopener noreferrer">▶ {{ time(item.startS!) }}</a> }</li>
              }
            </ul>
          }
          @if (n.facts.length > 0) {
            <h3>Fakta a čísla</h3>
            <ul>
              @for (item of n.facts; track $index) {
                <li>{{ item.text }} @if (item.url) { <a class="t mono" [href]="item.url" target="_blank" rel="noopener noreferrer">▶ {{ time(item.startS!) }}</a> }</li>
              }
            </ul>
          }
          @if (n.terms.length > 0) {
            <h3>Pojmy</h3>
            <dl class="terms">
              @for (t of n.terms; track t.term) {
                <dt>{{ t.term }}</dt>
                <dd>{{ t.explanation }}</dd>
              }
            </dl>
          }
          <p class="muted small">Zápisek vytvořil model {{ n.source === 'segments' ? 'z uložených segmentů' : 'při analýze videa' }}; před citací si pasáž pusť.</p>
        </section>
      }

      @if (d.segments.length > 0) {
        <h2>Segmenty <span class="muted">· {{ d.segments.length }}</span></h2>
        @if (currentRunIsNotLatest()) {
          <p class="muted small">Zobrazena poslední úspěšná analýza.</p>
        }
        @if (noveltySummary(); as ns) {
          <p class="novelty-summary" [class]="'lvl-' + ns.level">
            <strong>{{ noveltyLabel[ns.level] }}</strong>
            <span class="muted small">· {{ ns.counts.new }} nové · {{ ns.counts.related }} rozšiřuje · {{ ns.counts.known }} už znáš</span>
          </p>
        }
        <ol class="segments">
          @for (s of d.segments; track s.id) {
            <li class="segment">
              @if (editing() === s.id && draft(); as dr) {
                <form class="edit" (ngSubmit)="save(s)">
                  <div class="times">
                    <label>Začátek (s)<input type="number" min="0" step="1" name="start" [(ngModel)]="dr.start" /></label>
                    <label>Konec (s)<input type="number" min="1" step="1" name="end" [(ngModel)]="dr.end" /></label>
                  </div>
                  <label>Téma<input type="text" name="topic" [(ngModel)]="dr.topic" /></label>
                  <label>Poznatek<textarea name="insight" rows="3" [(ngModel)]="dr.insight"></textarea></label>
                  <label>Obraz<textarea name="visual" rows="2" [(ngModel)]="dr.visualEvidence"></textarea></label>
                  <div class="actions">
                    <button class="btn btn-primary" type="submit" [disabled]="busy()">Uložit opravu</button>
                    <button class="btn" type="button" (click)="cancelEdit()">Zrušit</button>
                  </div>
                </form>
              } @else {
                <div class="seg-head">
                  <a class="time mono" [href]="s.url" target="_blank" rel="noopener noreferrer"
                     [attr.aria-label]="'Přehrát od ' + time(s.startS)">▶ {{ time(s.startS) }}–{{ time(s.endS) }}</a>
                  <span class="topic">{{ s.topic }}</span>
                  @if (s.corrected) { <span class="tag" title="Ručně opraveno">opraveno</span> }
                  <button class="link small" type="button" (click)="startEdit(s)">Upravit</button>
                </div>
                @if (novelty().get(s.id); as nv) {
                  <p class="nv small" [class]="'nv-' + nv.kind">
                    <span class="nv-kind">{{ kindLabel[nv.kind] }}</span>
                    @if (nv.kind !== 'new' && nv.nearest; as n) {
                      · znáš z <a [routerLink]="['/videos', n.videoId]">{{ n.title ?? 'jiného videa' }}</a>
                      <a class="mono" [href]="n.url" target="_blank" rel="noopener noreferrer">▶ {{ time(n.startS) }}</a>
                    }
                  </p>
                }
                <p class="insight">{{ s.insight }}</p>
                <p class="visual small muted"><span class="label">Obraz:</span> {{ s.visualEvidence }}</p>
                @if (s.original; as o) {
                  <details class="small muted">
                    <summary>Původní výstup modelu</summary>
                    <p class="mono">{{ time(o.startS) }}–{{ time(o.endS) }} · {{ o.topic }}</p>
                    <p>{{ o.insight }}</p>
                    <p>{{ o.visualEvidence }}</p>
                    <button class="link small" type="button" (click)="revert(s)">Vrátit původní hodnoty</button>
                  </details>
                }
              }
            </li>
          }
        </ol>
        <p class="muted small disclaimer">Segmenty vytvořil model z videa. Časy a popisy obrazu nejsou ověřené přehráním; před citací si pasáž pusť.</p>
      }

      @if (similar().length > 0) {
        <section class="similar" aria-labelledby="similar-title">
          <h2 id="similar-title">Podobná videa z knihovny</h2>
          <ul>
            @for (v of similar(); track v.videoId) {
              <li>
                <a [routerLink]="['/videos', v.videoId]" class="sim-title">{{ v.title ?? v.youtubeId }}</a>
                <div class="small muted">
                  @if (v.channelName) { {{ v.channelName }} · }
                  <a [href]="v.segment.url" target="_blank" rel="noopener noreferrer" class="mono">▶ {{ time(v.segment.startS) }}</a>
                  {{ v.segment.topic }}
                </div>
              </li>
            }
          </ul>
        </section>
      }

      @if (d.watches.length > 0) {
        <details class="history">
          <summary class="small">Zhlédnuto {{ d.watches.length }}× · naposledy {{ d.watches[0]!.watchedAt | date: 'd. M. y H:mm' }}</summary>
          <ul class="small muted">
            @for (w of d.watches; track w.watchedAt) {
              <li>{{ w.watchedAt | date: 'd. M. y H:mm' }}@if (w.product && w.product !== 'YouTube') { · {{ w.product }} }</li>
            }
          </ul>
        </details>
      }

      @if (d.runs.length > 1) {
        <details class="history">
          <summary class="small">Historie analýz ({{ d.runs.length }})</summary>
          <ul class="small">
            @for (r of d.runs; track r.id) {
              <li>
                <app-status-badge [status]="r.status" />
                <span class="muted">{{ r.createdAt | date: 'd. M. y H:mm' }} · {{ r.model }} · {{ r.promptVersion }}</span>
                @if (r.error) { <span class="mono"> · {{ r.error.code }}</span> }
              </li>
            }
          </ul>
        </details>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .note { margin: 1.5rem 0 2rem; padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); }
    .note h2 { margin: 0 0 0.5rem; font-size: 1.125rem; }
    .note h3 { margin: 1rem 0 0.25rem; font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .note-summary { margin: 0; font-size: 1.0625rem; }
    .note ul { margin: 0; padding-left: 1.25rem; }
    .note li { margin: 0.25rem 0; }
    .note .t { font-size: 0.75rem; text-decoration: none; color: var(--muted); white-space: nowrap; }
    .note .t:hover { color: var(--accent); }
    .note .terms { display: grid; grid-template-columns: max-content 1fr; gap: 0.25rem 0.75rem; margin: 0; }
    .note .terms dt { font-weight: 600; font-size: inherit; color: var(--fg); text-transform: none; letter-spacing: 0; }
    .note .terms dd { margin: 0; }
    .similar { margin: 2rem 0 1rem; }
    .similar h2 { font-size: 1rem; margin: 0 0 0.5rem; }
    .similar ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.625rem; }
    .sim-title { font-weight: 600; text-decoration: none; color: var(--fg); }
    .sim-title:hover { color: var(--accent); }
    .back { display: inline-block; margin-bottom: 1rem; color: var(--muted); text-decoration: none; }
    .back:hover { color: var(--fg); }
    .head { display: flex; gap: 1rem; align-items: flex-start; margin-bottom: 1.25rem; }
    .head .thumb { width: 160px; aspect-ratio: 16/9; object-fit: cover; border-radius: 8px; flex: none; }
    .head p { margin: 0; }
    .goal-btn { margin-top: 0.625rem; }
    .channel { color: inherit; }
    .run { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; }
    .run.pending { display: flex; gap: 1rem; align-items: center; justify-content: space-between; }
    .run.pending p { margin: 0 0 0.25rem; }
    .run-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; }
    dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 0.75rem 1rem; margin: 0; }
    dt { font-size: 0.75rem; color: var(--muted); }
    dd { margin: 0; font-size: 0.875rem; overflow-wrap: anywhere; }
    .run .notice { margin-top: 1rem; }
    .run .notice ul { margin: 0.5rem 0 0; padding-left: 1.25rem; }
    .segments { list-style: none; padding: 0; margin: 0; }
    .segment { padding: 1rem 0; border-top: 1px solid var(--border); }
    .seg-head { display: flex; align-items: baseline; gap: 0.75rem; flex-wrap: wrap; }
    .time { text-decoration: none; padding: 0.125rem 0.375rem; border-radius: 4px; background: var(--surface-2); color: var(--fg); }
    .time:hover { color: var(--accent); }
    .topic { font-weight: 600; }
    .tag { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--warn); }
    .insight { margin: 0.5rem 0 0.25rem; }
    .novelty-summary { margin: 0 0 0.75rem; padding: 0.5rem 0.75rem; border-radius: 8px; background: var(--surface-2); border-left: 3px solid var(--muted); }
    .novelty-summary.lvl-high { border-left-color: var(--ok); }
    .novelty-summary.lvl-some { border-left-color: var(--accent); }
    .novelty-summary.lvl-low { border-left-color: var(--warn); }
    .nv { margin: 0.375rem 0 0; color: var(--muted); }
    .nv a { color: inherit; }
    .nv-kind { font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.04em; font-weight: 600; }
    .nv-new .nv-kind { color: var(--ok); }
    .nv-related .nv-kind { color: var(--accent); }
    .nv-known .nv-kind { color: var(--warn); }
    .visual { margin: 0; }
    .label { font-weight: 500; }
    .link { margin-left: auto; background: none; border: 0; color: var(--muted); cursor: pointer; padding: 0; text-decoration: underline; }
    .link:hover { color: var(--fg); }
    details { margin-top: 0.5rem; }
    details p { margin: 0.25rem 0; }
    .edit { display: grid; gap: 0.625rem; }
    .edit label { display: grid; gap: 0.25rem; font-size: 0.8125rem; color: var(--muted); }
    .times { display: grid; grid-template-columns: 1fr 1fr; gap: 0.625rem; }
    .actions { display: flex; gap: 0.5rem; }
    .disclaimer { margin-top: 1rem; }
    .history { margin-top: 1.5rem; }
    .history ul { list-style: none; padding: 0; display: grid; gap: 0.375rem; }
    @media (max-width: 520px) {
      .run.pending { flex-direction: column; align-items: stretch; }
      .head { flex-direction: column; }
      .head .thumb { width: 100%; }
    }
  `,
})
export class VideoPage {
  readonly #api = inject(ApiService);
  readonly id = input.required<string>();

  protected readonly detail = signal<VideoDetail | null>(null);
  protected readonly similar = signal<SimilarVideo[]>([]);
  protected readonly noveltyResponse = signal<NoveltyResponse | null>(null);
  protected readonly novelty = computed(() => new Map((this.noveltyResponse()?.segments ?? []).map((s) => [s.segmentId, s])));
  /** Souhrn jen když je s čím srovnávat (aspoň jeden segment má dřívější protějšek). */
  protected readonly noveltySummary = computed(() => {
    const r = this.noveltyResponse();
    return r?.summary && r.segments.some((s) => s.nearest) ? r.summary : null;
  });
  protected readonly noveltyLabel = { high: 'Většina je pro tebe nová', some: 'Část je pro tebe nová', low: 'Většinu už znáš' } as const;
  protected readonly kindLabel: Record<SegmentNoveltyKind, string> = { new: 'nové', related: 'rozšiřuje', known: 'už znáš' };
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly editing = signal<string | null>(null);
  protected readonly draft = signal<Draft | null>(null);
  protected readonly latest = computed(() => this.detail()?.runs[0] ?? null);
  protected readonly currentRunIsNotLatest = computed(() => {
    const d = this.detail();
    return !!d && !!d.video.currentAnalysisRunId && d.runs[0]?.id !== d.video.currentAnalysisRunId;
  });

  protected readonly time = formatTime;
  protected readonly duration = formatDuration;
  protected readonly num = formatNumber;
  protected readonly hideImage = hideImage;

  #timer: ReturnType<typeof setTimeout> | null = null;
  #destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#clearTimer();
    });
    effect(() => {
      const id = this.id();
      this.detail.set(null);
      this.similar.set([]);
      this.noveltyResponse.set(null);
      void this.load(id);
    });
  }

  protected async load(id = this.id()): Promise<void> {
    this.#clearTimer();
    try {
      const detail = await this.#api.video(id);
      this.detail.set(detail);
      this.error.set(null);
      const status = detail.runs[0]?.status;
      if ((status === 'queued' || status === 'running') && !this.#destroyed) {
        this.#timer = setTimeout(() => void this.load(id), POLL_MS);
      } else if (detail.segments.length > 0) {
        void this.#loadSimilar(id);
      }
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  /** Podobná videa (embeddingy). Hned po analýze se embeddingy teprve počítají → jeden pozdější pokus. */
  async #loadSimilar(id: string, retry = true): Promise<void> {
    try {
      const res = await this.#api.similar(id);
      if (this.id() !== id) return;
      this.similar.set(res.items);
      void this.#api.novelty(id).then((n) => this.id() === id && this.noveltyResponse.set(n)).catch(() => undefined);
      if (res.enabled && res.items.length === 0 && retry && !this.#destroyed) {
        setTimeout(() => void this.#loadSimilar(id, false), 8000);
      }
    } catch {
      // Doplňková sekce; detail funguje i bez ní.
    }
  }

  protected async analyze(): Promise<void> {
    this.busy.set(true);
    try {
      await this.#api.analyze(this.id());
      await this.load();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected startEdit(s: Segment): void {
    this.editing.set(s.id);
    this.draft.set({ start: s.startS, end: s.endS, topic: s.topic, insight: s.insight, visualEvidence: s.visualEvidence });
  }

  protected cancelEdit(): void {
    this.editing.set(null);
    this.draft.set(null);
  }

  protected async save(s: Segment): Promise<void> {
    const d = this.draft();
    if (!d) return;
    const correction: SegmentCorrection = {};
    if (Number(d.start) !== s.startS) correction.start_s = Number(d.start);
    if (Number(d.end) !== s.endS) correction.end_s = Number(d.end);
    if (d.topic.trim() !== s.topic) correction.topic = d.topic.trim();
    if (d.insight.trim() !== s.insight) correction.insight = d.insight.trim();
    if (d.visualEvidence.trim() !== s.visualEvidence) correction.visual_evidence = d.visualEvidence.trim();
    if (Object.keys(correction).length === 0) return this.cancelEdit();

    await this.#updateSegment(() => this.#api.correctSegment(s.id, correction));
  }

  protected async revert(s: Segment): Promise<void> {
    await this.#updateSegment(() => this.#api.revertSegment(s.id));
  }

  async #updateSegment(call: () => Promise<Segment>): Promise<void> {
    this.busy.set(true);
    try {
      const updated = await call();
      this.detail.update((d) => (d ? { ...d, segments: d.segments.map((x) => (x.id === updated.id ? updated : x)) } : d));
      this.cancelEdit();
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
