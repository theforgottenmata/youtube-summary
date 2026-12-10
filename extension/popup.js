import { DEFAULTS, loadSettings, normalizeServerUrl } from './settings.js';

const LABEL = {
  succeeded: ['Analýza hotová', 'ok'],
  in_progress: ['Analyzuje se…', 'muted'],
  started: ['Analyzuje se…', 'muted'],
  failed: ['Analýza selhala', 'bad'],
  waiting: ['Uloženo · analýza po zhlédnutí poloviny (nebo 10 min)', 'muted'],
  skipped: ['Uloženo bez analýzy (zábava, Shorts nebo moc dlouhé) · ručně jde vždy', 'muted'],
  limit_reached: ['Denní limit vyčerpaný – uloženo bez analýzy', 'warn'],
  disabled: ['Uloženo – analýzu vybereš večer na stránce Dnes', 'ok'],
  not_configured: ['Server nemá GEMINI_API_KEY', 'warn'],
  requesting: ['Spouštím analýzu…', 'muted'],
  offline: ['Server neběží', 'bad'],
};

const settings = await loadSettings();

async function checkServer() {
  const el = document.getElementById('server-state');
  try {
    const res = await fetch(`${settings.serverUrl}/api/health`);
    el.textContent = res.ok ? 'server běží' : `chyba ${res.status}`;
    el.className = `pill ${res.ok ? 'ok' : 'bad'}`;
  } catch {
    el.textContent = 'server neběží';
    el.className = 'pill bad';
  }
}

function renderRecent(recent) {
  const list = document.getElementById('recent');
  if (!recent?.length) return;
  list.replaceChildren(
    ...recent.map((entry) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.textContent = entry.title || entry.youtubeId;
      a.href = entry.videoId ? `${settings.serverUrl}/videos/${entry.videoId}` : `https://www.youtube.com/watch?v=${entry.youtubeId}`;
      a.target = '_blank';
      const [text, cls] = LABEL[entry.state] ?? [entry.state, 'muted'];
      const meta = document.createElement('div');
      meta.className = `small ${cls}`;
      meta.textContent = text + (entry.segments ? ` · ${entry.segments} segmentů` : '') + (entry.limit ? ` · dnes ${entry.limit}` : '');
      li.append(a, meta);
      return li;
    }),
  );
}

const form = document.getElementById('settings');
form.enabled.checked = settings.enabled;
form.includeShorts.checked = settings.includeShorts;
form.thresholdSeconds.value = settings.thresholdSeconds;
form.serverUrl.value = settings.serverUrl;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const serverUrl = normalizeServerUrl(form.serverUrl.value);
  const saved = document.getElementById('saved');
  if (!serverUrl) {
    saved.textContent = 'Server musí být http://127.0.0.1:… nebo http://localhost:…';
    return;
  }
  const threshold = Number(form.thresholdSeconds.value);
  await chrome.storage.sync.set({
    enabled: form.enabled.checked,
    includeShorts: form.includeShorts.checked,
    thresholdSeconds: Number.isFinite(threshold) && threshold >= 5 ? Math.round(threshold) : DEFAULTS.thresholdSeconds,
    serverUrl,
  });
  Object.assign(settings, { serverUrl });
  saved.textContent = 'Uloženo.';
  void checkServer();
});

/** YouTube ID z adresy aktuální záložky (watch, shorts, youtu.be); jinak null. */
function youtubeIdOf(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.slice(1, 12) || null;
    if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(shorts|live)\/([A-Za-z0-9_-]{11})/);
    return m ? m[2] : null;
  } catch {
    return null;
  }
}

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const currentId = tab?.url ? youtubeIdOf(tab.url) : null;
const currentTitle = (tab?.title ?? '').replace(/ - YouTube$/, '');

/** Sekce „Toto video“: stav analýzy aktuálního videa a tlačítko. */
function renderCurrent(recent) {
  if (!currentId) return;
  document.getElementById('current').hidden = false;
  const entry = (recent ?? []).find((e) => e.youtubeId === currentId);
  document.getElementById('current-title').textContent = entry?.title || currentTitle || currentId;
  const state = entry?.state;
  const [text, cls] = state ? (LABEL[state] ?? [state, 'muted']) : ['Zatím neanalyzováno', 'muted'];
  const stateEl = document.getElementById('current-state');
  stateEl.textContent = text;
  stateEl.className = `small ${cls}`;
  const button = document.getElementById('analyze');
  const busy = state === 'in_progress' || state === 'started' || state === 'requesting';
  button.disabled = busy || state === 'succeeded';
  button.textContent = state === 'succeeded' ? 'Analyzováno' : busy ? 'Analyzuje se…' : state === 'failed' ? 'Zkusit znovu' : 'Analyzovat toto video';
  const open = document.getElementById('open');
  open.hidden = !entry?.videoId;
  if (entry?.videoId) open.href = `${settings.serverUrl}/videos/${entry.videoId}`;
}

document.getElementById('analyze').addEventListener('click', () => {
  if (!currentId) return;
  // Analýzu pošle background: běží dál, i když se okno zavře.
  void chrome.runtime.sendMessage({
    type: 'analyze',
    payload: { url: `https://www.youtube.com/watch?v=${currentId}`, youtubeId: currentId, title: currentTitle },
    tabId: tab?.id,
  });
  const button = document.getElementById('analyze');
  button.disabled = true;
  button.textContent = 'Spouštím…';
});

const initial = (await chrome.storage.local.get('recent')).recent;
renderRecent(initial);
renderCurrent(initial);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recent) {
    renderRecent(changes.recent.newValue);
    renderCurrent(changes.recent.newValue);
  }
});
void checkServer();
