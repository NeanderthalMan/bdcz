#!/usr/bin/env node
/**
 * One document, one pane per view, and the pill row that shows and hides them.
 *
 *     npm test
 *     node test/panes.mjs
 *
 * bc-khoe.30.3. Tapping a view pill used to load a document — History was `/history`, the
 * advocate console was `/monitor` — and every one of those taps threw away the list, the
 * open card and the scroll position to rebuild a screen that was mostly the same screen.
 * `public/index.html` is the shell now: one `[data-pane]` container per view, all but one
 * hidden, with `public/panes.js` deciding which from the URL hash and `public/viewbar.js`
 * drawing a control rather than a link for any view this document can already show.
 *
 * Five things are worth a suite, and none of them is visible by reading one function.
 *
 * 1. **Hiding has to be `display: none`.** `visibility: hidden` and an offscreen transform
 *    leave the element in layout, and three panes in a viewport-height flex column would
 *    divide the slack three ways whether or not two of them are painted — bc-7utr's bug
 *    back again wearing a third mechanism. That is a claim about the stylesheet and about
 *    the `hidden` attribute beating `display: flex`, so it is read off disk.
 *
 * 2. **Scroll position has to survive a switch.** It is the thing this epic is buying, and
 *    it is the thing `display: none` takes away: a hidden element has no scrollport, so its
 *    `scrollTop` reads 0 and comes back 0. panes.js carries the number by hand and this
 *    drives the real file to prove it.
 *
 * 3. **A pane whose builder has not landed cannot be shown.** The shell shipped with
 *    History and Advocates as empty containers marked `data-pending`; Config is the one in
 *    that state today (bc-khoe.50 put the view in the grammar so the row could light its
 *    pill, bc-khoe.60 fills the container). Until it does its pill must still be the
 *    `<a href>` it has always been. Get that wrong and a pill leads to a blank screen on an
 *    app that deploys itself the moment a branch merges.
 *
 * 4. **A hash can change without the view changing** (bc-k7lrc). `#loremia.briefs?b=one`
 *    to `?b=two` is the same pane, so `show` returns early on it — rightly — and until
 *    `sync` read the second half of the address too, the one URL change a view could never
 *    be told about was a change to its own. That is what makes a repo view deep-linkable
 *    to the thing it is showing rather than only to itself, and the failure is silent: the
 *    back button walks and the pane goes on drawing what it drew.
 *
 * 5. **The row is on ten pages and only one has panes.** Every other page must draw
 *    exactly what it drew before, which means `window.beadcause.panes` being absent has to
 *    be an ordinary answer rather than a `TypeError`. The last section runs the row with no
 *    panes at all and asserts every pill is the link it was.
 *
 * The files run in a `node:vm` with a hand-made document, the way test/filterpills.mjs and
 * test/inboxkinds.mjs run theirs. `viewbar.js` builds its row with `innerHTML`, so the fake
 * element stores the string and the assertions read it — which is the honest shape here:
 * what is being checked is the markup the row emits, and parsing it back into elements
 * would only add a parser to disagree with the browser.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message.split('\n')[0]}`);
  }
}

const HTML = read('public/index.html');
const CSS = read('public/style.css');
const SW = read('public/sw.js');
const VIEWBAR = read('public/viewbar.js');
const PANELAZY = read('public/panelazy.js');

/**
 * Is this pane's script loaded at all, and does the page still load it *in order*?
 *
 * Seven of them are injected after the first paint rather than carried as a tag
 * (bc-iaju1.6, public/panelazy.js), so "nothing loads it" has two places to look now and
 * a check that only knows about the first would pass a page whose Advocates pill is dead.
 * The order question is the same question either way — montabs.js before the three
 * sections that register on it, prcard.js before the two that take members off it at
 * module scope — and it is answered from whichever list the file is on.
 */
const loads = (file) => HTML.includes(`<script src="/${file}">`) || PANELAZY.includes(`'/${file}'`);
/** Where a script sits in the page's execution order, eager tags first, then the injected
 *  list — which is the order the browser runs them in, because panelazy.js's tag is last
 *  in the document and every element it injects carries `async = false`. */
const runsAt = (file) => {
  const tag = HTML.indexOf(`<script src="/${file}">`);
  if (tag >= 0) return tag;
  const at = PANELAZY.indexOf(`'/${file}'`);
  return at < 0 ? -1 : HTML.length + at;
};

/** The three view ids, read from the grammar rather than repeated here. */
const VIEW_IDS = [...read('public/hashroute.js').matchAll(/id: '([a-z]+)',\s*hash:/g)].map((m) => m[1]);

/* ================================================================ a document */

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/** Just enough of an element for the two files under test: attributes, children, scroll. */
class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parent = null;
    this.attrs = {};
    this.dataset = {};
    this.listeners = new Map();
    this.className = '';
    this.hidden = false;
    this.scrollTop = 0;
    this.innerHTML = '';
  }
  get classList() {
    return {
      contains: (c) => this.classes().includes(c),
      // For the rail's Filters (bc-4fa14), which folds its panel with a class on the body.
      toggle: (c, on) => {
        const set = new Set(this.classes());
        if (on ?? !set.has(c)) set.add(c);
        else set.delete(c);
        this.className = [...set].join(' ');
        return set.has(c);
      },
      remove: (c) => {
        this.className = this.classes().filter((x) => x !== c).join(' ');
      },
    };
  }
  classes() {
    return String(this.className || '').split(/\s+/).filter(Boolean);
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  append(...nodes) {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }
  after(node) {
    const at = this.parent.children.indexOf(this);
    node.parent = this.parent;
    this.parent.children.splice(at + 1, 0, node);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  fire(type, ev) {
    for (const fn of this.listeners.get(type) || []) fn(ev);
  }
  walk() {
    return this.children.flatMap((c) => [c, ...c.walk()]);
  }
  matches(sel) {
    const attr = sel.match(/^\[([-\w]+)(?:="([^"]*)")?\]$/);
    if (attr) {
      const got = this.attrs[attr[1]];
      return attr[2] == null ? got != null : got === attr[2];
    }
    if (sel.startsWith('.')) return this.classes().includes(sel.slice(1));
    return this.tag === sel;
  }
  querySelectorAll(sel) {
    return this.walk().filter((el) => el.matches(sel));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

/** `<div class="pane" data-pane="…" [data-pending="…"]>` with an optional scroller in it. */
function pane(id, { pending = null, scroller = true } = {}) {
  const el = new El('div');
  el.className = 'pane';
  el.setAttribute('data-pane', id);
  if (pending) el.setAttribute('data-pending', pending);
  if (scroller) {
    const s = new El('main');
    s.className = 'list pagescroll';
    el.append(s);
  }
  return el;
}

/**
 * A context with the grammar loaded and a body of panes, ready for panes.js and viewbar.js.
 *
 * `hash` and `pathname` are the whole of the input those two files take: everything else
 * they know, they read out of the document below them.
 */
function boot(panes, { hash = '', pathname = '/', store = null } = {}) {
  const body = new El('body');
  const topbar = new El('header');
  topbar.className = 'topbar';
  body.append(topbar, ...panes);

  const location = { pathname, search: '', hash };
  const listeners = new Map();
  /** Every `history.pushState`/`replaceState` call `route.go` made, in order. */
  const historyCalls = [];
  const setFromUrl = (url) => {
    location.hash = String(url).includes('#') ? String(url).slice(String(url).indexOf('#')) : '';
  };
  const ctx = {
    location,
    history: {
      pushState(_s, _t, url) {
        historyCalls.push('push');
        setFromUrl(url);
      },
      replaceState(_s, _t, url) {
        historyCalls.push('replace');
        setFromUrl(url);
      },
    },
    document: {
      body,
      createElement: (tag) => new El(tag),
      querySelector: (sel) => (body.matches(sel) ? body : body.querySelector(sel)),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
  /* Only when asked for: without one the room has no `localStorage` at all, which is the
     private window viewbar.js has to survive (bc-yjekg.3). */
  if (store) {
    ctx.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    };
  }
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/hashroute.js'), ctx, { filename: 'hashroute.js' });

  /** Set the hash the way a back button or a deep link does, and let the page hear it. */
  const navigate = (next) => {
    location.hash = next;
    for (const fn of listeners.get('hashchange') || []) fn();
  };
  const run = (file) => vm.runInContext(read(`public/${file}`), ctx, { filename: file });
  return { ctx, body, topbar, navigate, run, historyCalls, panes: () => ctx.window.beadcause.panes };
}

/** Every pill the row emitted, as `{ id, tag, href, pane, kind, current }`. */
function pills(nav) {
  /* The row and the ⋯ menu beside it (bc-yjekg.1): Advocates, Releases and Config are
     rows of the menu now, drawn in the same three shapes, so every claim below about a
     pill holds of them wherever they are drawn. `menu` says which. */
  const menu = nav.parent?.querySelector?.('.viewmenu');
  const html = nav.innerHTML + (menu ? menu.innerHTML : '');
  return [...html.matchAll(/<(\w+) class="(viewpill|viewmenu-row accountmenu-row)"(?: role="menuitem")? data-pill="([a-z.]+)"([^>]*)>/g)].map(
    ([, tag, cls, id, rest]) => ['', tag, id, rest, cls]
  ).map((m) => ({
    menu: m[4] !== 'viewpill',
    tag: m[1],
    id: m[2],
    href: /href="([^"]*)"/.exec(m[3])?.[1] ?? null,
    pane: /data-pane="([^"]*)"/.exec(m[3])?.[1] ?? null,
    kind: /data-kind="([^"]*)"/.exec(m[3])?.[1] ?? null,
    beads: /data-beads="([^"]*)"/.exec(m[3])?.[1] ?? null,
    current: m[3].includes('aria-current="page"'),
  }));
}
const pill = (nav, id) => pills(nav).find((p) => p.id === id);

/* ======================================================== the markup on disk */

console.log('\nthe shell, as written');

await check('index.html holds a pane for every view the grammar knows', () => {
  assert.deepEqual(VIEW_IDS, ['epics', 'efforts', 'history', 'advocates', 'releases', 'config'], 'the view list moved');
  for (const id of VIEW_IDS) {
    assert.ok(
      new RegExp(`<div class="pane" data-pane="${id}"`).test(HTML),
      `no pane for ${id} — a view with no container is a pill with nowhere to go`
    );
  }
});

await check('exactly one of them is shown, and it is Home', () => {
  const declared = [...HTML.matchAll(/<div class="pane" data-pane="([a-z]+)"([^>]*)>/g)];
  assert.equal(declared.length, VIEW_IDS.length, 'a pane is missing or drawn twice');
  const shown = declared.filter((m) => !m[2].includes('hidden')).map((m) => m[1]);
  assert.deepEqual(shown, ['epics'], 'more than one pane starts visible, or the wrong one does');
});

await check('the one that is not built yet names the bead that builds it', () => {
  // Empty today: every view the grammar knows has a live pane, Config having been the
  // last (bc-khoe.60). A view named here that has since gone live is a line to delete,
  // not a failure to route around — this is the entry Config left when it did. A view
  // *missing* from here whose container is still empty is a pill leading to a blank
  // screen, which is the whole thing `data-pending` exists to stop — which is what the
  // count below is for, and it is why this check stays even with nothing to name.
  for (const [view, bead] of []) {
    const m = new RegExp(`data-pane="${view}" data-pending="([^"]+)"`).exec(HTML);
    assert.ok(m, `${view} is either live or unmarked — if it is live, drop it from this list`);
    assert.equal(m[1], bead, `${view} names ${m[1]} rather than the bead that fills it`);
  }
  assert.equal(
    (HTML.match(/data-pending=/g) || []).length,
    0,
    'a container is pending that is not named above — an unnamed one is a pill with nowhere to go'
  );
});

await check('and every other container is built', () => {
  // Each came off that list as its bead filled its container: History with bc-khoe.30.5,
  // Releases with bc-khoe.30.14, Advocates with bc-khoe.4 and Config with bc-khoe.60,
  // which was the last of the five the grammar came to know.
  for (const [view, bead] of [
    ['history', 'bc-khoe.30.5'],
    ['advocates', 'bc-khoe.4'],
    ['releases', 'bc-khoe.30.14'],
    ['config', 'bc-khoe.60'],
  ]) {
    assert.ok(
      !new RegExp(`data-pane="${view}"[^>]*data-pending`).test(HTML),
      `${view} is pending again — it was filled by ${bead}`
    );
  }
});

await check('and the live ones hold their own contents', () => {
  const open = HTML.indexOf('<div class="pane" data-pane="history"');
  const close = HTML.indexOf('<div class="pane" data-pane="advocates"');
  assert.ok(open > 0 && close > open, 'the panes are not where this suite thinks they are');
  const inside = HTML.slice(open, close);
  // The ledger's own two elements, and the id that is deliberately *not* `history`: the
  // hash naming this view is `#history`, and an element of that id in this document is a
  // fragment target the browser scrolls into view — undoing the scroll position panes.js
  // had just restored.
  for (const mark of ['id="hist-filters"', 'id="hist-list"', 'class="work pagescroll"']) {
    assert.ok(inside.includes(mark), `${mark} is not in the History pane`);
  }
  assert.ok(!inside.includes('id="history"'), 'the ledger container is a fragment target again');
  assert.ok(loads('history.js'), 'nothing loads the file that fills it');
});

await check('and the advocate console holds its chip row and all three sections — bc-khoe.4', () => {
  const open = HTML.indexOf('<div class="pane" data-pane="advocates"');
  const close = HTML.indexOf('<div class="pane" data-pane="releases"');
  assert.ok(open > 0 && close > open, 'the panes are not where this suite thinks they are');
  const inside = HTML.slice(open, close);
  // The row and the three sections it swaps, which is the whole of monitor.html below its
  // top bar. The row stays a row (bc-khoe.30.6): the Mirror follows another device and
  // drops its own, so it cannot be a pill, and a chip row that dissolves to one chip is a
  // worse shape than the row it replaced.
  for (const mark of ['id="mon-tabs"', 'id="mon"', 'id="prs"', 'id="mirror"', 'id="mirror-dot"']) {
    assert.ok(inside.includes(mark), `${mark} is not in the Advocates pane`);
  }
  assert.equal((inside.match(/data-tab="/g) || []).length, 3, 'the chip row is not three chips');
  // `⦿ observing` and the roster's tally came down out of the top bar with the sections
  // they belong to — the shell's bar belongs to every view, and these are facts about one.
  // The name is free because the Releases pane gave it up for exactly this (bc-khoe.30.14).
  for (const mark of ['id="observing"', 'id="tally"', 'class="mon-meta"']) {
    assert.ok(inside.includes(mark), `${mark} is not in the Advocates pane`);
  }
  // The gear that page carries is not one of them: accountbar.js draws a standing Admin
  // row in the mark's menu on every page since bc-khoe.5, so a second one hoisted out of
  // here would be the same row drawn twice.
  assert.ok(!inside.includes('id="gear"'), 'the console brought its own Admin door into a shell that has one');
  // `#advocates` is the hash that names this view, so an element of that id in this
  // document would be a fragment target — the trap `hist-list` and `rel-list` are named
  // for. Nothing in this pane is called that, and nothing had to be renamed: the row and
  // the sections were `mon-tabs`, `mon`, `prs` and `mirror` already.
  assert.ok(!inside.includes('id="advocates"'), 'the console container is a fragment target');
  for (const file of ['montabs', 'monitor', 'prs', 'mirror']) {
    assert.ok(loads(`${file}.js`), `nothing loads /${file}.js`);
  }
  // montabs.js is the pane's one registration with the stager, and the three sections each
  // register on it as they load — so the order is a blank pane rather than a style point.
  for (const file of ['monitor', 'prs', 'mirror']) {
    assert.ok(
      runsAt('montabs.js') < runsAt(`${file}.js`),
      `${file}.js loads before montabs.js and would find no row to register on`
    );
  }
  // prs.js takes the row, the lamps and the status ladder off prcard.js at module scope.
  assert.ok(
    runsAt('prcard.js') < runsAt('prs.js'),
    'prs.js loads before prcard.js and would throw before it drew'
  );
});

await check('and so does the release board — filled by bc-khoe.30.14', () => {
  const open = HTML.indexOf('<div class="pane" data-pane="releases"');
  assert.ok(open > 0, 'the Releases pane is not where this suite thinks it is');
  const close = HTML.indexOf('<div class="pane" data-pane="config"', open);
  assert.ok(close > open, 'Config is not the pane after Releases any more — pick a new end marker');
  const inside = HTML.slice(open, close);
  // Same fragment-target rule as the ledger above, and a second id that had to move for a
  // duller reason: monitor.html carries an `id="observing"` and folds into this document
  // under bc-khoe.4, so the bare name would collide the moment it did.
  for (const mark of ['id="rel-list"', 'id="rel-observing"', 'class="work pagescroll"']) {
    assert.ok(inside.includes(mark), `${mark} is not in the Releases pane`);
  }
  assert.ok(!inside.includes('id="releases"'), 'the release board container is a fragment target again');
  assert.ok(!inside.includes('id="observing"'), 'the observing chip took a name bc-khoe.4 also wants');
  assert.ok(loads('releases.js'), 'nothing loads the file that fills it');
  // It takes `esc`, `plural`, `ago` and `graphUrl` off prcard.js at module scope, so the
  // order is a throw rather than a style point.
  assert.ok(
    runsAt('prcard.js') < runsAt('releases.js'),
    'releases.js loads before prcard.js and would throw before it drew'
  );
});

await check('and so does the space’s settings — filled by bc-khoe.60', () => {
  const open = HTML.indexOf('<div class="pane" data-pane="config"');
  assert.ok(open > 0, 'the Config pane is not where this suite thinks it is');
  const close = HTML.indexOf('<div id="toast"', open);
  assert.ok(close > open, 'the Config pane is not the last one any more — pick a new end marker');
  const inside = HTML.slice(open, close);
  // No fragment-target trap here — the hash naming this view is `#config` and nothing in
  // this pane was ever called `config` — but the observing chip has the same collision
  // Releases' did: monitor.html carries an `id="observing"` and folds into this document
  // under bc-khoe.4, so the bare name is taken.
  for (const mark of ['id="space"', 'id="cfg-observing"', 'class="work pagescroll"']) {
    assert.ok(inside.includes(mark), `${mark} is not in the Config pane`);
  }
  assert.ok(!inside.includes('id="observing"'), 'the observing chip took a name bc-khoe.4 also wants');
  assert.ok(loads('config.js'), 'nothing loads the file that fills it');
});

await check('Home’s pane holds everything that belongs to Home, and nothing that does not', () => {
  const open = HTML.indexOf('<div class="pane" data-pane="epics">');
  const close = HTML.indexOf('<div class="pane" data-pane="history"');
  assert.ok(open > 0 && close > open, 'the panes are not where this suite thinks they are');
  const inside = HTML.slice(open, close);
  // The list and its filter, and the fixed things that float over them: a ＋ left
  // outside the pane would go on hovering over the History pane with nothing behind it.
  // The ✏️ used to be one of them and is parked (bc-p49x.12) — asserted absent from the
  // whole document by test/editmode.mjs, so there is nothing here to place.
  for (const mark of ['id="filters"', 'id="list"', 'id="scrollpos"', 'class="compose-wrap"']) {
    assert.ok(inside.includes(mark), `${mark} is outside Home’s pane`);
  }
  // The app talking, rather than this view: both outlive a pane switch.
  for (const mark of ['id="toast"', 'id="setup"']) {
    assert.ok(!inside.includes(mark), `${mark} is inside Home’s pane and would vanish with it`);
  }
});

await check('and it still marks the one element that scrolls', () => {
  // test/shell.mjs asserts every page marks a `.pagescroll`; what it cannot see is that the
  // mark has to be *inside* the pane, or the pane is a flex column with nothing to give its
  // slack to.
  const open = HTML.indexOf('<div class="pane" data-pane="epics">');
  const close = HTML.indexOf('<div class="pane" data-pane="history"');
  assert.match(HTML.slice(open, close), /class="list pagescroll"/);
});

await check('panes.js is loaded after the grammar and before the row', () => {
  const at = (f) => HTML.indexOf(`<script src="/${f}">`);
  assert.notEqual(at('panes.js'), -1, 'index.html does not load panes.js at all');
  assert.ok(at('hashroute.js') < at('panes.js'), 'panes.js runs before the grammar it asks');
  assert.ok(at('panes.js') < at('viewbar.js'), 'the row is drawn before it can ask about panes');
});

await check('and no other page loads it — the row asks, it does not require', () => {
  const pages = fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.html'));
  const loaders = pages.filter((f) => read(`public/${f}`).includes('<script src="/panes.js">'));
  assert.deepEqual(loaders, ['index.html'], `${loaders.join(', ')} load panes.js`);
});

await check('the row defaults when panes are absent and refuses to draw when the grammar is', () => {
  // The asymmetry is the whole reason a v81 phone survives this branch: a page with no
  // grammar is broken and should say so, a page with no panes is nine pages out of ten.
  //
  // Both are read with `?.` since bc-l8ub, and that is deliberately *not* what is
  // asserted here any more. The old form of this check pinned the grammar's line
  // character for character — `const route = window.beadcause.route;` — which made the
  // optional read look like the requirement being dropped when it was the opposite: the
  // `?.` is only about not crashing on the shape of the namespace, and the `throw`
  // underneath it is the requirement, stated by name instead of as a bare TypeError two
  // dozen lines further down. So: panes fall back to a value, the grammar throws.
  assert.ok(/window\.beadcause\?\.panes\s*\|\|/.test(VIEWBAR), 'viewbar.js requires panes to exist');
  const grammar = /const route = window\.beadcause\??\.route;\n\s*if \(!route\) throw new Error\((.+)\);/.exec(VIEWBAR);
  assert.ok(grammar, 'the grammar stopped being required');
  assert.match(grammar[1], /hashroute\.js/, 'the refusal does not name the file that is missing');
});

console.log('\nhiding has to take the pane out of layout');

await check('.pane takes the slack the scroller used to', () => {
  const rule = /\n\.pane \{([^}]*)\}/.exec(CSS);
  assert.ok(rule, 'no top-level .pane rule in public/style.css');
  for (const decl of [/flex:\s*1/, /min-height:\s*0/, /display:\s*flex/, /flex-direction:\s*column/]) {
    assert.match(rule[1], decl, `.pane is missing ${decl}`);
  }
});

await check('and a hidden one is display: none, which is the only hiding that works here', () => {
  assert.match(CSS, /\.pane\[hidden\]\s*\{\s*display:\s*none;?\s*\}/, 'the UA’s [hidden] loses to display: flex');
  const rule = /\n\.pane \{([^}]*)\}/.exec(CSS)[1];
  assert.ok(!/visibility|transform|position:\s*absolute/.test(rule), 'a pane is hidden by something that keeps its layout');
});

await check('the service worker precaches it, and the version moved', () => {
  assert.ok(SW.includes("'/panes.js',"), 'a boot-time file of the shell is left to the network');
  const notes = fs.readdirSync(path.join(ROOT, 'docs/sw-cache')).map((f) => Number(/v(\d+)\.md/.exec(f)?.[1] || 0));
  const cache = Number(/const CACHE = 'beadcause-v(\d+)'/.exec(SW)[1]);
  assert.equal(cache, Math.max(...notes), 'const CACHE and docs/sw-cache/ disagree — the silent merge');
});

/* ================================================== panes.js, actually running */

console.log('\nwhich pane is up');

/** A shell with a container still waiting on the bead that fills it — synthetic now
    rather than a photograph: every real container is built as of bc-khoe.60, so nothing
    on disk is pending any more for this fixture to mirror. It reuses the Config view id
    anyway, because `known()` in panes.js only picks up a `[data-pane]` whose id is one
    the grammar already has — a made-up id would be skipped rather than marked pending —
    and the bead named on it is left as the last real one to prove the string is read,
    not to claim Config is still waiting on it. */
const withPending = () => [
  pane('epics'),
  pane('history'),
  pane('advocates'),
  pane('releases'),
  pane('config', { pending: 'bc-khoe.60', scroller: false }),
];

/** The shell once every container is filled — all five, since bc-khoe.60 landed the
    last of them. The pill assertions below are about what filling one changes at the
    row, so they want the finished shape. */
const whenBuilt = () => [pane('epics'), pane('history'), pane('advocates'), pane('releases'), pane('config'), pane('efforts')];

await check('with no hash, Home is the pane and the others are hidden', () => {
  const b = boot(whenBuilt());
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'epics');
  assert.deepEqual(b.body.querySelectorAll('[data-pane]').map((el) => el.hidden), [false, true, true, true, true, true]);
});

await check('a view hash lands on that pane, with no document asked for', () => {
  const b = boot(whenBuilt(), { hash: '#history' });
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'history');
  assert.deepEqual(b.body.querySelectorAll('[data-pane]').map((el) => el.hidden), [true, false, true, true, true, true]);
});

await check('a card hash is Home, from any pane — a question lives there', () => {
  const b = boot(whenBuilt(), { hash: '#beadcause%2Fbc-khoe' });
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'epics');
});

await check('a hash nobody minted is Home too, and shows no blank pane', () => {
  const b = boot(whenBuilt(), { hash: '#wat' });
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'epics');
});

await check('the back button walks the panes', () => {
  const b = boot(whenBuilt());
  b.run('panes.js');
  b.navigate('#advocates');
  assert.equal(b.panes().showing(), 'advocates');
  b.navigate('#history');
  assert.equal(b.panes().showing(), 'history');
  b.navigate('');
  assert.equal(b.panes().showing(), 'epics');
});

await check('a pending pane is never shown, and its hash falls to Home', () => {
  // Both pending at once, which is what this rule is about and which the shell has not
  // shown for real since bc-khoe.4 landed — nothing on disk is pending any more, so this
  // fixture is built by hand rather than drawn from `withPending`. These two are the
  // pair the shell shipped with, and they carry the beads the markup carried:
  // bc-khoe.4 rather than bc-khoe.30.6, because the attribute names the bead whose merge
  // deletes the container, and that is the fold rather than the ruling.
  const b = boot(
    [pane('epics'), pane('history', { pending: 'bc-khoe.30.5', scroller: false }), pane('advocates', { pending: 'bc-khoe.4', scroller: false })],
    { hash: '#history' }
  );
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'epics', 'an empty container was put on screen');
  assert.equal(b.panes().has('history'), false);
  assert.deepEqual({ ...b.panes().pending() }, { history: 'bc-khoe.30.5', advocates: 'bc-khoe.4' });
});

await check('a pill sharing a pane’s id cannot displace it in the map — bc-khoe.30.11', () => {
  // A view pill's own `data-pane` is name-for-name the view id it switches to — the exact
  // thing this map is keyed by — so an unscoped `[data-pane]` scan would let whichever
  // element the query visits last win the id, real pane or not. The pill row is drawn
  // after the panes today, so a scan that trusted script order would happen to be fine;
  // this decoy is placed last on purpose, the one position an order-trusting scan would
  // get wrong, to prove the fix does not lean on that order at all.
  const history = pane('history');
  history.hidden = true; // what the real markup starts with — see index.html
  const decoy = new El('button');
  decoy.className = 'viewpill';
  decoy.setAttribute('data-pane', 'history');
  decoy.hidden = true;
  const b = boot([pane('epics'), history, pane('advocates'), pane('releases'), pane('config'), decoy], {
    hash: '#history',
  });
  b.run('panes.js');
  assert.equal(history.hidden, false, 'the decoy pill won the id in the map and the real pane stayed hidden');
  assert.equal(decoy.hidden, true, 'panes.js touched an element that carries the attribute but is not a pane');
});

await check('go() writes the hash and switches — including Home, which fires no hashchange', () => {
  // `route.go('')` clears Home's hash with pushState so the URL stays the one the phone's
  // home screen holds, and pushState does not fire `hashchange`. A row that only wrote the
  // URL would leave the Home pill dead from every other pane.
  const b = boot(whenBuilt());
  b.run('panes.js');
  b.panes().go('history');
  assert.equal(b.ctx.location.hash, '#history');
  assert.equal(b.panes().showing(), 'history');
  b.panes().go('epics');
  assert.equal(b.ctx.location.hash, '', 'a bare # was left hanging on the URL');
  assert.equal(b.panes().showing(), 'epics', 'the Home pill is dead from every other pane');
});

await check('moving to Home from another pane pushes, so back walks it (bc-khoe.30.9)', () => {
  const b = boot(whenBuilt());
  b.run('panes.js');
  b.panes().go('history');
  b.panes().go('epics');
  assert.deepEqual(
    b.historyCalls,
    ['push'],
    'Home was not reached with pushState — the entry for History would be gone and back would leave the app'
  );
});

await check('onShow says which pane arrived, once per move', () => {
  const b = boot(whenBuilt());
  b.run('panes.js');
  const seen = [];
  b.panes().onShow((id) => seen.push(id));
  b.panes().go('history');
  b.panes().go('history');
  b.panes().go('epics');
  assert.deepEqual(seen, ['history', 'epics'], 'a switch to the pane already up repainted anyway');
});

/* ============================ the second half of the address (bc-k7lrc) */

console.log('\nthe query on the pane that is up');

/**
 * A shell with a repo view adopted into it — the only kind of view that has no container
 * in `index.html`, and the caller this half of the address was built for.
 *
 * The order is the one public/viewhost.js is required to use and the reason it is
 * required: `route.add` first, because `adopt` refuses an id the grammar does not know.
 */
function withBriefs(opts) {
  const b = boot(whenBuilt(), opts);
  b.run('panes.js');
  b.ctx.window.beadcause.route.add({ id: 'loremia.briefs', paths: ['/v/loremia/briefs'] });
  const el = pane('loremia.briefs');
  b.body.append(el);
  b.panes().adopt('loremia.briefs', el);
  return b;
}

await check('a query-only move is reported, though the pane never changes', () => {
  // The bug this exists to fix. `show` returns early when the view has not moved — rightly,
  // since nothing is hidden and no scroll position goes anywhere — so before this the one
  // URL change a view could never hear about was a change to its own address. The back
  // button walked between two briefs and the pane went on drawing the first one.
  const b = withBriefs({ hash: '#loremia.briefs?b=one' });
  const seen = [];
  b.panes().onQuery((view, q) => seen.push(`${view}|${q}`));
  assert.equal(b.panes().showing(), 'loremia.briefs');
  assert.equal(b.panes().query(), 'b=one', 'the deep link’s own query was dropped on the way in');
  b.navigate('#loremia.briefs?b=two');
  assert.equal(b.panes().showing(), 'loremia.briefs', 'a query change moved the pane');
  assert.deepEqual(seen, ['loremia.briefs|b=two']);
});

await check('leaving the view drops its query, and coming back hands it over again', () => {
  const b = withBriefs({ hash: '#loremia.briefs?b=one' });
  const seen = [];
  b.panes().onQuery((view, q) => seen.push(`${view}|${q}`));
  b.navigate('#history');
  b.navigate('#loremia.briefs?b=one');
  assert.deepEqual(seen, ['history|', 'loremia.briefs|b=one'], 'the pane came back drawing whatever it was last told');
});

await check('a query hung on a pane this document cannot show falls with the view', () => {
  // `show` answers a hash naming a pending or unbuilt pane with Home. A query that was
  // written for the view that lost is not Home's, and handing it over would be the ledger's
  // filters arriving on the inbox.
  const b = boot(withPending(), { hash: '#config?section=notify' });
  b.run('panes.js');
  assert.equal(b.panes().showing(), 'epics');
  assert.equal(b.panes().query(), '', 'a pending pane’s query was handed to Home');
});

await check('setQuery writes without leaving, and does not tell the writer what it just did', () => {
  const b = withBriefs({ hash: '#loremia.briefs' });
  const seen = [];
  b.panes().onQuery((view, q) => seen.push(`${view}|${q}`));
  assert.equal(b.panes().setQuery('loremia.briefs', 'b=one'), true);
  assert.equal(b.ctx.location.hash, '#loremia.briefs?b=one');
  assert.equal(b.panes().showing(), 'loremia.briefs', 'writing a query switched panes');
  assert.equal(b.panes().query(), 'b=one');
  assert.deepEqual(seen, [], 'the view was told about its own write — `onQuery` means somebody else moved you');
  assert.equal(b.panes().setQuery('loremia.briefs', 'b=one'), false, 'a write of what is already there');
});

await check('a narrowing replaces and a place pushes', () => {
  // `replaceState` by default: a filter chip is not somewhere you go back *to*, and a
  // panel of them would fill the back stack with steps between you and the screen you
  // arrived from. `push` is for the narrowing that really is a place — tapping into one
  // brief out of a list is somewhere the back button is expected to leave.
  const b = withBriefs({ hash: '#loremia.briefs' });
  b.panes().setQuery('loremia.briefs', 'b=one');
  assert.deepEqual(b.historyCalls, ['replace'], 'the default left a step in the back stack');

  // The push goes through `route.go`, which writes a non-empty hash by *assigning*
  // `location.hash` — that is what pushes an entry, in a browser and by definition. So the
  // proof that it pushed is that it did not call `replaceState`, and the fake `location`
  // here records the same thing a browser's address bar would show.
  const seen = [];
  b.panes().onQuery((view, q) => seen.push(`${view}|${q}`));
  b.panes().setQuery('loremia.briefs', 'b=two', { push: true });
  assert.deepEqual(b.historyCalls, ['replace'], 'a push was written with replaceState — the back stack lost the step');
  assert.equal(b.ctx.location.hash, '#loremia.briefs?b=two');
  assert.equal(b.panes().query(), 'b=two');

  // And the `hashchange` that assignment causes in a real browser arrives to find nothing
  // it has not already been told, so the writer is not called back about its own push
  // either. Without `currentQuery` being brought up to date inside `setQuery`, this is the
  // line that would fire.
  b.navigate('#loremia.briefs?b=two');
  assert.deepEqual(seen, [], 'the push’s own hashchange was reported back to the view that pushed');
});

await check('a pane that is not on screen may not write the address', () => {
  // The refusal both of the older `address` objects make for themselves — the staged boot
  // builds a pane while Home is showing, and a repo view's `build` runs whenever its
  // generator lands. A view writing from behind a pane nobody is looking at would move the
  // address out from under the view that owns it. A repo view's script is in somebody
  // else's checkout, so the refusal has to be made for it rather than documented at it.
  const b = withBriefs({ hash: '#history' });
  assert.equal(b.panes().showing(), 'history');
  assert.equal(b.panes().setQuery('loremia.briefs', 'b=one'), false);
  assert.equal(b.ctx.location.hash, '#history', 'a hidden pane wrote the address');
});

await check('go() carries a query, and Home still refuses to hold one', () => {
  const b = withBriefs();
  b.panes().go('loremia.briefs', 'b=one');
  assert.equal(b.ctx.location.hash, '#loremia.briefs?b=one');
  assert.equal(b.panes().showing(), 'loremia.briefs');
  // Home is the empty hash, so there is no name for a query to hang off — and `/?…` is the
  // address the phone's home screen holds. `hashFor` answers the bare hash rather than
  // refusing, so the pill still works.
  b.panes().go('epics', 'b=one');
  assert.equal(b.ctx.location.hash, '');
  assert.equal(b.panes().showing(), 'epics');
});

console.log('\nwhere you were, when you come back');

await check('a pane’s scroll position survives a switch away and back', () => {
  // The thing this epic is buying, and the thing `display: none` takes away: a hidden
  // element has no scrollport, so `scrollTop` reads 0 and comes back 0. panes.js carries
  // the number across by hand — this is the check that it does.
  const b = boot(whenBuilt());
  b.run('panes.js');
  const list = b.body.querySelector('[data-pane="epics"]').querySelector('.pagescroll');
  list.scrollTop = 1840;
  b.panes().go('history');
  list.scrollTop = 0; // what the browser does to a scroller with no layout box
  b.panes().go('epics');
  assert.equal(list.scrollTop, 1840, 'you came back to the top of a list you were halfway down');
});

await check('and each pane keeps its own, not the last one’s', () => {
  const b = boot(whenBuilt());
  b.run('panes.js');
  const at = (id) => b.body.querySelector(`[data-pane="${id}"]`).querySelector('.pagescroll');
  at('epics').scrollTop = 600;
  b.panes().go('history');
  at('history').scrollTop = 120;
  b.panes().go('epics');
  assert.equal(at('epics').scrollTop, 600);
  b.panes().go('history');
  assert.equal(at('history').scrollTop, 120);
});

/* ============================================== the row over the panes */

console.log('\nthe pill row, over a document that has panes');

/** Boot the shell and draw the row on it. */
function row(panes, opts) {
  const b = boot(panes, opts);
  b.run('panes.js');
  b.run('viewbar.js');
  return { ...b, nav: b.body.querySelector('.viewbar') };
}

await check('Settings, Advocates and Releases have no pill at all', () => {
  const { nav } = row(withPending());
  // Config was the pill this check used to be about — the one whose container was still
  // pending, drawn as a link. bc-qzng7.1 took the pill off the row: the pane is the
  // Settings screen now, reached from the space name (public/spacebar.js), so a view with
  // no pill is the thing to assert. Its addresses are untouched — see hashgrammar.mjs.
  assert.equal(pill(nav, 'config'), undefined, 'the Config pill is back on the row');
  // And the other three are not, because bc-khoe.30.5, bc-khoe.4 and bc-khoe.30.14 filled
  // theirs. This is the whole of what filling a container changes at the row: nothing in
  // viewbar.js moved for any of them, and the `href` in `PILLS` stays — nine pages that
  // have no panes still draw this row and still need the link.
  // History is not in the list since bc-yjekg.3: it is the Beads pill's ledger side,
  // and the checks on that pill are below.
  // Releases went the same way with bc-qzng7.3: Work's details pane, reached from the
  // Shipping stage on Work. (Advocates went with it, and came back with bc-vdfan.)
  for (const id of ['releases', 'efforts']) assert.equal(pill(nav, id), undefined, `the ${id} pill is back on the row`);
});

await check('on a details pane Work is lit, and is still the way back to the board', () => {
  // bc-qzng7.3. Releases and Efforts are Work's details: the row says you are in Work,
  // and the lit pill — normally a dead <span> — stays a button, because it is how you get
  // back to the board from there.
  const { nav, panes } = row(whenBuilt());
  for (const id of ['releases', 'efforts']) {
    panes().go(id);
    const p = pill(nav, 'epics');
    assert.equal(p.current, true, `Work is not lit on ${id}`);
    assert.equal(p.tag, 'button', `Work on ${id} is a dead span — no way back to the board`);
    assert.equal(p.pane, 'epics');
    assert.equal(p.kind, 'epics');
  }
});

await check('the console’s merge queue lights Work, and Advocates swaps back to the roster (bc-vdfan)', () => {
  const { nav, ctx, panes } = row(whenBuilt());
  let tab = 'prs';
  const shown = [];
  ctx.window.beadcause.monTabs = { active: () => tab, show: (t) => shown.push(t) };
  panes().go('advocates');
  const work = pill(nav, 'epics');
  assert.equal(work.current, true, 'Work is not lit over the merge queue');
  assert.equal(work.tag, 'button', 'Work on the merge queue is no way back to the board');
  const adv = /<button[^>]*data-pill="advocates"[^>]*>/.exec(nav.innerHTML)?.[0] || '';
  assert.ok(adv.includes('data-montab="advocates"'), 'Advocates on the merge queue does not swap to the roster');
  tab = 'advocates';
  panes().go('epics');
  panes().go('advocates');
  assert.equal(pills(nav).find((p) => p.current).id, 'advocates', 'the roster does not light Advocates');
});

await check('and no pill anywhere on the shell is an <a> to a view it can show', () => {
  const { nav } = row(whenBuilt());
  for (const p of pills(nav)) {
    if (p.tag !== 'a') continue;
    assert.ok(!VIEW_IDS.includes(p.id), `${p.id} is a link to a pane of this very document`);
  }
});

await check('the lit pill follows the pane, not the address', () => {
  // `home` on the Home pane and not `epics`, since bc-fwp2c. The *pane* is still called
  // `epics` — it is the document `/` resolves to and the epic board is what it has always
  // been named for — but which of Home's pills is lit is the filter's answer rather than
  // the pane's (`lit()` in public/viewbar.js), and an unnarrowed Home lights Home.
  const { nav, panes } = row(whenBuilt());
  assert.equal(pills(nav).find((p) => p.current).id, 'home');
  panes().go('history');
  assert.equal(pills(nav).find((p) => p.current).id, 'beads');
  assert.equal(pill(nav, 'beads').tag, 'span', 'the pill you are on is still a control');
  panes().go('advocates');
  assert.equal(pills(nav).find((p) => p.current).id, 'advocates', 'the console does not light Advocates (bc-vdfan)');
  panes().go('epics');
  assert.equal(pills(nav).find((p) => p.current).id, 'home');
});

await check('the Inbox pill tapped from another pane switches to Home, in one tap', () => {
  // Since bc-qzng7.2 there is no Questions or PRs pill: both are the Kind filter on
  // Inbox, so the one pill that has to reach Home from elsewhere is Inbox itself.
  const { nav, panes } = row(whenBuilt());
  panes().go('history');
  assert.equal(pill(nav, 'pr'), undefined, 'PRs came back as a pill');
  assert.equal(pill(nav, 'question'), undefined, 'Questions came back as a pill');
  const p = pill(nav, 'home');
  assert.equal(p.tag, 'button', 'Inbox went back to being a document load from the History pane');
  assert.equal(p.pane, 'epics');
});

await check('and the counted pills keep their badges on that pane, so no pill changes width (bc-yjekg)', () => {
  const { nav, panes } = row(whenBuilt());
  const onHome = (nav.innerHTML.match(/class="viewpill-count"/g) || []).length;
  panes().go('history');
  const onLedger = (nav.innerHTML.match(/class="viewpill-count"/g) || []).length;
  assert.ok(onHome > 0, 'no badge on Home to compare against');
  assert.equal(onLedger, onHome, 'the badges went with the pane — every pill to their right moved under the thumb');
});

await check('and on Home the Inbox pill is the current one, not a control', () => {
  const { nav } = row(whenBuilt());
  const p = pill(nav, 'home');
  assert.equal(p.current, true);
  assert.equal(p.pane, null, 'a tap on Home rewrites a hash that is already right');
});

await check('the tap goes to the pane first and the filter second', () => {
  const { nav, ctx, panes } = row(whenBuilt());
  panes().go('history');
  const order = [];
  ctx.window.beadcause.inboxFilter = { pick: (k) => order.push(`kind:${k}`) };
  panes().onShow((id) => order.push(`pane:${id}`));
  const btn = { dataset: { pane: 'epics', kind: 'pr' } };
  nav.fire('click', { target: { closest: () => btn }, preventDefault() {} });
  assert.deepEqual(order, ['pane:epics', 'kind:pr'], 'the filter narrowed a list nobody was looking at');
  assert.equal(panes().showing(), 'epics');
});

await check('a narrowing chosen while another pane is up is waiting when Home comes back', () => {
  const { nav, ctx, panes } = row(whenBuilt());
  panes().go('history');
  // The inbox goes on repainting behind a hidden pane, and `paint` pushes the selection at
  // the row every time. Refusing it outright — which is what "a no-op off Home" used to
  // mean — leaves the row lighting last week's answer on the way back.
  // Since bc-qzng7.2 a PRs narrowing is Inbox's own Kind filter, so coming back lights
  // Inbox — the pill that holds `kinds: ['question', 'pr']`.
  ctx.window.beadcause.views.mark('pr');
  assert.equal(pills(nav).find((p) => p.current).id, 'beads', 'the row lit a Home pill while the ledger was up');
  panes().go('epics');
  assert.equal(pills(nav).find((p) => p.current).id, 'home');
});

/* ============================================ the ⋯ menu (bc-yjekg.1) */

console.log('\nthe ⋯ pill — operations and repo tools, off the row');

const moreBtn = (nav) => /<button type="button" class="viewpill viewpill-more"[^>]*>/.exec(nav.innerHTML)?.[0] ?? null;

await check('the row is Inbox, Chats, Work, Advocates and Beads, and no ⋯ while nothing is tucked', () => {
  // Questions and PRs left the row with bc-qzng7.2 — they are Inbox's Kind filter. Chats,
  // Advocates and Releases left with bc-qzng7.3, and Chats and Advocates came back with
  // bc-vdfan, in the order Adam picked. Config left the ⋯ menu with bc-qzng7.1. So the
  // ⋯ appears only when a repo declares a view of its own.
  const { nav } = row(whenBuilt());
  const onRow = pills(nav).filter((p) => !p.menu).map((p) => p.id);
  assert.deepEqual(onRow, ['home', 'session', 'epics', 'advocates', 'beads']);
  assert.equal(moreBtn(nav), null, 'a ⋯ with nothing behind it');
  assert.deepEqual(pills(nav).filter((p) => p.menu).map((p) => p.id), []);
});

await check('⋯ opens the menu, and a row of it goes there and shuts it', () => {
  const { nav, body, panes } = row(whenBuilt());
  const menu = body.querySelector('.viewmenu');
  assert.equal(menu.hidden, true);
  nav.fire('click', { target: { closest: () => ({ dataset: { more: '1' } }) }, preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, false, '⋯ did not open the menu');
  const row0 = { tagName: 'BUTTON', dataset: { pane: 'advocates' } };
  menu.fire('click', { target: { closest: () => row0 }, preventDefault() {} });
  assert.equal(panes().showing(), 'advocates');
  assert.equal(menu.hidden, true, 'the menu stayed open over the pane it went to');
});

/* ===================================== the rail's tool row (bc-4fa14) */

console.log('\nthe rail’s tool row — ＋, Find and Filters, above Inbox');

await check('the row opens with its tools, Find always, and no Filters where no filter row shows', () => {
  const { nav } = row(whenBuilt());
  assert.match(nav.innerHTML, /^<div class="railtools" role="group" aria-label="Tools">/, 'the tools are not the first thing on the rail');
  assert.ok(nav.innerHTML.includes('class="railtool" data-act="find"'), 'no Find in the tool row');
  assert.ok(!nav.innerHTML.includes('data-act="filters"'), 'a Filters button with no filter row behind it');
  // The Find pill stays in the markup — the phone's tab bar draws it; the stylesheet hides it on the rail.
  assert.ok(nav.innerHTML.includes('viewpill-find'), 'the tab bar lost its Find');
});

await check('Filters appears with a filter row, unfolds it, and counts only the pills that show', () => {
  const panes = whenBuilt();
  const host = new El('nav');
  host.className = 'filters';
  // Two narrowing pills, one of them hidden — a group the view cannot use keeps its node.
  const shown = new El('button');
  shown.className = 'filter-summary on';
  const gone = new El('button');
  gone.className = 'filter-summary on';
  gone.hidden = true;
  host.append(shown, gone);
  panes[0].append(host);
  const { nav, body } = row(panes);
  assert.ok(nav.innerHTML.includes('data-act="filters"'), 'no Filters button over a view that has a filter row');
  const btn = { dataset: { act: 'filters' } };
  nav.fire('click', { target: { closest: () => btn }, preventDefault() {} });
  assert.ok(body.classList.contains('rail-filters'), 'Filters did not unfold the row');
  nav.fire('click', { target: { closest: () => btn }, preventDefault() {} });
  assert.ok(!body.classList.contains('rail-filters'), 'a second tap did not fold it away');
  const src = read('public/viewbar.js');
  assert.match(src, /\.filter\(\(el\) => !el\.hidden && !el\.closest\?\.\('\[hidden\]'\)\)/, 'the count reads hidden pills too');
});

/* ============================================ one Beads pill (bc-yjekg.3) */

console.log('\nthe Beads pill — the ledger and All Beads, as one');

/** The Beads pane's sides as public/viewbar.js publishes them (bc-qzng7.11). */
const beadsOf = (b) => b.ctx.window.beadcause.beads;

await check('Ledger and All Beads are one pill, lit on either side', () => {
  const { nav, ctx, panes } = row(whenBuilt());
  const ids = pills(nav).map((p) => p.id);
  assert.ok(ids.includes('beads'), 'there is no Beads pill');
  assert.ok(!ids.includes('history') && !ids.includes('bead'), `the two it replaced are still drawn: ${ids.join(', ')}`);
  // Home narrowed to beads is the Open side — the old All Beads.
  ctx.window.beadcause.views.mark('bead');
  assert.equal(pills(nav).find((p) => p.current).id, 'beads');
  // And the ledger pane is the other two — the old Ledger.
  panes().go('history');
  assert.equal(pills(nav).find((p) => p.current).id, 'beads');
});

await check('with nothing remembered it is All Beads’ tap: a narrowing of Home, which widens', () => {
  // A private window: no localStorage at all, and the pill must still draw.
  const { nav, panes } = row(whenBuilt());
  assert.equal(pill(nav, 'beads').tag, 'button');
  assert.equal(pill(nav, 'beads').kind, 'bead', 'the Open side stopped going through the kind pick that widens the scope');
  assert.equal(pill(nav, 'beads').pane, null);
  panes().go('advocates');
  assert.equal(pill(nav, 'beads').pane, 'epics');
  assert.equal(pill(nav, 'beads').kind, 'bead');
});

await check('a remembered side is where the pill lands — on the shell and off it', () => {
  const store = new Map([['beadcause.beadsSide', 'closed']]);
  const { nav } = row(whenBuilt(), { store });
  assert.equal(pill(nav, 'beads').pane, 'history');
  assert.equal(pill(nav, 'beads').beads, 'closed');
  assert.equal(pill(nav, 'beads').kind, null);
  const b = boot([], { pathname: '/flow', store: new Map([['beadcause.beadsSide', 'all']]) });
  b.run('viewbar.js');
  assert.equal(pill(b.body.querySelector('.viewbar'), 'beads').href, '/#history');
  const c = boot([], { pathname: '/flow', store });
  c.run('viewbar.js');
  assert.equal(pill(c.body.querySelector('.viewbar'), 'beads').href, '/#history?status=closed');
});

await check('there is no Open / Closed / All toggle left to draw (bc-qzng7.11)', () => {
  const html = read('public/index.html');
  assert.ok(!/data-beads-toggle/.test(html), 'index.html still has a toggle host');
  const src = read('public/viewbar.js');
  assert.ok(!/paintToggle|data-beads-toggle/.test(src), 'viewbar.js still draws a toggle');
});

await check('which side is up is read off the address — so old links land right', () => {
  assert.equal(beadsOf(row(whenBuilt(), { hash: '#history?status=closed' })).side(), 'closed');
  assert.equal(beadsOf(row(whenBuilt(), { hash: '#history' })).side(), 'all', 'a bare #history is the whole ledger, which is All');
  const home = row(whenBuilt());
  assert.equal(beadsOf(home).side(), null, 'an unnarrowed Home claimed to be a side of Beads');
  home.ctx.window.beadcause.views.mark('bead');
  assert.equal(beadsOf(home).side(), 'open');
});

await check('is: tokens are read only as whole words, last one wins, the rest kept', () => {
  const { parse } = beadsOf(row(whenBuilt()));
  const p = (t) => ({ ...parse(t) });
  assert.deepEqual(p('is:closed'), { side: 'closed', rest: '' });
  assert.deepEqual(p('bc-nib3 IS:All'), { side: 'all', rest: 'bc-nib3' });
  assert.deepEqual(p('is:all is:closed  bc-nib3'), { side: 'closed', rest: 'bc-nib3' });
  assert.deepEqual(p('is:clo'), { side: null, rest: 'is:clo' }, 'a token half typed moved the pane');
  assert.deepEqual(p('this:open'), { side: null, rest: 'this:open' });
  assert.deepEqual(p('a title word'), { side: null, rest: 'a title word' });
});

await check('typing is:closed goes to the ledger with the other words, and is remembered', () => {
  const store = new Map();
  const b = row(whenBuilt(), { store });
  b.ctx.window.beadcause.views.mark('bead');
  const t = beadsOf(b).typed('is:closed bc-nib3');
  assert.equal(t.moved, true);
  assert.equal(t.rest, 'bc-nib3');
  // Before history.js has built there is no ledger to tell, so the hash carries it —
  // which `readUrl` there reads as the pane is built.
  assert.equal(b.panes().showing(), 'history');
  assert.equal(b.ctx.location.hash, '#history?status=closed&id=bc-nib3');
  assert.equal(store.get('beadcause.beadsSide'), 'closed');
  assert.equal(pill(b.nav, 'beads').current, true, 'the ledger is not lit as Beads');
});

await check('typing is:open goes to Home narrowed to beads and carries the words there', () => {
  const store = new Map();
  const b = row(whenBuilt(), { store, hash: '#history' });
  const picks = [];
  const typed = [];
  b.ctx.window.beadcause.inboxFilter = { pick: (k) => picks.push(k) };
  b.ctx.window.beadcause.beadSearch = { set: (v) => typed.push(v) };
  const t = beadsOf(b).typed('fix is:open');
  assert.equal(t.moved, true);
  assert.equal(b.panes().showing(), 'epics', 'Open is Home, and the box left you on the ledger');
  assert.deepEqual(picks, ['bead'], 'Open did not go through the kind pick that widens the scope (bc-khoe.25)');
  assert.deepEqual(typed, ['fix']);
  assert.equal(store.get('beadcause.beadsSide'), 'open');
});

await check('a token for the side already showing moves nothing', () => {
  const b = row(whenBuilt(), { hash: '#history?status=closed' });
  const set = [];
  b.ctx.window.beadcause.ledger = { status: () => ['closed'], setStatus: (s) => set.push(s) };
  const t = beadsOf(b).typed('is:closed bc-x');
  assert.equal(t.moved, false);
  assert.equal(t.rest, 'bc-x');
  assert.deepEqual(set, []);
  assert.equal(beadsOf(b).typed('no token here').side, null);
});

await check('is:all over a ledger narrowed to another status clears the status', () => {
  const b = row(whenBuilt(), { hash: '#history' });
  const set = [];
  b.ctx.window.beadcause.ledger = { status: () => ['in_progress'], setStatus: (s) => set.push([...s]) };
  assert.equal(beadsOf(b).side(), 'all', 'precondition: a non-closed status reads as All');
  assert.equal(beadsOf(b).typed('is:all').moved, true);
  assert.deepEqual(set, [[]]);
});

await check('once the ledger is built, a token sets its status filter and carries the id', () => {
  const b = row(whenBuilt(), { hash: '#history' });
  const set = [];
  let status = ['open'];
  b.ctx.window.beadcause.ledger = {
    status: () => status,
    setStatus: (s, carry) => {
      set.push([[...s], carry?.id]);
      status = [...s];
    },
  };
  beadsOf(b).typed('is:closed bc-nib');
  assert.deepEqual(set, [[['closed'], 'bc-nib']]);
  beadsOf(b).typed('is:all');
  assert.deepEqual(set, [[['closed'], 'bc-nib'], [[], '']]);
  assert.equal(b.panes().showing(), 'history');
  // The pill's tap is a side with nothing typed, so the ledger's id box is left alone.
  beadsOf(b).go('closed');
  assert.deepEqual(set.at(-1), [['closed'], undefined]);
});

/* ================================================ the nine pages without panes */

console.log('\nthe nine pages that have no panes');

await check('with no panes at all, every pill is the link it always was', () => {
  // /flow, /requirements, /endorse, /admin, /console — and, until bc-khoe.30.5 and .30.6,
  // /history and /monitor themselves. viewbar.js is the same file on all of them.
  const b = boot([], { pathname: '/flow' });
  b.run('viewbar.js');
  const nav = b.body.querySelector('.viewbar');
  assert.equal(b.ctx.window.beadcause.panes, undefined, 'this page somehow has panes');
  for (const p of pills(nav)) {
    assert.equal(p.tag, 'a', `${p.id} is a control on a page with nothing to control`);
    assert.ok(p.href, `${p.id} has no href and nowhere to go`);
  }
  assert.equal(pills(nav).filter((p) => p.current).length, 0, '/flow lit a pill it is not on');
});

await check('and on a page that is a view, that view’s pill is current', () => {
  const b = boot([], { pathname: '/work.html' });
  b.run('viewbar.js');
  const nav = b.body.querySelector('.viewbar');
  // The advocate console, a pill of its own again since bc-vdfan.
  assert.equal(pills(nav).find((p) => p.current).id, 'advocates');
});

await check('on Home as a whole document, there are no kind pills and Work is a button', () => {
  const b = boot([], { pathname: '/' });
  b.run('viewbar.js');
  const nav = b.body.querySelector('.viewbar');
  assert.equal(pill(nav, 'pr'), undefined, 'PRs came back as a pill');
  assert.equal(pill(nav, 'advocates').tag, 'a', 'Advocates is not a link to its pane (bc-vdfan)');
  assert.equal(pill(nav, 'session').tag, 'button', 'Chats is not a narrowing of Home (bc-vdfan)');
  assert.equal(pill(nav, 'epics').tag, 'button');
  assert.equal(pill(nav, 'epics').kind, 'epics');
  assert.equal(pills(nav).find((p) => p.current).id, 'home');
});

console.log(failures ? `\n${failures} of ${ran} failed` : `\nall ${ran} good`);
process.exit(failures ? 1 : 0);
