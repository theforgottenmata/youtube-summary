import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ApiService, errorMessage } from '../core/api.service';
import { formatNumber } from '../core/format';
import type { HistoryImport } from '../core/api.types';

@Component({
  selector: 'app-history-import',
  imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="box" [class.prominent]="prominent()" aria-labelledby="history-title">
      <div class="head">
        <div>
          <h2 id="history-title">Import historie z Google Takeout</h2>
          <p class="muted small">
            Načte zhlédnutá videa s datem. Nic se neanalyzuje automaticky; analýzu spustíš u videí, která tě zajímají.
          </p>
        </div>
        <label class="btn" [class.btn-primary]="prominent()" [class.disabled]="uploading()">
          {{ uploading() ? 'Nahrávám…' : 'Vybrat soubor' }}
          <input type="file" accept=".json,.html,application/json,text/html" class="sr-only" (change)="onFile($event)" [disabled]="uploading()" />
        </label>
      </div>

      <details [open]="prominent()">
        <summary class="small">Jak export získat</summary>
        <ol class="small steps">
          <li>Otevři <a href="https://takeout.google.com/" target="_blank" rel="noopener noreferrer">takeout.google.com</a> a klikni na „Zrušit výběr“.</li>
          <li>Zaškrtni jen <strong>YouTube a YouTube Music</strong>.</li>
          <li>V „Jsou zahrnuta všechna data z YouTube“ zruš výběr a nech jen <strong>historie</strong>.</li>
          <li>Další krok: odkaz e-mailem, exportovat jednou, typ <span class="mono">.zip</span> → „Vytvořit export“.</li>
          <li>Export stáhni a rozbal. Historie je ve složce <span class="mono">Takeout/YouTube a YouTube Music/historie</span>. Nahraj soubor s historií sledování (<span class="mono">historie-sledování.html</span>, případně <span class="mono">.json</span>), ne historii vyhledávání.</li>
        </ol>
        <p class="muted small">Soubor zůstává na tvém serveru. Opakovaný import stejného exportu nic nezdvojí.</p>
      </details>

      @if (error(); as e) {
        <p class="notice error" role="alert">{{ e }}</p>
      }
      @if (result(); as r) {
        <div class="notice" role="status">
          <strong>Hotovo.</strong>
          {{ num(r.eventsCreated) }} nových zhlédnutí, {{ num(r.videosNew) }} nových videí v knihovně.
          @if (r.eventsDuplicate > 0) { {{ num(r.eventsDuplicate) }} zhlédnutí už bylo uložených. }
          @if (r.firstWatchedAt && r.lastWatchedAt) {
            <br /><span class="muted">Období {{ r.firstWatchedAt | date: 'd. M. y' }} – {{ r.lastWatchedAt | date: 'd. M. y' }}.</span>
          }
          @if (r.skippedRemoved + r.skippedAds + r.skippedInvalid > 0) {
            <br /><span class="muted">Přeskočeno: {{ num(r.skippedRemoved) }} odstraněných nebo soukromých videí, {{ num(r.skippedAds) }} reklam, {{ num(r.skippedInvalid) }} jiných záznamů.</span>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .box { border: 1px solid var(--border); border-radius: var(--radius); padding: 1rem; margin: 1.5rem 0; }
    .box.prominent { border-style: dashed; padding: 1.25rem; }
    .head { display: flex; gap: 1rem; align-items: flex-start; justify-content: space-between; }
    h2 { margin: 0 0 0.25rem; }
    .head p { margin: 0; max-width: 56ch; }
    label.btn { flex: none; }
    label.disabled { opacity: 0.5; pointer-events: none; }
    details { margin-top: 0.75rem; }
    summary { cursor: pointer; color: var(--muted); }
    .steps { margin: 0.5rem 0; padding-left: 1.25rem; display: grid; gap: 0.25rem; }
    .notice { margin: 0.75rem 0 0; }
    @media (max-width: 520px) {
      .head { flex-direction: column; align-items: stretch; }
    }
  `,
})
export class HistoryImportPanel {
  readonly #api = inject(ApiService);
  readonly prominent = input(false);
  readonly imported = output<HistoryImport>();

  protected readonly uploading = signal(false);
  protected readonly result = signal<HistoryImport | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly num = formatNumber;

  protected async onFile(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file) return;
    this.uploading.set(true);
    this.error.set(null);
    this.result.set(null);
    try {
      const result = await this.#api.importHistory(file);
      this.result.set(result);
      this.imported.emit(result);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.uploading.set(false);
    }
  }
}
