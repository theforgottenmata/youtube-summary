// Společné výchozí nastavení (načítá ho background i boční panel).
export const DEFAULTS = {
  serverUrl: 'http://127.0.0.1:3000',
  /** Po kolika sekundách skutečného přehrávání se video nahlásí (u krátkých videí nejvýš polovina délky). */
  thresholdSeconds: 30,
  includeShorts: false,
  enabled: true,
  /** Přeskakovat v přehrávači YouTube úvod, sponzora a závěr (z náhledu). */
  autoSkip: true,
};

export async function loadSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.sync.get(Object.keys(DEFAULTS))) };
}

/** Jen adresy na tomto počítači: rozšíření nemá oprávnění nikam jinam. */
export function normalizeServerUrl(value) {
  try {
    const url = new URL(String(value).trim());
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}
