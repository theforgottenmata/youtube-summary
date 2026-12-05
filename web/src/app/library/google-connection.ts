import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ApiService, errorMessage } from '../core/api.service';
import type { GoogleStatus } from '../core/api.types';

const REASONS: Record<string, string> = {
  access_denied: 'Přístup jsi na stránce Google nepovolil.',
  INVALID_STATE: 'Přihlášení vypršelo. Zkus se připojit znovu.',
  NO_REFRESH_TOKEN: 'Google nevrátil dlouhodobý přístup. Odeber aplikaci v účtu Google (Zabezpečení → Aplikace třetích stran) a připoj se znovu.',
  SCOPE_DENIED: 'Na stránce Google nebyl povolen přístup k aktivitě na YouTube.',
};

/** Připojení účtu YouTube: průběžný import historie a automatická analýza nově zhlédnutých videí. */
@Component({
  selector: 'app-google-connection',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (status(); as s) {
      <section class="box" aria-labelledby="google-title">
        <div class="head">
          <div>
            <h2 id="google-title">Účet YouTube</h2>
            @if (!s.configured) {
              <p class="muted small">
                Připojení není nastavené: server potřebuje <span class="mono">GOOGLE_CLIENT_ID</span> a
                <span class="mono">GOOGLE_CLIENT_SECRET</span> (postup v README).
              </p>
            } @else if (!s.connected) {
              <p class="muted small">
                Po připojení se jednou denně načte nová historie sledování a nově zhlédnutá videa se rovnou analyzují
                (max. {{ s.dailyLimit }} denně). Stará historie se automaticky neanalyzuje.
              </p>
            } @else if (s.status === 'needs_reconnect') {
              <p class="small"><strong>Je potřeba se připojit znovu.</strong></p>
            } @else {
              <p class="small">
                <span class="dot" aria-hidden="true"></span> Připojeno. Analyzují se videa zhlédnutá od
                {{ s.analyzeFrom | date: 'd. M. y H:mm' }}, max. {{ s.dailyLimit }} za 24 h
                (teď {{ s.autoRunsLast24h }}/{{ s.dailyLimit }}, včetně živé analýzy z rozšíření).
              </p>
              <p class="muted small">
                @if (activeJob()) {
                  Google připravuje export historie (od {{ activeJob()!.createdAt | date: 'd. M. H:mm' }}); obvykle to trvá minuty až hodiny.
                } @else if (s.lastSyncAt) {
                  Poslední načtení {{ s.lastSyncAt | date: 'd. M. y H:mm' }}, další po {{ s.nextSyncAt | date: 'd. M. H:mm' }}.
                } @else {
                  Čeká se na první export.
                }
              </p>
            }
          </div>
          <div class="actions">
            @if (s.configured && (!s.connected || s.status === 'needs_reconnect')) {
              <a class="btn btn-primary" href="/api/google/connect">{{ s.connected ? 'Připojit znovu' : 'Připojit YouTube' }}</a>
            }
            @if (s.connected && s.status === 'connected') {
              <button type="button" class="btn" (click)="sync()" [disabled]="busy()">{{ busy() ? 'Kontroluji…' : 'Zkontrolovat teď' }}</button>
            }
            @if (s.connected) {
              <button type="button" class="btn btn-quiet" (click)="disconnect()" [disabled]="busy()">Odpojit</button>
            }
          </div>
        </div>

        @if (s.configured && !s.connected) {
          <p class="muted small hint">
            Na stránce souhlasu Google zvol přístup <strong>na 30 nebo 180 dní</strong>; jednorázový přístup načte historii jen jednou.
          </p>
        }
        @if (s.connected && s.analyzerConfigured === false) {
          <p class="notice">Automatická analýza neběží: server nemá <span class="mono">GEMINI_API_KEY</span>. Historie se načítá.</p>
        }
        @if (s.connected && s.lastError) {
          <p class="notice error" role="alert">{{ s.lastError }}</p>
        }
        @if (message(); as m) {
          <p class="notice" [class.error]="m.error" role="status">{{ m.text }}</p>
        }
      </section>
    }
  `,
  styles: `
    .box { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; margin: 1.5rem 0; }
    .head { display: flex; gap: 1rem; align-items: flex-start; justify-content: space-between; }
    h2 { margin: 0 0 0.25rem; }
    .head p { margin: 0 0 0.25rem; max-width: 60ch; }
    .actions { display: flex; gap: 0.5rem; flex: none; flex-wrap: wrap; justify-content: flex-end; }
    .btn-quiet { background: transparent; }
    .dot { display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 50%; background: #2e9d5b; margin-right: 0.25rem; }
    .hint { margin: 0.75rem 0 0; }
    .notice { margin: 0.75rem 0 0; }
    @media (max-width: 520px) {
      .head { flex-direction: column; align-items: stretch; }
      .actions { justify-content: flex-start; }
    }
  `,
})
export class GoogleConnectionPanel {
  readonly #api = inject(ApiService);
  /** Po načtení nové historie nebo spuštění analýz, aby se obnovila knihovna. */
  readonly changed = output<void>();

  protected readonly status = signal<GoogleStatus | null>(null);
  protected readonly busy = signal(false);
  protected readonly message = signal<{ text: string; error: boolean } | null>(null);
  protected readonly activeJob = computed(() => this.status()?.jobs?.find((j) => j.state === 'IN_PROGRESS') ?? null);

  constructor() {
    this.#readRedirectResult();
    void this.refresh();
    const timer = setInterval(() => void this.refresh(), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async refresh(): Promise<void> {
    try {
      const before = this.status();
      const next = await this.#api.googleStatus();
      this.status.set(next);
      if (before && (before.lastSyncAt !== next.lastSyncAt || before.autoRunsLast24h !== next.autoRunsLast24h)) {
        this.changed.emit();
      }
    } catch {
      // Stav připojení je doplňkový; knihovna funguje i bez něj.
    }
  }

  protected async sync(): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      this.status.set(await this.#api.googleSync());
      this.changed.emit();
    } catch (error) {
      this.message.set({ text: errorMessage(error), error: true });
    } finally {
      this.busy.set(false);
    }
  }

  protected async disconnect(): Promise<void> {
    if (!confirm('Odpojit účet YouTube? Načtená historie a analýzy zůstanou.')) return;
    this.busy.set(true);
    try {
      this.status.set(await this.#api.googleDisconnect());
      this.message.set({ text: 'Účet je odpojený a přístup aplikace v Google odvolaný.', error: false });
    } catch (error) {
      this.message.set({ text: errorMessage(error), error: true });
    } finally {
      this.busy.set(false);
    }
  }

  /** Server po návratu z Google přesměruje na `/?google=connected|error&reason=…`. */
  #readRedirectResult(): void {
    const params = new URLSearchParams(location.search);
    const result = params.get('google');
    if (!result) return;
    if (result === 'connected') {
      this.message.set({ text: 'Účet připojen. Google teď připravuje export historie; nová videa se začnou analyzovat po jeho načtení.', error: false });
    } else {
      const reason = params.get('reason') ?? '';
      this.message.set({ text: REASONS[reason] ?? `Připojení se nepovedlo (${reason}).`, error: true });
    }
    history.replaceState(null, '', location.pathname);
  }
}
