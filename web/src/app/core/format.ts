/** 75 → „1:15“, 3725 → „1:02:05“. */
export function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function formatNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : new Intl.NumberFormat('cs-CZ').format(value);
}

export const STATUS_LABEL: Record<string, string> = {
  queued: 'Ve frontě',
  running: 'Analyzuje se',
  succeeded: 'Hotovo',
  failed: 'Chyba',
};

/** Náhled, který se nenačte (odstraněné video, blokovaná síť), se skryje místo ikony rozbitého obrázku. */
export function hideImage(event: Event): void {
  (event.target as HTMLImageElement).hidden = true;
}
