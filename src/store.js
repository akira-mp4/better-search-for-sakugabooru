// Saved settings and the cached tag list, kept in the browser's extension storage.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const ext = globalThis.browser ?? chrome;

  const DEFAULTS = {
    enabled: true,
    size: 220,
    details: true,
    hover: true,
    crop: false,
    quick: true,
    upscale: 2, // times bigger; 0 saves the original
    keepOriginal: false,
    ask: true, // show the choices before each download
    notify: true,
    hidden: [], // tags to never show
    saved: [], // search strings
    recent: [],
  };
  const MAX_AGE = 3 * 24 * 60 * 60 * 1000;
  const TYPES = ['general', 'artist', 'copyright', 'terminology', 'meta'];

  const pack = (rows) =>
    rows.map((r) => [r.name, TYPES.indexOf(r.type), r.count, ...r.aliases].join('\t')).join('\n');
  const unpack = (text) =>
    text.split('\n').map((line) => {
      const [name, type, count, ...aliases] = line.split('\t');
      return { name, type: TYPES[type], count: +count, aliases };
    });

  class Store {
    static async load() {
      const store = new Store();
      store.values = { ...DEFAULTS, ...(await ext.storage.local.get(Object.keys(DEFAULTS))) };
      ext.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        for (const [key, { newValue }] of Object.entries(changes)) {
          if (key in DEFAULTS) store.values[key] = newValue ?? DEFAULTS[key];
        }
      });
      return store;
    }

    get(key) {
      return this.values[key];
    }

    set(key, value) {
      this.values[key] = value;
      return ext.storage.local.set({ [key]: value });
    }

    toggle(key, item) {
      const list = this.get(key);
      const has = list.includes(item);
      this.set(key, has ? list.filter((x) => x !== item) : [item, ...list]);
      return !has;
    }

    // Building a search step by step should leave one recent entry, not one per step.
    addRecent(text) {
      const now = Date.now();
      const replace = this.lastRecent && now - this.lastRecent.at < 60000 ? this.lastRecent.text : null;
      const rest = this.get('recent').filter((r) => r !== text && r !== replace);
      this.set('recent', [text, ...rest].slice(0, 8));
      this.lastRecent = { text, at: now };
    }

    // Loads the tag list once per page. Old copies are used right away and refreshed behind the scenes.
    index() {
      this.indexPromise ??= this.#loadIndex().catch((e) => {
        this.indexPromise = null;
        throw e;
      });
      return this.indexPromise;
    }

    async #loadIndex() {
      const { tagCache } = await ext.storage.local.get('tagCache');
      const refresh = async () => {
        const rows = await SBP.api.allTags();
        ext.storage.local.set({ tagCache: { at: Date.now(), data: pack(rows) } }).catch(() => {});
        return rows;
      };
      if (!tagCache) return new SBP.tags.TagIndex(await refresh());
      if (Date.now() - tagCache.at > MAX_AGE) refresh().catch(() => {});
      return new SBP.tags.TagIndex(unpack(tagCache.data));
    }
  }

  SBP.Store = Store;
})();
