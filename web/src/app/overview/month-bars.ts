import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

/** „2025-03“ → „březen 2025“. */
export function monthLabel(key: string): string {
  const [y, m] = key.split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/**
 * Sloupce zhlédnutí po měsících: jedna řada, jedna barva, popisek při najetí.
 * Měřítko je vlastní pro každý graf (ukazuje tvar zájmu v čase); maximum je napsané.
 */
@Component({
  selector: 'app-month-bars',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wrap" [style.height.px]="height()">
      <svg [attr.viewBox]="'0 0 ' + width + ' ' + height()" preserveAspectRatio="none" role="img" [attr.aria-label]="ariaLabel()">
        <line class="base" x1="0" [attr.x2]="width" [attr.y1]="height() - 0.5" [attr.y2]="height() - 0.5" />
        @for (bar of bars(); track bar.key) {
          @if (bar.h > 0) {
            <rect class="bar" [class.dim]="hover() !== null && hover() !== $index" [attr.x]="bar.x" [attr.y]="height() - bar.h" [attr.width]="bar.w" [attr.height]="bar.h" rx="1.5" />
          }
          <rect class="hit" [attr.x]="bar.x - gap / 2" y="0" [attr.width]="bar.w + gap" [attr.height]="height()"
                (mouseenter)="hover.set($index)" (mouseleave)="hover.set(null)" />
        }
      </svg>
      @if (hovered(); as h) {
        <div class="tip" [style.left.%]="h.left">{{ h.label }}: <b>{{ h.value }}</b></div>
      }
    </div>
    @if (axis()) {
      <div class="axis small muted">
        <span>{{ first() }}</span>
        <span>nejvíc {{ max() }} za měsíc</span>
        <span>{{ last() }}</span>
      </div>
    }
  `,
  styles: `
    :host { display: block; }
    .wrap { position: relative; }
    svg { display: block; width: 100%; height: 100%; overflow: visible; }
    .bar { fill: var(--accent); }
    .bar.dim { opacity: 0.45; }
    .base { stroke: var(--border); stroke-width: 1; vector-effect: non-scaling-stroke; }
    .hit { fill: transparent; }
    .tip {
      position: absolute; bottom: calc(100% + 4px); transform: translateX(-50%); white-space: nowrap; pointer-events: none;
      padding: 0.25rem 0.5rem; border-radius: 6px; font-size: 0.75rem; z-index: 2;
      background: var(--fg); color: var(--bg);
    }
    .axis { display: flex; justify-content: space-between; margin-top: 0.25rem; font-size: 0.6875rem; }
  `,
})
export class MonthBars {
  readonly months = input.required<string[]>();
  readonly values = input.required<number[]>();
  readonly height = input(40);
  readonly axis = input(false);
  /** Zobrazit jen posledních N měsíců (0 = vše). */
  readonly last = computed(() => monthLabel(this.#window().months.at(-1) ?? ''));
  readonly tail = input(0);

  protected readonly width = 1000;
  protected readonly gap = 2;
  protected readonly hover = signal<number | null>(null);

  readonly #window = computed(() => {
    const n = this.tail();
    const months = this.months();
    const values = this.values();
    return n > 0 && months.length > n ? { months: months.slice(-n), values: values.slice(-n) } : { months, values };
  });
  protected readonly max = computed(() => Math.max(0, ...this.#window().values));
  protected readonly first = computed(() => monthLabel(this.#window().months[0] ?? ''));
  protected readonly bars = computed(() => {
    const { months, values } = this.#window();
    const slot = this.width / Math.max(1, months.length);
    const max = this.max() || 1;
    return months.map((key, i) => ({
      key,
      x: i * slot + this.gap / 2,
      w: Math.max(1, slot - this.gap),
      h: values[i]! > 0 ? Math.max(2, (values[i]! / max) * (this.height() - 2)) : 0,
    }));
  });
  protected readonly hovered = computed(() => {
    const i = this.hover();
    if (i === null) return null;
    const { months, values } = this.#window();
    return { label: monthLabel(months[i]!), value: values[i]!, left: ((i + 0.5) / months.length) * 100 };
  });
  protected readonly ariaLabel = computed(() => {
    const { months, values } = this.#window();
    const total = values.reduce((a, b) => a + b, 0);
    return `Zhlédnutí po měsících od ${monthLabel(months[0] ?? '')} do ${monthLabel(months.at(-1) ?? '')}, celkem ${total}, nejvíc ${this.max()} za měsíc.`;
  });
}
