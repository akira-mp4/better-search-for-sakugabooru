// Names for downloaded files. Used by the page and by the background script.
(() => {
  const SBP = (globalThis.SBP ??= {});

  const TYPES = ['mp4', 'webm', 'gif', 'jpg', 'jpeg', 'png'];
  const VIDEO = ['mp4', 'webm'];

  // Windows, Mac and Linux each ban some characters. Drop them all, plus invisible ones.
  const safeName = (text) =>
    text.replace(/[<>:"/\\|?*]/g, ' ').replace(/\p{C}/gu, '').replace(/\s+/g, ' ').replace(/^[\s.~]+|[\s.]+$/g, '');

  const cut = (text, max) => (text.length > max ? text.slice(0, max).trim() : text);

  // "yutaka nakamura - cowboy bebop #26 - 123456"
  function fileName(post, typeOf) {
    const of = (type) => [...post.tagSet].filter((t) => typeOf(t) === type).map((t) => t.replaceAll('_', ' '));
    const artists = of('artist').filter((a) => a !== 'artist unknown');
    const all = of('copyright');
    const series = all.find((s) => !s.endsWith(' series')) || all[0] || '';
    const source = post.source && !/^https?:/.test(post.source) ? post.source : '';
    const parts = [cut(artists.slice(0, 3).join(', '), 60), cut([series, source].filter(Boolean).join(' '), 60), String(post.id)];
    return safeName(parts.map(safeName).filter(Boolean).join(' - '));
  }

  // Only files from the site itself are ever downloaded.
  function siteFile(address) {
    let url;
    try {
      url = new URL(address);
    } catch {
      return null;
    }
    const ext = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase();
    const ours = url.protocol === 'https:' && /^(www\.)?sakugabooru\.com$/.test(url.hostname) && url.pathname.startsWith('/data/');
    return ours && TYPES.includes(ext) ? { url: url.href, ext, video: VIDEO.includes(ext) } : null;
  }

  SBP.files = { safeName, fileName, siteFile };
})();
