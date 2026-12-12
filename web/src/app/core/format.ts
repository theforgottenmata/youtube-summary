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

/** Stáří videa: „dnes“, „před 3 dny“, „před 2 měs.“. */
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

/** Počet zhlédnutí zkráceně: „1,2 mil.“, „850 tis.“. */
export function views(n: number | null): string {
  if (n === null) return '';
  // Od 999 500 už „1,0 mil.“ (jinak by vyšlo „1000 tis.“).
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1).replace('.', ',')} mil.`;
  if (n >= 1000) return `${Math.round(n / 1000)} tis.`;
  return String(n);
}
