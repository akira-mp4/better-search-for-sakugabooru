// The three things we ask the site for: posts, how many there are, and the tag list.
(() => {
  const SBP = (globalThis.SBP ??= {});

  const url = (path, params) => {
    const pairs = Object.entries(params).filter(([, v]) => v !== '' && v !== undefined);
    return path + '?' + pairs.map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  };

  async function get(address, signal) {
    let res;
    try {
      res = await fetch(address, { signal, credentials: 'same-origin' });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error("Couldn't reach Sakugabooru. Check your connection.");
    }
    if (res.ok) return res;
    const reason = await res.json().then((j) => j.reason, () => '');
    if (reason) throw new Error(reason.replace(/^(Error: )+/, ''));
    throw new Error(res.status === 429 ? 'Sakugabooru says to slow down. Wait a moment.' : `Sakugabooru had a problem (${res.status}).`);
  }

  // { posts, types } where types maps tag name to "artist", "copyright" and so on.
  async function posts({ tags, page = 1, limit = 40, signal }) {
    const res = await get(url('/post.json', { api_version: 2, include_tags: 1, limit, page, tags }), signal);
    const data = await res.json();
    return { posts: data.posts || [], types: data.tags || {} };
  }

  async function count(tags, signal) {
    const res = await get(url('/post.xml', { limit: 1, tags }), signal);
    const m = /<posts[^>]*\bcount="(\d+)"/.exec((await res.text()).slice(0, 400));
    return m ? +m[1] : null;
  }

  async function allTags() {
    const [list, summary] = await Promise.all([
      get('/tag.json?limit=0&order=count').then((r) => r.json()),
      // Only used for other spellings, so carry on without it.
      get('/tag/summary.json').then((r) => r.json()).catch(() => ({ data: '' })),
    ]);
    const aliases = new Map();
    for (const entry of summary.data.split(' ')) {
      const [, name, ...rest] = entry.split('`');
      const names = rest.filter(Boolean);
      if (names.length) aliases.set(name, names);
    }
    return list
      .filter((t) => t.count > 0)
      .map((t) => ({
        name: t.name,
        type: SBP.tags.TYPES[t.type] || 'general',
        count: t.count,
        aliases: aliases.get(t.name) || [],
      }));
  }

  SBP.api = { posts, count, allTags };
})();
