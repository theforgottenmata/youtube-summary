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
    }
  });

  let lastAnnounced = null;
  timers.push(setInterval(() => {
    checkSkip();
    // Boční panel sleduje, které video se v záložce právě hraje.
    const id = currentVideo()?.id ?? null;
    if (id !== lastAnnounced) {
      lastAnnounced = id;
      void send({ type: 'video-changed', youtubeId: id });
    }
  }, 300));

  addEventListener('pagehide', () => flush(current));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush(current));

  timers.push(setInterval(tick, 1000));
})();
