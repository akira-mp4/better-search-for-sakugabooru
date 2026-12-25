// Every tag on the site, held in memory so suggestions are instant and forgiving.
(() => {
  const SBP = (globalThis.SBP ??= {});

  const TYPES = { 0: 'general', 1: 'artist', 2: 'general', 3: 'copyright', 4: 'terminology', 5: 'meta' };
  const TYPE_LABELS = {
    general: 'Technique', artist: 'Artist', copyright: 'Series', terminology: 'Signature move', meta: 'Info',
  };

  const FILLER = new Set('a an and animation animations by clips from in made of on scene scenes the with'.split(' '));
  const NOT = new Set(['not', 'without']);

  const norm = (s) =>
    s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  // Japanese names get romanised many ways: Yuuki / Yuki, Satou / Sato, Yoh / Yo.
  const loosen = (s) =>
    s.replace(/ou/g, 'o').replace(/oh(?=[^aeiou]|$)/g, 'o').replace(/([aeiou])\1+/g, '$1');

  // Edit distance, giving up once it passes `max`. Swapped neighbours count as one mistake.
  function distance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let before = [];
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
        row.push(d);
        if (d < best) best = d;
      }
      if (best > max) return max + 1;
      before = prev;
      prev = row;
    }
    return prev[b.length];
  }

  const allowance = (word) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

  // How well a typed phrase fits a tag. `hay` starts with a space so " x" means "a word starting with x".
  function fit(hay, phrase, words) {
    if (hay.length === phrase.length + 1 && hay.endsWith(phrase)) return 1000;
    if (hay.startsWith(' ' + phrase)) return 250;
    if (hay.includes(' ' + phrase)) return 230;
    if (words.every((w) => hay.includes(' ' + w))) return 170;
    if (phrase.length > 2 && words.every((w) => hay.includes(w))) return 40;
    return 0;
  }

  const STRONG = 100;

  class TagIndex {
    // rows: [{ name, type, count, aliases }]
    constructor(rows) {
      this.tags = rows
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count)
        .map((r) => {
          const hay = ' ' + norm(r.name);
          return {
            ...r,
            hay,
            loose: loosen(hay),
            alts: r.aliases.map((a) => [a, ' ' + norm(a)]),
            pop: Math.log10(r.count + 1) * 40,
          };
        });
      this.byName = new Map(this.tags.map((t) => [t.name, t]));
      this.byPhrase = new Map();
      const learn = (phrase, tag) => {
        if (phrase && !this.byPhrase.has(phrase)) this.byPhrase.set(phrase, tag);
      };
      // Order matters: real names win over aliases, which win over guesses.
      for (const t of this.tags) learn(t.hay.slice(1), t);
      for (const t of this.tags) for (const [, alt] of t.alts) learn(alt.slice(1), t);
      for (const t of this.tags) {
        if (t.type !== 'artist') continue;
        const parts = t.hay.slice(1).split(' ');
        if (parts.length === 2) learn(parts[1] + ' ' + parts[0], t);
      }
      for (const t of this.tags) learn(t.loose.slice(1), t);
    }

    get(name) {
      return this.byName.get(name);
    }

    count(name) {
      return this.byName.get(name)?.count ?? 0;
    }

    find(text) {
      const phrase = norm(text);
      return this.byName.get(text.toLowerCase()) || this.byPhrase.get(phrase) || this.byPhrase.get(loosen(phrase));
    }

    // Best tags for what has been typed so far: [{ tag, via, score, strong }]
    suggest(text, { limit = 10, skip = new Set(), fuzzy = true } = {}) {
      const phrase = norm(text);
      if (!phrase) return [];
      const words = phrase.split(' ');
      const loosePhrase = loosen(phrase);
      const looseWords = loosePhrase.split(' ');
      const found = [];
      for (const tag of this.tags) {
        if (skip.has(tag.name)) continue;
        let score = fit(tag.hay, phrase, words);
        let via = '';
        for (const [alias, hay] of tag.alts) {
          const s = fit(hay, phrase, words) - 15;
          if (s > score) [score, via] = [s, alias];
        }
        if (score < STRONG) {
          const s = fit(tag.loose, loosePhrase, looseWords);
          if (s >= STRONG) [score, via] = [Math.min(s, 230) - 40, ''];
        }
        if (score > 0) found.push({ tag, via, score: score + tag.pop, strong: score >= STRONG });
      }
      if (fuzzy && !found.some((f) => f.strong)) found.push(...this.#misspelt(words, skip, found));
      return found.sort((a, b) => b.score - a.score).slice(0, limit);
    }

    #misspelt(words, skip, already) {
      const seen = new Set(already.map((f) => f.tag));
      const out = [];
      for (const tag of this.tags) {
        if (skip.has(tag.name) || seen.has(tag)) continue;
        const parts = tag.hay.slice(1).split(' ');
        let total = 0;
        for (const w of words) {
          const max = allowance(w);
          let best = max + 1;
          for (const p of parts) {
            best = Math.min(best, distance(w, p, max));
            // Still typing: compare with the start of a longer word too.
            if (p.length > w.length && w.length > 4) best = Math.min(best, distance(w, p.slice(0, w.length), max));
            if (!best) break;
          }
          if (best > max) { total = -1; break; }
          total += best;
        }
        if (total > 0) out.push({ tag, via: '', score: 140 - total * 40 + tag.pop, strong: true, typo: true });
      }
      return out;
    }

    // Reads a whole sentence: "fighting by nakamura yutaka not cgi" becomes three tags.
    // Returns [{ name, mode, known, type }] and { raw } for things like "order:score".
    interpret(text) {
      const words = text.trim().split(/\s+/).filter(Boolean);
      const plain = (w) => !SBP.query.isMeta(w) && !(w.length > 1 && /^[-~]/.test(w));
      const items = [];
      const seen = new Set();
      let mode = 'all';
      const push = (tag, name) => {
        if (!seen.has(name)) items.push({ name, mode, known: !!tag, type: tag?.type ?? 'general' });
        seen.add(name);
        mode = 'all';
      };
      for (let i = 0; i < words.length; ) {
        let first = words[i];
        if (SBP.query.isMeta(first)) {
          items.push({ raw: first });
          i++;
          continue;
        }
        if (!plain(first)) {
          mode = first[0] === '-' ? 'none' : 'any';
          first = first.slice(1);
        }
        if (first.includes('*')) {
          push({ type: 'general' }, first.toLowerCase());
          i++;
          continue;
        }
        let run = 1;
        while (i + run < words.length && run < 12 && plain(words[i + run])) run++;
        const phrase = (n) => [first, ...words.slice(i + 1, i + n)].join(' ');

        let hit = null;
        let used = 0;
        for (let n = run; n > 0 && !hit; n--) if ((hit = this.find(phrase(n)))) used = n;
        const low = first.toLowerCase();
        if (used < 2 && NOT.has(low) && run > 1) {
          mode = 'none';
          i++;
          continue;
        }
        if (used < 2 && FILLER.has(low) && words.length > 1) {
          i++;
          continue;
        }
        for (let n = Math.min(run, 4); n > 0 && !hit; n--) {
          const text = phrase(n);
          if (norm(text).length < 3) continue;
          const [best] = this.suggest(text, { limit: 1, fuzzy: n === 1 });
          if (best?.strong) [hit, used] = [best.tag, n];
        }
        if (hit || norm(first)) push(hit, hit ? hit.name : low);
        i += used || 1;
      }
      return items;
    }

    top(type, n, skip = new Set()) {
      return this.tags.filter((t) => t.type === type && !skip.has(t.name)).slice(0, n);
    }
  }

  SBP.tags = { TagIndex, TYPES, TYPE_LABELS, norm, loosen, distance };
})();
