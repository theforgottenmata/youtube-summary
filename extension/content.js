// Běží na youtube.com. Měří, jak dlouho se aktuální video opravdu přehrává (bez reklam,
// pauz a přeskakování), a po překročení prahu ho jednou nahlásí (přes background.js).
(() => {
  // Po obnovení rozšíření tu může běžet starý skript bez spojení s rozšířením: zastavit ho.
  window.__keStop?.();
  const timers = [];
  window.__keStop = () => timers.forEach(clearInterval);

  const DEFAULTS = { thresholdSeconds: 30, includeShorts: false, enabled: true, autoSkip: true };
  let settings = { ...DEFAULTS };
  chrome.storage.sync.get(Object.keys(DEFAULTS)).then((s) => (settings = { ...DEFAULTS, ...s }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [key, { newValue }] of Object.entries(changes)) if (key in DEFAULTS) settings[key] = newValue;
  });

  let current = null;

  function currentVideo() {
    const url = new URL(location.href);
    if (url.pathname === '/watch') {
      const id = url.searchParams.get('v');
      return id && /^[\w-]{11}$/.test(id) ? { id, shorts: false } : null;
    }
    const shorts = url.pathname.match(/^\/shorts\/([\w-]{11})/);
    return shorts ? { id: shorts[1], shorts: true } : null;
  }

  function metadata() {
    const owner = document.querySelector('ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a');
    const heading = document.querySelector('ytd-watch-metadata h1 yt-formatted-string, h1.ytd-watch-metadata');
    return {
      title: heading?.textContent?.trim() || document.title.replace(/\s*-\s*YouTube$/, '').replace(/^\(\d+\)\s*/, '') || null,
      channelName: owner?.textContent?.trim() || null,
      channelUrl: owner?.href || null,
    };
  }

  /** Průběh sledování (kolik opravdu viděno) pro doporučování; jen u nahlášených videí. */
  function flush(entry) {
    if (!entry || !entry.sent || entry.watchedMs - entry.flushedMs < 5_000) return;
    entry.flushedMs = entry.watchedMs;
    chrome.runtime
      .sendMessage({
        type: 'progress',
        payload: {
          url: `https://www.youtube.com/watch?v=${entry.id}`,
          watchedSeconds: Math.round(entry.watchedMs / 1000),
          durationSeconds: entry.durationS,
        },
      })
      .catch(() => {});
  }

  function tick() {
    const video = currentVideo();
    if (!video) {
      flush(current);
      current = null;
      return;
    }
    const now = Date.now();
    if (!current || current.id !== video.id) {
      flush(current);
      current = { ...video, watchedMs: 0, flushedMs: 0, durationS: null, startedAt: new Date(now).toISOString(), last: now, sent: false };
      return;
    }
    // Časovače na pozadí může prohlížeč zpomalit; počítáme skutečný čas, max. 70 s naráz.
    const elapsed = Math.min(now - current.last, 70_000);
    current.last = now;
    if (!settings.enabled) return;

    const player = document.querySelector('.html5-video-player');
    const media = player?.querySelector('video') ?? document.querySelector('video');
    const playing = media && !media.paused && !media.ended && media.readyState > 2;
    if (!playing || player?.classList.contains('ad-showing')) return;
    current.watchedMs += elapsed;

    const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Infinity;
    if (duration !== Infinity) current.durationS = Math.round(duration);
    // Průběžně každou minutu sledování (kdyby se záložka zavřela bez upozornění).
    if (current.sent && current.watchedMs - current.flushedMs >= 60_000) flush(current);
    if (current.sent) return;
    const threshold = Math.min(settings.thresholdSeconds, duration / 2) * 1000;
    if (current.watchedMs < threshold) return;
    if (current.shorts && !settings.includeShorts) return;

    current.sent = true;
    chrome.runtime
      .sendMessage({
        type: 'watch',
        payload: { url: `https://www.youtube.com/watch?v=${current.id}`, watchedAt: current.startedAt, ...metadata() },
      })
      .catch(() => {
        // Rozšíření bylo aktualizováno/restartováno; při dalším videu to půjde znovu.
      });
  }

  // --- přeskakování v přehrávači YouTube ------------------------------------------------
  // Části bez obsahu (úvod, sponzor, závěr…) z náhledu na serveru. Každou přeskočí jednou;
  // když se k ní uživatel vrátí (nebo dá „Vrátit“), nechá ji hrát. Reklamy YouTube nechává být.

  const skipper = { id: null, skips: [], done: new Set(), markersFor: null };

  function media() {
    const player = document.querySelector('.html5-video-player');
    return { player, video: player?.querySelector('video') ?? null };
  }

  function send(message) {
    try {
      return chrome.runtime.sendMessage(message).catch(() => null);
    } catch {
      return Promise.resolve(null); // rozšíření mezitím obnoveno: tahle stránka už nemá spojení
    }
  }

  async function loadSkips(id) {
    skipper.id = id;
    skipper.skips = [];
    skipper.done = new Set();
    drawMarkers();
    if (!id) return;
    const preview = await send({ type: 'preview', youtubeId: id });
    if (skipper.id !== id) return; // mezitím jiné video
    skipper.skips = preview?.skips ?? [];
    drawMarkers();
  }

  function fmt(s) {
    const t = Math.max(0, Math.floor(s));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }

  function toast(skip) {
    const { player } = media();
    if (!player) return;
    player.querySelector('.ke-toast')?.remove();
    const el = document.createElement('div');
    el.className = 'ke-toast';
    el.style.cssText =
      'position:absolute;left:12px;bottom:64px;z-index:70;display:flex;gap:10px;align-items:center;' +
      'padding:6px 10px;border-radius:6px;background:rgba(0,0,0,.8);color:#fff;font:13px/1.3 Roboto,Arial,sans-serif;';
    const text = document.createElement('span');
    text.textContent = `⏭ Přeskočeno: ${skip.label} (${fmt(skip.startS)}–${fmt(skip.endS)})`;
    const undo = document.createElement('button');
    undo.textContent = 'Vrátit';
    undo.style.cssText = 'background:none;border:1px solid #fff8;border-radius:4px;color:#fff;cursor:pointer;font:inherit;padding:1px 8px;';
    undo.addEventListener('click', () => {
      const { video } = media();
      if (video) video.currentTime = skip.startS;
      el.remove();
    });
    el.append(text, undo);
    player.append(el);
    setTimeout(() => el.remove(), 6000);
  }

  /** Přeskakované části jako žluté úseky na časové ose YouTube. */
  function drawMarkers() {
    const bar = document.querySelector('.html5-video-player .ytp-progress-bar');
    const { video } = media();
    document.querySelectorAll('.ke-markers').forEach((m) => {
      if (m.parentElement !== bar || skipper.markersFor !== skipper.id) m.remove();
    });
    const duration = video?.duration;
    if (!bar || !skipper.skips.length || !Number.isFinite(duration) || duration <= 0 || !settings.autoSkip) return;
    if (bar.querySelector('.ke-markers')) return;
    const box = document.createElement('div');
    box.className = 'ke-markers';
    box.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:40;';
    for (const s of skipper.skips) {
      const m = document.createElement('div');
      m.title = s.label;
      m.style.cssText =
        `position:absolute;top:0;bottom:0;left:${(s.startS / duration) * 100}%;` +
        `width:${(Math.max(0, Math.min(s.endS, duration) - s.startS) / duration) * 100}%;background:rgba(250,204,21,.85);`;
      box.append(m);
    }
    bar.append(box);
    skipper.markersFor = skipper.id;
  }

  function checkSkip() {
    const video = currentVideo();
    if ((video?.id ?? null) !== skipper.id) void loadSkips(video?.id ?? null);
    if (!settings.autoSkip || !skipper.skips.length) return;
    const { player, video: el } = media();
    if (!el || player?.classList.contains('ad-showing')) return;
    drawMarkers();
    const t = el.currentTime;
    const skip = skipper.skips.find((s) => !skipper.done.has(s) && t >= s.startS && t < s.endS - 0.5);
    if (!skip) return;
    skipper.done.add(skip);
    el.currentTime = Math.min(skip.endS, Number.isFinite(el.duration) ? el.duration : skip.endS);
    toast(skip);
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === 'current') {
      const video = currentVideo();
      reply(video ? { youtubeId: video.id, title: metadata().title } : null);
    } else if (message?.type === 'seek' && Number.isFinite(message.seconds)) {
      const { video } = media();
      if (video) {
        // Bod zvolený uvnitř přeskakované části se nepřeskočí.
        for (const s of skipper.skips) if (message.seconds >= s.startS && message.seconds < s.endS) skipper.done.add(s);
        video.currentTime = message.seconds;
        void video.play().catch(() => {});
      }
      reply(Boolean(video));
    } else if (message?.type === 'skips-updated') {
      void loadSkips(currentVideo()?.id ?? null);
    } else if (message?.type === 'captions') {
      const id = currentVideo()?.id;
      if (!id) {
        reply({ ok: false, reason: 'Žádné video.' });
        return;
      }
      void captions(id).then(reply, (error) => reply({ ok: false, reason: String(error?.message ?? error) }));
      return true; // odpověď asynchronně
    }
  });

  // --- titulky (pro lokální průběžné shrnutí v panelu) -------------------------------------
  // Zdarma ze stránky YouTube, tři cesty od nejspolehlivější:
  //  1. interní „get_transcript“ (to, co volá panel přepisu YouTube) s parametry z HTML videa,
  //  2. stopy titulků (captionTracks → json3; bez tokenu je YouTube často vrátí prázdné),
  //  3. panel „Zobrazit přepis“ ve stránce (otevře se a přečte).
  // Když nic nevyjde, důvod každého kroku se vrátí (diagnostika pro uživatele).

  async function captions(id) {
    const diag = [];
    let html = '';
    try {
      html = await (await fetch(`/watch?v=${id}`, { credentials: 'include' })).text();
    } catch (error) {
      diag.push(`stránka videa: ${error?.message ?? error}`);
    }
    for (const [name, step] of [
      ['přepis (API)', () => captionsFromTranscriptApi(html)],
      ['titulky', () => captionsFromTracks(html)],
      ['přepis ve stránce', () => captionsFromTranscriptPanel()],
    ]) {
      try {
        const res = await step();
        if (res.cues?.length) return { ok: true, source: name, language: res.language ?? null, cues: res.cues };
        diag.push(`${name}: ${res.why ?? 'prázdné'}`);
      } catch (error) {
        diag.push(`${name}: ${error?.message ?? error}`);
      }
    }
    return { ok: false, reason: `Titulky se nepodařilo načíst (${diag.join('; ')}).` };
  }

  /** Hodnota řetězce za klíčem v HTML (např. "INNERTUBE_API_KEY":"…"). */
  function htmlString(html, key) {
    const m = html.match(new RegExp(`"${key}":"([^"]+)"`));
    return m ? m[1] : null;
  }

  async function captionsFromTranscriptApi(html) {
    const params = html.match(/"getTranscriptEndpoint":\{"params":"([^"]+)"/)?.[1];
    if (!params) return { why: 'video nemá přepis' };
    const key = htmlString(html, 'INNERTUBE_API_KEY');
    const clientVersion = htmlString(html, 'INNERTUBE_CLIENT_VERSION') ?? '2.20250101.00.00';
    const res = await fetch(`/youtubei/v1/get_transcript?prettyPrint=false${key ? `&key=${key}` : ''}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion, hl: 'cs' } }, params: params.replace(/\\u003d/g, '=') }),
    });
    if (!res.ok) return { why: `HTTP ${res.status}` };
    const segments = [];
    // Segmenty jsou hluboko v odpovědi; projít strom a vzít každý transcriptSegmentRenderer.
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (node.transcriptSegmentRenderer) segments.push(node.transcriptSegmentRenderer);
      for (const value of Object.values(node)) walk(value);
    })(await res.json());
    const cues = segments
      .map((seg) => ({
        s: Number(seg.startMs ?? 0) / 1000,
        text: (seg.snippet?.runs ?? []).map((r) => r.text ?? '').join('').replace(/\s+/g, ' ').trim() || seg.snippet?.simpleText?.trim() || '',
      }))
      .filter((c) => c.text && Number.isFinite(c.s));
    return cues.length ? { cues } : { why: 'odpověď bez segmentů' };
  }

  async function captionsFromTracks(html) {
    const tracks = jsonArrayAfter(html, '"captionTracks":');
    if (!tracks?.length) return { why: 'žádné stopy' };
    // Ruční titulky před automatickými; čeština a angličtina napřed.
    const rank = (t) => (t.kind === 'asr' ? 10 : 0) + (['cs', 'en'].includes(t.languageCode) ? 0 : 5);
    const track = [...tracks].sort((a, b) => rank(a) - rank(b))[0];
    if (!track?.baseUrl) return { why: 'stopa bez adresy' };
    const res = await fetch(`${track.baseUrl}&fmt=json3`, { credentials: 'include' });
    const text = await res.text();
    if (!text.trim()) return { why: `${tracks.length} stop, YouTube vrátil prázdno` };
    const cues = (JSON.parse(text).events ?? [])
      .filter((e) => e.segs)
      .map((e) => ({ s: (e.tStartMs ?? 0) / 1000, text: e.segs.map((x) => x.utf8 ?? '').join('').replace(/\s+/g, ' ').trim() }))
      .filter((c) => c.text);
    return { language: track.languageCode ?? null, cues };
  }

  /** Pole JSON hned za značkou (párování závorek, řetězce s escapováním). */
  function jsonArrayAfter(text, marker) {
    const start = text.indexOf(marker);
    if (start < 0 || text[start + marker.length] !== '[') return null;
    let depth = 0;
    let inString = false;
    for (let i = start + marker.length; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') {
        depth--;
        if (depth === 0) return JSON.parse(text.slice(start + marker.length, i + 1));
      }
    }
    return null;
  }

  /** Čas „1:02:03“ / „0:05“ na začátku textu segmentu → sekundy a zbytek textu. */
  function splitStamp(raw) {
    const m = raw.replace(/\s+/g, ' ').trim().match(/^((?:\d+:)?\d{1,2}:\d{2})\s*(.*)$/);
    if (!m) return null;
    return { s: m[1].split(':').map(Number).reduce((acc, n) => acc * 60 + n, 0), text: m[2].trim() };
  }

  /** Segmenty přepisu ve stránce (starý i nový vzhled YouTube). */
  function readTranscriptPanel() {
    const els = document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model');
    return [...els]
      .map((el) => {
        const stamp = el.querySelector('.segment-timestamp')?.textContent;
        const text = el.querySelector('.segment-text')?.textContent;
        if (stamp && text) return splitStamp(`${stamp} ${text}`);
        return splitStamp(el.innerText ?? el.textContent ?? '');
      })
      .filter((c) => c && c.text && Number.isFinite(c.s));
  }

  /** Tlačítko „Zobrazit přepis“ / „Show transcript“ (případně po rozbalení popisu videa). */
  function transcriptButton() {
    const label = /zobrazit přepis|show transcript|přepis|transcript/i;
    const inSection = document.querySelector('ytd-video-description-transcript-section-renderer button');
    if (inSection) return inSection;
    return [...document.querySelectorAll('button, tp-yt-paper-button, yt-button-shape button')]
      .find((b) => label.test(b.getAttribute('aria-label') ?? '') || label.test(b.textContent?.trim() ?? '')) ?? null;
  }

  async function captionsFromTranscriptPanel() {
    let cues = readTranscriptPanel();
    if (cues.length) return { cues };
    let button = transcriptButton();
    if (!button) {
      // Tlačítko bývá až v rozbaleném popisu.
      document.querySelector('#description-inline-expander #expand, ytd-text-inline-expander #expand, #description #expand')?.click();
      await new Promise((r) => setTimeout(r, 400));
      button = transcriptButton();
    }
    if (!button) return { why: 'tlačítko „Zobrazit přepis“ nenalezeno' };
    button.click();
    for (let i = 0; i < 24 && !cues.length; i++) {
      await new Promise((r) => setTimeout(r, 250));
      cues = readTranscriptPanel();
    }
    return cues.length ? { cues } : { why: 'panel se otevřel, ale bez segmentů' };
  }

  let lastAnnounced = null;
  let lastTime = -1;
  timers.push(setInterval(() => {
    checkSkip();
    // Boční panel sleduje, které video se v záložce právě hraje.
    const id = currentVideo()?.id ?? null;
    if (id !== lastAnnounced) {
      lastAnnounced = id;
      void send({ type: 'video-changed', youtubeId: id });
    }
    // Čas přehrávání pro „Už zaznělo“ v panelu (nejvýš jednou za sekundu, jen když se mění).
    const { player, video: el } = media();
    if (id && el && !player?.classList.contains('ad-showing')) {
      const t = Math.floor(el.currentTime);
      if (t !== lastTime) {
        lastTime = t;
        void send({ type: 'time', youtubeId: id, t });
      }
    }
  }, 300));

  addEventListener('pagehide', () => flush(current));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(current));

  timers.push(setInterval(tick, 1000));
})();
