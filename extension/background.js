import { loadSettings, serverFetch } from './settings.js';

// Klik na ikonku rozšíření otevře boční panel (místo vyskakovacího okna).
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// Po instalaci nebo aktualizaci Chrome do už otevřených záložek nový content script nevloží:
// bez toho by v nich nefungovalo přeskakování ani boční panel, dokud se stránka neobnoví.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'] });
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }).catch(() => {});
  }
});

const POLL_MS = 5000;
const POLL_MAX_MS = 20 * 60_000;
const HISTORY = 10;

const BADGE = {
  started: { text: '…', color: '#6b7280', title: 'Analyzuje se' },
  in_progress: { text: '…', color: '#6b7280', title: 'Analyzuje se' },
  succeeded: { text: '✓', color: '#2e9d5b', title: 'Analýza hotová' },
  failed: { text: '!', color: '#c2410c', title: 'Analýza selhala' },
  waiting: { text: '', color: '#6b7280', title: 'Uloženo; analýza po zhlédnutí poloviny' },
  skipped: { text: '', color: '#6b7280', title: 'Uloženo bez automatické analýzy' },
  limit_reached: { text: 'max', color: '#a16207', title: 'Denní limit analýz je vyčerpaný' },
  offline: { text: 'off', color: '#c2410c', title: 'Server Knowledge Engine neběží' },
};

async function setBadge(tabId, kind) {
  const badge = BADGE[kind];
  if (!badge || tabId === undefined) return;
  try {
    await chrome.action.setBadgeText({ tabId, text: badge.text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color });
    await chrome.action.setTitle({ tabId, title: `Knowledge Engine: ${badge.title}` });
  } catch {
    // Záložka mezitím zavřená.
  }
}

/** Posledních pár nahlášených videí pro boční panel. */
async function remember(entry) {
  const { recent = [] } = await chrome.storage.local.get('recent');
  const next = [entry, ...recent.filter((e) => e.youtubeId !== entry.youtubeId)].slice(0, HISTORY);
  await chrome.storage.local.set({ recent: next });
}

function statusOf(run) {
  if (!run) return null;
  if (run.status === 'succeeded') return 'succeeded';
  if (run.status === 'queued' || run.status === 'running') return 'in_progress';
  return 'failed';
}

async function report(payload, tabId) {
  const { serverUrl } = await loadSettings();
  let body;
  try {
    const res = await serverFetch(serverUrl, `/api/live/watch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  } catch (error) {
    await setBadge(tabId, 'offline');
    await remember({ youtubeId: payload.url.slice(-11), title: payload.title, state: 'offline', error: String(error.message ?? error), at: Date.now() });
    return;
  }

  const entry = {
    youtubeId: body.video.youtubeId,
    videoId: body.video.id,
    title: body.video.title ?? payload.title,
    analysis: body.analysis,
    state: statusOf(body.run) ?? body.analysis,
    limit: `${body.autoRunsLast24h}/${body.dailyLimit}`,
    at: Date.now(),
  };
  await remember(entry);
  await setBadge(tabId, entry.state);
  if (entry.state === 'in_progress') await poll(serverUrl, entry, tabId);
}

/**
 * Čeká na dokončení analýzy, aby ikonka ukázala ✓. Když ho Chrome přesto ukončí, stav
 * v bočním panelu dorovná sidepanel.js (refreshStale) dotazem na server.
 */
async function poll(serverUrl, entry, tabId) {
  const deadline = Date.now() + POLL_MAX_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    // Volání API rozšíření prodlouží život service workeru (samotný fetch ani časovač ne).
    await chrome.runtime.getPlatformInfo();
    try {
      const res = await serverFetch(serverUrl, `/api/videos/${entry.videoId}`);
      if (!res.ok) return;
      const detail = await res.json();
      const state = statusOf(detail.runs?.[0]);
      if (state && state !== 'in_progress') {
        await remember({ ...entry, state, segments: detail.segments?.length ?? 0 });
        await setBadge(tabId, state);
        return;
      }
    } catch {
      return;
    }
  }
}

/**
 * Průběh sledování: uloží se a server podle něj spustí analýzu (až po zhlédnutí poloviny,
 * jen u témat učení). Když se analýza spustí, ukáže se odznak a čeká se na výsledek.
 */
async function progress(payload, tabId) {
  const { serverUrl } = await loadSettings();
  let body;
  try {
    const res = await serverFetch(serverUrl, `/api/live/progress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    body = await res.json();
  } catch {
    return; // Server neběží: průběh se prostě nezapočítá.
  }
  if (!body?.analysis || !body.videoId) return;
  const { recent = [] } = await chrome.storage.local.get('recent');
  const previous = recent.find((e) => e.videoId === body.videoId) ?? {};
  const state = statusOf(body.run) ?? body.analysis;
  if (previous.state === state) return;
  const entry = {
    ...previous,
    youtubeId: previous.youtubeId ?? payload.url.slice(-11),
    videoId: body.videoId,
    analysis: body.analysis,
    state,
    limit: `${body.autoRunsLast24h}/${body.dailyLimit}`,
    at: Date.now(),
  };
  await remember(entry);
  await setBadge(tabId, state);
  if (state === 'in_progress') await poll(serverUrl, entry, tabId);
}

/**
 * Ruční analýza z okna rozšíření: plná analýza (obraz po vteřině), stejně jako tlačítko
 * v aplikaci. Hotovou analýzu server znovu použije a nic nestojí.
 */
async function analyze(payload, tabId) {
  const { serverUrl } = await loadSettings();
  const { recent = [] } = await chrome.storage.local.get('recent');
  const previous = recent.find((e) => e.youtubeId === payload.youtubeId) ?? {};
  await remember({ ...previous, youtubeId: payload.youtubeId, title: previous.title ?? payload.title, state: 'requesting', at: Date.now() });
  let body;
  try {
    const res = await serverFetch(serverUrl, `/api/imports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: payload.url }),
    });
    body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  } catch (error) {
    const offline = error instanceof TypeError; // fetch neprošel = server neběží
    await remember({ ...previous, youtubeId: payload.youtubeId, title: previous.title ?? payload.title, state: offline ? 'offline' : 'failed', error: String(error.message ?? error), at: Date.now() });
    await setBadge(tabId, offline ? 'offline' : 'failed');
    return;
  }
  const entry = {
    ...previous,
    youtubeId: body.video.youtubeId,
    videoId: body.video.id,
    title: body.video.title ?? previous.title ?? payload.title,
    analysis: 'manual',
    state: statusOf(body.run) ?? 'in_progress',
    at: Date.now(),
  };
  await remember(entry);
  await setBadge(tabId, entry.state);
  if (entry.state === 'in_progress') await poll(serverUrl, entry, tabId);
}

/**
 * Náhled videa pro přeskakování na stránce YouTube. Jen čte uložený (nic nestojí);
 * content script na localhost sám nemůže (CORS stránky YouTube), background ano.
 */
async function preview(youtubeId) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(youtubeId ?? '')) return null;
  const { serverUrl } = await loadSettings();
  try {
    const res = await serverFetch(serverUrl, `/api/previews/${youtubeId}`);
    if (!res.ok) return null;
    return (await res.json()).preview ?? null;
  } catch {
    return null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'preview') {
    void preview(message.youtubeId).then(reply);
    return true; // odpověď přijde asynchronně
  }
  if (message?.type === 'analyze' && message.payload?.url) void analyze(message.payload, message.tabId ?? sender.tab?.id);
  if (message?.type === 'watch' && message.payload?.url) void report(message.payload, sender.tab?.id);
  if (message?.type === 'progress' && message.payload?.url) void progress(message.payload, sender.tab?.id);
});
