/* Reader tab: renders a file from the Mac that a question told you to read. */
(() => {
  'use strict';

  const params = new URLSearchParams(location.search);
  const filePath = params.get('p') || '';
  // Which bead sent you here, when something did. Both are optional and the page works
  // exactly as it always did without them — they are what lets a publish say where it
  // ended up on the bead you opened the document from, rather than only in the
  // daemon's own state where nobody would ever look for it.
  const workspace = params.get('ws') || '';
  const bead = params.get('bead') || '';
  // A branch or commit to read the file at, rather than the disk (bc-03vg2.1): a draft
  // on an unmerged pull request stays readable after its worktree is retired. Carried
  // onto every image and sibling link, because a relative link inside a draft means the
  // file beside it *on the same branch*.
  const ref = params.get('ref') || '';
  const token = localStorage.getItem('beadcause.token') || '';
  const out = document.getElementById('doc');
  const titleEl = document.getElementById('doc-title');

  const base = filePath.replace(/\/[^/]*$/, '');
  const name = filePath.split('/').pop() || 'document';
  const ext = (name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  titleEl.textContent = name;
  document.title = `${name} · Beadcause`;
  window.beadcause?.presence?.report({ view: 'doc', id: filePath, detail: name });

  // One rule for what closing a subordinate view means, and it lives in drawer.js —
  // see its header. Usually this is a tab opened via target=_blank and closing it
  // gives back the one underneath; from a pasted URL there is nothing underneath and
  // it is the inbox. In a drawer this button is hidden and drawer.js has the click.
  document.getElementById('doc-close').addEventListener('click', () => window.beadcause.closeView());

  // Page colours (bc-h17po): one button steps paper → dusk → as the app. theme.js keeps it.
  const pageBtn = document.getElementById('doc-page');
  const PAGE_NAMES = { paper: 'Paper', dusk: 'Dusk', app: 'As the app' };
  const theme = window.beadcause?.theme;
  if (pageBtn && theme?.setPage) {
    const label = () => {
      const now = PAGE_NAMES[theme.page()] || 'Paper';
      pageBtn.setAttribute('aria-label', `Page colours: ${now}. Tap to change`);
      pageBtn.title = `Page: ${now}`;
      pageBtn.dataset.page = theme.page();
    };
    // The reader has no app toast of its own, so it has one line here (bc-xl7n.457.1):
    // "As the app" can look exactly like Paper or Dusk, and colours alone do not say
    // which of the three a tap landed on.
    const toastEl = document.getElementById('toast');
    let toastTimer;
    const say = (msg) => {
      if (!toastEl) return;
      toastEl.textContent = msg;
      toastEl.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => (toastEl.hidden = true), 2000);
    };
    pageBtn.addEventListener('click', () => {
      const all = theme.pages;
      theme.setPage(all[(all.indexOf(theme.page()) + 1) % all.length]);
      label();
      say(`Page: ${PAGE_NAMES[theme.page()]}`);
    });
    // Another reader tab stepping it repaints this one through theme.js's storage
    // event, and the button has to follow or it names the page that was.
    theme.onChange?.(label);
    label();
  } else if (pageBtn) {
    pageBtn.hidden = true;
  }

  const refQ = ref ? `&ref=${encodeURIComponent(ref)}` : '';
  const assetUrl = (p) => `/api/asset?p=${encodeURIComponent(p)}${refQ}&t=${encodeURIComponent(token)}`;
  // What a sibling link carries on: the ref, and the bead it was opened from.
  // The workspace travels on its own too: it is where notes on a sibling document file
  // their bead when no bead sent you here.
  const carry =
    `${refQ}${workspace ? `&ws=${encodeURIComponent(workspace)}` : ''}` +
    `${workspace && bead ? `&bead=${encodeURIComponent(bead)}` : ''}`;

  /** Resolve a link inside the document against the document's own directory. */
  function resolvePath(href) {
    if (/^([a-z]+:)?\/\//i.test(href) || href.startsWith('#') || href.startsWith('mailto:')) return null;
    if (href.startsWith('/')) return href;
    const parts = (base + '/' + href).split('/');
    const stack = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') stack.pop();
      else stack.push(part);
    }
    return '/' + stack.join('/');
  }

  function fail(msg) {
    out.innerHTML = `<div class="empty"><strong>Can't open this file</strong>${msg}</div>`;
  }

  async function main() {
    if (!filePath) return fail('No path given.');
    if (!token && localStorage.getItem('beadcause.signedIn') !== '1') return fail('This device is not paired. Open the inbox first.');

    if (ext === 'pdf') {
      out.innerHTML = `<iframe class="pdf" src="${assetUrl(filePath)}" title="${name}"></iframe>`;
      return;
    }

    // A sound is played, not read: fetching it as text would draw the bytes as a wall of
    // replacement characters (bc-xl7n.167). The <audio> asks /api/asset for ranges itself.
    if (/^(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/.test(ext)) {
      out.innerHTML = `<audio controls preload="metadata" src="${assetUrl(filePath)}"></audio>`;
      return;
    }

    // A film likewise (bc-iebag) — so an "Up for review" link to an .mp4 opens a player.
    if (/^(mp4|m4v|webm|mov)$/.test(ext)) {
      out.innerHTML = `<video controls playsinline preload="metadata" src="${assetUrl(filePath)}"></video>`;
      return;
    }

    let res;
    try {
      res = await fetch(assetUrl(filePath), { headers: { 'x-beadcause-token': token } });
    } catch (err) {
      return fail(err.message);
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return fail(body.error || `HTTP ${res.status}`);
    }
    const text = await res.text();
    // What the notes layer stamps into a docnotes block: the source as read, the ref
    // that actually resolved (`origin/<x>` when the local branch was gone), its blob.
    window.beadcauseDoc = {
      file: filePath,
      ref: res.headers?.get('x-doc-ref') || ref,
      blob: res.headers?.get('x-blob-sha') || '',
      workspace,
      bead,
      source: text,
      ext,
    };
    if (ref) titleEl.title = `${name} at ${window.beadcauseDoc.ref}`;

    if (ext === 'md' || ext === 'markdown') {
      const patched = text.replace(
        /!\[([^\]]*)\]\(\s*([^)\s]+)((?:\s+"[^"]*")?)\s*\)/g,
        (m, alt, href, title) => {
          const abs = resolvePath(href);
          return abs ? `![${alt}](${assetUrl(abs)}${title})` : m;
        }
      );
      out.innerHTML = window.DOMPurify.sanitize(window.marked.parse(patched, { gfm: true, breaks: false }), {
        ADD_ATTR: ['target', 'rel'],
      });
      // Sibling documents stay readable: point them back at this viewer.
      for (const a of out.querySelectorAll('a[href]')) {
        const abs = resolvePath(a.getAttribute('href'));
        if (abs) a.href = `/doc?p=${encodeURIComponent(abs)}${carry}`;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
    } else {
      const pre = document.createElement('pre');
      pre.textContent = text;
      out.replaceChildren(pre);
    }
    if (ext === 'md' || ext === 'markdown') sections(out, { folded: /summary/i.test(name) });
    // Select a passage → Comment / Suggest edit → one batch on the bead (bc-03vg2.2).
    // Markdown and plain text only: there is no source to anchor a CSV row or a log in
    // that an agent would want to edit, and a PDF has no selection this page can read.
    const notable = ext === 'md' || ext === 'markdown' || ext === 'txt';
    if (notable && window.beadcause?.docnotes) {
      window.beadcause.docnotes.attach(out, { ...window.beadcauseDoc, markdown: ext !== 'txt' }, { api });
    }
    // Listen — the document read aloud, on the phone with the screen off (bc-kb8rq). Keyed
    // by the path alone, so where you stopped survives the file moving on a commit.
    if (notable) window.beadcause?.readaloud?.attach(out, { id: filePath, title: name.replace(/\.(md|markdown|txt)$/i, '') });
    // Where you stopped in this file, and — opened from a view's list (`&seq=`) — the
    // documents either side of it, with Mark read (bc-j5mub). Last, so the place is
    // restored against the page as the sections above left it. See public/docseq.js.
    const seqId = params.get('seq') || '';
    const find = params.get('find') || '';
    if (notable) window.beadcause?.docseq?.attach(out, window.beadcauseDoc, { api, id: params.get('seq') || '', keepPlace: !find });
    // What changed (bc-r1d9x): `diff=<blob or ref>` against what is on the page, or
    // `diffc=<commit>` for what one commit did to this file. Drawn above the document.
    if (notable && (params.get('diff') || params.get('diffc'))) await changes(params.get('diff') || '', params.get('diffc') || '');
    // Open at a passage: a search hit, or a changed paragraph.
    if (notable && find) openAt(find, params.get('hl') || '');
    if (notable) listenOn(seqId);
  }

  /* ------------------------------------------- open at a passage, changes, listen on */

  // The marks plainStart strips (* _ `) are taken off the page's text too, so a literal
  // one the page keeps, as in dolt_data_dir, still matches the stripped find=.
  const squash = (s) =>
    String(s ?? '')
      .replace(/[*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const FIND_BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,dt,dd,th,td,pre,blockquote';

  /** The innermost block whose text holds `text` (whitespace and case aside), or null. */
  function blockWith(text) {
    const want = squash(text);
    if (!want) return null;
    let hit = null;
    for (const el of out.querySelectorAll(FIND_BLOCKS)) {
      if (squash(el.textContent).includes(want)) hit = hit && hit.contains(el) ? el : hit || el;
    }
    return hit;
  }

  /** Wrap the first run of `term` inside `el` in a <mark>, when it sits in one text node. */
  function markIn(el, term) {
    const want = String(term || '').toLowerCase();
    if (!want) return;
    // 4 is NodeFilter.SHOW_TEXT: text nodes only.
    const walker = document.createTreeWalker(el, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.nodeValue.toLowerCase().indexOf(want);
      if (i < 0) continue;
      const hitNode = n.splitText(i);
      hitNode.splitText(want.length);
      const mark = document.createElement('mark');
      mark.className = 'doc-hl';
      hitNode.replaceWith(mark);
      mark.appendChild(hitNode);
      return;
    }
  }

  /** Scroll to the block holding `text`, open the section it is folded in, and mark it. */
  function openAt(text, term) {
    // A source line starts further in than the page does when it carried marks; try
    // shorter starts before giving up.
    const el = blockWith(text) || blockWith(text.slice(0, 40)) || blockWith(text.slice(0, 20));
    if (!el) return false;
    const sec = el.closest('.doc-sec.folded');
    if (sec) {
      sec.classList.remove('folded');
      sec.querySelector('.doc-sec-h')?.setAttribute('aria-expanded', 'true');
    }
    for (const old of out.querySelectorAll('.doc-found')) old.classList.remove('doc-found');
    el.classList.add('doc-found');
    markIn(el, term);
    requestAnimationFrame(() => el.scrollIntoView({ block: 'center' }));
    return true;
  }

  /** The changes panel: words added and removed, paragraph by paragraph. */
  async function changes(from, commit) {
    const doc = window.beadcauseDoc;
    const q = new URLSearchParams({ p: filePath });
    if (commit) q.set('commit', commit);
    else {
      q.set('from', from);
      q.set('to', doc.blob || doc.ref || 'HEAD');
    }
    const panel = document.createElement('section');
    panel.className = 'doc-diff';
    out.before(panel);
    let d;
    try {
      const res = await api(`/api/docdiff?${q}`);
      d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    } catch (err) {
      panel.innerHTML = `<p class="doc-diff-h">Changes not shown: ${esc(err.message)}</p>`;
      return;
    }
    const what = commit ? `What ${esc(commit.slice(0, 10))} changed here` : 'Changed since you read it';
    if (d.same || !d.hunks.length) {
      panel.innerHTML = `<p class="doc-diff-h">${what}: nothing. The text is the same.</p>`;
      return;
    }
    const part = (x) =>
      x.op === '+' ? `<ins>${esc(x.text)}</ins>` : x.op === '-' ? `<del>${esc(x.text)}</del>` : esc(x.text);
    // What a changed paragraph reads as now, for the jump into the document.
    const now = (para) =>
      para
        .filter((x) => x.op !== '-')
        .map((x) => x.text)
        .join('')
        .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`]+/g, '')
        .trim()
        .slice(0, 60);
    const paras = d.hunks.flatMap((h) => h.paras.map((para) => ({ line: h.line, para })));
    panel.innerHTML =
      `<div class="doc-diff-h"><b>${what}</b> <span class="doc-diff-n">` +
      `<ins>+${d.added}</ins> <del>−${d.removed}</del> words in ${paras.length} paragraph${paras.length === 1 ? '' : 's'}` +
      `${d.truncated ? ' (more not shown)' : ''}</span>` +
      `<button type="button" class="doc-diff-x" aria-label="Hide the changes">Hide</button></div>` +
      `<ol class="doc-diff-l">` +
      paras
        .map(
          ({ para }) =>
            `<li><p>${para.map(part).join('')}</p>` +
            (now(para) ? `<button type="button" class="doc-diff-go" data-go="${esc(now(para))}">Show in the text</button>` : '') +
            `</li>`
        )
        .join('') +
      `</ol>`;
    panel.addEventListener('click', (e) => {
      if (e.target.closest('.doc-diff-x')) return panel.remove();
      const go = e.target.closest('[data-go]');
      if (go && !openAt(go.dataset.go, '')) go.textContent = 'Not in the text now';
    });
  }

  /**
   * Listen on (bc-r1d9x). In a view's reading order, a document read aloud to its end
   * opens the next one and keeps reading; `listen=1` in the address starts reading when
   * the page opens, which is how that next page, and a view's own Listen link, begin.
   * Where the browser will not speak without a tap, the Listen button is still there.
   */
  function listenOn(seqId) {
    const ra = window.beadcause?.readaloud;
    if (!ra?.listen) return;
    const ds = window.beadcause?.docseq;
    const seq = seqId && ds?.load ? ds.load(seqId) : null;
    const next = seq ? ds.locate(seq, filePath)?.next : null;
    if (next) {
      ra.onEnd((id) => {
        if (id !== filePath) return;
        location.assign(`${ds.href(next, seq, seqId)}&listen=1`);
      });
    }
    if (params.get('listen') === '1' && !ra.reading()) {
      try {
        ra.listen();
      } catch {
        /* no voice here: the button says so when pressed */
      }
    }
  }

  /* --------------------------------------------------------- sections and contents */

  /**
   * A long document as sections you can see and move between, rather than one scroll.
   *
   * Each heading at the document's dividing level (`sections` picks it) and what follows
   * it becomes a `<section>` whose heading folds it. A sticky bar above the document names the section you are
   * in; tapping it opens the contents (`##` and their `###`), and ‹ › step section to
   * section. A chapter summary opens folded, so the first thing it shows is its outline
   * (`folded`); a draft opens with everything showing, because it is read straight
   * through. With fewer than three headings at any level none of this is drawn: a short
   * document is already easy to navigate.
   *
   * The notes layer reads the page's text either side of a selection to tell two copies
   * of a phrase apart (docnotes.js `around`), so nothing here adds text inside `out`:
   * the fold chevron is a CSS pseudo-element, and the bar lives outside `out`.
   */
  function sections(root, { folded = false } = {}) {
    // The level that splits this document: the first of ##, ###, # with three or more
    // headings. Summaries differ — some are all `##`, some one `## Chapter Summary`
    // over several `###` — and the outline is whichever one actually divides the text.
    const rank = (el) => (/^H[1-6]$/.test(el.tagName) ? Number(el.tagName[1]) : 9);
    const kids = [...root.children];
    const depth = [2, 3, 1].find((d) => kids.filter((el) => rank(el) === d).length >= 3);
    if (!depth) return;
    const subTag = `H${depth + 1}`;

    // A section runs from its heading to the next heading at its level or above; a
    // heading above the level (a `##` over `###` sections) stays where it is, unfolded.
    const secs = [];
    let body = null;
    for (const el of kids) {
      const r = rank(el);
      if (r === depth) {
        const sec = document.createElement('section');
        sec.className = 'doc-sec';
        sec.id = `sec-${secs.length + 1}`;
        el.classList.add('doc-sec-h');
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
        el.before(sec);
        body = document.createElement('div');
        body.className = 'doc-sec-b';
        sec.append(el, body);
        secs.push(sec);
      } else if (r < depth) {
        body = null;
      } else if (body) {
        body.append(el);
      }
    }
    // The first section stays open even folded: it is where the document starts.
    secs.forEach((sec, i) => setOpen(sec, !(folded && i > 0)));

    function setOpen(sec, on) {
      sec.classList.toggle('folded', !on);
      sec.querySelector('.doc-sec-h').setAttribute('aria-expanded', String(on));
    }
    const toggle = (h) => {
      const sec = h.closest('.doc-sec');
      setOpen(sec, sec.classList.contains('folded'));
      paint();
    };
    // A link in a heading (a manuscript's sibling chapter) is followed, not folded:
    // Enter on it must reach the link, and a click must not also fold the section.
    const heading = (e) => (e.target.closest?.('a') ? null : e.target.closest?.('.doc-sec-h'));
    root.addEventListener('click', (e) => {
      const h = heading(e);
      // A selection that ends on a heading is a selection, not a tap.
      if (h && root.contains(h) && !String(document.getSelection?.() || '').trim()) toggle(h);
    });
    root.addEventListener('keydown', (e) => {
      const h = heading(e);
      if (h && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        toggle(h);
      }
    });

    const scroller = root.closest('.pagescroll') || document.scrollingElement;
    const bar = document.createElement('nav');
    bar.className = 'doc-toc';
    bar.setAttribute('aria-label', 'Sections');
    const text = (el) => el.textContent.trim();
    const sub = (sec) => [...sec.querySelectorAll(`.doc-sec-b > ${subTag}`)];
    bar.innerHTML =
      `<div class="doc-toc-bar">` +
      `<button type="button" class="doc-toc-step" data-step="-1" aria-label="Previous section">‹</button>` +
      `<button type="button" class="doc-toc-cur" aria-expanded="false"><span class="doc-toc-n"></span><span class="doc-toc-t"></span></button>` +
      `<button type="button" class="doc-toc-step" data-step="1" aria-label="Next section">›</button>` +
      `<button type="button" class="doc-toc-all" data-all></button>` +
      `</div>` +
      `<ol class="doc-toc-list" hidden>` +
      secs
        .map(
          (sec, i) =>
            `<li><a href="#${sec.id}" data-go="${i}">${esc(text(sec.querySelector('.doc-sec-h')))}</a>` +
            (sub(sec).length
              ? `<ol>${sub(sec).map((h, j) => `<li><a href="#${sec.id}" data-go="${i}" data-sub="${j}">${esc(text(h))}</a></li>`).join('')}</ol>`
              : '') +
            `</li>`
        )
        .join('') +
      `</ol>`;
    root.before(bar);
    const list = bar.querySelector('.doc-toc-list');
    const cur = bar.querySelector('.doc-toc-cur');
    const barRow = bar.querySelector('.doc-toc-bar');

    // -1 is the lead — whatever comes before the first section (title, POV lines) —
    // when there is any; the bar then says so rather than naming a section not yet reached.
    const lead = secs[0].previousElementSibling ? -1 : 0;
    let at = lead;
    function paint() {
      bar.querySelector('.doc-toc-n').textContent = at < 0 ? `0/${secs.length}` : `${at + 1}/${secs.length}`;
      bar.querySelector('.doc-toc-t').textContent = at < 0 ? 'Top' : text(secs[at].querySelector('.doc-sec-h'));
      bar.querySelector('[data-step="-1"]').disabled = at <= lead;
      bar.querySelector('[data-step="1"]').disabled = at === secs.length - 1;
      const anyOpen = secs.some((s) => !s.classList.contains('folded'));
      bar.querySelector('[data-all]').textContent = anyOpen ? 'Fold all' : 'Open all';
      list.querySelectorAll('[data-go]').forEach((a) => a.classList.toggle('on', Number(a.dataset.go) === at && !a.dataset.sub));
    }
    function showList(on) {
      list.hidden = !on;
      cur.setAttribute('aria-expanded', String(on));
    }
    // A step or a contents tap says where you are, and the scroll it starts must not
    // overrule it: with sections folded the page is often too short to bring the chosen
    // one to the top, so the scroll-spy would read the one above it. It stands down
    // until the reader scrolls again by hand.
    let chosen = false;
    function go(i, target) {
      chosen = true;
      at = Math.max(lead, Math.min(secs.length - 1, i));
      if (at >= 0) setOpen(secs[at], true);
      showList(false);
      paint();
      if (at < 0) return scroller.scrollTo({ top: 0, behavior: 'smooth' });
      // Below the sticky bar, not under it.
      const el = target || secs[at];
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - bar.offsetHeight - 6;
      scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }
    bar.addEventListener('click', (e) => {
      const step = e.target.closest('[data-step]');
      if (step) return go(at + Number(step.dataset.step));
      if (e.target.closest('.doc-toc-cur')) return showList(list.hidden);
      if (e.target.closest('[data-all]')) {
        const anyOpen = secs.some((s) => !s.classList.contains('folded'));
        secs.forEach((s) => setOpen(s, !anyOpen));
        return paint();
      }
      const a = e.target.closest('[data-go]');
      if (a) {
        e.preventDefault();
        const i = Number(a.dataset.go);
        go(i, a.dataset.sub != null ? sub(secs[i])[Number(a.dataset.sub)] : null);
      }
    });

    // The section you are in is the last one whose top has passed under the bar.
    let raf = 0;
    (scroller === document.scrollingElement ? window : scroller).addEventListener(
      'scroll',
      () => {
        if (chosen) return;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          // The bar's own row, not the nav: with the contents list open the nav reaches
          // far down the page, and every section above its bottom would read as passed.
          const line = barRow.getBoundingClientRect().bottom + 8;
          let i = lead;
          secs.forEach((s, k) => {
            if (s.getBoundingClientRect().top <= line) i = k;
          });
          if (i !== at) {
            at = i;
            paint();
          }
        });
      },
      { passive: true }
    );
    // A hand on the page — touch, wheel, a key, a pointer on the scrollbar — hands the
    // bar back to the scroll-spy, and so does the end of any scroll, the chosen one
    // included: whatever moves the page next (a dragged scrollbar, paging with focus
    // elsewhere) is the reader's, not the step's.
    const release = () => {
      chosen = false;
    };
    for (const ev of ['touchstart', 'wheel', 'keydown', 'pointerdown', 'scrollend']) {
      (scroller === document.scrollingElement ? window : scroller).addEventListener(ev, release, { passive: true });
    }
    paint();
  }

  /* ----------------------------------------------------- publishing to Confluence */

  const bar = document.getElementById('doc-publish');
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** "3h ago" — small enough not to be worth a shared module, exact enough to trust. */
  function ago(iso) {
    const then = Date.parse(iso || '');
    if (!Number.isFinite(then)) return '';
    const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 48) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  const api = (path, init = {}) =>
    fetch(path, { ...init, headers: { 'x-beadcause-token': token, ...(init.headers || {}) } });

  /**
   * The whole of publishing, drawn only when there is something to draw.
   *
   * Three states and they are deliberately not the same shape:
   *
   * - **No Confluence configured** — nothing at all. Not a disabled button, not an
   *   explanation: the best refusal is a button that was never there, and an install
   *   that never wanted this must not be told about it on every document it opens.
   * - **Configured and broken** — one muted line saying what is wrong. Something was
   *   meant to work, so silence would be the wrong answer here.
   * - **Configured and ready** — the target named in full (which space, which page
   *   title, and whether that page exists already, with a link to it) *above* a button
   *   that has to be pressed twice. The naming is not decoration: the second press
   *   sends the space and title back, and the daemon refuses if they have moved.
   */
  async function publishBar() {
    if (!filePath || (!token && localStorage.getItem('beadcause.signedIn') !== '1')) return;
    // Publishing reads the file from the disk, so from a page showing a branch's copy it
    // would put up a different text than the one on screen. Not offered at all.
    if (ref) return;
    let plan;
    try {
      const res = await api(`/api/confluence?p=${encodeURIComponent(filePath)}&workspace=${encodeURIComponent(workspace)}`);
      if (!res.ok) return;
      plan = await res.json();
    } catch {
      // An older daemon has no such route, and a reader tab is not the place to say so.
      return;
    }
    if (!plan?.configured) return;
    if (!plan.publishable) {
      if (!plan.problem) return;
      bar.hidden = false;
      bar.innerHTML = `<div class="publish-note">Confluence is configured but off — ${esc(plan.problem)}</div>`;
      return;
    }
    draw(plan);
  }

  function draw(plan, note = '') {
    const where = plan.action === 'update' && plan.existing
      ? `replaces <a href="${esc(plan.existing.url)}" target="_blank" rel="noopener noreferrer">the page that is there</a>`
      : 'creates a new page';
    const last = plan.lastPublished?.at ? ` · last published ${esc(ago(plan.lastPublished.at))}` : '';
    bar.hidden = false;
    bar.innerHTML =
      `<div class="publish-target">Confluence · <strong>${esc(plan.spaceKey)}</strong> / <strong>${esc(plan.title)}</strong>` +
      `<span class="publish-what">${where}${last}</span></div>` +
      `<button id="publish-go" class="primary">Publish…</button>` +
      (note ? `<div class="publish-note">${note}</div>` : '');

    const go = document.getElementById('publish-go');
    let armed = false;
    go.addEventListener('click', async () => {
      if (!armed) {
        // Named once more, in the words of the act rather than of the plan, because
        // this is the press that cannot be taken back.
        armed = true;
        go.classList.add('armed');
        go.textContent = `${plan.action === 'update' ? 'Replace' : 'Create'} ${plan.spaceKey} / ${plan.title}`;
        return;
      }
      go.disabled = true;
      go.textContent = 'Publishing…';
      try {
        const res = await api('/api/confluence', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ p: filePath, workspace, bead, spaceKey: plan.spaceKey, title: plan.title }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          // Redrawn from a fresh plan rather than patched, because the commonest
          // failure here is a 409 saying the target has moved — and the one thing that
          // must not happen is the old target staying on screen under the error.
          return publishBar().then(() => {
            const err = document.createElement('div');
            err.className = 'publish-note publish-err';
            err.textContent = body.error || `HTTP ${res.status}`;
            bar.appendChild(err);
          });
        }
        bar.innerHTML =
          `<div class="publish-target">Published to <strong>${esc(body.spaceKey)}</strong> · ` +
          `<a href="${esc(body.url)}" target="_blank" rel="noopener noreferrer">${esc(body.title)}</a>` +
          `<span class="publish-what">${body.action === 'update' ? 'the page was replaced' : 'the page was created'}` +
          `${body.bead ? ` · said so on ${esc(body.bead)}` : ''}</span></div>`;
      } catch (err) {
        go.disabled = false;
        go.textContent = 'Publish…';
        armed = false;
        go.classList.remove('armed');
        const el = document.createElement('div');
        el.className = 'publish-note publish-err';
        el.textContent = err.message;
        bar.appendChild(el);
      }
    });
  }

  main().then(publishBar);
})();
