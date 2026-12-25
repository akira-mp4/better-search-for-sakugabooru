// The search field: tags as chips, with suggestions underneath.
(() => {
  const SBP = (globalThis.SBP ??= {});
  const { h } = SBP;

  const MODE_WORD = { all: '', none: 'not ', any: 'or ' };
  const num = (n) => n.toLocaleString();

  class SearchBox {
    // query(): current search. change(q): apply a new one. go(): the Search button was pressed.
    constructor({ store, query, change, go, placeholder }) {
      Object.assign(this, { store, query, change, go, placeholder });
      this.rows = [];
      this.active = -1;
      this.chips = h('div', { class: 'chips' });
      this.input = h('input', {
        type: 'text', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'sbp-options',
        'aria-autocomplete': 'list', 'aria-label': 'Search tags', autocomplete: 'off', spellcheck: 'false',
        oninput: () => this.open(),
        onfocus: () => this.open(),
        onclick: () => this.open(),
        onkeydown: (e) => this.#key(e),
      });
      this.list = h('div', { class: 'options', id: 'sbp-options', role: 'listbox', 'aria-label': 'Suggestions', hidden: true });
      // Keep focus in the input while the mouse uses the list.
      this.list.addEventListener('mousedown', (e) => e.preventDefault());
      this.field = h('div', { class: 'field', onclick: (e) => e.target === this.field && this.input.focus() }, this.chips, this.input);
      this.el = h(
        'form',
        { class: 'search', role: 'search', onsubmit: (e) => { e.preventDefault(); this.#submit(); } },
        this.field,
        h('button', { class: 'go', type: 'submit' }, 'Search'),
        this.list
      );
      this.el.addEventListener('focusout', (e) => {
        if (!this.el.contains(e.relatedTarget)) this.close();
      });
      this.renderChips();
    }

    // ---- chips

    renderChips() {
      const q = this.query();
      const chip = (tag, mode) => {
        const label = MODE_WORD[mode] + SBP.query.pretty(tag);
        const name = h('button', {
          type: 'button', class: 'chip-name', 'aria-haspopup': 'true', title: 'Change this tag',
          onclick: () => this.#chipMenu(name, tag, mode),
        }, label);
        return h('span', { class: `chip ${mode} t-${this.typeOf(tag)}` }, name, this.#cross(label, () => {
          this.change(SBP.query.removeTag(structuredClone(this.query()), tag));
        }));
      };
      this.chips.replaceChildren(
        ...q.all.map((t) => chip(t, 'all')),
        ...q.any.map((t) => chip(t, 'any')),
        ...q.none.filter((t) => !this.owned?.(t)).map((t) => chip(t, 'none')),
        ...q.extra.map((raw) =>
          h('span', { class: 'chip extra' }, h('span', { class: 'chip-name' }, raw), this.#cross(raw, () => {
            const next = structuredClone(this.query());
            next.extra = next.extra.filter((x) => x !== raw);
            this.change(next);
          }))
        )
      );
      this.input.placeholder = this.chips.childElementCount ? '' : this.placeholder;
    }

    #cross(label, onclick) {
      return h('button', {
        type: 'button', class: 'x', 'aria-label': `Remove ${label}`,
        onclick: () => { onclick(); this.input.focus(); },
      }, '×');
    }

    typeOf(tag) {
      return this.index?.get(tag)?.type ?? this.types?.[tag] ?? 'general';
    }

    #chipMenu(anchor, tag, mode) {
      this.close();
      let close;
      const item = (label, now, run) =>
        h('button', { type: 'button', class: now ? 'on' : '', 'aria-pressed': String(now), onclick: () => { close(); run(); } }, label);
      const set = (m) => () => this.change(SBP.query.addTag(structuredClone(this.query()), tag, m));
      close = SBP.popup(anchor, h('div', { class: 'menu' },
        item('Must have it', mode === 'all', set('all')),
        item('Leave it out', mode === 'none', set('none')),
        item('Any of the “or” tags', mode === 'any', set('any'))
      ));
    }

    // ---- suggestions

    open() {
      this.wanted = true;
      const text = this.input.value;
      this.#loadIndex();
      const rows = text.trim() ? this.#typedRows(text) : this.#restRows();
      this.#show(rows, text.trim() ? 0 : -1);
    }

    #loadIndex() {
      if (this.index || this.loading) return;
      this.loading = true;
      this.store.index().then(
        (index) => {
          this.index = index;
          this.renderChips();
        },
        () => { this.failed = true; }
      ).finally(() => {
        this.loading = false;
        if (this.wanted) this.open();
      });
    }

    #typedRows(text) {
      if (!this.index) {
        return this.failed
          ? [{ kind: 'words', items: this.#rawItems(text) }]
          : [{ kind: 'note', text: 'Loading the tag list…' }];
      }
      const mode = { '-': 'none', '~': 'any' }[text.trim()[0]] || 'all';
      const bare = mode === 'all' ? text : text.trim().slice(1);
      const q = this.query();
      const skip = new Set([...q.all, ...q.any, ...q.none]);
      const single = this.index.suggest(bare, { skip, limit: 9 });
      const items = this.index.interpret(text);
      const rows = single.map((s) => ({ kind: 'tag', ...s, mode }));
      // Several tags typed at once: offer to add them all together.
      const many = items.length > 1 || (items.length === 1 && items[0].raw);
      if (many && !(single[0]?.strong && !single[0].typo)) return [{ kind: 'words', items }];
      if (many) rows.push({ kind: 'words', items });
      if (!rows.length) rows.push({ kind: 'note', text: 'No tag matches that.' });
      return rows;
    }

    #rawItems(text) {
      return text.trim().split(/\s+/).map((raw) => ({ raw }));
    }

    #restRows() {
      const rows = [];
      const saved = this.store.get('saved');
      const recent = this.store.get('recent').filter((r) => !saved.includes(r)).slice(0, 5);
      if (saved.length) rows.push({ kind: 'head', text: 'Saved searches' }, ...saved.map((text) => ({ kind: 'search', text, saved: true })));
      if (recent.length) rows.push({ kind: 'head', text: 'Recent searches' }, ...recent.map((text) => ({ kind: 'search', text })));
      if (this.index) {
        const q = this.query();
        const skip = new Set([...q.all, ...q.any, ...q.none, 'animated']);
        rows.push({ kind: 'head', text: 'Popular techniques' });
        for (const tag of this.index.top('general', saved.length + recent.length > 5 ? 6 : 10, skip)) rows.push({ kind: 'tag', tag, mode: 'all', plain: true });
      }
      return rows;
    }

    #show(rows, active) {
      this.rows = [];
      const kids = rows.map((row) => {
        if (row.kind === 'head') return h('div', { class: 'head', role: 'presentation' }, row.text);
        if (row.kind === 'note') return h('div', { class: 'note' }, row.text);
        const i = this.rows.push(row) - 1;
        row.el = h('div', { class: 'option', role: 'option', id: `sbp-option-${i}`, onmousemove: () => this.#activate(i), onclick: () => this.#pick(row) }, this.#rowContent(row));
        return row.el;
      });
      if (rows.some((r) => r.kind === 'tag')) {
        kids.push(h('div', { class: 'keys' }, 'Enter adds a tag. Shift + Enter leaves it out.'));
      }
      this.list.replaceChildren(...kids);
      this.list.hidden = !kids.length;
      this.input.setAttribute('aria-expanded', String(!this.list.hidden));
      this.active = -1;
      this.#activate(Math.min(active, this.rows.length - 1));
    }

    #rowContent(row) {
      if (row.kind === 'tag') {
        const { tag, via, mode, plain } = row;
        return [
          h('span', { class: `name t-${tag.type}` }, MODE_WORD[mode] + SBP.query.pretty(tag.name),
            via && h('span', { class: 'via' }, ` (${SBP.query.pretty(via)})`)),
          !plain && h('span', { class: 'kind' }, SBP.tags.TYPE_LABELS[tag.type]),
          h('span', { class: 'count' }, num(tag.count)),
          h('button', {
            type: 'button', class: 'out', tabindex: '-1', title: 'Leave this out', 'aria-label': `Leave out ${SBP.query.pretty(tag.name)}`,
            onclick: (e) => { e.stopPropagation(); this.#pick(row, 'none'); },
          }, '−'),
        ];
      }
      if (row.kind === 'search') {
        return [
          h('span', { class: 'name' }, SBP.query.describe(SBP.query.parse(row.text))),
          h('button', {
            type: 'button', class: 'out', tabindex: '-1', 'aria-label': 'Forget this search', title: 'Forget this search',
            onclick: (e) => {
              e.stopPropagation();
              this.store.set(row.saved ? 'saved' : 'recent', this.store.get(row.saved ? 'saved' : 'recent').filter((x) => x !== row.text));
              this.forgot?.();
              this.open();
            },
          }, '×'),
        ];
      }
      return h('span', { class: 'name words' }, 'Search ', row.items.map((it) =>
        it.raw
          ? h('b', {}, it.raw)
          : h('b', { class: `t-${it.type}${it.known ? '' : ' unknown'}` }, MODE_WORD[it.mode] + SBP.query.pretty(it.name))
      ));
    }

    #activate(i) {
      if (i === this.active) return;
      this.rows[this.active]?.el.classList.remove('active');
      this.rows[this.active]?.el.setAttribute('aria-selected', 'false');
      this.active = i;
      const row = this.rows[i];
      if (!row) return this.input.removeAttribute('aria-activedescendant');
      row.el.classList.add('active');
      row.el.setAttribute('aria-selected', 'true');
      row.el.scrollIntoView({ block: 'nearest' });
      this.input.setAttribute('aria-activedescendant', row.el.id);
    }

    close() {
      this.wanted = false;
      this.list.hidden = true;
      this.input.setAttribute('aria-expanded', 'false');
      this.#activate(-1);
    }

    #pick(row, mode) {
      if (row.kind === 'search') {
        this.input.value = '';
        this.close();
        this.change(SBP.query.parse(row.text), { run: true });
        return;
      }
      const next = structuredClone(this.query());
      if (row.kind === 'tag') SBP.query.addTag(next, row.tag.name, mode || row.mode);
      else this.#addItems(next, row.items);
      this.input.value = '';
      this.change(next);
      this.input.focus();
      this.close();
    }

    #addItems(q, items) {
      for (const it of items) {
        if (!it.raw) {
          SBP.query.addTag(q, it.name, it.mode);
          continue;
        }
        // Let the parser file "order:score" and friends under the right filter.
        const part = SBP.query.parse(it.raw);
        for (const mode of ['all', 'any', 'none']) for (const t of part[mode]) SBP.query.addTag(q, t, mode);
        q.extra.push(...part.extra.filter((x) => !q.extra.includes(x)));
        for (const key of ['sort', 'from', 'to', 'kind', 'score', 'rating', 'source', 'user']) if (part[key]) q[key] = part[key];
      }
    }

    // Turns whatever is still in the box into tags. True if there was anything.
    commitText() {
      const text = this.input.value.trim();
      if (!text) return false;
      const items = this.index ? this.index.interpret(text) : this.#rawItems(text);
      const next = structuredClone(this.query());
      this.#addItems(next, items);
      this.input.value = '';
      this.change(next);
      return true;
    }

    #submit() {
      this.commitText();
      this.close();
      this.go?.();
    }

    #key(e) {
      if (e.isComposing) return;
      const open = !this.list.hidden;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!open) return this.open();
        const n = this.rows.length;
        if (n) this.#activate(((e.key === 'ArrowDown' ? this.active + 1 : this.active - 1) + n) % n || 0);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const row = open && this.rows[this.active];
        if (row) this.#pick(row, e.shiftKey && row.kind === 'tag' ? 'none' : undefined);
        else this.#submit();
      } else if (e.key === 'Escape' && open) {
        e.stopPropagation();
        this.close();
      } else if (e.key === 'Backspace' && !this.input.value) {
        const q = structuredClone(this.query());
        const last = (list) => list.findLast((t) => !this.owned?.(t));
        const key = ['extra', 'none', 'any', 'all'].find((k) => last(q[k]));
        if (key) {
          const gone = last(q[key]);
          q[key] = q[key].filter((t) => t !== gone);
          this.change(q);
        }
      }
    }
  }

  SBP.SearchBox = SearchBox;
})();
