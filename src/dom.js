// Tiny element builder. Text always goes in as text, never as HTML.
(() => {
  const SBP = (globalThis.SBP ??= {});

  SBP.h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (typeof value === 'string') el.setAttribute(key, value);
      else if (key in el) el[key] = value;
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
    return el;
  };

  // A little menu next to a button. Closes on Escape, on an outside click, or when `close` is called.
  let closeOpen = null;
  SBP.popup = (anchor, content, { onClose, align = 'left' } = {}) => {
    const again = closeOpen?.anchor === anchor;
    closeOpen?.();
    if (again) return null;
    const root = anchor.getRootNode();
    const box = SBP.h('div', { class: 'popup' }, content);
    const host = anchor.closest('dialog') || root.querySelector('.root'); // an open dialog covers everything else
    host.append(box);
    const base = host.getBoundingClientRect();
    const at = anchor.getBoundingClientRect();
    const left = align === 'right' ? at.right - base.left - box.offsetWidth : at.left - base.left;
    const above = at.bottom + 4 + box.offsetHeight > innerHeight && at.top > innerHeight - at.bottom;
    const top = above ? Math.max(4, at.top - 4 - box.offsetHeight) : at.bottom + 4;
    box.style.top = `${top - base.top}px`;
    box.style.left = `${Math.max(0, Math.min(left, base.width - box.offsetWidth))}px`;
    const outside = (e) => {
      const path = e.composedPath();
      if (!path.includes(box) && !path.includes(anchor)) close();
    };
    const escape = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault(); // or a dialog behind it would close too
      close();
      anchor.focus();
    };
    const close = () => {
      if (closeOpen !== close) return;
      closeOpen = null;
      document.removeEventListener('pointerdown', outside, true);
      root.removeEventListener('keydown', escape, true);
      box.remove();
      anchor.setAttribute('aria-expanded', 'false');
      onClose?.();
    };
    close.anchor = anchor;
    closeOpen = close;
    document.addEventListener('pointerdown', outside, true);
    root.addEventListener('keydown', escape, true);
    anchor.setAttribute('aria-expanded', 'true');
    box.querySelector('button, input, select, a')?.focus();
    return close;
  };
})();
