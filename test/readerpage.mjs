#!/usr/bin/env node
/**
 * The reader's own page colours (bc-h17po — public/theme.js, doc.html, doc.js).
 *
 *     npm test
 *     node test/readerpage.mjs
 *
 * theme.js is run in a vm against a fake <html>, once as the reader and once as any
 * other page, with the phone in dark mode.
 *
 * 1. **The reader is paper by default.** No stored choice draws the Paper preset: a light
 *    base, its tokens inline, and prose dark on a light ground at 7:1 or better.
 * 2. **Dusk and "as the app".** Dusk is a dark base with its own tokens; `app` leaves the
 *    page exactly as the app's choice would draw it. The choice is stored and read back.
 * 3. **No other page changes.** The same stored page choice on a page without
 *    `data-reader` draws nothing, and the app's own choice is still what `get()` reports.
 * 4. **It is wired in.** doc.html marks itself and carries the button; doc.js steps it;
 *    in the drawer, whose header replaces the page's bar, the header carries an Aa too.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let failures = 0;
const check = (what, ok, detail = '') => {
  console.log(`${ok ? '  \x1b[32m✓\x1b[0m' : '  \x1b[31m✗\x1b[0m'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
};

/** theme.js on a page, with `store` as its localStorage. Returns the API and the <html>. */
function page({ reader, store = {} }) {
  const attrs = reader ? { 'data-reader': '' } : {};
  const props = {};
  const root = {
    hasAttribute: (k) => k in attrs,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => void (attrs[k] = String(v)),
    removeAttribute: (k) => void delete attrs[k],
    style: {
      setProperty: (k, v) => void (props[k] = v),
      removeProperty: (k) => void delete props[k],
      colorScheme: '',
    },
  };
  const window = {
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener() {},
  };
  const ctx = {
    window,
    document: { documentElement: root, readyState: 'complete', querySelectorAll: () => [], addEventListener() {} },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => void (store[k] = String(v)),
      removeItem: (k) => void delete store[k],
    },
    JSON,
    Set,
    Object,
    String,
  };
  vm.runInNewContext(read('public/theme.js'), ctx);
  return { theme: window.beadcause.theme, attrs, props, store, root };
}

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

console.log('\nThe reader is paper by default');
{
  const p = page({ reader: true });
  check('page() is paper', p.theme.page() === 'paper');
  check('a light base, on a phone in dark mode', p.attrs['data-theme'] === 'light' && p.root.style.colorScheme === 'light');
  check('the ground and the ink are set inline', /^#/.test(p.props['--bg'] || '') && /^#/.test(p.props['--prose'] || ''));
  const r = ratio(p.props['--prose'], p.props['--bg']);
  check(`prose on the page is ${r.toFixed(1)}:1, at least 7`, r >= 7);
  check('the ground is light', lum(p.props['--bg']) > 0.7);
  check('get() still reports the app’s choice', p.theme.get() === 'auto');
}

console.log('\nDusk, and as the app');
{
  const p = page({ reader: true });
  check('setPage(dusk) answers dusk', p.theme.setPage('dusk') === 'dusk');
  check('dusk is a dark base with its own ground', p.attrs['data-theme'] === 'dark' && lum(p.props['--bg']) < 0.1 && p.props['--bg'] !== '#0b0f14');
  const r = ratio(p.props['--prose'], p.props['--bg']);
  check(`dusk prose is ${r.toFixed(1)}:1, at least 7`, r >= 7);
  check('it is stored', p.store['beadcause.doc.page'] === 'dusk');
  check('and read back on the next load', page({ reader: true, store: p.store }).theme.page() === 'dusk');
  p.theme.setPage('app');
  check('app follows the phone: no attribute, no inline tokens', !('data-theme' in p.attrs) && Object.keys(p.props).length === 0);
  p.theme.setPage('paper');
  check('paper is the default, so it stores nothing', !('beadcause.doc.page' in p.store) && p.attrs['data-theme'] === 'light');
  check('an unknown choice is paper', p.theme.setPage('neon') === 'paper');
  const q = page({ reader: true, store: { 'beadcause.doc.page': 'app', 'beadcause.theme': 'light' } });
  check('app with the app set to light is light, with no inline tokens', q.attrs['data-theme'] === 'light' && Object.keys(q.props).length === 0);
}

console.log('\nNo other page changes');
{
  const p = page({ reader: false, store: { 'beadcause.doc.page': 'paper' } });
  check('a page without data-reader draws nothing for it', !('data-theme' in p.attrs) && Object.keys(p.props).length === 0);
  p.theme.setPage('dusk');
  check('setting it from there still draws nothing', !('data-theme' in p.attrs) && Object.keys(p.props).length === 0);
  p.theme.set('dark');
  check('the app’s own choice still applies', p.attrs['data-theme'] === 'dark' && p.theme.get() === 'dark');
  const q = page({ reader: true, store: { 'beadcause.theme': 'dark' } });
  check('the reader is paper even with the app set to dark', q.attrs['data-theme'] === 'light');
  q.theme.set('light');
  check('and changing the app’s choice leaves the reader’s page alone', /^#/.test(q.props['--bg'] || '') && q.theme.page() === 'paper');
}

console.log('\nIt is wired in');
{
  const html = read('public/doc.html');
  const js = read('public/doc.js');
  check('doc.html marks itself as the reader', /<html[^>]*\sdata-reader/.test(html));
  check('only doc.html does', fs.readdirSync(path.join(ROOT, 'public')).filter((f) => f.endsWith('.html') && /<html[^>]*\sdata-reader/.test(read(`public/${f}`))).join() === 'doc.html');
  check('theme.js is still in <head>, ahead of the stylesheet', html.indexOf('/theme.js') > 0 && html.indexOf('/theme.js') < html.indexOf('/style.css'));
  check('the button is in the top bar', /id="doc-page"/.test(html));
  check('doc.js steps it through theme.pages', /theme\.setPage\(/.test(js) && /theme\.pages/.test(js));
  // In the drawer the top bar is hidden (.in-drawer .topbar), so the panel's own header
  // carries the Aa for a document and asks the page inside to press its button.
  // scripts/drawer-check.mjs taps it in a real drawer.
  const drawer = read('public/drawer.js');
  check('the drawer header has its own Aa', /data-role="page"/.test(drawer));
  check('shown only while the page inside is a doc', /page\.hidden = kind !== 'doc'/.test(drawer));
  check('a tap there presses the reader’s own button', /getElementById\('doc-page'\)/.test(drawer) && /btn\.click\(\)/.test(drawer));
  // bc-xl7n.457.1: the step says which page it landed on, a second tab's button follows,
  // and the header's copy names the page instead of a fixed label.
  check('doc.js uses no app toast, which the reader never loads', !/beadcause\.toast/.test(js));
  check('the reader has a status line of its own', /id="toast"[^>]*role="status"/.test(html) && /getElementById\('toast'\)/.test(js));
  check('the label follows a repaint from another tab', /theme\.onChange\?\.\(label\)/.test(js));
  check('the page sends its Aa label up with the title', /pageLabel: pageBtn\?\.getAttribute\('aria-label'\)/.test(drawer));
  check('and watches the button for changes', /observe\(pageBtn, \{ attributes: true/.test(drawer));
  check('the header Aa wears the name it is sent', /page\.setAttribute\('aria-label', pageLabel/.test(drawer) && /page\.title = pageTitle/.test(drawer));
}

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m` : '\n\x1b[32mall passed\x1b[0m');
process.exit(failures ? 1 : 0);
