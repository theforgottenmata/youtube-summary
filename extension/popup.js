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

renderRecent((await chrome.storage.local.get('recent')).recent);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recent) renderRecent(changes.recent.newValue);
});
void checkServer();
