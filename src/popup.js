// What the toolbar button shows: the same list of downloads, from any page.
(async () => {
  const SBP = globalThis.SBP;
  const ext = globalThis.browser ?? chrome;
  const { h } = SBP;
  const ask = (message) => ext.runtime.sendMessage(message).catch(() => ({}));
  const body = h('div', { class: 'view downloads toolbar' });
  document.body.style.cssText = 'margin: 0; background: #191919';
  const host = h('div');
  document.body.append(host);
  host.attachShadow({ mode: 'open' }).append(h('style', {}, SBP.css), h('div', { class: 'root' }, body));

  function draw(jobs) {
    body.replaceChildren(
      h('h3', {}, 'Your downloads'),
      jobs.length ? h('ul', { class: 'jobs' }, jobs.slice(0, 12).map((j) => SBP.jobs.row(j, jobs, ask)))
        : h('p', { class: 'quiet' }, 'Nothing yet. On Sakugabooru, point at a post and press the arrow.'),
      h('button', { type: 'button', class: 'text', onclick: () => ext.tabs.create({ url: 'https://www.sakugabooru.com/post' }) }, 'Open Sakugabooru'));
  }

  ext.storage.onChanged.addListener((changes, area) => area === 'local' && changes.downloads && draw(changes.downloads.newValue || []));
  draw((await ext.storage.local.get({ downloads: [] })).downloads);
  ask({ type: 'seen' });
})();
