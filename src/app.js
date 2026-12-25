// The results page: search, filters, "narrow down" list and the post grid.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const { h, query: Q } = SBP;

  const PAGE = 40; // same as the site, so ?page= links still mean the same thing
  const WIDE_PAGE = 100; // used when we have to check posts ourselves
  const MAX_EMPTY = 8; // pages in a row with nothing to show before we stop and ask

  const DATES = { 1: 'Past day', 7: 'Past week', 30: 'Past month', 90: 'Past 3 months', 365: 'Past year' };
  const SCORES = [10, 50, 100, 250, 500, 1000];
  const UNKNOWN = 'artist_unknown';
  const PRESUMED = 'presumed';

  SBP.isVideo = (post) => post.file_ext === 'mp4' || post.file_ext === 'webm';
  SBP.postLabel = (post, typeOf) => {
    const of = (type) => [...post.tagSet].filter((t) => typeOf(t) === type).map(Q.pretty).join(', ');
    return [of('copyright') || 'Untitled', of('artist')].filter(Boolean).join(' by ');
  };

  const daysAgo = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
  };

  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  function when(seconds) {
    const days = Math.round((seconds * 1000 - Date.now()) / 86400000);
    if (days > -1) return relative.format(Math.min(0, Math.round((seconds * 1000 - Date.now()) / 3600000)), 'hour');
    if (days > -30) return relative.format(days, 'day');
    return new Date(seconds * 1000).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  }

  // The site's own "Hidden Posts" list: every line hides posts that match all of it.
  function siteBlacklist() {
    try {
      return JSON.parse(document.querySelector('#user-blacklisted-tags')?.textContent || '[]')
        .map((line) => (line.replace(/(rating:[qes])\w+/, '$1').match(/\S+/g) || []))
        .filter((words) => words.length)
        .map((words) => ({
          need: words.filter((w) => w[0] !== '-'),
          ban: words.filter((w) => w[0] === '-').map((w) => w.slice(1)),
        }));
    } catch {
      return [];
    }
  }

  class App {
    constructor(store) {
      this.store = store;
      this.types = {};
      this.blacklist = siteBlacklist();
      this.#readUrl();
      this.#build();
      this.#syncFilters();
      window.addEventListener('popstate', () => {
        this.#readUrl();
        this.pickDates = false;
        this.#syncAll();
        this.#run();
      });
      document.addEventListener('keydown', (e) => {
        const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
        if (e.key !== '/' || typing || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        this.box.input.focus();
      });
      store.index().then((index) => {
        this.index = index;
        this.box.index = index;
        this.box.renderChips();
        this.#drawFoot(); // "did you mean" needs the tag list
      }, () => {});
    }

    // ---- search state and the address bar

    #readUrl() {
      const params = new URLSearchParams(location.search);
      const also = new URLSearchParams(location.hash.slice(1)).get('also') || '';
      this.q = Q.parse(`${params.get('tags') || ''} ${also}`);
      this.startPage = Math.max(1, parseInt(params.get('page'), 10) || 1);
    }

    #writeUrl(plan) {
      const tags = plan.server ? '?tags=' + encodeURIComponent(plan.server).replace(/%20/g, '+') : '';
      const also = plan.rest ? '#also=' + encodeURIComponent(plan.rest) : '';
      const next = `/post${tags}${also}`;
      if (next !== location.pathname + location.search + location.hash) history.pushState(null, '', next);
    }

    async change(q) {
      this.q = q;
      this.startPage = 1;
      this.#syncAll();
      // The very first search can beat the tag list; only big searches need to wait for it.
      if (q.all.length + q.none.length > Q.TAG_LIMIT && !this.index) await this.store.index().catch(() => {});
      if (this.q !== q) return;
      this.#writeUrl(this.#plan());
      this.#remember();
      this.#run();
    }

    #remember() {
      const { q } = this;
      if (q.all.length || q.any.length || q.none.length || q.source || q.user) this.store.addRecent(Q.stringify(q));
    }

    patch(values) {
      this.change({ ...structuredClone(this.q), ...values });
    }

    #plan() {
      return Q.plan(this.q, (t) => this.index?.count(t) ?? 0);
    }

    setTag(tag, mode) {
      this.change(Q.addTag(structuredClone(this.q), tag, mode));
      window.scrollTo({ top: 0 });
    }

    // ---- layout

    #build() {
      this.box = new SBP.SearchBox({
        store: this.store,
        query: () => this.q,
        change: (q) => this.change(q),
        placeholder: 'Artist, series or technique',
      });
      this.box.types = this.types;
      // The Artist filter already shows these two.
      this.box.owned = (tag) => this.q.none.includes(UNKNOWN) && (tag === UNKNOWN || tag === PRESUMED);
      this.box.forgot = () => this.#syncSave();

      const select = (label, options, onchange) => {
        const el = h('select', { onchange: () => onchange(el.value) }, options.map(([v, text]) => h('option', { value: String(v) }, text)));
        const wrap = h('label', { class: 'filter' }, h('span', {}, label), el);
        return { el, wrap };
      };
      const text = (label, placeholder, onchange) => {
        const el = h('input', { type: 'text', placeholder, spellcheck: 'false', onchange: () => onchange(el.value.trim()) });
        return { el, wrap: h('label', { class: 'filter' }, h('span', {}, label), el) };
      };
      const f = (this.f = {
        sort: select('Sort', Object.entries(Q.SORT_LABELS), (v) => this.patch({ sort: v })),
        date: select('Posted', [['', 'Any time'], ...Object.entries(DATES), ['custom', 'Pick dates…']], (v) => {
          this.pickDates = v === 'custom';
          if (this.pickDates) this.#syncFilters();
          else this.patch({ from: v ? daysAgo(+v) : '', to: '' });
        }),
        kind: select('Type', Object.entries(Q.KIND_LABELS), (v) => this.patch({ kind: v })),
        score: select('Score', [['0', 'Any'], ...SCORES.map((s) => [s, `${s.toLocaleString()} or more`])], (v) => this.patch({ score: +v })),
        artist: select('Artist', [['', 'Anyone'], ['known', 'Known artist'], ['sure', 'Confirmed artist']], (v) => {
          const q = structuredClone(this.q);
          Q.removeTag(q, UNKNOWN);
          Q.removeTag(q, PRESUMED);
          if (v) q.none.push(UNKNOWN);
          if (v === 'sure') q.none.push(PRESUMED);
          this.change(q);
        }),
        rating: select('Rating', Object.entries(Q.RATING_LABELS), (v) => this.patch({ rating: v })),
        source: text('Episode or source', '#12, OP, movie', (v) => this.patch({ source: v })),
        user: text('Uploader', 'name', (v) => this.patch({ user: v })),
      });
      const day = (label, key) => {
        const el = h('input', { type: 'date', max: daysAgo(-1), onchange: () => this.patch({ [key]: el.value }) });
        return { el, wrap: h('label', { class: 'filter' }, h('span', {}, label), el) };
      };
      f.from = day('From', 'from');
      f.to = day('To', 'to');
      this.dates = h('span', { class: 'dates' }, f.from.wrap, f.to.wrap);
      this.clear = h('button', { type: 'button', class: 'text', onclick: () => {
        this.pickDates = false;
        const { all, any, none } = structuredClone(this.q);
        this.change({ ...Q.empty(), all, any, none: none.filter((t) => t !== UNKNOWN && t !== PRESUMED) });
      } }, 'Clear filters');

      this.status = h('p', { class: 'status', role: 'status' });
      this.save = h('button', { type: 'button', class: 'text', onclick: () => {
        this.store.toggle('saved', Q.stringify(this.q));
        this.#syncSave();
      } });
      this.shuffle = h('button', { type: 'button', class: 'text', onclick: () => this.#run() }, 'Shuffle again');
      const size = h('input', { type: 'range', min: '140', max: '420', step: '10', 'aria-label': 'Post size', oninput: () => {
        this.grid.style.setProperty('--size', `${size.value}px`);
      }, onchange: () => this.store.set('size', +size.value) });
      size.value = this.store.get('size');
      const view = h('button', { type: 'button', class: 'text', 'aria-haspopup': 'true', onclick: () => this.#viewMenu(view) }, 'View options');

      this.downloads = new SBP.Downloads({ store: this.store, root: () => this.el, typeOf: (tag) => this.typeOf(tag) });
      this.facets = h('details', { class: 'facets', open: matchMedia('(min-width: 900px)').matches });
      this.grid = h('div', { class: 'grid' });
      this.grid.style.setProperty('--size', `${this.store.get('size')}px`);
      this.foot = h('div', { class: 'foot' });
      this.viewer = new SBP.Viewer({
        step: (post, n) => this.shown[this.shown.indexOf(post) + n] || null,
        onTag: (tag, mode) => this.setTag(tag, mode),
        typeOf: (tag) => this.typeOf(tag),
        downloads: this.downloads,
      });
      this.viewer.onClose = (post) => {
        const card = this.grid.querySelector(`[data-id="${post.id}"] a`);
        card?.focus({ preventScroll: true });
        card?.scrollIntoView({ block: 'nearest' });
      };

      this.el = h('div', { class: 'root' },
        h('div', { class: 'top' },
          this.box.el,
          h('div', { class: 'filters' }, f.sort.wrap, f.date.wrap, this.dates, f.kind.wrap, f.score.wrap, f.artist.wrap, f.rating.wrap, f.source.wrap, f.user.wrap, this.clear)),
        h('div', { class: 'bar' }, this.status, this.save, this.shuffle, h('label', { class: 'size' }, h('span', {}, 'Size'), size), this.downloads.opener, view),
        h('div', { class: 'body' }, this.facets, h('div', { class: 'results' }, this.grid, this.foot)),
        this.viewer.el);
      this.#applyView();

      this.watcher = new IntersectionObserver((entries) => {
        this.nearEnd = entries.at(-1).isIntersecting;
        if (this.nearEnd) this.#more();
      }, { rootMargin: '900px' });
    }

    start() {
      this.#remember();
      this.#run();
      this.watcher.observe(this.foot);
    }

    #syncAll() {
      this.box.renderChips();
      this.#syncFilters();
    }

    #syncFilters() {
      const { q, f } = this;
      const pick = ({ el, wrap }, value, label) => {
        value = String(value);
        if (![...el.options].some((o) => o.value === value)) el.append(h('option', { value }, label ?? value));
        el.value = value;
        wrap.classList.toggle('on', el.selectedIndex > 0);
      };
      const preset = q.from && !q.to && Object.keys(DATES).find((n) => daysAgo(+n) === q.from);
      const custom = this.pickDates || (!preset && !!(q.from || q.to));
      pick(f.sort, q.sort);
      pick(f.date, custom ? 'custom' : preset || '');
      pick(f.kind, q.kind);
      pick(f.score, q.score, `${q.score} or more`);
      pick(f.artist, !q.none.includes(UNKNOWN) ? '' : q.none.includes(PRESUMED) ? 'sure' : 'known');
      pick(f.rating, q.rating);
      for (const key of ['source', 'user', 'from', 'to']) {
        f[key].el.value = q[key];
        f[key].wrap.classList.toggle('on', !!q[key]);
      }
      this.dates.hidden = !custom;
      this.clear.hidden = !(q.sort || q.extra.length || q.none.includes(UNKNOWN) || Q.activeFilters(q).length);
      this.shuffle.hidden = q.sort !== 'random';
      this.#syncSave();
      document.title = `${Q.describe(q)} | sakugabooru`;
    }

    #syncSave() {
      const text = Q.stringify(this.q);
      this.save.hidden = !text;
      const saved = this.store.get('saved').includes(text);
      this.save.textContent = saved ? 'Saved. Remove?' : 'Save this search';
    }

    #applyView() {
      this.grid.classList.toggle('plain', !this.store.get('details'));
      this.grid.classList.toggle('crop', this.store.get('crop'));
    }

    #viewMenu(anchor) {
      const check = (key, label) => {
        const el = h('input', { type: 'checkbox', checked: this.store.get(key), onchange: () => {
          this.store.set(key, el.checked);
          this.#applyView();
        } });
        return h('label', { class: 'check' }, el, label);
      };
      const list = h('div', { class: 'hidden-tags' });
      const draw = () => list.replaceChildren(...this.store.get('hidden').map((tag) =>
        h('span', { class: `chip t-${this.typeOf(tag)}` }, h('span', { class: 'chip-name' }, Q.pretty(tag)),
          h('button', { type: 'button', class: 'x', 'aria-label': `Stop hiding ${Q.pretty(tag)}`, onclick: () => { this.store.toggle('hidden', tag); draw(); this.#refilter(); } }, '×'))));
      const add = h('input', { type: 'text', placeholder: 'Tag to always hide', 'aria-label': 'Tag to always hide', spellcheck: 'false' });
      const form = h('form', { onsubmit: (e) => {
        e.preventDefault();
        const text = add.value.trim();
        if (!text) return;
        const tag = this.index?.interpret(text)[0]?.name || text.toLowerCase().replace(/\s+/g, '_');
        if (!this.store.get('hidden').includes(tag)) this.store.toggle('hidden', tag);
        add.value = '';
        draw();
        this.#refilter();
      } }, add, h('button', { type: 'submit' }, 'Hide'));
      draw();
      SBP.popup(anchor, h('div', { class: 'view' },
        check('details', 'Show artist, series and score'),
        check('hover', 'Play clips when I point at them'),
        check('quick', 'Open posts on top of this page'),
        check('crop', 'Crop pictures to fill the box'),
        h('h3', {}, 'Always hidden'), list, form,
        h('button', { type: 'button', class: 'text', onclick: async () => {
          await this.store.set('enabled', false);
          location.reload();
        } }, 'Go back to the old page')
      ), { align: 'right' });
    }

    // ---- loading posts

    typeOf(tag) {
      return this.types[tag] || this.index?.get(tag)?.type || 'general';
    }

    #hides(post) {
      const { hidden } = this.store.values;
      if (hidden.some((t) => post.tagSet.has(t))) return true;
      if (!this.blacklist.length) return false;
      const facts = new Set([...post.tagSet, `rating:${post.rating}`, `status:${post.status}`, `user:${post.author.toLowerCase()}`]);
      return this.blacklist.some((b) => b.need.every((t) => facts.has(t)) && !b.ban.some((t) => facts.has(t)));
    }

    #run() {
      this.abort?.abort();
      this.abort = new AbortController();
      this.plan = this.#plan();
      this.limit = this.plan.test ? WIDE_PAGE : PAGE;
      this.page = this.plan.test ? 1 : this.startPage;
      this.posts = []; // everything that matches the search
      this.shown = []; // minus what the user hides
      this.seen = new Set();
      this.checked = 0;
      this.total = null;
      this.done = this.loading = this.revealed = false;
      this.error = null;
      this.paused = false;
      this.grid.classList.add('stale');
      this.fresh = true;
      const { signal } = this.abort;
      SBP.api.count(this.plan.server, signal).then((n) => {
        if (signal.aborted) return;
        this.total = n;
        this.#drawStatus();
      }, () => {});
      this.#drawStatus();
      this.#more();
    }

    async #more() {
      if (this.loading || this.done || this.error || this.paused) return;
      this.loading = true;
      const { signal } = this.abort;
      this.#drawFoot();
      let empty = 0;
      try {
        do {
          const got = await SBP.api.posts({ tags: this.plan.server, page: this.page, limit: this.limit, signal });
          if (signal.aborted) return;
          Object.assign(this.types, got.types);
          const added = this.#take(got.posts);
          this.page++;
          this.done = got.posts.length < this.limit;
          empty = added ? 0 : empty + 1;
          this.#drawStatus();
          this.#drawFacets();
          // Let the layout settle, then see whether the bottom is still in view.
          await new Promise((r) => setTimeout(r, 150));
          if (signal.aborted) return;
        } while (!this.done && empty < MAX_EMPTY && this.#endInView());
        this.paused = empty >= MAX_EMPTY;
      } catch (e) {
        if (e.name === 'AbortError' || signal.aborted) return;
        this.error = e.message;
        if (this.fresh) this.#take([]);
      }
      this.loading = false;
      this.#drawStatus();
      this.#drawFoot();
    }

    #endInView() {
      return this.foot.getBoundingClientRect().top < innerHeight + 900;
    }

    #take(posts) {
      if (this.fresh) {
        this.grid.replaceChildren();
        this.grid.classList.remove('stale');
        this.fresh = false;
      }
      this.checked += posts.length;
      const cards = [];
      for (const post of posts) {
        if (this.seen.has(post.id)) continue; // new uploads and random order shift pages
        this.seen.add(post.id);
        post.tagSet = new Set(post.tags.split(' ').filter(Boolean));
        if (this.plan.test && !this.plan.test(post.tagSet)) continue;
        this.posts.push(post);
        const hide = this.#hides(post);
        if (hide && !this.revealed) continue;
        this.shown.push(post);
        cards.push(this.#card(post, hide));
      }
      this.grid.append(...cards);
      return cards.length;
    }

    #refilter() {
      this.shown = this.posts.filter((p) => this.revealed || !this.#hides(p));
      this.grid.replaceChildren(...this.shown.map((p) => this.#card(p, this.#hides(p))));
      this.#drawStatus();
      this.#drawFacets();
      this.#drawFoot();
    }

    // ---- drawing

    #drawStatus() {
      const hidden = this.posts.filter((p) => this.#hides(p)).length;
      const n = (x) => x.toLocaleString();
      const posts = (x) => `${n(x)} ${x === 1 ? 'post' : 'posts'}`;
      let text;
      if (this.plan.test) text = `${n(this.posts.length)} found in ${posts(this.checked)} checked`;
      else if (this.total !== null) text = posts(this.total);
      else text = this.loading ? 'Searching…' : posts(this.posts.length);
      this.status.replaceChildren(text);
      if (hidden) {
        this.status.append(' ', h('button', { type: 'button', class: 'text', onclick: () => { this.revealed = !this.revealed; this.#refilter(); } },
          this.revealed ? `Hide ${n(hidden)} again` : `${n(hidden)} hidden. Show`));
      }
      if (this.startPage > 1 && !this.plan.test) {
        this.status.append(' ', h('button', { type: 'button', class: 'text', onclick: () => this.change(this.q) }, `From page ${n(this.startPage)}. Go to the start`));
      }
    }

    #drawFoot() {
      const button = (label, run) => h('button', { type: 'button', onclick: run }, label);
      const retry = () => { this.error = null; this.paused = false; this.#more(); };
      if (this.loading) this.foot.replaceChildren(h('p', {}, 'Loading…'));
      else if (this.error) this.foot.replaceChildren(h('p', {}, this.error), button('Try again', retry));
      else if (this.paused) this.foot.replaceChildren(h('p', {}, `Checked ${this.checked.toLocaleString()} posts so far.`), button('Keep looking', retry));
      else if (this.done && !this.shown.length) this.foot.replaceChildren(...this.#nothing());
      else if (this.done) this.foot.replaceChildren(h('p', {}, 'That’s everything.'));
      else this.foot.replaceChildren();
    }

    // No results: say why if we can, and offer to drop each part of the search.
    #nothing() {
      const { q } = this;
      if (this.posts.length) return [h('p', {}, 'Every match is hidden by your always-hidden tags.')];
      const out = [h('p', {}, 'No posts match this search.')];
      const wanted = [...q.all, ...q.any];
      for (const tag of this.index ? wanted.filter((t) => !t.includes('*') && !this.index.get(t)) : []) {
        const guesses = this.index.suggest(tag, { limit: 3 });
        out.push(h('p', {}, `“${Q.pretty(tag)}” isn’t a tag here.`, guesses.length > 0 && ' Did you mean ',
          guesses.map((g, i) => [i > 0 && ' or ', h('button', { type: 'button', class: `text t-${g.tag.type}`, onclick: () => {
            this.change(Q.addTag(Q.removeTag(structuredClone(this.q), tag), g.tag.name, q.any.includes(tag) ? 'any' : 'all'));
          } }, Q.pretty(g.tag.name))]), guesses.length > 0 && '?'));
      }
      const drops = [
        ...[...wanted, ...q.none].map((t) => [(q.none.includes(t) ? 'not ' : '') + Q.pretty(t), () => this.change(Q.removeTag(structuredClone(this.q), t))]),
        ...Q.activeFilters(q).map((f) => [f.label, () => this.patch(f.clear)]),
      ];
      if (drops.length > 1) out.push(h('p', { class: 'drops' }, 'Try without: ', drops.map(([label, run]) => button(label, run))));
      return out;
      function button(label, run) {
        return h('button', { type: 'button', onclick: run }, label);
      }
    }

    #drawFacets() {
      const used = new Set([...this.q.all, ...this.q.any, ...this.q.none, 'animated', UNKNOWN, PRESUMED]);
      const groups = { artist: new Map(), copyright: new Map(), general: new Map() };
      for (const post of this.shown) {
        for (const tag of post.tagSet) {
          if (used.has(tag)) continue;
          const g = groups[this.typeOf(tag)] || groups.general;
          g.set(tag, (g.get(tag) || 0) + 1);
        }
      }
      const labels = { artist: 'Artists', copyright: 'Series', general: 'Techniques' };
      this.expanded ??= new Set();
      const section = (type) => {
        const all = [...groups[type]].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        if (!all.length) return null;
        const open = this.expanded.has(type);
        return h('section', {}, h('h3', {}, labels[type]),
          h('ul', {}, all.slice(0, open ? 60 : 8).map(([tag, count]) => {
            const name = Q.pretty(tag);
            return h('li', {},
              h('button', { type: 'button', class: `tag t-${this.typeOf(tag)}`, title: `Only show ${name}`, onclick: () => this.setTag(tag, 'all') }, name),
              h('span', { class: 'count' }, count),
              h('button', { type: 'button', class: 'out', title: 'Leave this out', 'aria-label': `Leave out ${name}`, onclick: () => this.setTag(tag, 'none') }, '−'));
          })),
          all.length > 8 && h('button', { type: 'button', class: 'text', onclick: () => {
            open ? this.expanded.delete(type) : this.expanded.add(type);
            this.#drawFacets();
          } }, open ? 'Show fewer' : `Show more`));
      };
      this.facets.hidden = !this.shown.length;
      this.facets.replaceChildren(h('summary', {}, 'Narrow down'), ...['artist', 'copyright', 'general'].map(section).filter(Boolean));
    }

    #card(post, dimmed) {
      // Long lists get cut off, so the names being searched for go first.
      const wanted = (t) => this.q.all.includes(t) || this.q.any.includes(t);
      const of = (type) => [...post.tagSet].filter((t) => this.typeOf(t) === type).sort((a, b) => wanted(b) - wanted(a));
      const names = (tags, type) => tags.map((t, i) => [i > 0 && ', ', h('a', {
        class: `tag t-${type}`, href: `/post?tags=${encodeURIComponent(t)}`, title: `Search ${Q.pretty(t)}`,
        onclick: (e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          this.change(Q.addTag(Q.empty(), t));
          window.scrollTo({ top: 0 });
        },
      }, Q.pretty(t))]);
      const artists = of('artist').filter((t) => t !== UNKNOWN);
      const series = of('copyright');
      const badge = SBP.isVideo(post) ? '' : post.file_ext === 'gif' ? 'GIF' : 'Still';
      const link = h('a', {
        class: 'thumb', href: `/post/show/${post.id}`, 'aria-label': SBP.postLabel(post, (t) => this.typeOf(t)),
        onclick: (e) => {
          if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !this.store.get('quick') || !post.file_url) return;
          e.preventDefault();
          this.#stopPreview();
          this.viewer.open(post);
        },
      },
        h('img', { src: post.preview_url, alt: '', loading: 'lazy', decoding: 'async' }),
        badge && h('span', { class: 'badge' }, badge));
      return h('article', { class: dimmed ? 'card dimmed' : 'card', 'data-id': String(post.id) },
        h('div', {
          class: 'frame',
          onpointerenter: (e) => e.pointerType === 'mouse' && this.#preview(link, post),
          onpointerleave: () => this.#stopPreview(),
        }, link, post.file_url && this.downloads.onCard(post)),
        h('div', { class: 'details' },
          h('div', { class: 'line' }, artists.length ? names(artists, 'artist') : h('span', { class: 'none' }, 'artist unknown'),
            post.tagSet.has(PRESUMED) && h('span', { class: 'none' }, ' (presumed)')),
          h('div', { class: 'line' }, names(series, 'copyright')),
          h('div', { class: 'line facts' },
            h('span', { title: 'Score' }, `★ ${post.score.toLocaleString()}`),
            post.source && !/^https?:/.test(post.source) && h('span', { title: 'Source' }, post.source),
            h('span', {}, when(post.created_at)),
            post.status === 'pending' && h('span', {}, 'pending'))));
    }

    #preview(link, post) {
      this.#stopPreview();
      if (!this.store.get('hover') || !post.file_url || (!SBP.isVideo(post) && post.file_ext !== 'gif')) return;
      const timer = setTimeout(() => {
        const el = SBP.isVideo(post)
          ? h('video', { src: post.file_url, muted: true, loop: true, autoplay: true, playsInline: true, class: 'live' })
          : h('img', { src: post.file_url, alt: '', class: 'live' });
        link.append(el);
        link.classList.add('loading');
        el.addEventListener(SBP.isVideo(post) ? 'playing' : 'load', () => link.classList.replace('loading', 'playing'), { once: true });
        this.live = { link, el };
      }, 150);
      this.live = { timer };
    }

    #stopPreview() {
      const { timer, link, el } = this.live || {};
      this.live = null;
      clearTimeout(timer);
      if (!el) return;
      link.classList.remove('loading', 'playing');
      el.removeAttribute('src'); // stops the download
      el.load?.();
      el.remove();
    }
  }

  SBP.App = App;
})();
