// Běží na youtube.com. Měří, jak dlouho se aktuální video opravdu přehrává (bez reklam,
// pauz a přeskakování), a po překročení prahu ho jednou nahlásí (přes background.js).
(() => {
  const DEFAULTS = { thresholdSeconds: 30, includeShorts: false, enabled: true };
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

  function tick() {
    const video = currentVideo();
    if (!video) {
      current = null;
      return;
    }
    const now = Date.now();
    if (!current || current.id !== video.id) {
      current = { ...video, watchedMs: 0, startedAt: new Date(now).toISOString(), last: now, sent: false };
      return;
    }
    // Časovače na pozadí může prohlížeč zpomalit; počítáme skutečný čas, max. 70 s naráz.
    const elapsed = Math.min(now - current.last, 70_000);
    current.last = now;
    if (current.sent || !settings.enabled) return;

    const player = document.querySelector('.html5-video-player');
    const media = player?.querySelector('video') ?? document.querySelector('video');
    const playing = media && !media.paused && !media.ended && media.readyState > 2;
    if (!playing || player?.classList.contains('ad-showing')) return;
    current.watchedMs += elapsed;

    const duration = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : Infinity;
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

  setInterval(tick, 1000);
})();
