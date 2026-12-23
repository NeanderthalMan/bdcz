#!/usr/bin/env node
//
// The reader's layout for proofreading: sections you can move between, and a drawer
// that can take the whole window.
//
//   npm test
//   node test/readerlayout.mjs
//
// Two asks from Adam, proofreading the Delmar manuscript on the reader:
//
//   - a chapter summary was one long scroll with nothing to tell its sections apart or
//     to jump between them — `sections()` in public/doc.js folds each section under its
//     heading and puts a sticky contents bar above the document;
//   - a draft read in a 640px pane beside the list — public/drawer.js's ⤢ expands the
//     drawer to the whole window and ⤡ collapses it back, next to the ✕ that closes it.
//
// Static reads, like test/closeview.mjs: the claims worth holding are structural. The
// one that is easiest to break without noticing is that **nothing the sections add is
// text inside the document**. docnotes.js tells two copies of a phrase apart by the
// page text either side of the selection (`around`), so a chevron written as a text node
// in a heading, or a contents list drawn inside `#doc`, would shift every anchor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const doc = read('public/doc.js');
const drawer = read('public/drawer.js');
const css = read('public/style.css');

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

const fn = doc.slice(doc.indexOf('function sections('), doc.indexOf('/* ----------------------------------------------------- publishing'));
ok(fn.length > 200, 'doc.js defines sections()');
ok(/sections\(out, \{ folded: \/summary\/i\.test\(name\) \}\)/.test(doc), 'markdown is sectioned, and a summary opens folded');
ok(doc.indexOf('sections(out') < doc.indexOf('docnotes.attach(out'), 'sections are drawn before the notes layer attaches');
ok(/root\.before\(bar\)/.test(fn), 'the contents bar is placed outside the document element, not in it');
ok(!/textContent\s*=\s*['"`][▸▾]/.test(fn) && !/createTextNode/.test(fn), 'no chevron text is written into a heading');
ok(/\.doc-sec-h::before\s*\{[^}]*content:\s*'▾'/.test(css), 'the fold chevron is a CSS pseudo-element');
ok(/\.doc-sec\.folded \.doc-sec-b\s*\{\s*display:\s*none/.test(css), 'a folded section hides its body');
ok(/\.doc-toc\s*\{[^}]*position:\s*sticky/.test(css), 'the contents bar stays in view');
ok(/getSelection/.test(fn), 'a selection ending on a heading does not fold it');

// bc-xl7n.457.2: with Aa beside ✕, a 26-character name wrapped ✕ onto a second row at
// 360px (measured: bar 113px, ✕ at y=62). The bar does not wrap; the title gives way.
ok(/\.doc-body \.topbar\s*\{\s*flex-wrap:\s*nowrap/.test(css), "the reader's bar keeps one row");
ok(/\.doc-body \.topbar > \.brand\s*\{\s*flex:\s*1 1 auto/.test(css), 'the title is what shrinks');
ok(/\.doc-body \.topbar > \.icon-btn\s*\{\s*flex:\s*none/.test(css), 'Aa and ✕ keep their size');

ok(/data-role="size"/.test(drawer), 'the drawer header has a full-view button');
ok(drawer.indexOf('data-role="size"') < drawer.indexOf('data-role="close"'), 'full view sits beside the ✕, before it');
ok(/beadcause\.drawer\.full/.test(drawer), 'the full-view choice is remembered on the device');
ok(/try\s*\{\s*return localStorage\.getItem\(FULL_KEY\)/.test(drawer), 'reading the choice survives storage that throws');
ok(/setFull\(storedFull\(\)\)/.test(drawer), 'a new drawer starts from the stored choice');

// Storage only starts the choice: where getItem works but setItem throws, ⤢ then ⤡ must
// still collapse (bc-xl7n.421.3). Run drawer.js's own full()/setFull() against a stub.
{
  const src = drawer.slice(drawer.indexOf('const FULL_KEY ='), drawer.indexOf('/** What the header says'));
  const cls = new Set();
  const btn = { setAttribute() {}, textContent: '', title: '' };
  const wrap = {
    classList: { contains: (c) => cls.has(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) },
    querySelector: () => btn,
  };
  const localStorage = {
    getItem: () => null,
    setItem() {
      throw new Error('quota');
    },
    removeItem() {},
  };
  const run = new Function('wrap', 'localStorage', `${src}; return { full, setFull, storedFull };`);
  const { full, setFull, storedFull } = run(wrap, localStorage);
  ok(storedFull() === false, 'nothing stored reads as a pane');
  setFull(!full());
  ok(cls.has('full') && full() === true, '⤢ expands even when the choice cannot be stored');
  setFull(!full());
  ok(!cls.has('full') && full() === false, '⤡ collapses again although storage still says pane');
}

// A link in a heading is followed, not folded (bc-xl7n.421.5): the fold handlers skip
// any target inside an <a>, for Enter and for a click alike.
{
  const src = fn.match(/const heading = \(e\) => [^;]+;/);
  ok(src, 'the fold handlers share one heading() test');
  const heading = new Function(`${src[0]} return heading;`)();
  const el = (inA, inH) => ({ closest: (sel) => (sel === 'a' ? (inA ? {} : null) : inH ? { h: 1 } : null) });
  ok(heading({ target: el(true, true) }) === null, 'a link inside a heading does not fold it');
  ok(heading({ target: el(false, true) })?.h === 1, 'the heading text still folds');
  ok(/root\.addEventListener\('click', \(e\) => \{\s*const h = heading\(e\)/.test(fn), 'a click uses heading()');
  ok(/root\.addEventListener\('keydown', \(e\) => \{\s*const h = heading\(e\)/.test(fn), 'Enter uses heading()');
}

// The scroll-spy (bc-xl7n.421.6): a chosen section is released by a pointer on the
// scrollbar and by the end of a scroll, and the spy line is the bar's own row, not the
// nav with its open contents list.
ok(
  /\['touchstart', 'wheel', 'keydown', 'pointerdown', 'scrollend'\]/.test(fn),
  'pointerdown and scrollend release the chosen section'
);
ok(
  /const line = barRow\.getBoundingClientRect\(\)\.bottom/.test(fn) && /barRow = bar\.querySelector\('\.doc-toc-bar'\)/.test(fn),
  'the spy line is .doc-toc-bar, not the whole nav'
);

ok(/\.drawer-size\s*\{\s*display:\s*none/.test(css), 'the button is not drawn where the drawer is already the whole screen');
ok(/\.drawer-wrap\.full \.drawer\s*\{[^}]*width:\s*100%/.test(css), 'expanded, the drawer is the whole width');
ok(/html\.drawer-docked \.drawer-wrap\.full\s*\{\s*left:\s*0/.test(css), 'expanded, a docked drawer leaves its column');

// Notes from a repo view's document file their bead in that repo's workspace without a
// picker (Adam: "should just use delmar"). The view's docUrl names the workspace even
// with no bead, the reader carries it to sibling documents, and docnotes files straight
// into it; only a document opened with no workspace at all still asks.
const host = read('public/viewhost.js');
const notes = read('public/docnotes.js');
ok(/\} else if \(v\.workspace\) \{\s*q\.set\('ws', String\(v\.workspace\)\);/.test(host), "a view's document link names the view's workspace");
ok(/\$\{workspace \? `&ws=/.test(doc), 'the reader carries the workspace to sibling documents without a bead');
const beadFor = notes.slice(notes.indexOf('async function beadFor()'), notes.indexOf('return new Promise((resolve)'));
ok(/if \(state\.workspace\) \{\s*try \{\s*await file\(state\.workspace\);/.test(beadFor), 'a known workspace files the bead without the picker');
ok(beadFor.indexOf('await file(state.workspace)') < beadFor.indexOf('/api/workspaces'), 'the workspace list is fetched only when there is no workspace');

console.log(`readerlayout: ${n} checks ok`);
