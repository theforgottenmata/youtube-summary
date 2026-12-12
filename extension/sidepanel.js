// Boční panel vedle YouTube: o čem video je (náhled), přínos, novost a stav analýzy.
// Klik na čas posune přehrávač YouTube v záložce; přeskakování dělá content.js.
import { DEFAULTS, loadSettings, normalizeServerUrl } from './settings.js';

const settings = await loadSettings();
const root = document.getElementById('root');

/** Záložka a video, které panel ukazuje. */
const view = { tabId: null, youtubeId: null, title: null, busy: false, error: null, token: 0, goalForm: null, goalError: null };

/** Malý pomocník na DOM (bez innerHTML: texty z modelu a YouTube se jen vkládají jako text). */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function fmt(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function views(n) {
  if (n === null || n === undefined) return null;
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1).replace('.', ',')} mil. zhlédnutí`;
  if (n >= 1000) return `${Math.round(n / 1000)} tis. zhlédnutí`;
  return `${n} zhlédnutí`;
}

function ago(date) {
  if (!date) return null;
  const days = Math.floor((Date.now() - new Date(date).getTime()) / 86_400_000);
  if (days < 1) return 'dnes';
  if (days === 1) return 'včera';
  if (days < 7) return `před ${days} dny`;
  if (days < 30) return `před ${Math.round(days / 7)} týd.`;
  if (days < 365) return `před ${Math.round(days / 30)} měs.`;
  return `před ${Math.round(days / 365)} r.`;
}

async function api(path, init) {
  const res = await fetch(`${settings.serverUrl}${path}`, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? `HTTP ${res.status}`), { code: body?.error?.code });
  return body;
}

function seek(seconds) {
  if (view.tabId === null) return;
  chrome.tabs.sendMessage(view.tabId, { type: 'seek', seconds }).catch(() => {});
}

function timeButton(seconds) {
  return seconds === null || seconds === undefined
    ? h('span')
    : h('button', { class: 'time', type: 'button', title: `Pustit od ${fmt(seconds)}`, onclick: () => seek(seconds) }, fmt(seconds));
}

function pointList(points) {
  return h('ol', {}, points.map((p) => h('li', { class: 'point' }, timeButton(p.startS), h('span', {}, p.text))));
}

const NOVELTY = {
  high: ['Většinou nové', 'new'],
  some: ['Část nová', ''],
  low: ['Většinu znáš', 'known'],
};
const RUN = {
  queued: ['Analýza ve frontě', ''],
  running: ['Analyzuje se…', ''],
  succeeded: ['Analyzováno', 'new'],
  failed: ['Analýza selhala', 'bad'],
};

/** Zeptá se content scriptu na video; undefined = v záložce žádný neběží. */
function ask(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: 'current' }).catch(() => undefined);
}

/** Aktuální video v aktivní záložce (zeptá se content scriptu na YouTube). */
async function detect() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  view.tabId = tab?.id ?? null;
  let current = null;
  if (view.tabId !== null) {
    current = await ask(view.tabId);
    if (current === undefined && /^https:\/\/(www|m)\.youtube\.com\//.test(tab.url ?? '')) {
      // Záložka YouTube bez skriptu (otevřená před aktualizací rozšíření): vložit a zeptat se znovu.
      await chrome.scripting.executeScript({ target: { tabId: view.tabId }, files: ['content.js'] }).catch(() => {});
      current = await ask(view.tabId);
    }
  }
  show(current?.youtubeId ?? null, current?.title ?? null);
}

function show(youtubeId, title) {
  if (youtubeId === view.youtubeId && youtubeId !== null) return;
  view.youtubeId = youtubeId;
  view.title = title;
  view.error = null;
  view.goalForm = null;
  view.goalError = null;
  void render();
}

async function render() {
  const token = ++view.token;
  const id = view.youtubeId;
  if (!id) {
    root.replaceChildren(
      h('p', { class: 'muted' }, 'Otevři video na YouTube. Tady uvidíš, o čem je, a v přehrávači se přeskočí úvod, sponzor a závěr.'),
    );
    return;
  }
  let state;
  let preview;
  try {
    [state, preview] = await Promise.all([api(`/api/youtube/${id}`), api(`/api/previews/${id}`)]);
  } catch (error) {
    if (token !== view.token) return;
    const offline = error instanceof TypeError;
    root.replaceChildren(
      h('h1', {}, view.title ?? id),
      h('p', { class: 'notice error' }, offline ? `Server Knowledge Engine neběží (${settings.serverUrl}).` : error.message),
      h('div', { class: 'actions' }, h('button', { class: 'secondary', type: 'button', onclick: () => void render() }, 'Zkusit znovu')),
    );
    return;
  }
  if (token !== view.token) return; // mezitím jiné video
  root.replaceChildren(...content(id, state, preview));
}

function content(id, state, previewState) {
  const v = previewState.video;
  const p = previewState.preview;
  const title = state.video?.title ?? v.title ?? view.title ?? id;
  const meta = [state.video?.channelName ?? v.channelName, views(v.viewCount), ago(v.publishedAt)].filter(Boolean).join(' · ');

  const chips = [];
  if (state.novelty) {
    const [text, cls] = NOVELTY[state.novelty.level] ?? [state.novelty.level, ''];
    chips.push(h('span', { class: `chip ${cls}`, title: 'Podle tvé knihovny' }, text));
  }
  if (state.run) {
    const [text, cls] = RUN[state.run.status] ?? [state.run.status, ''];
    chips.push(h('span', { class: `chip ${cls}` }, text));
  }
  if (p?.skips.length && settings.autoSkip) chips.push(h('span', { class: 'chip' }, `⏭ přeskočím ${p.skips.length}×`));

  const out = [h('h1', {}, title), meta ? h('p', { class: 'muted small' }, meta) : null, chips.length ? h('div', { class: 'chips' }, chips) : null];

  out.push(...goalSection(id, state, title));

  if (state.takeaway) {
    out.push(h('h2', {}, 'Přínos'), h('p', {}, state.takeaway.text));
    if (state.takeaway.points.length) out.push(pointList(state.takeaway.points));
  }

  out.push(h('h2', {}, 'O čem to je'));
  if (p) {
    out.push(h('p', { class: 'summary' }, p.summary));
    if (p.mainStartS > 0) {
      out.push(h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', onclick: () => seek(p.mainStartS) }, `▶ Od důležitého (${fmt(p.mainStartS)})`)));
    }
    if (p.points.length) out.push(h('h2', {}, 'Hlavní body'), pointList(p.points));
    if (p.terms.length) {
      out.push(h('h2', {}, 'Pojmy'), h('dl', {}, p.terms.flatMap((t) => [h('dt', {}, t.term), h('dd', {}, t.explanation)])));
    }
    if (p.skips.length) {
      out.push(
        h('h2', {}, 'Bez obsahu'),
        h('ul', {}, p.skips.map((s) => h('li', { class: 'skip' }, h('button', { class: 'time', type: 'button', onclick: () => seek(s.startS) }, `${fmt(s.startS)}–${fmt(s.endS)}`), h('span', {}, s.label)))),
      );
    }
    out.push(autoSkipToggle());
    out.push(h('p', { class: 'muted small' }, 'Přehled připravil model z řeči videa; před citací si pasáž pusť.'));
  } else if (!previewState.configured) {
    out.push(h('p', { class: 'notice' }, 'Náhled potřebuje GEMINI_API_KEY v prostředí serveru.'));
  } else {
    const cost = previewState.estimatedTokens ? ` (~${new Intl.NumberFormat('cs-CZ').format(previewState.estimatedTokens)} tokenů)` : '';
    out.push(
      h('p', { class: 'muted' }, previewState.needsConfirm
        ? `Video je dlouhé; přehled stojí víc${cost}.`
        : `Shrnutí, hlavní body s časy a části bez obsahu k přeskočení${cost}.`),
      h('div', { class: 'actions' }, h('button', { class: 'primary', type: 'button', disabled: view.busy, onclick: () => void createPreview(id) }, view.busy ? 'Poslouchám video…' : 'Připravit přehled')),
    );
  }
  if (view.error) out.push(h('p', { class: 'error small' }, view.error));

  if (state.note) {
    out.push(h('h2', {}, 'Zápisek z analýzy'), h('p', {}, state.note.summary));
    if (state.note.takeaways.length) out.push(pointList(state.note.takeaways));
  }

  const analyzed = state.run?.status === 'succeeded';
  const running = state.run?.status === 'queued' || state.run?.status === 'running';
  const appLink = state.video ? `${settings.serverUrl}/videos/${state.video.id}` : `${settings.serverUrl}/preview/${id}`;
  out.push(
    h('div', { class: 'actions' },
      analyzed ? null : h('button', { class: 'secondary', type: 'button', disabled: running, onclick: () => analyze(id, title) }, running ? 'Analyzuje se…' : 'Analyzovat celé video'),
      h('a', { href: appLink, target: '_blank' }, 'Otevřít v aplikaci'),
    ),
  );
  if (!analyzed) out.push(h('p', { class: 'muted small' }, 'Plná analýza (obraz po vteřině): zápisek, segmenty, otázky na opakování. Stojí kredity Gemini.'));
  return out;
}

/**
 * 🎯 K cíli: 👍 „zajímá mě k cíli“ = víc takových u cíle (stejné jako na stránce Cíle),
 * 👎 = takové ne. U videa z knihovny jde rovnou založit nový cíl.
 */
function goalSection(id, state, title) {
  const goals = state.goals ?? [];
  const out = [h('h2', {}, '🎯 K cíli')];
  if (goals.length === 0 && !state.video) {
    out.push(h('p', { class: 'muted small' }, 'Cíle si nastavíš v aplikaci na stránce Cíle.'));
    return out;
  }
  if (goals.length > 0) {
    out.push(
      h('ul', { class: 'goals' }, goals.map((g) =>
        h('li', { class: 'goal' },
          h('span', { class: 'goal-label' }, g.label),
          h('button', { type: 'button', class: `rate${g.value === 1 ? ' on' : ''}`, 'aria-pressed': String(g.value === 1), title: 'Zajímá mě – víc takových k tomuto cíli', onclick: () => void rateGoal(id, g, g.value === 1 ? 'clear' : 'like', title) }, '👍'),
          h('button', { type: 'button', class: `rate${g.value === -1 ? ' on' : ''}`, 'aria-pressed': String(g.value === -1), title: 'K tomuto cíli takové ne', onclick: () => void rateGoal(id, g, g.value === -1 ? 'clear' : 'dislike', title) }, '👎'),
        ))),
    );
  }
  if (state.video && goals.length < 20) {
    if (view.goalForm) {
      const input = h('input', { type: 'text', value: view.goalForm.label, maxlength: 80, 'aria-label': 'Název cíle', placeholder: view.goalForm.loading ? 'Navrhuji název…' : 'Čemu se chceš věnovat víc' });
      input.addEventListener('input', () => (view.goalForm.label = input.value));
      out.push(
        h('form', { class: 'goal-form', onsubmit: (e) => { e.preventDefault(); void addGoal(id, state.video.id, title); } },
          input,
          h('button', { type: 'submit', class: 'primary', disabled: view.goalForm.busy || view.goalForm.loading }, view.goalForm.busy ? 'Přidávám…' : 'Přidat cíl'),
          h('button', { type: 'button', class: 'secondary', onclick: () => { view.goalForm = null; void render(); } }, 'Zrušit'),
        ),
      );
    } else {
      out.push(h('button', { type: 'button', class: 'linkish', onclick: () => void openGoalForm(state.video.id) }, '＋ Nový cíl z tohoto videa'));
    }
  }
  if (view.goalError) out.push(h('p', { class: 'error small' }, view.goalError));
  return out;
}

async function rateGoal(id, goal, value, title) {
  view.goalError = null;
  try {
    await api(`/api/youtube/${id}/goals/${goal.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value, title }) });
  } catch (error) {
    view.goalError = error instanceof TypeError ? 'Server neběží.' : error.message;
  }
  if (view.youtubeId === id) void render();
}

/** Formulář nového cíle s názvem, který navrhne server (z videa). */
async function openGoalForm(videoId) {
  view.goalForm = { label: '', loading: true, busy: false };
  view.goalError = null;
  void render();
  try {
    const { label } = await api(`/api/goals/suggest?videoId=${encodeURIComponent(videoId)}`);
    if (view.goalForm && !view.goalForm.label) view.goalForm.label = label;
  } catch {
    // Bez návrhu: uživatel název napíše sám.
  }
  if (view.goalForm) view.goalForm.loading = false;
  void render();
}

async function addGoal(id, videoId, title) {
  const label = view.goalForm?.label.trim() ?? '';
  if (label.length < 2) {
    view.goalError = 'Napiš, čemu se chceš věnovat (aspoň 2 znaky).';
    return void render();
  }
  view.goalForm.busy = true;
  view.goalError = null;
  void render();
  try {
    // Nový cíl z videa má nejvyšší váhu (uživatel ho zakládá právě teď) a video je jeho první 👍.
    await api('/api/goals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label, videoId, weight: 3 }) });
    const state = await api(`/api/youtube/${id}`);
    const goal = state.goals?.find((g) => g.label === label);
    if (goal) await api(`/api/youtube/${id}/goals/${goal.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: 'like', title }) });
    view.goalForm = null;
  } catch (error) {
    view.goalError = error instanceof TypeError ? 'Server neběží.' : error.message;
    if (view.goalForm) view.goalForm.busy = false;
  }
  if (view.youtubeId === id) void render();
}

function autoSkipToggle() {
  const input = h('input', { type: 'checkbox', checked: settings.autoSkip });
  input.addEventListener('change', async () => {
    settings.autoSkip = input.checked;
    await chrome.storage.sync.set({ autoSkip: input.checked }); // content.js si změnu přečte sám
    void render();
  });
  return h('label', { class: 'toggle small' }, input, 'Přeskakovat v přehrávači');
}

async function createPreview(id) {
  view.busy = true;
  view.error = null;
  void render();
  try {
    await api(`/api/previews/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
    if (view.tabId !== null) chrome.tabs.sendMessage(view.tabId, { type: 'skips-updated' }).catch(() => {});
  } catch (error) {
    view.error = error instanceof TypeError ? 'Server neběží.' : error.message;
  } finally {
    view.busy = false;
    if (view.youtubeId === id) void render();
  }
}

function analyze(id, title) {
  // Analýzu hlídá background (běží dál i po zavření panelu); stav se vrátí přes storage.
  void chrome.runtime.sendMessage({
    type: 'analyze',
    payload: { url: `https://www.youtube.com/watch?v=${id}`, youtubeId: id, title },
    tabId: view.tabId ?? undefined,
  });
  setTimeout(() => void render(), 1500);
}

// Přepnutí záložky, jiné video ve stejné záložce, doběhlá analýza.
chrome.tabs.onActivated.addListener(() => void detect());
chrome.windows?.onFocusChanged?.addListener(() => void detect());
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'video-changed' && sender.tab?.id === view.tabId) show(message.youtubeId, null);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recent && view.youtubeId) {
    const entry = changes.recent.newValue?.find((e) => e.youtubeId === view.youtubeId);
    const before = changes.recent.oldValue?.find((e) => e.youtubeId === view.youtubeId);
    if (entry && entry.state !== before?.state) void render();
  }
  if (area === 'sync' && changes.serverUrl) {
    settings.serverUrl = changes.serverUrl.newValue;
    void checkServer();
    void render();
  }
});

// --- stav serveru, naposledy sledovaná videa, nastavení (dřív v okně rozšíření) ------------

const LABEL = {
  succeeded: ['Analýza hotová', 'ok'],
  in_progress: ['Analyzuje se…', 'muted'],
  started: ['Analyzuje se…', 'muted'],
  failed: ['Analýza selhala', 'bad'],
  waiting: ['Uloženo · analýza po zhlédnutí poloviny (nebo 10 min)', 'muted'],
  skipped: ['Uloženo bez analýzy (zábava, Shorts nebo moc dlouhé)', 'muted'],
  limit_reached: ['Denní limit vyčerpaný – uloženo bez analýzy', 'warn'],
  disabled: ['Uloženo – analýzu vybereš večer na stránce Dnes', 'muted'],
  not_configured: ['Server nemá GEMINI_API_KEY', 'warn'],
  requesting: ['Spouštím analýzu…', 'muted'],
  offline: ['Server neběží', 'bad'],
};
const BUSY = new Set(['in_progress', 'started', 'requesting']);
const REQUEST_STALE_MS = 60_000;

async function checkServer() {
  const el = document.getElementById('server-state');
  try {
    const res = await fetch(`${settings.serverUrl}/api/health`);
    el.textContent = res.ok ? 'server běží' : `chyba ${res.status}`;
    el.className = `chip ${res.ok ? 'ok' : 'bad'}`;
  } catch {
    el.textContent = 'server neběží';
    el.className = 'chip bad';
  }
}

function renderRecent(recent) {
  if (!recent?.length) return;
  document.getElementById('recent').replaceChildren(
    ...recent.map((entry) => {
      const href = entry.videoId ? `${settings.serverUrl}/videos/${entry.videoId}` : `https://www.youtube.com/watch?v=${entry.youtubeId}`;
      const [text, cls] = LABEL[entry.state] ?? [entry.state ?? 'Uloženo', 'muted'];
      const meta = text + (entry.segments ? ` · ${entry.segments} segmentů` : '') + (entry.limit && !entry.limit.endsWith('/0') ? ` · dnes ${entry.limit}` : ''); // /0 = automatika vypnutá
      return h('li', {}, h('a', { href, target: '_blank' }, entry.title || entry.youtubeId), h('div', { class: `small ${cls}` }, meta));
    }),
  );
}

/**
 * „Analyzuje se…“ může zůstat viset, když Chrome ukončí background dřív, než analýza
 * doběhne. Při otevření panelu se proto stav běžících analýz ověří na serveru.
 */
async function refreshStale(recent) {
  if (!recent?.some((e) => BUSY.has(e.state))) return;
  const next = await Promise.all(
    recent.map(async (e) => {
      if (!BUSY.has(e.state)) return e;
      if (!e.videoId) return Date.now() - (e.at ?? 0) > REQUEST_STALE_MS ? { ...e, state: undefined } : e;
      try {
        const res = await fetch(`${settings.serverUrl}/api/videos/${e.videoId}`);
        if (!res.ok) return e;
        const detail = await res.json();
        const run = detail.runs?.[0];
        if (!run) return { ...e, state: undefined };
        if (run.status === 'queued' || run.status === 'running') return e;
        return { ...e, state: run.status === 'succeeded' ? 'succeeded' : 'failed', segments: detail.segments?.length ?? e.segments };
      } catch {
        return e;
      }
    }),
  );
  if (next.some((e, i) => e !== recent[i])) await chrome.storage.local.set({ recent: next });
}

const form = document.getElementById('settings');
form.enabled.checked = settings.enabled;
form.includeShorts.checked = settings.includeShorts;
form.autoSkip.checked = settings.autoSkip;
form.thresholdSeconds.value = settings.thresholdSeconds;
form.serverUrl.value = settings.serverUrl;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const saved = document.getElementById('saved');
  const serverUrl = normalizeServerUrl(form.serverUrl.value);
  if (!serverUrl) {
    saved.textContent = 'Server musí být http://127.0.0.1:… nebo http://localhost:…';
    return;
  }
  const threshold = Number(form.thresholdSeconds.value);
  await chrome.storage.sync.set({
    enabled: form.enabled.checked,
    includeShorts: form.includeShorts.checked,
    autoSkip: form.autoSkip.checked,
    thresholdSeconds: Number.isFinite(threshold) && threshold >= 5 ? Math.round(threshold) : DEFAULTS.thresholdSeconds,
    serverUrl,
  });
  saved.textContent = 'Uloženo.';
  void checkServer();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recent) renderRecent(changes.recent.newValue);
  if (area === 'sync' && changes.autoSkip) {
    settings.autoSkip = changes.autoSkip.newValue;
    form.autoSkip.checked = settings.autoSkip;
    void render();
  }
});

const initial = (await chrome.storage.local.get('recent')).recent;
renderRecent(initial);
void checkServer();
void refreshStale(initial);
await detect();
