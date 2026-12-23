/*
  The app's colour palette: auto / light / dark / custom (bc-pezzm).

  Until this, every page followed the phone's own scheme and nothing else. Adam found the
  dark scheme hard on the eyes (white on near-black, black on bright teal at small sizes)
  and had no way to pick another without changing his whole phone. So the choice is per
  device, kept in localStorage, and one of four:

    auto    follow the phone (prefers-color-scheme) — the default, and what it always did
    light   the light tokens, whatever the phone says
    dark    the dark tokens, whatever the phone says
    custom  light or dark as a base, with any of the palette tokens overridden — set on
            Settings › Appearance (public/config.js), starting from a preset or from scratch

  How the sheet reads it: `auto` leaves <html> bare; the others set `data-theme` to the
  base scheme. style.css keys its light tokens on
  `@media (prefers-color-scheme: light) { :root:not([data-theme="dark"]) }` *and* on
  `:root[data-theme="light"]`, so a choice wins over the phone in both directions. A custom
  palette then writes its overrides as inline custom properties on <html>, which beat both.

  Loaded as a plain blocking <script> in every page's <head>, before the stylesheet, so the
  attribute is on <html> before the first paint — a deferred script would flash the wrong
  scheme on every load. It runs on the critical path of every page, so it does this and
  nothing else; the editor lives in config.js.

  ## The reader's own page (bc-h17po)

  A chapter is read for an hour, and the dark scheme's light grey on near-black is hard
  going at that length. The app palette could fix it, but only by changing every page. So
  the reader (`<html data-reader>`, doc.html) has page colours of its own, kept per device
  under another key: `paper` (dark ink on warm paper, the default), `dusk` (warm dark), or
  `app` (whatever the rest of the app is drawn in). On that page a paper or dusk choice is
  applied exactly as a custom palette would be; no other page reads the key.

  The things drawn in JavaScript with their own palette (mermaid in the inbox and on
  /flow, xterm on /term) ask `beadcause.theme.dark()` instead of matchMedia, and
  `beadcause.theme.onChange(fn)` tells them when it flips.
*/
(() => {
  'use strict';

  const KEY = 'beadcause.theme';
  const CUSTOM_KEY = 'beadcause.theme.custom';
  const CHOICES = ['auto', 'light', 'dark', 'custom'];
  const PAGE_KEY = 'beadcause.doc.page';
  const PAGES = ['paper', 'dusk', 'app'];
  /** Only the reader takes page colours of its own. */
  const reader = document.documentElement.hasAttribute('data-reader');
  /** The tokens a custom palette may set — the ones that make up a page's ground and ink. */
  const TOKENS = ['bg', 'surface', 'surface-2', 'line', 'text', 'prose', 'muted', 'accent', 'accent-ink'];
  const HEX = /^#[0-9a-f]{6}$/i;
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const listeners = new Set();

  /**
   * Starting points for a custom palette. Each is a base plus the tokens it changes.
   * --accent is both a fill (under --accent-ink) and link text (on --surface), so each
   * preset clears 4.5:1 both ways — which on a dark ground means a muted mid-teal with
   * dark ink on it, never the app's own bright #5eead4.
   */
  const PRESETS = {
    paper: {
      label: 'Paper',
      base: 'light',
      tokens: { bg: '#f1ebdf', surface: '#f8f4ec', 'surface-2': '#ebe3d4', line: '#d6cbb6', text: '#2b2620', prose: '#3b342b', muted: '#6a5f50', accent: '#2f6b64', 'accent-ink': '#f8f4ec' },
    },
    dimlight: {
      label: 'Dim light',
      base: 'light',
      tokens: { bg: '#dfe3e8', surface: '#e9ecf0', 'surface-2': '#d6dbe1', line: '#c3cad3', text: '#1f2933', prose: '#323e4a', muted: '#55616e', accent: '#1d6b64', 'accent-ink': '#f2f5f7' },
    },
    dusk: {
      label: 'Dusk',
      base: 'dark',
      tokens: { bg: '#23211e', surface: '#2b2825', 'surface-2': '#34302b', line: '#48423a', text: '#d9d2c5', prose: '#cbc3b5', muted: '#a69c8c', accent: '#7ab8ae', 'accent-ink': '#13211f' },
    },
    softdark: {
      label: 'Soft dark',
      base: 'dark',
      tokens: { bg: '#1e2329', surface: '#262c33', 'surface-2': '#2f363e', line: '#3c444e', text: '#d3dae2', prose: '#c2cbd5', muted: '#95a3b2', accent: '#7ab8ae', 'accent-ink': '#13211f' },
    },
  };

  function readChoice() {
    try {
      const v = localStorage.getItem(KEY);
      return CHOICES.includes(v) ? v : 'auto';
    } catch {
      return 'auto';
    }
  }

  /** A custom palette, cleaned: unknown tokens and anything that is not #rrggbb dropped. */
  function clean(p) {
    const base = p && p.base === 'light' ? 'light' : 'dark';
    const tokens = {};
    for (const t of TOKENS) {
      const v = p && p.tokens && p.tokens[t];
      if (typeof v === 'string' && HEX.test(v)) tokens[t] = v.toLowerCase();
    }
    return { base, tokens };
  }

  function readCustom() {
    try {
      return clean(JSON.parse(localStorage.getItem(CUSTOM_KEY) || 'null') || PRESETS.softdark);
    } catch {
      return clean(PRESETS.softdark);
    }
  }

  function readPage() {
    try {
      const v = localStorage.getItem(PAGE_KEY);
      return PAGES.includes(v) ? v : 'paper';
    } catch {
      return 'paper';
    }
  }

  let appChoice = readChoice();
  let appCustom = readCustom();
  let page = readPage();
  // What this page is drawn in: the reader's page colours where it has them, else the app's.
  let choice;
  let custom;
  function resolve() {
    const own = reader && page !== 'app';
    choice = own ? 'custom' : appChoice;
    custom = own ? clean(PRESETS[page]) : appCustom;
  }
  resolve();

  /** The base scheme the page is drawn in right now, whichever way that was decided. */
  function scheme() {
    if (choice === 'auto') return media && media.matches ? 'dark' : 'light';
    if (choice === 'custom') return custom.base;
    return choice;
  }
  const dark = () => scheme() === 'dark';

  function apply() {
    const root = document.documentElement;
    if (choice === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', scheme());
    for (const t of TOKENS) root.style.removeProperty(`--${t}`);
    if (choice === 'custom') for (const [t, v] of Object.entries(custom.tokens)) root.style.setProperty(`--${t}`, v);
    root.style.colorScheme = choice === 'auto' ? '' : scheme();

    // The browser chrome (Android status bar, the PWA's title bar) is coloured by the
    // theme-color metas, which carry media queries of their own. Point them all at the
    // chosen ground so the bar does not stay dark over a light page.
    const ground = choice === 'custom' && custom.tokens.bg ? custom.tokens.bg : dark() ? '#0b0f14' : '#f6f7f9';
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
      if (!('auto' in m.dataset)) m.dataset.auto = m.getAttribute('content') || '';
      m.setAttribute('content', choice === 'auto' ? m.dataset.auto : ground);
    }
  }

  function notify() {
    const isDark = dark();
    for (const fn of listeners) {
      try {
        fn(isDark, choice);
      } catch {
        /* one consumer failing must not stop the rest repainting */
      }
    }
  }

  function store(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* a private window: the choice lasts as long as the page */
    }
  }

  function set(v) {
    appChoice = CHOICES.includes(v) ? v : 'auto';
    store(KEY, appChoice === 'auto' ? null : appChoice);
    resolve();
    apply();
    notify();
    return appChoice;
  }

  /** Save a custom palette and switch to it. */
  function setCustom(p) {
    appCustom = clean(p);
    store(CUSTOM_KEY, JSON.stringify(appCustom));
    return set('custom');
  }

  /** The reader's page colours. Kept whichever page sets it; drawn only by the reader. */
  function setPage(v) {
    page = PAGES.includes(v) ? v : 'paper';
    store(PAGE_KEY, page === 'paper' ? null : page);
    resolve();
    apply();
    notify();
    return page;
  }

  /**
   * What a token resolves to under a scheme with no custom override — read from the sheet,
   * so the editor shows the real starting colour rather than a hand-copy of it.
   */
  function baseToken(token, base) {
    const probe = document.createElement('div');
    probe.hidden = true;
    document.body.appendChild(probe);
    const root = document.documentElement;
    const saved = { theme: root.getAttribute('data-theme'), style: root.getAttribute('style') };
    root.setAttribute('data-theme', base);
    for (const t of TOKENS) root.style.removeProperty(`--${t}`);
    const v = getComputedStyle(root).getPropertyValue(`--${token}`).trim();
    if (saved.theme == null) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', saved.theme);
    if (saved.style == null) root.removeAttribute('style');
    else root.setAttribute('style', saved.style);
    probe.remove();
    return v;
  }

  apply();
  // The metas sit below this script in <head>; catch them once they exist.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });

  // The phone flipping matters only while following it.
  media?.addEventListener?.('change', () => {
    if (choice === 'auto') {
      apply();
      notify();
    }
  });
  // Another tab of the app changed it.
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== CUSTOM_KEY && e.key !== PAGE_KEY) return;
    appChoice = readChoice();
    appCustom = readCustom();
    page = readPage();
    resolve();
    apply();
    notify();
  });

  window.beadcause = window.beadcause || {};
  window.beadcause.theme = {
    get: () => appChoice,
    set,
    custom: () => ({ base: appCustom.base, tokens: { ...appCustom.tokens } }),
    setCustom,
    page: () => page,
    setPage,
    pages: PAGES.slice(),
    scheme,
    dark,
    baseToken,
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    choices: CHOICES.slice(),
    tokens: TOKENS.slice(),
    presets: () => JSON.parse(JSON.stringify(PRESETS)),
  };
})();
