/*
  A bead id, anywhere in the app, copies itself when you tap it (bc-r0mwq).

  **One delegated listener, not a change at every call site.** Bead ids are drawn by
  ~80 templates across twenty files, most as `<span class="pill id">`, but that class is
  not a bead marker: the same pill holds commands, commit hashes, workspace names and
  error codes. So the test is the element's *text* — a leaf whose whole content is a bead
  id (`bc-r0mwq`, `bc-obucr.28`, `cl-ltnm`) — which covers every template that exists
  today and every one written after it without anybody remembering this file. An element
  can also opt in explicitly with `data-copy="<text>"`.

  **The copy wins the tap.** A bead id inside a clickable card copies and does *not* also
  open the card, because a click that did both would make copying useless on the inbox.
  Holding ⌘, Ctrl, Shift or Alt gives the tap back to whatever else wanted it.

  **Two clipboard paths, because the daemon is usually plain http.** `navigator.clipboard`
  only exists in a secure context, and a phone on the tailnet address is not one; the
  hidden-textarea `execCommand('copy')` fallback is what actually runs there (and in the
  Android WebView).

  Additive, like report.js: everything is inside a `try`, and a page where this file
  failed to load is exactly the page it was before.
*/
(() => {
  try {
    /** A bead id: a short lowercase prefix, a dash, a short id, optional `.N` children. */
    const BEAD_ID = /^[a-z][a-z0-9]{1,7}-[a-z0-9]{2,10}(?:\.\d+)*$/;
    const SKIP = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';
    const LEAF_TAGS = new Set(['SPAN', 'CODE', 'SMALL', 'B', 'STRONG', 'EM', 'I', 'TD', 'A', 'KBD', 'MARK', 'DIV']);

    /** `class="id"`, `pill id`, `p0-row-id`, `p0-adv-kid-id` — the classes ids are drawn in. */
    const isIdClass = (el) => [...el.classList].some((c) => c === 'id' || c.endsWith('-id'));

    /** The text `el` would copy, or '' when it is not a bead id. */
    const copyText = (el) => {
      if (!el || el.nodeType !== 1) return '';
      if (el.dataset && el.dataset.copy) return el.dataset.copy;
      if (!LEAF_TAGS.has(el.tagName) || el.childElementCount) return '';
      const t = (el.textContent || '').trim();
      if (!BEAD_ID.test(t)) return '';
      // `in-review` and `pre-push` have the same shape as `bc-fmt`. A digit in the id half
      // tells most bead ids from words; the rest (`bc-fmt`, `cl-ltnm`) are drawn in an id
      // pill, so the class vouches for them where the text cannot.
      return /\d/.test(t.slice(t.indexOf('-') + 1)) || isIdClass(el) ? t : '';
    };

    /** Walk up at most a few levels, so a tap on a pill's inner node still finds it. */
    const target = (node) => {
      for (let el = node, i = 0; el && el !== document.body && i < 3; el = el.parentElement, i++) {
        if (el.nodeType === 1 && el.closest(SKIP)) return null;
        const t = copyText(el);
        if (t) return { el, text: t };
      }
      return null;
    };

    const fallbackCopy = (text) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    };

    const copy = async (text) => {
      if (navigator.clipboard && window.isSecureContext) {
        try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
      }
      return fallbackCopy(text);
    };

    const style = document.createElement('style');
    style.textContent = `
      .copyid-bubble{position:fixed;z-index:2147483647;pointer-events:none;
        font:600 12px/1.2 system-ui,-apple-system,sans-serif;padding:4px 8px;border-radius:6px;
        background:#1f2328;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);
        transform:translate(-50%,-100%);opacity:0;transition:opacity .12s}
      .copyid-bubble.on{opacity:1}
      .copyid-bubble.bad{background:#b42318}
      @media (prefers-color-scheme: dark){:root:not([data-theme="light"]) .copyid-bubble{background:#f0f3f6;color:#1f2328}}
      :root[data-theme="dark"] .copyid-bubble{background:#f0f3f6;color:#1f2328}`;
    document.head.appendChild(style);

    let bubble = null;
    let timer = 0;
    const flash = (el, msg, bad) => {
      if (!bubble) {
        bubble = document.createElement('div');
        bubble.className = 'copyid-bubble';
        bubble.setAttribute('role', 'status');
        bubble.setAttribute('aria-live', 'polite');
        document.body.appendChild(bubble);
      }
      const r = el.getBoundingClientRect();
      bubble.textContent = msg;
      bubble.classList.toggle('bad', !!bad);
      bubble.style.left = `${Math.round(r.left + r.width / 2)}px`;
      bubble.style.top = `${Math.round(Math.max(28, r.top - 6))}px`;
      bubble.classList.add('on');
      clearTimeout(timer);
      timer = setTimeout(() => bubble.classList.remove('on'), 1100);
    };

    // Capture phase, so a card's own click handler never sees the tap that copied.
    document.addEventListener(
      'click',
      (ev) => {
        try {
          if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
          const sel = window.getSelection && window.getSelection();
          if (sel && !sel.isCollapsed && String(sel).trim()) return; // a drag-select, not a tap
          const hit = target(ev.target);
          if (!hit) return;
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
          copy(hit.text).then(
            (ok) => flash(hit.el, ok ? `Copied ${hit.text}` : 'Copy failed', !ok),
            () => flash(hit.el, 'Copy failed', true),
          );
        } catch { /* additive: never break the page */ }
      },
      true,
    );

    /* The cursor is a copy icon — two overlapping pages — and not the system's `copy`
       cursor (bc-3eqmj). On macOS `copy` is an arrow with a green ＋, which reads as "add"
       on an app whose ＋ everywhere else means New. Dark strokes on a white fill so it
       shows on both themes; the hotspot is the top-left corner, where an arrow's is. The
       system `copy` stays as the fallback for a browser that will not load an SVG cursor. */
    const COPY_CURSOR = (() => {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20">' +
        '<rect x="6.5" y="6.5" width="11" height="12" rx="2" fill="#fff" stroke="#111" stroke-width="1.5"/>' +
        '<rect x="2.5" y="1.5" width="11" height="12" rx="2" fill="#fff" stroke="#111" stroke-width="1.5"/>' +
        '</svg>';
      return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 2, copy`;
    })();

    // Say so on hover: a copy cursor and a tooltip, set lazily on the element pointed at.
    document.addEventListener(
      'pointerover',
      (ev) => {
        try {
          const hit = target(ev.target);
          if (!hit || hit.el.dataset.copyidReady) return;
          hit.el.dataset.copyidReady = '1';
          hit.el.style.cursor = COPY_CURSOR;
          if (!hit.el.title) hit.el.title = `Click to copy ${hit.text}`;
        } catch { /* additive */ }
      },
      true,
    );
  } catch { /* additive */ }
})();
