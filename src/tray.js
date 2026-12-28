// A small box in the corner of every page on the site while something is downloading or upscaling.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const ext = globalThis.browser ?? chrome;
  const { h } = SBP;
  const TITLE = /^(\d+%|✓) · /;

  class Tray {
    constructor({ ask }) {
      this.ask = ask;
      this.jobs = [];
      this.mine = new Set(); // jobs seen working while this page was open, so they stay to say they're done
      this.head = h('strong', { 'aria-live': 'polite' });
      this.list = h('ul', { class: 'jobs' });
      this.fold = h('button', { type: 'button', class: 'text', onclick: () => { this.folded = !this.folded; this.draw(); } });
      this.el = h('div', { class: 'root tray', hidden: true, role: 'region', 'aria-label': 'Downloads' },
        h('div', { class: 'tray-head' }, this.head, this.fold,
          h('button', { type: 'button', class: 'text', onclick: () => { this.mine.clear(); this.closed = true; this.draw(); } }, 'Hide')),
        this.list);
      ext.storage.local.get({ downloads: [] }).then(({ downloads }) => this.take(downloads));
      ext.storage.onChanged.addListener((changes, area) => area === 'local' && changes.downloads && this.take(changes.downloads.newValue || []));
      document.addEventListener('visibilitychange', () => this.title());
    }

    take(jobs) {
      for (const job of jobs) {
        if (!SBP.jobs.active(job) || this.mine.has(job.id)) continue;
        this.mine.add(job.id);
        this.closed = false; // something new started, so show up again
      }
      this.jobs = jobs;
      this.draw();
    }

    draw() {
      const shown = this.jobs.filter((j) => this.mine.has(j.id));
      const busy = shown.filter(SBP.jobs.active);
      this.now = busy.find((j) => j.stage === 'upscaling') || busy[0];
      this.el.hidden = this.closed || !shown.length;
      this.head.textContent = !this.now ? (shown.some((j) => j.stage === 'failed') ? 'Finished, with a problem' : 'All done')
        : this.now.stage === 'upscaling' ? `Upscaling ${this.now.pct}%${busy.length > 1 ? `, ${busy.length - 1} more waiting` : ''}` : SBP.jobs.text(this.now, this.jobs);
      this.fold.textContent = this.folded ? 'Open' : 'Shrink';
      this.list.hidden = !!this.folded;
      const had = this.list.querySelector(':focus')?.dataset.key;
      this.list.replaceChildren(...shown.slice(0, 5).map((j) => SBP.jobs.row(j, this.jobs, this.ask)));
      if (had) this.list.querySelector(`[data-key="${had}"]`)?.focus();
      this.title();
    }

    // The tab's name shows how far it is, for when another tab is in front.
    title() {
      const plain = document.title.replace(TITLE, '');
      const working = this.now?.stage === 'upscaling' ? `${this.now.pct}% · ` : '';
      if (working) this.told = true;
      else if (!document.hidden) this.told = false;
      const next = (working || (this.told && !this.now ? '✓ · ' : '')) + plain;
      if (document.title !== next) document.title = next;
    }
  }

  SBP.Tray = Tray;
})();
