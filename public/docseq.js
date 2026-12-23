/*
  Reading a run of documents straight through (bc-j5mub).

  The reader opened one file. A view that lists many — a novel's chapter list, a shelf of
  briefs — sent you back to its list after every one, and the only record that you had
  read a document was a tick in that phone's localStorage, which outlived the text.
  This file is the three things that end that, and none of them knows what a chapter is.

  ## A sequence

  A view writes an ordered list of documents and links the reader with `&seq=<id>`:

      beadcause.docseq.save('book-3', {
        title: 'Book 3', ref: 'origin/main', workspace: 'novel', marks: true,
        items: [{ p: '/abs/CHAPTER_1.md', label: 'Ch. 1', title: 'The Hunt', bead: '' }, …],
      });

  It is kept in localStorage under `beadcause.docseq:<id>` — the same origin as the
  reader, so nothing is sent anywhere and the list is whatever the view last drew, with
  its filters applied. The reader finds its own file in the list and draws previous and
  next under the document; each link carries the sequence on. A file that is not in the
  list, or an id nobody wrote, draws nothing.

  ## Where you stopped

  `beadcause.docpos` remembers, per file, the block at the top of the screen (its index
  and the start of its text) and how far down the page that was, as a fraction. Opening
  the file again returns there. The text is the check: when the file has been rewritten
  and the index no longer names that block, the block that starts the same way is used
  instead, and failing that the index, clamped.

  Blocks are counted whether or not they are showing, so a summary that reopens with its
  sections folded reads the index against the same list it was saved from, and the
  folded section holding the block is opened. The fraction is the place when there is no
  block past the first to go to: a plain-text file is drawn as one `<pre>`, and a long
  first paragraph is one block too.

  ## Read marks

  With `marks: true` on the sequence the nav offers **Mark read, next**. That posts
  `{ file, blob, ref }` to `/api/docread` (lib/docread.js) — the blob the page was drawn
  from — and moves on. The mark is on the daemon, so every device agrees, and it names a
  version, so a view can tell "read" from "read before it was rewritten".
*/
(() => {
  'use strict';

  const SEQ = 'beadcause.docseq:';
  const LAST = 'beadcause.docseq.last:';
  const POS = 'beadcause.docpos';
  const POS_KEEP = 400;
  const SNIP = 48;

  const store = {
    get(k) {
      try {
        return JSON.parse(localStorage.getItem(k) || 'null');
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
        return true;
      } catch {
        return false;
      }
    },
  };

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /* ------------------------------------------------------------------ sequences */

  /** Keep only what the reader uses, so a view cannot park a payload in localStorage. */
  function clean(seq) {
    const items = (Array.isArray(seq?.items) ? seq.items : [])
      .filter((it) => it && typeof it.p === 'string' && it.p)
      .map((it) => ({ p: it.p, label: String(it.label || ''), title: String(it.title || ''), bead: String(it.bead || '') }));
    return {
      title: String(seq?.title || ''),
      ref: String(seq?.ref || ''),
      workspace: String(seq?.workspace || ''),
      marks: Boolean(seq?.marks),
      items,
    };
  }

  function save(id, seq) {
    if (!id) return false;
    return store.set(SEQ + id, { ...clean(seq), at: Date.now() });
  }

  function load(id) {
    const raw = id ? store.get(SEQ + id) : null;
    return raw && Array.isArray(raw.items) ? clean(raw) : null;
  }

  /**
   * The document last opened in a sequence — how a view offers "Continue" after the
   * reader has stepped on from the row it was opened at. `last(id)` reads it; `last(id,
   * file)` is the reader writing it down.
   */
  function last(id, file) {
    if (!id) return '';
    if (file) store.set(LAST + id, { p: file, at: Date.now() });
    return store.get(LAST + id)?.p || '';
  }

  /**
   * Move on to `url`. Inside the drawer the page is an iframe whose every navigation
   * after the first adds a history entry, so it replaces instead: Back then closes the
   * drawer rather than walking back through each document read (public/drawer.js).
   */
  function go(url) {
    if (window.top !== window.self) location.replace(url);
    else location.assign(url);
  }

  /** Where `file` sits in the sequence: `{ i, n, prev, next }`, or null when it does not. */
  function locate(seq, file) {
    const items = seq?.items || [];
    const i = items.findIndex((it) => it.p === file);
    if (i < 0) return null;
    return { i, n: items.length, prev: items[i - 1] || null, next: items[i + 1] || null };
  }

  /** The reader's address for one item, carrying the sequence on. */
  function href(item, seq, id) {
    const q = new URLSearchParams({ p: item.p });
    if (seq.ref) q.set('ref', seq.ref);
    if (seq.workspace) q.set('ws', seq.workspace);
    if (seq.workspace && item.bead) q.set('bead', item.bead);
    q.set('seq', id);
    return `/doc?${q}`;
  }

  const name = (it) => [it.label, it.title].filter(Boolean).join(': ') || it.p.split('/').pop();

  /* ------------------------------------------------------------------- position */

  const snip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, SNIP);

  /**
   * Which block a saved position means in the text as it is now.
   *
   * `texts` is each block's text in order. The saved index is right while the file is
   * unchanged; after a rewrite the block that starts the same way wins, nearest first.
   */
  function resolve(texts, pos) {
    if (!pos || !texts.length) return -1;
    const i = Math.max(0, Math.min(texts.length - 1, Number(pos.i) || 0));
    if (!pos.s || snip(texts[i]) === pos.s) return i;
    for (let d = 1; d < texts.length; d++) {
      if (i - d >= 0 && snip(texts[i - d]) === pos.s) return i - d;
      if (i + d < texts.length && snip(texts[i + d]) === pos.s) return i + d;
    }
    return i;
  }

  /**
   * Where to scroll for a saved position: `{ i }`, a block past the first, or `{ f }`, a
   * fraction of the page (the only place a one-block document has), or null for the top.
   */
  function place(texts, pos) {
    const i = resolve(texts, pos);
    if (i > 0) return { i };
    const f = Math.min(1, Number(pos?.f) || 0);
    return f > 0 ? { f } : null;
  }

  function loadPos(file) {
    return (store.get(POS) || {})[file] || null;
  }

  function savePos(file, pos) {
    const all = store.get(POS) || {};
    const f = Math.max(0, Math.min(1, Number(pos?.f) || 0));
    if (pos && (pos.i > 0 || f > 0)) all[file] = { i: Math.max(0, Number(pos.i) || 0), s: pos.s || '', f, at: Date.now() };
    else delete all[file];
    // Oldest out: a position is a convenience, and the store must not grow for ever.
    const keep = Object.entries(all)
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0))
      .slice(0, POS_KEEP);
    store.set(POS, Object.fromEntries(keep));
  }

  const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre';

  /** Return to where this file was left, and keep the place as the page scrolls. */
  function track(root, file, restore = true) {
    const scroller = root.closest?.('.pagescroll') || document.scrollingElement;
    if (!scroller) return;
    const target = scroller === document.scrollingElement ? window : scroller;
    // Every block, showing or not: the index has to mean the same block whichever
    // sections happen to be folded when the file is opened again.
    const blocks = () => [...root.querySelectorAll(BLOCKS)];
    const shown = (el) => el.offsetParent !== null;
    const range = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const topLine = () => {
      const bar = document.querySelector('.doc-toc');
      const base = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
      return base + (bar ? bar.offsetHeight : 0) + 6;
    };

    const all = blocks();
    const to = restore ? place(all.map((el) => el.textContent), loadPos(file)) : null;
    if (to?.i && all[to.i]) {
      const el = all[to.i];
      // In a folded section: open it through its heading, so doc.js's bar agrees.
      if (!shown(el)) el.closest('.doc-sec.folded')?.querySelector('.doc-sec-h')?.click();
      const top = el.getBoundingClientRect().top - topLine() + scroller.scrollTop;
      scroller.scrollTo({ top: Math.max(0, top) });
    } else if (to?.f) {
      scroller.scrollTo({ top: Math.round(to.f * range()) });
    }

    // A visit that opens at a passage (find=) is a look, not a read: it neither restores
    // the saved place nor writes the passage over it.
    if (!restore) return;
    let timer = 0;
    target.addEventListener(
      'scroll',
      () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const line = topLine();
          const now = blocks();
          const i = now.findIndex((el) => shown(el) && el.getBoundingClientRect().bottom > line);
          const f = range() ? scroller.scrollTop / range() : 0;
          savePos(file, i >= 0 ? { i, s: snip(now[i].textContent), f } : { i: 0, f });
        }, 300);
      },
      { passive: true }
    );
  }

  /* ---------------------------------------------------------------------- marks */

  async function marks(api, workspace) {
    const res = await api(`/api/docread?workspace=${encodeURIComponent(workspace)}`);
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out.marks || {};
  }

  async function mark(api, { workspace, file, blob = '', ref = '', read = true }) {
    const res = await api('/api/docread', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace, file, blob, ref, read }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out.marks || {};
  }

  /** What a mark says about the text on the page: 'current', 'stale' or ''. */
  function standing(m, blob) {
    if (!m) return '';
    return m.blob && blob && m.blob !== blob ? 'stale' : 'current';
  }

  /* ------------------------------------------------------------------------ nav */

  /**
   * Draw previous / next under the document, and Mark read when the sequence keeps marks.
   *
   * `doc` is the reader's `{ file, ref, blob, workspace }`. The nav goes after `root`, not
   * inside it: the notes layer reads the page's text around a selection, so nothing may
   * add text to the document itself.
   */
  function attach(root, doc, { api, id, keepPlace = true } = {}) {
    // `keepPlace: false` when the address names a passage to open at (`find=`): the
    // saved place is neither restored nor overwritten by that visit.
    if (doc?.file) track(root, doc.file, keepPlace);
    const seq = load(id);
    const where = seq && locate(seq, doc?.file);
    if (!where) return null;
    last(id, doc.file);

    const ws = seq.workspace || doc.workspace || '';
    const nav = document.createElement('nav');
    nav.className = 'doc-seq';
    nav.setAttribute('aria-label', 'Reading order');
    const link = (it, cls, text) =>
      it ? `<a class="${cls}" href="${esc(href(it, seq, id))}">${text}</a>` : `<span class="${cls} off"></span>`;
    nav.innerHTML =
      `<div class="doc-seq-where">${esc(seq.title)}${seq.title ? ' · ' : ''}${where.i + 1} of ${where.n}</div>` +
      (seq.marks && ws ? `<div class="doc-seq-mark"></div>` : '') +
      `<div class="doc-seq-row">` +
      link(where.prev, 'doc-seq-prev', where.prev ? `‹ ${esc(name(where.prev))}` : '') +
      link(where.next, 'doc-seq-next', where.next ? `${esc(name(where.next))} ›` : '') +
      `</div>`;
    root.after(nav);

    const slot = nav.querySelector('.doc-seq-mark');
    if (!slot) return nav;

    let state = '';
    let note = '';
    function paint() {
      const label =
        state === 'current'
          ? '✓ Read'
          : where.next
            ? 'Mark read, next →'
            : 'Mark read';
      slot.innerHTML =
        (state === 'stale' ? `<p class="doc-seq-note">Changed since you read it.</p>` : '') +
        `<button type="button" class="doc-seq-done${state === 'current' ? ' on' : ''}">${label}</button>` +
        (state === 'current' ? `<button type="button" class="doc-seq-undo">Unmark</button>` : '') +
        (note ? `<p class="doc-seq-note err">${esc(note)}</p>` : '');
    }
    paint();
    marks(api, ws)
      .then((all) => {
        state = standing(all[doc.file], doc.blob);
        paint();
      })
      .catch(() => {});

    slot.addEventListener('click', async (e) => {
      const done = e.target.closest('.doc-seq-done');
      const undo = e.target.closest('.doc-seq-undo');
      if (!done && !undo) return;
      // Already read at this version: the button is only the way on.
      if (done && state === 'current') {
        if (where.next) go(href(where.next, seq, id));
        return;
      }
      e.target.disabled = true;
      note = '';
      try {
        await mark(api, { workspace: ws, file: doc.file, blob: doc.blob || '', ref: doc.ref || seq.ref, read: Boolean(done) });
        state = done ? 'current' : '';
        // The place in a finished document is the top, next time.
        if (done) savePos(doc.file, null);
        if (done && where.next) return go(href(where.next, seq, id));
      } catch (err) {
        note = `Not saved — ${err.message}`;
      }
      paint();
    });
    return nav;
  }

  window.beadcause = window.beadcause || {};
  window.beadcause.docseq = { save, load, last, locate, href, attach, marks, mark, standing, resolve, place, loadPos, savePos, go };
})();
