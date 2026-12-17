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

/**
 * Server na tomto počítači (http://127.0.0.1…) nebo dostupný zvenku přes HTTPS
 * (např. Tailscale Funnel). K cizí HTTPS adrese si rozšíření vyžádá oprávnění při uložení.
 */
export function normalizeServerUrl(value) {
  try {
    const url = new URL(String(value).trim());
    const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (!local && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isLocalServer(serverUrl) {
  return new URL(serverUrl).protocol === 'http:';
}

/**
 * Požadavek na server s tokenem relace (server s heslem `APP_PASSWORD`). Token je jen
 * v úložišti tohoto prohlížeče (`storage.local`), heslo se neukládá vůbec.
 */
export async function serverFetch(serverUrl, path, init = {}) {
  const { authToken } = await chrome.storage.local.get('authToken');
  const headers = new Headers(init.headers ?? {});
  if (authToken) headers.set('authorization', `Bearer ${authToken}`);
  return fetch(`${serverUrl}${path}`, { ...init, headers });
}
