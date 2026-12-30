// Toolbar popup: Sakuga Hub (Trending / Clip of the Day, Quick Search, Saved Searches, Downloads).
(async () => {
  const SBP = globalThis.SBP;
  const ext = globalThis.browser ?? chrome;
  const { h } = SBP;
  const { active } = SBP.jobs;

  const ORIGIN = 'https://www.sakugabooru.com';
  const SETUP_URL = 'https://github.com/akira-mp4/better-search-for-sakugabooru#install';
  const SITE_URL = 'https://aniops.cc/';
  const KOFI_URL = 'https://ko-fi.com/aklra';
  const CACHE_MS = 15 * 60 * 1000;
  const EXPLORE = [
    'yutaka_nakamura', 'effects', 'fighting', 'smears', 'impact_frames',
    'liquid', 'debris', 'hair', 'character_acting', 'order:score',
  ];
  const MODES = [
    { id: 'week', label: 'This week', hero: 'CLIP OF THE WEEK', days: 7 },
    { id: 'month', label: 'This month', hero: 'CLIP OF THE MONTH', days: 30 },
    { id: 'random', label: 'Random', hero: 'RANDOM PICK', days: 0 },
  ];

  const platform = navigator.userAgentData?.platform || navigator.platform;
  const mac = /mac/i.test(platform);
  const supported = mac || /win/i.test(platform);
  const isVideo = (p) => ['mp4', 'webm'].includes(p.file_ext);
  const pretty = (tag) => tag.replaceAll('_', ' ');
  const ask = (message) => ext.runtime.sendMessage(message).catch(() => ({}));

  // Detect whether the active tab is already on Sakugabooru (no "tabs" permission needed:
  // browsers only expose tab.url for origins matching host_permissions).
  const [activeTab] = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const onSite = Boolean(activeTab?.url && /^https:\/\/(www\.)?sakugabooru\.com\//.test(activeTab.url));

  async function go(url) {
    if (onSite && activeTab?.id) await ext.tabs.update(activeTab.id, { url });
    else await ext.tabs.create({ url });
    window.close();
  }

  const searchUrl = (tags) => `${ORIGIN}/post?tags=${encodeURIComponent(tags.trim())}`;
  const postUrl = (id) => `${ORIGIN}/post/show/${id}`;

  // ---- state

  const stored = await ext.storage.local.get({
    downloads: [], app: null, saved: [], recent: [], hubCache: {},
  });
  const state = {
    tab: (stored.downloads || []).some(active) ? 'downloads' : 'trending',
    mode: 'week',
    downloads: stored.downloads || [],
    app: stored.app,
    saved: stored.saved || [],
    recent: stored.recent || [],
    cache: stored.hubCache || {},
    loading: false,
    error: '',
  };

  // ---- hover video preview

  let live = null;
  function stopPreview() {
    if (!live) return;
    const { timer, link, el } = live;
    live = null;
    clearTimeout(timer);
    if (!el) return;
    link.classList.remove('loading', 'playing');
    el.removeAttribute('src');
    el.load?.();
    el.remove();
  }

  function startPreview(link, post) {
    stopPreview();
    if (!post.file_url || (!isVideo(post) && post.file_ext !== 'gif')) return;
    const timer = setTimeout(() => {
      const el = isVideo(post)
        ? h('video', { src: post.file_url, muted: true, loop: true, autoplay: true, playsInline: true, class: 'live' })
        : h('img', { src: post.file_url, alt: '', class: 'live' });
      link.append(el);
      link.classList.add('loading');
      el.addEventListener(isVideo(post) ? 'playing' : 'load', () => link.classList.replace('loading', 'playing'), { once: true });
      live = { link, el };
    }, 150);
    live = { timer };
  }

  // ---- Sakugabooru trending feed

  function isoDateDaysAgo(days) {
    const d = new Date(Date.now() - days * 86400 * 1000);
    return d.toISOString().slice(0, 10);
  }

  async function loadFeed(modeId, { force = false } = {}) {
    const mode = MODES.find((m) => m.id === modeId) || MODES[0];
    const cached = state.cache[mode.id];
    if (!force && mode.id !== 'random' && cached && Date.now() - cached.at < CACHE_MS && cached.posts?.length) {
      state.loading = false;
      state.error = '';
      drawBody();
      return;
    }
    state.loading = true;
    state.error = '';
    drawBody();
    try {
      const tags = mode.id === 'random'
        ? 'order:random score:>=15 -rating:e'
        : `date:>=${isoDateDaysAgo(mode.days)} order:score -rating:e`;
      const url = `${ORIGIN}/post.json?api_version=2&include_tags=1&limit=12&tags=${encodeURIComponent(tags)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Sakugabooru returned ${res.status}`);
      const data = await res.json();
      const types = data.tags || {};
      const posts = (data.posts || []).filter((p) => p.preview_url).slice(0, 7).map((p) => {
        const list = (p.tags || '').split(/\s+/).filter(Boolean);
        const artists = list.filter((t) => types[t] === 'artist' && t !== 'artist_unknown').slice(0, 2);
        const series = list.filter((t) => types[t] === 'copyright').slice(0, 2);
        return {
          id: p.id,
          score: p.score || 0,
          preview_url: p.preview_url,
          file_url: p.file_url,
          file_ext: p.file_ext,
          artists,
          series,
        };
      });
      state.cache = { ...state.cache, [mode.id]: { at: Date.now(), posts } };
      if (mode.id !== 'random') ext.storage.local.set({ hubCache: state.cache }).catch(() => {});
      state.loading = false;
      drawBody();
    } catch (e) {
      state.loading = false;
      state.error = e.message || 'Could not load clips from Sakugabooru.';
      drawBody();
    }
  }

  // ---- shell

  document.body.style.cssText = 'margin: 0; background: #191919';
  const host = h('div');
  document.body.append(host);

  const searchInput = h('input', { type: 'text', placeholder: 'Search artist, anime, or tags…', 'aria-label': 'Search Sakugabooru' });
  const tabsEl = h('div', { class: 'hub-tabs', role: 'tablist' });
  const bodyEl = h('div', { class: 'hub-body' });

  const header = h('div', { class: 'hub-top' },
    h('div', { class: 'hub-head' },
      h('span', { class: 'hub-title' }, h('span', { class: 'hub-dot', 'aria-hidden': 'true' }), 'Sakuga Hub'),
      h('div', { class: 'hub-acts' },
        h('button', {
          type: 'button',
          title: 'Open a random high-scored clip on Sakugabooru',
          onclick: () => go(searchUrl('order:random score:>=15 -rating:e')),
        }, '🎲 Random'),
        !onSite && h('button', {
          type: 'button',
          onclick: () => go(`${ORIGIN}/post`),
        }, 'Open site ↗'))),
    h('form', {
      class: 'hub-search',
      onsubmit: (e) => {
        e.preventDefault();
        const q = searchInput.value.trim();
        go(q ? searchUrl(q) : `${ORIGIN}/post`);
      },
    }, searchInput, h('button', { type: 'submit', class: 'go' }, 'Go')),
    tabsEl);

  const footer = h('div', { class: 'hub-foot' },
    h('a', { href: SITE_URL, target: '_blank', rel: 'noopener' }, 'Visit aniops.cc ↗'),
    h('a', { class: 'hub-kofi', href: KOFI_URL, target: '_blank', rel: 'noopener' }, '♥ Support on Ko-fi'));

  const hub = h('div', { class: 'hub' }, header, bodyEl, footer);
  host.attachShadow({ mode: 'open' }).append(h('style', {}, SBP.css), h('div', { class: 'root' }, hub));

  // ---- rendering

  function drawTabs() {
    const busy = state.downloads.filter(active).length;
    const defs = [
      { id: 'trending', label: 'Trending' },
      { id: 'saved', label: 'Saved' },
      { id: 'downloads', label: 'Downloads', badge: busy },
    ];
    tabsEl.replaceChildren(...defs.map((t) => h('button', {
      type: 'button',
      role: 'tab',
      class: state.tab === t.id ? 'on' : '',
      'aria-selected': String(state.tab === t.id),
      onclick: () => {
        stopPreview();
        state.tab = t.id;
        drawTabs();
        drawBody();
        if (t.id === 'trending') loadFeed(state.mode);
      },
    }, t.label, t.badge > 0 && h('span', { class: 'hub-badge' }, String(t.badge)))));
  }

  function clipCard(post, { heroLabel = '' } = {}) {
    const link = h('a', {
      class: 'thumb',
      href: postUrl(post.id),
      onclick: (e) => { e.preventDefault(); stopPreview(); go(postUrl(post.id)); },
    },
      h('img', { src: post.preview_url, alt: '', loading: 'lazy', decoding: 'async' }),
      heroLabel && h('span', { class: 'hub-label' }, heroLabel),
      h('span', { class: 'hub-score', title: 'Score' }, `★ ${post.score}`));

    const artistText = post.artists.length
      ? h('span', { class: 't-artist' }, post.artists.map(pretty).join(', '))
      : h('span', { class: 'quiet' }, 'artist unknown');
    const seriesText = post.series.length
      ? h('span', { class: 't-copyright' }, post.series.map(pretty).join(', '))
      : null;

    return h('article', { class: heroLabel ? 'hub-hero' : 'hub-card' },
      h('div', {
        class: 'frame',
        onpointerenter: (e) => e.pointerType === 'mouse' && startPreview(link, post),
        onpointerleave: () => stopPreview(),
      }, link),
      h('div', { class: 'hub-meta' },
        h('div', { class: 'line' }, artistText),
        seriesText && h('div', { class: 'line' }, seriesText)));
  }

  function drawTrending() {
    const mode = MODES.find((m) => m.id === state.mode) || MODES[0];
    const pills = h('div', { class: 'hub-pills' },
      ...MODES.map((m) => h('button', {
        type: 'button',
        class: state.mode === m.id ? 'on' : '',
        onclick: () => {
          stopPreview();
          state.mode = m.id;
          loadFeed(m.id, { force: m.id === 'random' });
        },
      }, m.label)),
      h('button', {
        type: 'button',
        class: 'hub-refresh',
        title: 'Refresh clips',
        onclick: () => { stopPreview(); loadFeed(state.mode, { force: true }); },
      }, '↻'));

    const cached = state.cache[mode.id];
    const posts = cached?.posts || [];

    if (state.loading && !posts.length) {
      bodyEl.replaceChildren(pills, h('div', { class: 'hub-state' }, 'Loading clips from Sakugabooru…'));
      return;
    }
    if (state.error && !posts.length) {
      bodyEl.replaceChildren(pills, h('div', { class: 'hub-state' },
        h('p', {}, state.error),
        h('button', { type: 'button', onclick: () => loadFeed(state.mode, { force: true }) }, 'Try again')));
      return;
    }
    if (!posts.length) {
      bodyEl.replaceChildren(pills, h('div', { class: 'hub-state' }, 'No clips found right now.'));
      return;
    }

    const [first, ...rest] = posts;
    bodyEl.replaceChildren(...[
      pills,
      clipCard(first, { heroLabel: mode.hero }),
      rest.length && h('div', { class: 'hub-grid' }, ...rest.map((p) => clipCard(p))),
    ].filter(Boolean));
  }

  function drawSaved() {
    const removeSaved = (item) => {
      const next = state.saved.filter((s) => s !== item);
      state.saved = next;
      ext.storage.local.set({ saved: next });
      drawBody();
    };

    const sections = [];

    sections.push(h('div', { class: 'hub-section' },
      h('h3', {}, 'Saved searches'),
      state.saved.length
        ? h('div', { class: 'hub-list' }, ...state.saved.map((q) =>
          h('div', { class: 'hub-item' },
            h('button', { type: 'button', class: 'hub-go', title: q, onclick: () => go(searchUrl(q)) }, q),
            h('button', { type: 'button', class: 'hub-del', title: 'Remove', onclick: () => removeSaved(q) }, '×'))))
        : h('p', { class: 'quiet' }, 'Save any search from the bar on Sakugabooru to pin it here.')));

    if (state.recent.length) {
      sections.push(h('div', { class: 'hub-section' },
        h('h3', {}, 'Recent searches'),
        h('div', { class: 'hub-tags' }, ...state.recent.slice(0, 8).map((q) =>
          h('button', { type: 'button', onclick: () => go(searchUrl(q)) }, q)))));
    }

    sections.push(h('div', { class: 'hub-section' },
      h('h3', {}, 'Explore tags'),
      h('div', { class: 'hub-tags' }, ...EXPLORE.map((tag) =>
        h('button', { type: 'button', onclick: () => go(searchUrl(tag)) }, pretty(tag))))));

    bodyEl.replaceChildren(...sections);
  }

  function drawDownloads() {
    const pieces = [];

    if (supported) {
      if (state.app) {
        pieces.push(h('div', { class: 'hub-status' },
          h('span', { class: 'good' }, `✓ Sakuga Upscaler v${state.app} ready`),
          h('a', { href: SETUP_URL, target: '_blank', rel: 'noopener' }, 'GitHub')));
      } else if (state.app === false) {
        pieces.push(h('div', { class: 'note-box' },
          h('p', {}, `Want video upscaling? This ${mac ? 'Mac' : 'PC'} needs the Sakuga Upscaler app. `,
            h('a', { href: SETUP_URL, target: '_blank', rel: 'noopener' }, 'See how to set it up on GitHub'), '.'),
          h('button', { type: 'button', onclick: () => ask({ type: 'app' }) }, 'Check again')));
      }
    }

    if (state.downloads.length) {
      pieces.push(h('ul', { class: 'jobs' }, ...state.downloads.slice(0, 12).map((j) => SBP.jobs.row(j, state.downloads, ask))));
      if (state.downloads.some((j) => !active(j))) {
        pieces.push(h('button', { type: 'button', class: 'text', onclick: () => ask({ type: 'clear' }) }, 'Clear finished'));
      }
    } else {
      pieces.push(h('p', { class: 'quiet' }, 'No downloads yet. On Sakugabooru, hover any post and press the download arrow.'));
    }

    bodyEl.replaceChildren(...pieces);
  }

  function drawBody() {
    if (state.tab === 'trending') drawTrending();
    else if (state.tab === 'saved') drawSaved();
    else drawDownloads();
  }

  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.downloads) state.downloads = changes.downloads.newValue || [];
    if (changes.app) state.app = changes.app.newValue;
    if (changes.saved) state.saved = changes.saved.newValue || [];
    if (changes.recent) state.recent = changes.recent.newValue || [];
    drawTabs();
    if (state.tab !== 'trending') drawBody();
  });

  drawTabs();
  if (state.tab === 'trending') loadFeed(state.mode);
  else drawBody();
  if (state.app === null && supported) ask({ type: 'app' });
  ask({ type: 'seen' });
})();
