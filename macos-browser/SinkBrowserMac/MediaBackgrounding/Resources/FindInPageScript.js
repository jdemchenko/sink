// FindInPageScript.js
// Highlights text matches in the current document and supports next/prev navigation.
(() => {
  'use strict';

  if (window.__sinkFindInPage) return;

  const MARK_CLASS = '__sink-find-mark';
  const ACTIVE_CLASS = '__sink-find-mark-active';
  const STYLE_ID = '__sink-find-style';

  let matches = [];
  let activeIndex = -1;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${MARK_CLASS} {
        background: rgba(94, 234, 212, 0.55) !important;
        color: #0b1c2c !important;
        border-radius: 3px !important;
        padding: 0 1px !important;
      }
      .${ACTIVE_CLASS} {
        background: #14b8a6 !important;
        color: #ffffff !important;
        box-shadow: 0 0 0 2px rgba(20, 184, 166, 0.45) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function clear() {
    for (const el of matches) {
      const parent = el.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(el.textContent || ''), el);
      parent.normalize();
    }
    matches = [];
    activeIndex = -1;
    return { total: 0, current: 0 };
  }

  function highlightActive(index) {
    if (!matches.length) return { total: 0, current: 0 };
    if (activeIndex >= 0 && matches[activeIndex]) {
      matches[activeIndex].classList.remove(ACTIVE_CLASS);
    }
    activeIndex = ((index % matches.length) + matches.length) % matches.length;
    const target = matches[activeIndex];
    target.classList.add(ACTIVE_CLASS);
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    } catch (_) {
      target.scrollIntoView();
    }
    return { total: matches.length, current: activeIndex + 1 };
  }

  function find(rawQuery) {
    clear();
    const query = String(rawQuery || '').trim();
    if (!query || !document.body) return { total: 0, current: 0 };

    ensureStyle();
    const needle = query.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const tag = p.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes = [];
    let current;
    while ((current = walker.nextNode())) {
      if (current.nodeValue.toLowerCase().includes(needle)) {
        textNodes.push(current);
      }
    }

    const MAX_MATCHES = 300;
    for (const node of textNodes) {
      if (matches.length >= MAX_MATCHES) break;
      const text = node.nodeValue;
      const lower = text.toLowerCase();
      let cursor = 0;
      let idx = lower.indexOf(needle, cursor);
      if (idx === -1) continue;

      const frag = document.createDocumentFragment();
      while (idx !== -1 && matches.length < MAX_MATCHES) {
        if (idx > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, idx)));
        }
        const mark = document.createElement('mark');
        mark.className = MARK_CLASS;
        mark.textContent = text.slice(idx, idx + query.length);
        frag.appendChild(mark);
        matches.push(mark);
        cursor = idx + query.length;
        idx = lower.indexOf(needle, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      if (node.parentNode) {
        node.parentNode.replaceChild(frag, node);
      }
    }

    return matches.length ? highlightActive(0) : { total: 0, current: 0 };
  }

  window.__sinkFindInPage = {
    find,
    next: () => highlightActive(activeIndex + 1),
    previous: () => highlightActive(activeIndex - 1),
    clear,
  };
})();
