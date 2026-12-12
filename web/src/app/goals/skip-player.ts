import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, input, output, signal, viewChild } from '@angular/core';
import { formatTime } from '../core/format';

interface Skip {
  startS: number;
  endS: number;
  label: string;
}

/** Minimum z YouTube IFrame API, které přehrávač potřebuje. */
interface YtPlayer {
  getCurrentTime(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  destroy(): void;
}
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, options: Record<string, unknown>) => YtPlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiReady: Promise<void> | null = null;
/** Načte YouTube IFrame API jednou pro celou aplikaci. */
function loadYouTubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  apiReady ??= new Promise<void>((resolve) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    document.head.appendChild(script);
  });
  return apiReady;
}

/**
 * Přehrávač v aplikaci: začne tam, kde začíná podstata, a části k přeskočení (úvod, sponzor,
 * odbočky, závěr) sám jednou přeskočí; když se k nim uživatel vrátí, nechá je hrát. Odkaz na YouTube to neumí – ten zná jen čas začátku.
 */
@Component({
  selector: 'app-skip-player',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="frame"><div #host></div></div>
    <p class="status small muted" aria-live="polite">
      @if (lastSkipped(); as s) { ⏭ Přeskočeno: {{ s }} } @else if (skips().length > 0) { Přeskočím {{ skips().length }} {{ skips().length === 1 ? 'část' : skips().length < 5 ? 'části' : 'částí' }} bez obsahu. }
    </p>
  `,
  styles: `
    .frame { position: relative; aspect-ratio: 16 / 9; border-radius: var(--radius); overflow: hidden; background: #000; }
    .frame :is(div, iframe) { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
    .status { margin: 0.375rem 0 0; min-height: 1.25rem; }
  `,
})
export class SkipPlayer {
  readonly youtubeId = input.required<string>();
  readonly startS = input(0);
  readonly skips = input<Skip[]>([]);
  /** Přehrávání začalo (pro započtení kroku k cíli). */
  readonly started = output<void>();

  protected readonly lastSkipped = signal<string | null>(null);
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  #player: YtPlayer | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #startedEmitted = false;
  #destroyed = false;
  /** Části, které už jednou přeskočeny byly: když se k nim uživatel sám vrátí, nechat ho. */
  readonly #done = new Set<Skip>();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      if (this.#timer) clearInterval(this.#timer);
      this.#player?.destroy();
    });
    afterNextRender(() => void this.#init());
  }

  async #init(): Promise<void> {
    await loadYouTubeApi();
    // Mezitím zavřeno (zpět, jiný bod videa): nevytvářet přehrávač ani časovač, který by už nikdo nezastavil.
    if (this.#destroyed) return;
    // Uživatel si sám vybral bod uvnitř přeskakované části → tu nepřeskakovat.
    for (const s of this.skips()) if (this.startS() >= s.startS && this.startS() < s.endS) this.#done.add(s);
    this.#player = new window.YT!.Player(this.host().nativeElement, {
      videoId: this.youtubeId(),
      playerVars: { start: Math.floor(this.startS()), autoplay: 1, rel: 0, playsinline: 1 },
      events: {
        onStateChange: (e: { data: number }) => {
          if (e.data === 1 && !this.#startedEmitted) {
            this.#startedEmitted = true;
            this.started.emit();
          }
        },
      },
    });
    // Hlídat čas: vstup do přeskakované části → skok na její konec.
    this.#timer = setInterval(() => {
      const t = this.#player?.getCurrentTime?.();
      if (typeof t !== 'number') return;
      const skip = this.skips().find((s) => !this.#done.has(s) && t >= s.startS && t < s.endS - 0.5);
      if (skip) {
        this.#done.add(skip);
        this.#player!.seekTo(skip.endS, true);
        this.lastSkipped.set(`${skip.label} (${formatTime(skip.startS)}–${formatTime(skip.endS)})`);
      }
    }, 400);
  }
}
