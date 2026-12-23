/* Listen to a document — the reader, read aloud (bc-kb8rq).
 *
 * Drafts, briefs and summaries are reviewed by ear as often as by eye: on a walk, in the
 * car, with the phone in a pocket. This puts a Listen button on anything a page hands it
 * (`attach(root, { id, title })`): the reader does it for every markdown or text file,
 * and a repo view can do it for the document it is showing. Listen reads the document
 * paragraph by paragraph, highlights the paragraph being read and keeps it on screen, and
 * remembers where you stopped, per document, on this device.
 *
 * ## Two voices behind one control
 *
 *   - **native** — the Android shell's on-device TextToSpeech, run by a foreground media
 *     service (`ReadAloudService.kt`) reached over the `BeadcauseSpeech` bridge. It is
 *     the one that matters: it keeps reading with the screen off, it has a play/pause
 *     notification and lock-screen controls, and it pauses for a phone call or when the
 *     headphones come out. The page hands it the whole text once; after that it is the
 *     service that reads, and the page only follows along when it is on screen.
 *   - **web** — `speechSynthesis`, everywhere else (the Mac's browser). Unlike speech
 *     *recognition* (see dictate.js) synthesis is not gated on a secure context, so it
 *     works on the plain-HTTP tailnet address too. It reads only while the tab is open.
 *
 * Android WebView implements neither half of the Web Speech API, so on the phone without
 * the bridge — an APK that predates this — there is no button at all rather than one that
 * does nothing.
 *
 * ## What is read
 *
 * Every block of text in reading order — headings, paragraphs, list items, table cells —
 * each taking only its *own* text, so a list item with a nested list is read once and its
 * children after it. Code blocks are skipped; a plain-text file (one `<pre>`) is read by
 * its blank-line paragraphs, each wrapped in a span of its own the first time it is read.
 * A paragraph is spoken in sentence-sized chunks: Chrome's synthesiser stalls on long
 * utterances, and Android's has a hard input limit.
 *
 * ## Where it starts
 *
 * From the paragraph at the top of the screen — scroll to where you want and press
 * Listen. At the very top of a document you have listened to before, it resumes where you
 * stopped instead. While it is reading, tapping a paragraph jumps there.
 */
(() => {
  'use strict';

  const STORE = 'beadcause.readaloud.v1';
  const RATE_KEY = 'beadcause.readaloud.rate';
  const RATES = [1, 1.25, 1.5, 1.75, 2, 0.75];
  /** Chunk caps, in characters. Chrome stalls past ~15s of one utterance; Android caps input at 4000. */
  const CHUNK = { web: 220, native: 1500 };
  /** How long a hand on the page keeps the highlight from scrolling it back. */
  const HANDS_OFF_MS = 8000;
  const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,th,td,pre,blockquote,figcaption';

  /* ------------------------------------------------------------------ text */

  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  /**
   * One paragraph as chunks the synthesiser can take in one breath: whole sentences,
   * packed up to `max`; a sentence longer than that is cut at a comma or a space.
   */
  function chunks(text, max) {
    const t = clean(text);
    if (!t) return [];
    const sentences = t.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) || [t];
    const out = [];
    let cur = '';
    const push = (s) => {
      s = s.trim();
      if (s) out.push(s);
    };
    for (let s of sentences) {
      while (s.length > max) {
        // Cut a long sentence at the last comma, else the last space, before the cap.
        const head = s.slice(0, max);
        const at = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; ')) > max / 3
          ? Math.max(head.lastIndexOf(', '), head.lastIndexOf('; ')) + 1
          : head.lastIndexOf(' ') > 0
            ? head.lastIndexOf(' ')
            : max;
        push(cur);
        cur = '';
        push(s.slice(0, at));
        s = s.slice(at);
      }
      if ((cur + s).length > max) {
        push(cur);
        cur = s;
      } else {
        cur += s;
      }
    }
    push(cur);
    return out;
  }

  /** An element's own text: what is left once child blocks (read on their own) are taken out. */
  function ownText(el) {
    let s = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.nodeValue;
      else if (n.nodeType === 1 && !(n.matches(BLOCKS) || n.querySelector(BLOCKS) || n.matches('ul,ol,table,img,svg,script,style'))) {
        s += n.textContent;
      }
    }
    return clean(s);
  }

  /**
   * A plain-text `<pre>` as one `<span class="ra-para">` per blank-line paragraph, so a tap,
   * the highlight and the scroll each act on a paragraph rather than the whole file. The
   * text is unchanged, blank lines included, so a selection or a search over it reads the
   * same. Done once: a second call finds the spans already there. A `<pre>` holding markup
   * of its own is left alone and gives nothing.
   */
  function preParas(pre) {
    const done = [...pre.children].filter((c) => c.classList.contains('ra-para'));
    if (done.length) return done;
    if ([...pre.childNodes].some((n) => n.nodeType !== 3)) return [];
    const parts = [];
    for (const piece of pre.textContent.split(/(\n\s*\n)/)) {
      if (!piece) continue;
      if (!clean(piece)) {
        parts.push(document.createTextNode(piece));
        continue;
      }
      const span = document.createElement('span');
      span.className = 'ra-para';
      span.textContent = piece;
      parts.push(span);
    }
    pre.replaceChildren(...parts);
    return parts.filter((n) => n.nodeType === 1);
  }

  /** The document as `{ el, text }` in reading order. */
  function blocks(root) {
    const out = [];
    for (const el of root.querySelectorAll(BLOCKS)) {
      if (el.closest('[data-ra-skip], .doc-toc')) continue;
      if (el.tagName === 'PRE') {
        if (el.querySelector('code') && root.querySelector('h1,h2,h3,p')) continue; // a code block in prose
        const spans = preParas(el);
        if (spans.length) for (const span of spans) out.push({ el: span, text: clean(span.textContent) });
        // Markup inside the <pre>: read it by paragraph all the same, the <pre> standing for each.
        else for (const para of el.textContent.split(/\n\s*\n/)) if (clean(para)) out.push({ el, text: clean(para) });
        continue;
      }
      if (el.closest('pre')) continue;
      const text = ownText(el);
      if (text) out.push({ el, text });
    }
    return out;
  }

  /* ---------------------------------------------------------------- memory */

  function remembered(id) {
    try {
      return (JSON.parse(localStorage.getItem(STORE) || '{}') || {})[id] || null;
    } catch {
      return null;
    }
  }
  function remember(id, p, n) {
    try {
      const all = JSON.parse(localStorage.getItem(STORE) || '{}') || {};
      if (p <= 0) delete all[id];
      else all[id] = { p, n, at: Date.now() };
      // The fifty most recent are plenty; a phone does not need every document it ever opened.
      const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 50);
      localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(keep)));
    } catch {
      /* a private window: no memory, still reads */
    }
  }
  function savedRate() {
    try {
      const r = Number(localStorage.getItem(RATE_KEY));
      return RATES.includes(r) ? r : 1;
    } catch {
      return 1;
    }
  }

  /* --------------------------------------------------------------- engines */

  const nativeBridge = () => {
    const n = window.BeadcauseSpeech;
    try {
      return n && typeof n.speechAvailable === 'function' && n.speechAvailable() ? n : null;
    } catch {
      return null;
    }
  };
  const webSynth = () => (window.speechSynthesis && window.SpeechSynthesisUtterance ? window.speechSynthesis : null);
  function backend() {
    if (nativeBridge()) return 'native';
    if (webSynth()) return 'web';
    return '';
  }

  /** The phone's service. Every call is a fire-and-forget across the bridge; answers come back through `native()`. */
  const nativeEngine = {
    start(s, p, k) {
      nativeBridge()?.speak(
        JSON.stringify({ id: s.id, title: s.title, url: location.href, paras: s.paras, p, k, rate: s.rate })
      );
    },
    pause: () => nativeBridge()?.pause(),
    resume: () => nativeBridge()?.resume(),
    seek: (p) => nativeBridge()?.seek(p),
    rate: (r) => nativeBridge()?.setRate(String(r)),
    stop: () => nativeBridge()?.stop(),
  };

  /** The browser's synthesiser, driven chunk by chunk from here. */
  const webEngine = (() => {
    let gen = 0;
    function play(p, k) {
      gen++;
      webSynth().cancel();
      step(gen, p, k);
    }
    function step(g, p, k) {
      if (g !== gen || !S) return;
      if (p >= S.paras.length) return finished();
      if (k >= S.paras[p].length) return step(g, p + 1, 0);
      at(p, k);
      const u = new window.SpeechSynthesisUtterance(S.paras[p][k]);
      u.rate = S.rate;
      u.lang = document.documentElement.lang || navigator.language || 'en';
      u.onend = () => step(g, p, k + 1);
      u.onerror = (e) => {
        if (g !== gen || e.error === 'interrupted' || e.error === 'canceled') return;
        failed(e.error || 'speech failed');
      };
      webSynth().speak(u);
    }
    return {
      start: (s, p, k) => play(p, k),
      pause() {
        gen++;
        webSynth().cancel();
        playing(false);
      },
      resume: () => play(S.p, S.k),
      seek: (p) => play(p, 0),
      rate: () => S.playing && play(S.p, S.k),
      stop() {
        gen++;
        webSynth()?.cancel();
      },
    };
  })();

  /* ---------------------------------------------------------------- state */

  /** The document being listened to, or null. */
  let S = null;
  /** What the page most recently attached, ready for the Listen button. */
  let target = null;
  /** Another document the phone's service is reading — the reader for this one is idle. */
  let foreign = null;
  let ui = null;
  let handsOn = 0;
  /** Watches whether the attached document is on screen at all. */
  let seen = null;

  const engine = () => (S?.backend === 'native' ? nativeEngine : webEngine);

  function session(t, b) {
    const list = blocks(t.root);
    return {
      id: t.id,
      title: t.title,
      root: t.root,
      blocks: list,
      paras: list.map((x) => chunks(x.text, CHUNK[b])),
      backend: b,
      rate: savedRate(),
      p: 0,
      k: 0,
      playing: false,
    };
  }

  /** The block at the top of the screen — where Listen starts when you have scrolled to it. */
  function firstOnScreen(list) {
    const top = 60; // under a sticky bar
    for (let i = 0; i < list.length; i++) {
      const r = list[i].el.getBoundingClientRect();
      if (r.height && r.bottom > top) return i;
    }
    return 0;
  }

  function listen() {
    if (!target) return;
    const b = backend();
    if (!b) return;
    if (S) stop();
    foreign = null;
    S = session(target, b);
    if (!S.paras.length) {
      S = null;
      return note('Nothing here to read.');
    }
    let p = firstOnScreen(S.blocks);
    const saved = remembered(S.id);
    // At the top of a document you have listened to before: carry on from there.
    if (p === 0 && saved && saved.p < S.paras.length) p = saved.p;
    S.p = p;
    S.k = 0;
    playing(true);
    engine().start(S, p, 0);
    draw();
  }

  /** The engine says it has reached paragraph `p`, chunk `k`. */
  function at(p, k) {
    if (!S) return;
    const moved = p !== S.p || !S.blocks[p]?.el.classList.contains('ra-cur');
    S.p = p;
    S.k = k;
    if (!moved) return;
    remember(S.id, p, S.paras.length);
    for (const el of S.root.querySelectorAll?.('.ra-cur') || []) el.classList.remove('ra-cur');
    const el = S.blocks[p]?.el;
    if (el && el.isConnected) {
      el.classList.add('ra-cur');
      // A folded section opens for the paragraph being read in it.
      const sec = el.closest('.doc-sec.folded');
      if (sec) {
        sec.classList.remove('folded');
        sec.querySelector('.doc-sec-h')?.setAttribute('aria-expanded', 'true');
      }
      if (Date.now() - handsOn > HANDS_OFF_MS) {
        const r = el.getBoundingClientRect();
        if (r.top < 70 || r.bottom > window.innerHeight - 90) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
    draw();
  }

  function playing(on) {
    if (!S) return;
    S.playing = on;
    draw();
  }

  /** Called with the document's id when it has been read to its end (not when stopped). */
  const enders = new Set();

  function finished() {
    if (!S) return;
    const id = S.id;
    remember(S.id, 0, S.paras.length);
    clearMark();
    S = null;
    draw();
    for (const fn of enders) {
      try {
        fn(id);
      } catch {
        /* a page's hook failing must not break the control */
      }
    }
  }

  function failed(msg) {
    note(`Can't read aloud: ${msg}`);
    if (S) playing(false);
  }

  function clearMark() {
    for (const el of S?.root.querySelectorAll?.('.ra-cur') || []) el.classList.remove('ra-cur');
  }

  function stop() {
    if (!S && !foreign) return;
    (S ? engine() : nativeEngine).stop();
    clearMark();
    S = null;
    foreign = null;
    draw();
  }

  function toggle() {
    if (foreign) return foreign.playing ? nativeEngine.pause() : nativeEngine.resume();
    if (!S) return;
    if (S.playing) {
      engine().pause();
      if (S.backend === 'native') playing(false);
    } else {
      playing(true);
      engine().resume();
    }
  }

  function seek(p) {
    if (!S) return;
    p = Math.max(0, Math.min(S.paras.length - 1, p));
    playing(true);
    S.p = p;
    S.k = 0;
    engine().seek(p);
    if (S.backend === 'native') at(p, 0);
  }

  function cycleRate() {
    if (!S) return;
    S.rate = RATES[(RATES.indexOf(S.rate) + 1) % RATES.length];
    try {
      localStorage.setItem(RATE_KEY, String(S.rate));
    } catch {
      /* not kept */
    }
    engine().rate(S.rate);
    draw();
  }

  /* ------------------------------------------------------ the phone's voice */

  /**
   * Everything the Android service says, as one JSON string:
   *   {e:'at', id, p, k} · {e:'state', id, playing, title} · {e:'end', id} · {e:'error', id, msg}
   */
  function native(json) {
    let m;
    try {
      m = typeof json === 'string' ? JSON.parse(json) : json;
    } catch {
      return;
    }
    if (!m || !m.e) return;
    const mine = S && S.backend === 'native' && m.id === S.id;
    if (m.e === 'error') return failed(m.msg || 'the speech engine failed');
    if (!mine) {
      // The service has started another document over this page's one (a Listen on
      // another page): this one is no longer being read. Drop it, so the bar stops showing
      // it as playing and its buttons cannot move the other by this one's paragraphs.
      if (S && S.backend === 'native' && m.e === 'state' && m.active !== false && m.id) {
        clearMark();
        S = null;
      }
      // Another document, read by the same service: shown, and stoppable, from here.
      if (m.e === 'end' || (m.e === 'state' && m.active === false)) foreign = null;
      else if (m.e === 'state') foreign = { id: m.id, title: m.title || '', playing: Boolean(m.playing) };
      return draw();
    }
    if (m.e === 'at') at(Number(m.p) || 0, Number(m.k) || 0);
    else if (m.e === 'state') {
      if (m.active === false) {
        clearMark();
        S = null;
        draw();
      } else playing(Boolean(m.playing));
    } else if (m.e === 'end') finished();
  }

  /** A page opened while the service is already reading: pick the thread back up. */
  function rejoin() {
    const n = nativeBridge();
    if (!n || typeof n.speechState !== 'function') return;
    let st;
    try {
      st = JSON.parse(n.speechState() || '{}');
    } catch {
      return;
    }
    if (!st.active) return;
    if (target && st.id === target.id && !S) {
      S = session(target, 'native');
      S.rate = Number(st.rate) || S.rate;
      S.playing = Boolean(st.playing);
      at(Number(st.p) || 0, Number(st.k) || 0);
    } else if (!S) {
      foreign = { id: st.id, title: st.title || '', playing: Boolean(st.playing) };
    }
    draw();
  }

  /* ------------------------------------------------------------------- UI */

  const ICON = {
    play: '<path d="M8 5v14l11-7z"/>',
    pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
    prev: '<path d="M6 6h2v12H6zM9.5 12 18 18V6z"/>',
    next: '<path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/>',
    stop: '<path d="M6 6h12v12H6z"/>',
    ear: '<path d="M12 3a7 7 0 0 0-7 7v6a3 3 0 0 0 3 3h1v-7H7v-2a5 5 0 0 1 10 0v2h-2v7h1a3 3 0 0 0 3-3v-6a7 7 0 0 0-7-7z"/>',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">${ICON[k]}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function mount() {
    if (ui) return ui;
    ui = document.createElement('div');
    ui.className = 'ra';
    ui.setAttribute('data-ra-skip', '');
    ui.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ra]');
      if (!b) return;
      const act = b.dataset.ra;
      if (act === 'listen') listen();
      else if (act === 'toggle') toggle();
      else if (act === 'prev') seek(S ? (S.k > 0 ? S.p : S.p - 1) : 0);
      else if (act === 'next') seek(S ? S.p + 1 : 0);
      else if (act === 'rate') cycleRate();
      else if (act === 'stop') stop();
    });
    document.body.appendChild(ui);
    return ui;
  }

  let noteTimer = 0;
  function note(msg) {
    mount();
    ui.dataset.note = msg;
    draw();
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      delete ui.dataset.note;
      draw();
    }, 5000);
  }

  function draw() {
    paint();
    corner();
  }

  /* The notes tray (docnotes.js) is centred and up to 560px wide. On a phone it spans the
     foot of the screen and the bar has to stack above it; on a wide screen it sits clear of
     the bar's corner and the bar stays down. Which one is a measurement, not a breakpoint,
     because the bar is a 110px button idle and three times that while reading. The CSS
     reads `ra-on-tray` together with the tray's height, --dn-tray-h (bc-xl7n.450.1). */
  function corner() {
    const tray = ui && !ui.hidden ? document.querySelector?.('body > .dn-tray') : null;
    let on = false;
    if (tray && !tray.hidden) {
      const t = tray.getBoundingClientRect();
      const r = ui.getBoundingClientRect();
      on = t.width > 0 && r.left < t.right && r.right > t.left;
    }
    document.documentElement.classList.toggle('ra-on-tray', on);
  }

  function paint() {
    if (!ui) return;
    const b = backend();
    // An idle Listen only while its document is on screen: in the app a view's pane can
    // be swapped out from under it, and a button left floating over the inbox would read
    // a brief nobody is looking at.
    const shown = Boolean(b && ((target && target.visible !== false) || S || foreign));
    // Room under the last paragraph for the button or bar, so neither ever covers text.
    document.documentElement.classList.toggle('ra-active', shown);
    ui.hidden = !shown;
    if (!shown) return;
    const msg = ui.dataset.note ? `<div class="ra-note">${esc(ui.dataset.note)}</div>` : '';
    if (S) {
      ui.innerHTML =
        msg +
        `<div class="ra-bar" role="group" aria-label="Read aloud">` +
        `<button type="button" data-ra="prev" aria-label="Back a paragraph">${svg('prev')}</button>` +
        `<button type="button" data-ra="toggle" class="ra-play" aria-label="${S.playing ? 'Pause' : 'Play'}">${svg(S.playing ? 'pause' : 'play')}</button>` +
        `<button type="button" data-ra="next" aria-label="Next paragraph">${svg('next')}</button>` +
        `<span class="ra-where" title="${esc(S.title)}">¶ ${S.p + 1} / ${S.paras.length}</span>` +
        `<button type="button" data-ra="rate" class="ra-rate" aria-label="Speed">${S.rate}×</button>` +
        `<button type="button" data-ra="stop" aria-label="Stop reading">${svg('stop')}</button>` +
        `</div>`;
      return;
    }
    ui.innerHTML =
      msg +
      (foreign
        ? `<div class="ra-bar ra-foreign" role="group" aria-label="Read aloud">` +
          `<button type="button" data-ra="toggle" class="ra-play" aria-label="${foreign.playing ? 'Pause' : 'Play'}">${svg(foreign.playing ? 'pause' : 'play')}</button>` +
          `<span class="ra-where">Reading ${esc(foreign.title || 'another document')}</span>` +
          `<button type="button" data-ra="stop" aria-label="Stop reading">${svg('stop')}</button>` +
          `</div>`
        : '') +
      (target
        ? `<button type="button" class="ra-go" data-ra="listen">${svg('ear')}<span>${foreign ? 'Listen to this' : 'Listen'}</span></button>`
        : '');
  }

  /* --------------------------------------------------------------- attach */

  /** While reading, a tap on a paragraph moves there. Not a tap that selects, follows a link or folds. */
  function onTap(e) {
    if (!S || e.currentTarget !== S.root) return;
    if (String(document.getSelection?.() || '').trim()) return;
    if (e.target.closest('a, button, input, textarea, select, .doc-sec-h, summary')) return;
    // A paragraph of a plain-text file before the <pre> that holds them all.
    const el = e.target.closest('.ra-para') || e.target.closest(BLOCKS);
    if (!el) return;
    const i = S.blocks.findIndex((x) => x.el === el);
    if (i >= 0) seek(i);
  }

  /**
   * Offer Listen for `root`. Call it again after a redraw with the same `id` and a reading
   * in progress carries on, bound to the new elements; a different `id` while one is
   * reading leaves it reading and makes this one the next Listen.
   */
  function attach(root, { id, title } = {}) {
    if (!root || !backend()) return null;
    id = String(id || location.pathname + location.search);
    target = { root, id, title: clean(title) || document.title };
    if (!root.dataset.raTap) {
      root.dataset.raTap = '1';
      root.addEventListener('click', onTap);
    }
    if (window.IntersectionObserver) {
      seen?.disconnect();
      const t = target;
      seen = new window.IntersectionObserver((entries) => {
        t.visible = entries.some((e) => e.isIntersecting);
        draw();
      });
      seen.observe(root);
    }
    if (S && S.id === id && S.root !== root) {
      const fresh = session(target, S.backend);
      if (fresh.paras.length === S.paras.length) {
        Object.assign(S, { root, blocks: fresh.blocks });
        const p = S.p;
        S.p = -1;
        at(p, S.k);
      }
    }
    mount();
    if (!S) rejoin();
    draw();
    return { detach: () => detach(root) };
  }

  function detach(root) {
    if (target?.root === root) {
      target = null;
      seen?.disconnect();
    }
    draw();
  }

  window.addEventListener('resize', corner);
  document.addEventListener?.('dn-tray', corner);
  for (const ev of ['touchstart', 'wheel']) window.addEventListener(ev, () => (handsOn = Date.now()), { passive: true, capture: true });

  window.beadcause = window.beadcause || {};
  window.beadcause.readaloud = {
    attach,
    detach,
    available: backend,
    native,
    // Start reading what was last attached, as the Listen button does (bc-r1d9x).
    listen,
    reading: () => Boolean(S),
    onEnd: (fn) => {
      enders.add(fn);
      return () => enders.delete(fn);
    },
    _t: { chunks, blocks, ownText },
  };
})();
