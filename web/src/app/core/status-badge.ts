import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { STATUS_LABEL } from './format';
import type { RunStatus } from './api.types';

@Component({
  selector: 'app-status-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="badge" [attr.data-status]="status() ?? 'none'">{{ label() }}</span>`,
  styles: `
    .badge {
      display: inline-flex; align-items: center; gap: 0.375rem;
      font-size: 0.75rem; font-weight: 500; padding: 0.125rem 0.5rem; border-radius: 999px;
      border: 1px solid var(--border); color: var(--muted); white-space: nowrap;
    }
    .badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    [data-status='succeeded'] { color: var(--ok); }
    [data-status='failed'] { color: var(--err); }
    [data-status='running'], [data-status='queued'] { color: var(--warn); }
    [data-status='running']::before { animation: pulse 1.2s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: 0.3; } }
  `,
})
export class StatusBadge {
  readonly status = input<RunStatus | null>(null);
  protected readonly label = computed(() => {
    const s = this.status();
    return s ? (STATUS_LABEL[s] ?? s) : 'Bez analýzy';
  });
}
