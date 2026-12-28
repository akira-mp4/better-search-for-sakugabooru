// Decides what to put where: the full results page on /post, just the better search box elsewhere.
(async () => {
  const SBP = globalThis.SBP;
  const ext = globalThis.browser ?? chrome;
  const { h } = SBP;
  const onList = /^\/post(\/index)?\/?$/.test(location.pathname);
  const html = document.documentElement;
  if (onList) html.classList.add('sbp-wait');

  const ready = new Promise((done) => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', done, { once: true });
    else done();
  });

  function host(className) {
    const el = h('div', { class: className });
    const root = el.attachShadow({ mode: 'open' });
    root.append(h('style', {}, SBP.css));
    // The site has one-key shortcuts and can't see that the user is typing in here.
    for (const type of ['keydown', 'keypress', 'keyup']) el.addEventListener(type, (e) => e.stopPropagation());
    return { el, root };
  }

  function mountTray() {
    const tray = new SBP.Tray({ ask: (message) => ext.runtime.sendMessage(message).catch(() => ({})) });
    const { el, root } = host('sbp-tray');
    root.append(tray.el);
    document.body.append(el);
  }

  function mountApp(store) {
    const content = document.querySelector('#content') || document.body;
    const app = new SBP.App(store);
    const { el, root } = host('sbp-app');
    root.append(app.el);
    for (const old of content.children) old.classList.add('sbp-old');
    content.prepend(el);
    // The search echoed beside the logo goes stale once the search changes. The chips show it instead.
    document.querySelector('#site-title > span')?.classList.add('sbp-old');
    html.classList.remove('sbp-wait');
    app.start();
  }

  function mountBox(store) {
    for (const form of document.querySelectorAll('#content form[action="/post"][method="get"]')) {
      const input = form.querySelector('input[name="tags"]');
      if (!input) continue;
      let q = SBP.query.parse(input.value);
      const box = new SBP.SearchBox({
        store,
        query: () => q,
        change: (next, { run } = {}) => {
          q = next;
          box.renderChips();
          if (run) box.go();
        },
        go: () => {
          const plan = SBP.query.plan(q, (t) => box.index?.count(t) ?? 0);
          location.href = '/post?tags=' + encodeURIComponent(plan.server) + (plan.rest ? '#also=' + encodeURIComponent(plan.rest) : '');
        },
        placeholder: 'Artist, series or technique',
      });
      const { el, root } = host('sbp-box');
      const front = !!form.closest('#static-index');
      root.append(h('div', { class: front ? 'root front' : 'root small' }, box.el));
      form.after(el);
      form.classList.add('sbp-old');
      if (input.autofocus) {
        box.input.focus();
        box.close(); // ready to type, but don't cover the page yet
      }
    }
  }

  function offerReturn(store) {
    const list = document.querySelector('#post-list');
    if (!list) return;
    list.before(h('p', {}, h('a', { href: '#', onclick: async (e) => {
      e.preventDefault();
      await store.set('enabled', true);
      location.reload();
    } }, 'Use Better Search on this page')));
  }

  try {
    const store = await SBP.Store.load();
    await ready;
    if (!store.get('enabled')) {
      if (onList) offerReturn(store);
    } else if (onList) mountApp(store);
    else mountBox(store);
    mountTray();
  } catch (e) {
    console.error('Better Search could not start:', e);
    for (const old of document.querySelectorAll('.sbp-old')) old.classList.remove('sbp-old');
  } finally {
    html.classList.remove('sbp-wait');
  }
})();
