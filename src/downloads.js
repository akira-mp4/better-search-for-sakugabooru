// Download buttons, the box they open, and the Downloads panel.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const ext = globalThis.browser ?? chrome;
  const { h } = SBP;
  const { active, text } = SBP.jobs;

  const NEWEST_APP = '1.1.0'; // the first version with the fast engine
  const SETUP_URL = 'https://github.com/akira-mp4/better-search-for-sakugabooru#install';
  const platform = navigator.userAgentData?.platform || navigator.platform;
  const mac = /mac/i.test(platform);
  const supported = mac || /win/i.test(platform);

  const older = (a, b) => a.localeCompare(b, 'en', { numeric: true }) < 0;

  function arrow() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10');
    svg.append(path);
    return svg;
  }

  function about(seconds) {
    if (!seconds) return '';
    if (seconds < 55) return `about ${Math.max(5, Math.ceil(seconds / 5) * 5)} sec`;
    return `about ${Math.max(1, Math.round(seconds / 60))} min`;
  }

  class Downloads {
    // root(): where the buttons live. typeOf(tag): artist, copyright and so on.
    constructor({ store, root, typeOf }) {
      Object.assign(this, { store, root, typeOf });
      this.jobs = [];
      this.app = null; // null: not known yet, false: not installed, text: its version
      this.speed = {}; // million pixels a second this PC managed last time, for each size
      ext.storage.local.get({ downloads: [], app: null, speed: {} }).then(({ downloads, app, speed }) => {
        Object.assign(this, { app, speed });
        this.#take(downloads);
        if (app === null && supported) this.checkApp();
      });
      ext.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.app) this.app = changes.app.newValue;
        if (changes.speed) this.speed = changes.speed.newValue || {};
        if (changes.downloads || changes.app) this.#take(changes.downloads ? changes.downloads.newValue || [] : this.jobs);
      });
      this.opener = h('button', { type: 'button', class: 'text', 'aria-haspopup': 'true', onclick: () => this.#panel() }, 'Downloads');
      this.ask = async (message) => {
        try {
          const reply = await ext.runtime.sendMessage(message);
          this.stale = false;
          return reply || {};
        } catch {
          this.stale = true; // the extension was updated under this page
          this.refresh();
          this.redraw?.();
          return {};
        }
      };
    }

    #take(jobs) {
      this.jobs = jobs;
      const busy = jobs.filter(active).length;
      this.opener.textContent = busy ? `Downloads (${busy})` : 'Downloads';
      this.refresh();
      this.redraw?.();
    }

    refresh() {
      for (const el of this.root().querySelectorAll('[data-dl]')) this.#draw(el);
    }

    async checkApp() {
      const { version } = await this.ask({ type: 'app' });
      this.app = version || false;
      this.refresh();
      this.redraw?.();
    }

    #job(post) {
      return this.jobs.find((j) => j.post === post.id);
    }

    #canUpscale(post) {
      return SBP.isVideo(post) && supported && !!this.app;
    }

    #start(post, scale, keep) {
      return this.ask({ type: 'download', post: post.id, url: post.file_url, name: SBP.files.fileName(post, this.typeOf), scale, keep });
    }

    // ---- buttons

    // For a card: the round-the-corner button, and a strip along the bottom while it is working.
    onCard(post) {
      return [this.button(post), this.#part(post, h('div', { class: 'strip', 'aria-hidden': 'true', hidden: true }))];
    }

    button(post, { words = false } = {}) {
      const el = h('button', { type: 'button', class: words ? 'dl-words' : 'dl', onclick: () => this.#press(el, post) });
      return this.#part(post, el);
    }

    #part(post, el) {
      el.dataset.dl = String(post.id);
      el.post = post;
      this.#draw(el);
      return el;
    }

    #press(el, post) {
      if (this.stale) return location.reload();
      const job = this.#job(post);
      const settled = !job || !active(job);
      // Nothing to choose: pictures are always saved as they are, and the box can be switched off.
      if (settled && (!SBP.isVideo(post) || !this.store.get('ask'))) {
        if (job?.stage === 'done' && !job.missing) return this.ask({ type: 'show', id: job.id });
        return this.#start(post, SBP.isVideo(post) ? this.store.get('upscale') : 0, this.store.get('keepOriginal'));
      }
      return this.#box(el, post);
    }

    #draw(el) {
      const { post } = el;
      const job = this.#job(post);
      const stage = this.stale ? 'stale' : job?.missing ? undefined : job?.stage;
      el.dataset.stage = stage || '';
      if (el.classList.contains('strip')) {
        el.hidden = !job || !active(job) || !!this.stale;
        if (el.hidden) return;
        el.style.setProperty('--done', `${job.stage === 'upscaling' ? job.pct : 0}%`);
        el.replaceChildren(h('span', {}, text(job, this.jobs)));
        return;
      }
      const words = el.classList.contains('dl-words');
      const [short, long] = {
        stale: ['!', 'Refresh the page to download'],
        downloading: ['…', 'Downloading'],
        queued: ['…', 'Waiting to upscale'],
        upscaling: [`${job?.pct}%`, `Upscaling ${job?.pct}%`],
        done: ['✓', 'Saved'],
        failed: ['!', 'Didn’t work. Try again'],
      }[stage] || [arrow(), 'Download'];
      el.style.setProperty('--done', `${stage === 'upscaling' ? job.pct : 0}%`);
      el.title = stage === 'failed' ? job.error : long;
      el.setAttribute('aria-label', el.title);
      el.replaceChildren(words ? long : short);
    }

    // ---- the box a download button opens

    #box(anchor, post) {
      const { store } = this;
      const now = h('ul', { class: 'jobs' });
      const form = h('form', { class: 'choices', onsubmit: (e) => {
        e.preventDefault();
        const scale = this.#canUpscale(post) ? +form.elements.size.value : 0;
        // Without the app there was no real choice, so don't remember "original" as what they want.
        if (this.#canUpscale(post)) store.set('upscale', scale);
        store.set('keepOriginal', keep.checked);
        store.set('ask', !skip.checked);
        close?.();
        this.#start(post, scale, keep.checked);
      } });
      const keep = h('input', { type: 'checkbox', checked: store.get('keepOriginal') });
      const keepLine = h('label', { class: 'check' }, keep, 'Keep the original file too');
      const skip = h('input', { type: 'checkbox' });
      const seconds = anchor.closest('.frame, dialog')?.querySelector('video')?.duration || 0;
      const go = h('button', { type: 'submit', class: 'go-big' });

      const names = () => {
        const n = +form.elements.size.value;
        go.textContent = n ? `Download ${n}× upscaled` : 'Download original';
        keepLine.hidden = !n;
      };
      const drawForm = () => {
        const can = this.#canUpscale(post);
        const picked = form.elements.size?.value ?? String(can ? store.get('upscale') : 0);
        form.replaceChildren(
          h('fieldset', {}, h('legend', {}, this.#job(post) ? 'Download again' : 'Pick a size'),
            [0, 2, 3, 4].map((n) => {
              const time = n > 0 && about((seconds * 24 * post.width * post.height) / 1e6 / this.speed[n]);
              return h('label', { class: 'choice' },
                h('input', { type: 'radio', name: 'size', value: String(n), disabled: n > 0 && !can, checked: String(n) === (can ? picked : '0'), onchange: names }),
                h('span', { class: 'choice-name' }, n ? `${n}× upscaled` : 'Original, no upscaling'),
                h('span', { class: 'quiet' }, `${post.width * (n || 1)} × ${post.height * (n || 1)}`, time && h('br'), time));
            })),
          ...this.#appNote(), keepLine, h('label', { class: 'check' }, skip, 'Don’t show this box again'), go);
        names();
      };
      let wasBusy;
      let wasApp = this.app;
      const draw = () => {
        const job = this.#job(post);
        const busy = !!job && active(job);
        const had = now.querySelector(':focus')?.dataset.key;
        now.replaceChildren(...(job ? [SBP.jobs.row(job, this.jobs, this.ask)] : []));
        if (had) now.querySelector(`[data-key="${had}"]`)?.focus();
        if (busy !== wasBusy || this.app !== wasApp) {
          form.hidden = busy;
          if (!busy) drawForm();
        }
        wasBusy = busy;
        wasApp = this.app;
      };
      draw();
      const close = this.#open(anchor, h('div', { class: 'view downloads box' }, now, form), draw);
      form.querySelector('.go-big')?.focus();
      if (supported && !this.app) this.checkApp();
    }

    #open(anchor, body, draw) {
      const close = SBP.popup(anchor, body, { align: 'right', onClose: () => { this.redraw = null; } });
      // Opening one closes the last, so set this after.
      if (close) this.redraw = draw;
      return close;
    }

    // ---- panel

    #panel() {
      const body = h('div', { class: 'view downloads' });
      const draw = () => this.#drawPanel(body);
      draw();
      if (this.#open(this.opener, body, draw)) this.checkApp();
    }

    #drawPanel(body) {
      const { store } = this;
      const size = h('select', { 'data-key': 'size', onchange: () => { store.set('upscale', +size.value); draw(); } },
        [0, 2, 3, 4].map((n) => h('option', { value: String(n) }, n ? `${n}× bigger (480p becomes ${480 * n}p)` : 'Off, save the original')));
      const draw = () => this.#drawPanel(body);
      size.value = String(store.get('upscale'));
      const tick = (key, label) => {
        const el = h('input', { type: 'checkbox', 'data-key': key, checked: store.get(key), onchange: () => store.set(key, el.checked) });
        return h('label', { class: 'check' }, el, label);
      };
      const had = body.querySelector(':focus')?.dataset.key;
      body.replaceChildren(...[
        this.stale && h('p', { class: 'warn' }, 'The extension was updated. Refresh this page.'),
        h('label', { class: 'stack' }, h('span', {}, 'Upscale videos'), size),
        store.get('upscale') > 0 && tick('keepOriginal', 'Keep the original file too'),
        tick('ask', 'Let me choose before each download'),
        tick('notify', 'Tell me when a clip is ready'),
        ...(store.get('upscale') ? this.#appNote() : []),
        h('h3', {}, 'Your downloads'),
        this.jobs.length ? h('ul', { class: 'jobs' }, this.jobs.slice(0, 20).map((job) => SBP.jobs.row(job, this.jobs, this.ask, { again: true })))
          : h('p', { class: 'quiet' }, 'Nothing yet. Point at a post and press the arrow.'),
        this.jobs.some((j) => !active(j)) && h('button', { type: 'button', class: 'text', 'data-key': 'clear', onclick: () => this.ask({ type: 'clear' }) }, 'Clear finished'),
      ].filter(Boolean));
      if (had) body.querySelector(`[data-key="${had}"]`)?.focus();
    }

    #appNote() {
      const again = h('button', { type: 'button', 'data-key': 'again', onclick: () => this.checkApp() }, 'Check again');
      const setup = (label) => h('a', { href: SETUP_URL, target: '_blank', rel: 'noopener' }, label);
      const note = (...kids) => [h('div', { class: 'note-box' }, kids)];
      if (!supported) return note(h('p', {}, 'Upscaling only works on Windows and Mac. You get the original.'));
      if (this.app === null) return [];
      if (!this.app) return note(h('p', {}, `To upscale videos, this ${mac ? 'Mac' : 'PC'} also needs the Sakuga Upscaler app. `, setup('See how to set it up on GitHub'), ', then check again.'), again);
      if (older(this.app, NEWEST_APP)) return note(h('p', {}, 'Your upscaler app is an old, slower version. ', setup('Get the latest installer on GitHub'), ' to speed it up, then check again.'), again);
      return [];
    }
  }

  SBP.Downloads = Downloads;
})();
