// Quick view: watch a post big, slow it down, step through frames, without leaving the results.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const { h } = SBP;

  const FRAME = 1001 / 24000; // nearly every clip here is 23.976 fps
  const SPEEDS = [0.25, 0.5, 0.75, 1];

  class Viewer {
    // step(n): the post n places away, or null. onTag(tag, mode): change the search.
    constructor({ step, onTag, typeOf, downloads }) {
      Object.assign(this, { step, onTag, typeOf, downloads });
      this.speed = 1;
      this.stage = h('div', { class: 'stage' });
      this.info = h('div', { class: 'info' });
      this.controls = h('div', { class: 'controls' });
      this.el = h('dialog', { class: 'viewer', 'aria-label': 'Post', onclose: () => this.#closed() },
        h('div', { class: 'viewer-main' }, this.stage, this.controls), this.info);
      this.el.addEventListener('click', (e) => e.target === this.el && this.el.close());
      // On the window, so keys still work when nothing in here has focus, and beat the video's own.
      window.addEventListener('keydown', (e) => this.el.open && this.#key(e), true);
    }

    open(post) {
      this.post = post;
      this.#stop();
      this.stage.replaceChildren(this.#media(post));
      this.#renderControls(post);
      this.#renderInfo(post);
      if (!this.el.open) this.el.showModal();
      (this.video || this.nextButton).focus({ preventScroll: true });
    }

    #stop() {
      if (!this.video) return;
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
      this.video = null;
    }

    #closed() {
      this.#stop();
      this.stage.replaceChildren();
      this.onClose?.(this.post);
    }

    #media(post) {
      if (!SBP.isVideo(post)) {
        return h('img', { src: post.file_ext === 'gif' ? post.file_url : post.sample_url || post.file_url, alt: SBP.postLabel(post, this.typeOf) });
      }
      this.video = h('video', { src: post.file_url, poster: post.preview_url, controls: true, loop: true, autoplay: true, playsInline: true });
      this.video.defaultPlaybackRate = this.speed;
      this.video.playbackRate = this.speed;
      return this.video;
    }

    #renderControls(post) {
      const go = (n, label) => h('button', { type: 'button', disabled: !this.step(post, n), onclick: () => this.#move(n) }, label);
      this.nextButton = go(1, 'Next');
      const speeds = this.video && h('span', { class: 'speeds', role: 'group', 'aria-label': 'Speed' }, SPEEDS.map((s) =>
        h('button', { type: 'button', 'data-speed': String(s), onclick: () => this.#setSpeed(s) }, `${s}×`)));
      this.controls.replaceChildren(
        go(-1, 'Previous'), this.nextButton,
        ...(this.video ? [
          h('button', { type: 'button', title: 'Back one frame (,)', onclick: () => this.#frame(-1) }, '− 1 frame'),
          h('button', { type: 'button', title: 'Forward one frame (.)', onclick: () => this.#frame(1) }, '+ 1 frame'),
          speeds,
        ] : []),
        h('span', { class: 'end' }, this.downloads.button(post, { words: true })),
        h('button', { type: 'button', onclick: () => this.el.close() }, 'Close')
      );
      this.#markSpeed();
    }

    #setSpeed(s) {
      this.speed = s;
      this.video.playbackRate = s;
      this.#markSpeed();
    }

    #markSpeed() {
      for (const b of this.controls.querySelectorAll('[data-speed]')) {
        const on = +b.dataset.speed === this.speed;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }

    #frame(n) {
      if (!this.video) return;
      this.video.pause();
      this.video.currentTime = Math.max(0, this.video.currentTime + n * FRAME);
    }

    #move(n) {
      const next = this.step(this.post, n);
      if (next) this.open(next);
    }

    #key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.composedPath().some((el) => el.classList?.contains('popup'))) return;
      const act = { ArrowRight: () => this.#move(1), ArrowLeft: () => this.#move(-1), '.': () => this.#frame(1), ',': () => this.#frame(-1) }[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    }

    #renderInfo(post) {
      const groups = new Map([['artist', []], ['copyright', []], ['terminology', []], ['general', []], ['meta', []]]);
      for (const tag of post.tagSet) (groups.get(this.typeOf(tag)) || groups.get('general')).push(tag);
      const use = (tag, mode) => () => { this.el.close(); this.onTag(tag, mode); };
      const row = (tag) => {
        const name = SBP.query.pretty(tag);
        return h('li', {},
          h('button', { type: 'button', class: `tag t-${this.typeOf(tag)}`, title: `Add ${name} to the search`, onclick: use(tag, 'all') }, name),
          h('button', { type: 'button', class: 'out', title: 'Leave this out', 'aria-label': `Leave out ${name}`, onclick: use(tag, 'none') }, '−'));
      };
      const labels = { artist: 'Artist', copyright: 'Series', terminology: 'Signature moves', general: 'Techniques', meta: 'Info' };
      const fact = (name, value) => value && h('div', {}, h('dt', {}, name), h('dd', {}, value));
      this.info.replaceChildren(
        h('p', { class: 'links' },
          h('a', { href: `/post/show/${post.id}` }, 'Open full page'),
          post.file_url && h('a', { href: post.file_url, target: '_blank', rel: 'noopener' }, 'Open file')),
        ...[...groups].filter(([, tags]) => tags.length).map(([type, tags]) => h('section', {}, h('h3', {}, labels[type]), h('ul', {}, tags.map(row)))),
        h('dl', {},
          fact('Score', post.score.toLocaleString()),
          fact('Source', /^https?:\/\//.test(post.source) ? h('a', { href: post.source, target: '_blank', rel: 'noopener noreferrer' }, 'Link') : post.source),
          fact('Posted', new Date(post.created_at * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })),
          fact('Uploader', post.author),
          fact('Rating', SBP.query.RATING_LABELS[post.rating]),
          fact('Size', `${post.width} × ${post.height}, ${(post.file_size / 1048576).toFixed(1)} MB`)));
      this.info.scrollTop = 0;
    }
  }

  SBP.Viewer = Viewer;
})();
