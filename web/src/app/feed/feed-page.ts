import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber, formatTime, hideImage } from '../core/format';
import type { FeedItem, FeedSettings, FeedState, Intent, OverviewTopicSummary as OverviewTopic } from '../core/api.types';

/** „před 3 dny“ apod. */
export function ago(date: string | null, now = Date.now()): string {
  if (!date) return '';
  const days = Math.floor((now - new Date(date).getTime()) / 86_400_000);
  if (days < 1) return 'dnes';
  if (days === 1) return 'včera';
  if (days < 7) return `před ${days} dny`;
  if (days < 30) return `před ${Math.round(days / 7)} týd.`;
  if (days < 365) return `před ${Math.round(days / 30)} měs.`;
  return `před ${Math.round(days / 365)} r.`;
}

export function views(n: number | null): string {
  if (n === null) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',')} mil.`;
  if (n >= 1000) return `${Math.round(n / 1000)} tis.`;
  return String(n);
}

@Component({
  selector: 'app-feed-page',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="eyebrow">Doporučení</span>
    <h1>Pro tebe</h1>

    <form class="intent" (ngSubmit)="find()">
      <label for="wish">Na co máš teď chuť?</label>
      <div class="intent-row">
        <input id="wish" name="wish" type="text" [(ngModel)]="wish" maxlength="300"
               placeholder="např. něco, co mě inspiruje začít natáčet, mám 20 minut" />
        <button class="btn btn-primary" type="submit" [disabled]="wish().trim().length < 3 || finding()">
          {{ finding() ? 'Hledám…' : 'Najdi mi video' }}
        </button>
      </div>
      @if (recent().length > 0 && !intent()) {
        <div class="recent small">
          <span class="muted">Naposledy:</span>
          @for (r of recent().slice(0, 4); track r.id) {
            <button type="button" class="chip" (click)="intent.set(r)">{{ r.request }}</button>
          }
        </div>
      }
    </form>

    @if (intentError(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (intent(); as it) {
      <section class="picks" aria-labelledby="picks-title">
        <div class="picks-head">
          <h2 id="picks-title">{{ it.request }}</h2>
          <button type="button" class="close" (click)="intent.set(null)" aria-label="Zavřít výsledky">×</button>
        </div>
        <p class="muted small">{{ it.summary }}</p>
        @if (it.picks.length === 0) {
          <p>{{ it.note ?? 'Nic jsem nenašel.' }}</p>
        }
        <ol>
          @for (p of it.picks; track p.youtubeId) {
            <li class="pick">
              <a class="thumb" [href]="p.url" target="_blank" rel="noopener noreferrer" (click)="opened(p.itemId)">
                <img [src]="p.thumbnailUrl" alt="" loading="lazy" (error)="hide($event)" />
                @if (p.durationS) { <span class="dur mono">{{ time(p.durationS) }}</span> }
              </a>
              <div>
                <a class="title" [href]="p.url" target="_blank" rel="noopener noreferrer" (click)="opened(p.itemId)">{{ p.title }}</a>
                <div class="meta small muted">{{ p.channelName }} · {{ views(p.viewCount) }} zhlédnutí · {{ ago(p.publishedAt) }}</div>
                <p class="why">{{ p.reason }}</p>
              </div>
            </li>
          }
        </ol>
        @if (it.note && it.picks.length > 0) { <p class="muted small">{{ it.note }}</p> }
      </section>
    }

    @if (error(); as e) {
      <p class="notice error" role="alert">{{ e }}</p>
    }

    @if (state(); as s) {
      @if (!s.configured.youtube) {
        <div class="notice">
          <p><b>Feed potřebuje klíč YouTube Data API.</b> Je zdarma (10 000 jednotek denně, feed spotřebuje desítky).</p>
          <ol class="small">
            <li>V <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener noreferrer">Google Cloud Console</a> zapni „YouTube Data API v3“ (ve stejném projektu jako Gemini, nebo v novém).</li>
            <li>V části Credentials vytvoř API key a omez ho na YouTube Data API v3.</li>
            <li>Přidej do <code>server/.env</code> řádek <code>YOUTUBE_API_KEY=…</code> a restartuj server.</li>
          </ol>
        </div>
      } @else {
        <div class="bar small muted">
          <span>
            @if (s.running) { Hledám nová videa… }
            @else if (s.refreshedAt) { Nová videa zkontrolována {{ ago(s.refreshedAt) }} · {{ s.total }} kandidátů }
            @else { Feed ještě nebyl sestaven. }
          </span>
          <button class="link" type="button" (click)="refresh()" [disabled]="refreshing() || s.running">{{ refreshing() ? 'Obnovuji…' : 'Obnovit' }}</button>
        </div>
        @if (s.lastError) { <p class="notice error" role="alert">{{ s.lastError }}</p> }

        <div class="mix" role="group" aria-label="Poměr učení a zábavy">
          <span class="small muted">Učení / zábava</span>
          @for (m of mixes; track m.share) {
            <button type="button" class="chip" [class.on]="near(s.learnShare, m.share)" [attr.aria-pressed]="near(s.learnShare, m.share)"
              [disabled]="savingMix()" (click)="setMix(m.share)" [title]="m.title">{{ m.label }}</button>
          }
          @if (s.learnShare > 0 && s.learningAvailable < 10) {
            <span class="small muted">{{ s.running ? 'Hledám vzdělávací videa…' : 'Vzdělávacích videí je zatím málo, další se dohledají při obnově.' }}</span>
          }
        </div>

        <details class="learning" (toggle)="learningToggled($event)">
          <summary class="small">Co je pro mě učení</summary>
          @if (learningError()) { <p class="notice error" role="alert">{{ learningError() }}</p> }
          <div class="learning-body">
            <section>
              <h3 class="small">Témata z Přehledu</h3>
              @if (topics() === null) { <p class="small muted">Načítám…</p> }
              @else if (topics()!.length === 0) { <p class="small muted">Přehled zatím nemá témata.</p> }
              <ul class="kinds">
                @for (t of topics() ?? []; track t.id) {
                  <li>
                    <span class="kind-label">{{ t.label }} <span class="muted">{{ pct(t.share) }}</span></span>
                    <span class="seg" role="group" [attr.aria-label]="'Druh tématu ' + t.label">
                      <button type="button" class="chip" [class.on]="t.kind === 'learn'" [attr.aria-pressed]="t.kind === 'learn'" [disabled]="busy()" (click)="setKind(t, 'learn')">učení</button>
                      <button type="button" class="chip" [class.on]="t.kind === 'fun'" [attr.aria-pressed]="t.kind === 'fun'" [disabled]="busy()" (click)="setKind(t, 'fun')">zábava</button>
                    </span>
                    <span class="small muted origin">{{ t.kindManual ? 'tvoje volba' : t.kind ? 'odhad modelu' : 'nezařazeno' }}</span>
                  </li>
                }
              </ul>
            </section>
            <section>
              <h3 class="small">Co se chci učit</h3>
              <p class="small muted">I věci, které zatím nesleduješ. Feed k nim hledá videa a počítá je jako učení.</p>
              <div class="recent">
                @for (g of goals(); track g.id) {
                  <span class="chip on goal">{{ g.label }}
                    <button type="button" class="x" [disabled]="busy()" (click)="deleteGoal(g.id)" [attr.aria-label]="'Odebrat ' + g.label">×</button>
                  </span>
                }
              </div>
              <form class="intent-row goal-form" (submit)="addGoal(); $event.preventDefault()">
                <input type="text" name="goal" maxlength="80" placeholder="Téma nebo dovednost, kterou se chceš naučit" aria-label="Co se chceš učit"
                  [ngModel]="goalText()" (ngModelChange)="goalText.set($event)" />
                <button type="submit" [disabled]="busy() || goalText().trim().length < 2">Přidat</button>
              </form>
            </section>
          </div>
        </details>

        @if (s.items.length === 0 && !s.running) {
          <p class="muted">Zatím žádná videa. Dej „Obnovit“: feed vezme nová videa od kanálů, které sleduješ, výsledky hledání pro vzdělávací témata a doporučení z Objevuj.</p>
        }

        <ul class="grid">
          @for (v of s.items; track v.id) {
            <li class="card" [class.seen]="v.status === 'opened'">
              <a class="thumb" [href]="v.url" target="_blank" rel="noopener noreferrer" (click)="opened(v.id)">
                <img [src]="v.thumbnailUrl" alt="" loading="lazy" (error)="hide($event)" />
                @if (v.durationS) { <span class="dur mono">{{ time(v.durationS) }}</span> }
              </a>
              <a class="title" [href]="v.url" target="_blank" rel="noopener noreferrer" (click)="opened(v.id)">{{ v.title }}</a>
              <div class="meta small muted">{{ v.channelName }} · {{ views(v.viewCount) }} zhlédnutí · {{ ago(v.publishedAt) }}</div>
              @if (v.reasons.length > 0 || v.learning) {
                <div class="reasons">
                  @if (v.learning) { <span class="reason learn" title="Video ze vzdělávacího tématu (poměr nastavíš nahoře)">učení</span> }
                  @for (r of v.reasons; track r) { <span class="reason">{{ r }}</span> }
                </div>
              }
              <div class="actions">
                <button type="button" class="act" [class.on]="v.status === 'liked'" (click)="like(v)"
                        [attr.aria-pressed]="v.status === 'liked'" title="Líbí se mi: víc takových">👍</button>
                <button type="button" class="act" (click)="act(v, 'dismiss')" title="Nezajímá mě: méně takových">👎</button>
                @if (v.channelId) {
                  <button type="button" class="act text small" (click)="act(v, 'block-channel')" title="Už nikdy nic od tohoto kanálu">Skrýt kanál</button>
                }
              </div>
            </li>
          }
        </ul>
        <p class="muted small foot">Pořadí: tvoje témata, kanály, které sleduješ a dokoukáváš (z rozšíření), čerstvost a kvalita; aspoň každé třetí video je z vzdělávacích témat. 👍 a 👎 pořadí hned upraví.</p>
      }
    } @else if (!error()) {
      <p class="muted">Načítám…</p>
    }
  `,
  styles: `
    .intent { display: grid; gap: 0.375rem; margin-bottom: 1.25rem; }
    .intent label { font-weight: 600; }
    .intent-row { display: flex; gap: 0.5rem; }
    .intent-row input { flex: 1; min-width: 0; }
    .recent { display: flex; gap: 0.375rem; align-items: center; flex-wrap: wrap; }
    .chip { font: inherit; font-size: 0.8125rem; padding: 0.25rem 0.7rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface); color: var(--fg); cursor: pointer; max-width: 22rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip:hover { border-color: var(--accent); }
    .mix { display: flex; gap: 0.375rem; align-items: center; flex-wrap: wrap; margin: 0 0 1rem; }
    .learning { margin: -0.5rem 0 1rem; }
    .learning summary { cursor: pointer; color: var(--accent); width: fit-content; }
    .learning-body { display: grid; gap: 1rem; margin-top: 0.75rem; padding: 1.25rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow); }
    .learning h3 { margin: 0 0 0.375rem; }
    .kinds { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.25rem; }
    .kinds li { display: grid; grid-template-columns: 1fr auto 7rem; gap: 0.5rem; align-items: center; }
    .kind-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .seg { display: inline-flex; gap: 0.25rem; }
    .origin { text-align: right; }
    .goal { display: inline-flex; gap: 0.25rem; align-items: center; cursor: default; }
    .x { background: none; border: 0; padding: 0 0.125rem; color: inherit; cursor: pointer; font: inherit; }
    .goal-form { margin-top: 0.5rem; max-width: 32rem; }
    @media (max-width: 600px) { .kinds li { grid-template-columns: 1fr auto; } .origin { display: none; } }
    .chip.on { border-color: var(--fg); background: var(--fg); color: var(--bg); }
    .picks { margin-bottom: 2.5rem; padding: 1.5rem; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--shadow-lg); }
    .picks-head { display: flex; justify-content: space-between; gap: 1rem; align-items: start; }
    .picks h2 { margin: 0; font-size: 1.0625rem; }
    .picks > p { margin: 0.25rem 0 0.75rem; }
    .close { background: none; border: 0; font-size: 1.25rem; line-height: 1; cursor: pointer; color: var(--muted); }
    .picks ol { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.875rem; }
    .pick { display: grid; grid-template-columns: 180px 1fr; gap: 0.875rem; align-items: start; }
    .why { margin: 0.375rem 0 0; }
    .thumb { position: relative; display: block; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; background: var(--surface-2); box-shadow: var(--shadow-sm); }
    .thumb img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 300ms var(--ease); }
    .thumb:hover img { transform: scale(1.04); }
    .dur { position: absolute; right: 4px; bottom: 4px; padding: 0 0.25rem; border-radius: 4px; font-size: 0.6875rem; background: rgb(0 0 0 / 0.75); color: #fff; }
    .title { font-weight: 600; color: var(--fg); text-decoration: none; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .title:hover { color: var(--accent); }
    .meta { margin-top: 0.125rem; }
    .bar { display: flex; justify-content: space-between; gap: 1rem; margin-bottom: 0.75rem; }
    .link { background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; font: inherit; }
    .grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 1.25rem 1rem; }
    .card { display: grid; gap: 0.375rem; align-content: start; }
    .card.seen { opacity: 0.6; }
    .reasons { display: flex; flex-wrap: wrap; gap: 0.25rem; }
    .reason { font-size: 0.6875rem; padding: 0.05rem 0.5rem; border-radius: 999px; background: var(--surface-2); color: var(--muted); }
    .reason.learn { color: var(--ok); background: color-mix(in srgb, var(--ok) 12%, transparent); }
    .actions { display: flex; gap: 0.25rem; align-items: center; }
    .act { font: inherit; background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 0.125rem 0.5rem; cursor: pointer; color: var(--muted); }
    .act:hover { border-color: var(--accent); color: var(--fg); }
    .act.text { font-size: 0.8125rem; padding: 0.1875rem 0.5rem; }
    .act.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 15%, transparent); }
    .foot { margin-top: 1.5rem; }
    .notice ol { margin: 0.5rem 0 0; padding-left: 1.25rem; }
    .notice p { margin: 0; }
    @media (max-width: 640px) {
      .intent-row { flex-direction: column; }
      .pick { grid-template-columns: 120px 1fr; }
    }
  `,
})
export class FeedPage {
  readonly #api = inject(ApiService);
  protected readonly state = signal<FeedState | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly refreshing = signal(false);
  protected readonly savingMix = signal(false);
  protected readonly topics = signal<OverviewTopic[] | null>(null);
  protected readonly goals = signal<FeedSettings['goals']>([]);
  protected readonly goalText = signal('');
  protected readonly busy = signal(false);
  protected readonly learningError = signal<string | null>(null);
  #learningLoaded = false;
  protected readonly mixes = [
    { share: 0, label: 'Jen zábava', title: 'Žádná vzdělávací videa a žádné hledání návodů' },
    { share: 0.33, label: '⅓ učení', title: 'Aspoň každé třetí video vzdělávací (výchozí)' },
    { share: 0.5, label: '50 / 50', title: 'Střídavě učení a zábava' },
    { share: 0.7, label: '70 % učení', title: 'Hlavně učení, občas zábava' },
    { share: 1, label: 'Jen učení', title: 'Jen videa ze vzdělávacích témat' },
  ];
  protected readonly wish = signal('');
  protected readonly finding = signal(false);
  protected readonly intent = signal<Intent | null>(null);
  protected readonly intentError = signal<string | null>(null);
  protected readonly recent = signal<Intent[]>([]);
  protected readonly time = formatTime;
  protected readonly num = formatNumber;
  protected readonly ago = ago;
  protected readonly views = views;
  protected readonly hide = hideImage;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    void this.#load();
    void this.#api.intents().then((r) => this.recent.set(r.items)).catch(() => {});
    inject(DestroyRef).onDestroy(() => this.#timer && clearTimeout(this.#timer));
  }

  protected async find(): Promise<void> {
    const request = this.wish().trim();
    if (request.length < 3) return;
    this.finding.set(true);
    this.intentError.set(null);
    try {
      const { intent } = await this.#api.findVideo(request);
      this.intent.set(intent);
      this.recent.update((r) => [intent, ...r.filter((x) => x.id !== intent.id)].slice(0, 10));
    } catch (error) {
      this.intentError.set(errorMessage(error));
    } finally {
      this.finding.set(false);
    }
  }

  protected pct(share: number): string {
    return `${Math.round(share * 100)} %`;
  }

  protected learningToggled(event: Event): void {
    if (!(event.target as HTMLDetailsElement).open || this.#learningLoaded) return;
    this.#learningLoaded = true;
    void this.#learning(async () => {
      const [overview, settings] = await Promise.all([this.#api.overview(), this.#api.feedSettings()]);
      this.topics.set(overview.topics);
      this.goals.set(settings.goals);
    }).then(() => {
      if (this.learningError()) this.#learningLoaded = false;
    });
  }

  protected setKind(topic: OverviewTopic, kind: 'learn' | 'fun'): Promise<void> {
    if (topic.kind === kind && topic.kindManual) return Promise.resolve();
    return this.#learning(async () => {
      this.topics.set((await this.#api.setTopicKind(topic.id, kind)).topics);
      await this.#load();
    });
  }

  protected addGoal(): Promise<void> {
    const label = this.goalText().trim();
    if (label.length < 2) return Promise.resolve();
    return this.#learning(async () => {
      this.goals.set((await this.#api.addLearningGoal(label)).goals);
      this.goalText.set('');
      await this.#load();
    });
  }

  protected deleteGoal(id: string): Promise<void> {
    return this.#learning(async () => {
      this.goals.set((await this.#api.deleteLearningGoal(id)).goals);
      await this.#load();
    });
  }

  async #learning(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.learningError.set(null);
    try {
      await action();
    } catch (error) {
      this.learningError.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  protected near(a: number, b: number): boolean {
    return Math.abs(a - b) < 0.02;
  }

  protected async setMix(share: number): Promise<void> {
    this.savingMix.set(true);
    this.error.set(null);
    try {
      const { feed } = await this.#api.saveFeedSettings(share);
      this.state.set(feed);
      if (feed.running) this.#timer = setTimeout(() => void this.#load(), 3000);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.savingMix.set(false);
    }
  }

  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    this.error.set(null);
    try {
      this.state.set((await this.#api.refreshFeed()).feed);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.refreshing.set(false);
    }
  }

  protected opened(id: string | null): void {
    if (!id) return;
    void this.#api.feedAction(id, 'open').catch(() => {});
    this.#patch(id, (v) => (v.status === 'liked' ? v : { ...v, status: 'opened' }));
  }

  protected async like(v: FeedItem): Promise<void> {
    const on = v.status === 'liked';
    this.#patch(v.id, (x) => ({ ...x, status: on ? 'opened' : 'liked' }));
    await this.#run(() => this.#api.feedAction(v.id, on ? 'unlike' : 'like'));
  }

  protected async act(v: FeedItem, action: 'dismiss' | 'block-channel'): Promise<void> {
    // Hned skrýt; pořadí ostatních se přepočítá na serveru.
    this.state.update((s) =>
      s ? { ...s, items: s.items.filter((x) => x.id !== v.id && (action !== 'block-channel' || x.channelId !== v.channelId)) } : s,
    );
    await this.#run(() => this.#api.feedAction(v.id, action));
  }

  async #run(call: () => Promise<unknown>): Promise<void> {
    try {
      await call();
      this.state.set(await this.#api.feed());
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }

  #patch(id: string, fn: (v: FeedItem) => FeedItem): void {
    this.state.update((s) => (s ? { ...s, items: s.items.map((x) => (x.id === id ? fn(x) : x)) } : s));
  }

  async #load(): Promise<void> {
    try {
      const s = await this.#api.feed();
      this.state.set(s);
      this.error.set(null);
      if (s.running) this.#timer = setTimeout(() => void this.#load(), 3000);
    } catch (error) {
      this.error.set(errorMessage(error));
    }
  }
}
