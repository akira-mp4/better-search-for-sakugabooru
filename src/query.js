// Turns a Sakugabooru search string into a plain object the UI can edit, and back.
(() => {
  const SBP = (globalThis.SBP ??= {});

  // The site rejects searches with more plain tags than this. "~tag" and "name:value" are free.
  const TAG_LIMIT = 6;

  const META = new Set(
    ('user vote md5 rating source id width height score mpixels ratio date order parent pool ' +
      'ext limit change index holds pending sub unlocked show deleted').split(' ')
  );

  const SORTS = {
    newest: 'order:id_desc',
    oldest: 'order:id',
    top: 'order:score',
    lowest: 'order:score_asc',
    random: 'order:random',
    largest: 'order:mpixels',
  };
  const KINDS = { video: 'ext:mp4,webm', gif: 'ext:gif', still: 'ext:jpg,png' };
  const RATINGS = { s: 'rating:s', q: 'rating:q', e: 'rating:e', '-e': '-rating:e' };

  const DAY = /^\d{4}-\d{2}-\d{2}$/;

  const empty = () => ({
    all: [], any: [], none: [],
    sort: '', from: '', to: '', kind: '', score: 0, rating: '', source: '', user: '',
    extra: [],
  });

  const isMeta = (token) => {
    const m = /^-?([a-z0-9]+):./i.exec(token);
    return !!m && META.has(m[1].toLowerCase());
  };

  const keyOf = (table, value) => Object.keys(table).find((k) => table[k] === value);

  function parseDate(q, v) {
    let m;
    if (DAY.test(v)) [q.from, q.to] = [v, v];
    else if ((m = /^(?:>=)?(\d{4}-\d{2}-\d{2})(\.\.)?$/.exec(v))) q.from = m[1];
    else if ((m = /^(?:<=|\.\.)(\d{4}-\d{2}-\d{2})$/.exec(v))) q.to = m[1];
    else if ((m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(v))) [q.from, q.to] = [m[1], m[2]];
    else return false;
    return true;
  }

  // Returns false when the filter bar has no control for this token.
  function parseMeta(q, token) {
    const low = token.toLowerCase();
    const name = low.slice(0, low.indexOf(':'));
    const value = token.slice(token.indexOf(':') + 1);
    switch (name) {
      case 'order': {
        const sort = keyOf(SORTS, low);
        if (sort) q.sort = sort === 'newest' ? '' : sort;
        return !!sort;
      }
      case 'ext': {
        const kind = keyOf(KINDS, low);
        if (kind) q.kind = kind;
        return !!kind;
      }
      case 'rating':
      case '-rating': {
        const rating = keyOf(RATINGS, name + ':' + value[0].toLowerCase());
        if (rating) q.rating = rating;
        return !!rating;
      }
      case 'date':
        return parseDate(q, value);
      case 'score': {
        const m = /^(?:(>=|>)(\d+)|(\d+)\.\.)$/.exec(value);
        if (m) q.score = m[3] ? +m[3] : +m[2] + (m[1] === '>' ? 1 : 0);
        return !!m;
      }
      case 'source': {
        const m = /^\*(.+)\*$/.exec(value);
        if (m) q.source = m[1].replaceAll('*', ' ');
        return !!m;
      }
      case 'user':
        q.user = value;
        return true;
      default:
        return false;
    }
  }

  function addTag(q, tag, mode = 'all') {
    removeTag(q, tag);
    q[mode].push(tag);
    return q;
  }

  function removeTag(q, tag) {
    for (const k of ['all', 'any', 'none']) q[k] = q[k].filter((t) => t !== tag);
    return q;
  }

  function parse(text) {
    const q = empty();
    for (const token of (text || '').trim().split(/\s+/).filter(Boolean)) {
      if (isMeta(token)) {
        if (!parseMeta(q, token)) q.extra.push(token);
        continue;
      }
      const mode = token.length > 1 ? { '-': 'none', '~': 'any' }[token[0]] : undefined;
      addTag(q, (mode ? token.slice(1) : token).toLowerCase(), mode || 'all');
    }
    return q;
  }

  function metaTokens(q) {
    const out = [];
    if (q.from && q.to) out.push(q.from === q.to ? `date:${q.from}` : `date:${q.from}..${q.to}`);
    else if (q.from) out.push(`date:>=${q.from}`);
    else if (q.to) out.push(`date:<=${q.to}`);
    if (q.kind) out.push(KINDS[q.kind]);
    if (q.score > 0) out.push(`score:>=${q.score}`);
    if (q.rating) out.push(RATINGS[q.rating]);
    // A space would end the token, so spaces become wildcards.
    if (q.source.trim()) out.push(`source:*${q.source.trim().replace(/\s+/g, '*')}*`);
    if (q.user.trim()) out.push(`user:${q.user.trim().replace(/\s+/g, '_')}`);
    if (q.sort) out.push(SORTS[q.sort]);
    return [...q.extra, ...out];
  }

  const join = (q, all, none) =>
    [...all, ...q.any.map((t) => '~' + t), ...none.map((t) => '-' + t), ...metaTokens(q)].join(' ');

  const stringify = (q) => join(q, q.all, q.none);

  const matcher = (tag) => {
    if (!tag.includes('*')) return (tags) => tags.has(tag);
    const re = new RegExp(
      '^' + tag.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'
    );
    return (tags) => [...tags].some((t) => re.test(t));
  };

  // Splits a search into the part the site will accept and the part we check ourselves.
  // The site gets the tags that shrink the results most: rare wanted tags, common unwanted ones.
  function plan(q, countOf = () => 0) {
    if (q.all.length + q.none.length <= TAG_LIMIT) return { server: stringify(q), rest: '', test: null };
    const all = [...q.all].sort((a, b) => countOf(a) - countOf(b));
    const none = [...q.none].sort((a, b) => countOf(b) - countOf(a));
    const sentAll = all.slice(0, TAG_LIMIT);
    const sentNone = none.slice(0, TAG_LIMIT - sentAll.length);
    const restAll = all.slice(sentAll.length);
    const restNone = none.slice(sentNone.length);
    const need = restAll.map(matcher);
    const ban = restNone.map(matcher);
    return {
      server: join(q, sentAll, sentNone),
      rest: [...restAll, ...restNone.map((t) => '-' + t)].join(' '),
      test: (tags) => need.every((m) => m(tags)) && !ban.some((m) => m(tags)),
    };
  }

  const pretty = (tag) => tag.replaceAll('_', ' ');

  const SORT_LABELS = {
    '': 'Newest', oldest: 'Oldest', top: 'Top score', lowest: 'Lowest score',
    random: 'Random', largest: 'Biggest size',
  };
  const KIND_LABELS = { '': 'Everything', video: 'Videos', gif: 'GIFs', still: 'Still images' };
  const RATING_LABELS = { '': 'Any', s: 'Safe', '-e': 'Not explicit', q: 'Questionable', e: 'Explicit' };

  // The filters in use, as short labels, each with the change that removes it.
  function activeFilters(q) {
    const out = [];
    const add = (label, clear) => out.push({ label, clear });
    if (q.from || q.to) {
      const label = q.from && q.to ? `${q.from} to ${q.to}` : q.from ? `since ${q.from}` : `until ${q.to}`;
      add(label, { from: '', to: '' });
    }
    if (q.kind) add(KIND_LABELS[q.kind], { kind: '' });
    if (q.score) add(`score ${q.score}+`, { score: 0 });
    if (q.rating) add(`rating: ${RATING_LABELS[q.rating].toLowerCase()}`, { rating: '' });
    if (q.source) add(`source: ${q.source}`, { source: '' });
    if (q.user) add(`uploader: ${q.user}`, { user: '' });
    return out;
  }

  function describe(q) {
    const parts = [
      ...q.all.map(pretty),
      ...(q.any.length ? [q.any.map(pretty).join(' or ')] : []),
      ...q.none.map((t) => 'not ' + pretty(t)),
      ...q.extra,
      ...activeFilters(q).map((f) => f.label),
    ];
    if (q.sort) parts.push(SORT_LABELS[q.sort].toLowerCase());
    return parts.join(', ') || 'All posts';
  }

  SBP.query = {
    TAG_LIMIT, SORT_LABELS, KIND_LABELS, RATING_LABELS,
    empty, parse, stringify, plan, addTag, removeTag, isMeta, pretty, describe, activeFilters,
  };
})();
