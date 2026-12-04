#!/usr/bin/env node
/**
 * The Inbox, one effort at a time beside an inner rail of efforts. bc-yjekg, bc-dbecx.
 *
 * `epicSections` in public/app.js splits the waiting questions by epic, off
 * `rootboard.epics` (`rowEpics` in lib/server.js), and `railChunks` draws the rail and the
 * one section showing. What this holds it to: the server order survives the split, "No
 * effort" is last, the shown section is the open card’s, then the picked one, then the
 * first, and with one section only the list is the flat one it was.
 *
 * Lifted out of the real file with the same `lift` test/p0card.mjs uses, so a rename
 * fails here by name rather than passing over code that no longer exists. `cardHtml` is
 * stubbed: what a card looks like is other suites' business, only which cards and where.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');

let failures = 0;
let ran = 0;
function check(name, fn) {
  ran += 1;
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${String(err.message).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

function lift(src, opener) {
  const at = src.indexOf(opener);
  assert.notEqual(at, -1, `public/app.js no longer declares \`${opener}\``);
  if (opener.startsWith('function')) {
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (!depth) return src.slice(at, i + 1);
      }
    }
    throw new Error(`unbalanced braces after ${opener}`);
  }
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{' || c === '(' || c === '[') depth += 1;
    else if (c === '}' || c === ')' || c === ']') depth -= 1;
    else if (c === ';' && depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`no statement end after ${opener}`);
}

/**
 * The Inbox as `railChunks` would hand it to the reconciler, for a page state you give it:
 * the waiting beads split by `epicSections`, then whatever other sections you pass.
 */
function chunks(rows, { epics = {}, open = [], pick = '', extra = [] } = {}) {
  const state = { rootboard: { epics }, open: new Set(open), inboxSection: pick };
  const context = vm.createContext({
    String,
    Number,
    encodeURIComponent,
    state,
    cardHtml: (q) => `<article>${q.key}</article>`,
  });
  vm.runInContext(
    [
      lift(APP, 'const esc = ('),
      lift(APP, 'function graphUrl(q)'),
      lift(APP, 'const UNHOMED_SECTION ='),
      lift(APP, 'function epicSections(rows)'),
      lift(APP, 'function railChunks(sections)'),
      lift(APP, 'function railHtml(sections, cur, span)'),
      lift(APP, 'function sectionHeadHtml(s)'),
      `globalThis.out = railChunks([...epicSections(globalThis.rows), ...globalThis.extra.map((s) => ({
        ...s, draw: (q) => '<li>' + q.key + '</li>' }))].filter((s) => s.rows.length));`,
    ].join('\n'),
    Object.assign(context, { rows, extra })
  );
  // Into this realm: an array built inside the vm is not `deepEqual` to one built here.
  return Array.from(context.out);
}

const q = (key) => ({ key, workspace: key.split('/')[0], id: key.split('/')[1] });
const E = (workspace, id, title, priority = 1) => ({ workspace, id, title, priority });
const keys = (out) => out.map((c) => c.key);
const railItems = (out) => [...out[0].html.matchAll(/data-section="([^"]+)"/g)].map((m) => m[1]);

check('with one section only there is nothing to choose between — the flat list, no rail', () => {
  assert.deepEqual(keys(chunks([q('bc/a'), q('bc/b')])), ['bc/a', 'bc/b']);
  const one = chunks([q('bc/a'), q('bc/b')], { epics: { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'x', 'X') } });
  assert.deepEqual(keys(one), ['bc/a', 'bc/b']);
});

check('the rail lists every effort in the order of its first card, and shows only the first', () => {
  const out = chunks([q('bc/a'), q('bc/b'), q('bc/c')], {
    epics: { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'y', 'Y'), 'bc/c': E('bc', 'x', 'X') },
  });
  assert.deepEqual(keys(out), ['@rail', '@section', 'bc/a', 'bc/c']);
  assert.deepEqual(railItems(out), ['bc/x', 'bc/y']);
  assert.match(out[0].html, /2 efforts/);
});

check('a picked effort is the one shown, with the server order kept inside it', () => {
  const epics = { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'y', 'Y'), 'bc/c': E('bc', 'y', 'Y') };
  const out = chunks([q('bc/a'), q('bc/b'), q('bc/c')], { epics, pick: 'bc/y' });
  assert.deepEqual(keys(out), ['@rail', '@section', 'bc/b', 'bc/c']);
  assert.match(out[0].html, /data-section="bc\/y"\s+aria-current="true"/);
  assert.match(out[1].html, /<h2 class="section-title">Y<\/h2>/);
});

check('a picked effort that has left the list falls back to the first', () => {
  const epics = { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'y', 'Y') };
  assert.deepEqual(keys(chunks([q('bc/a'), q('bc/b')], { epics, pick: 'bc/gone' })), ['@rail', '@section', 'bc/a']);
});

check('an open card wins over the pick — its sheet is built out of its row', () => {
  const epics = { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'y', 'Y') };
  const out = chunks([q('bc/a'), q('bc/b')], { epics, pick: 'bc/x', open: ['bc/b'] });
  assert.deepEqual(keys(out), ['@rail', '@section', 'bc/b']);
});

check('"Unhomed questions" is last on the rail, even when its card came first', () => {
  const out = chunks([q('bc/a'), q('bc/b')], { epics: { 'bc/b': E('bc', 'y', 'Y') } });
  assert.deepEqual(railItems(out), ['bc/y', 'none']);
  assert.match(out[0].html, /Unhomed questions/);
  assert.doesNotMatch(out[0].html, /No effort/, 'bc-or3e3: a loose question is named a defect, not a remainder');
  assert.match(out[0].html, />1 effort</, 'the rail counts real efforts, not the unhomed bucket');
});

check('the unhomed section says what is wrong with its cards and what to do — bc-or3e3', () => {
  const out = chunks([q('bc/a'), q('bc/b')], { epics: { 'bc/b': E('bc', 'y', 'Y') }, pick: 'none' });
  assert.deepEqual(keys(out), ['@rail', '@section', 'bc/a']);
  assert.match(out[1].html, /<h2 class="section-title">Unhomed questions<\/h2>/);
  assert.match(out[1].html, /class="section-note">No effort holds these/);
  assert.match(CSS, /\.section-note \{/);
});

check('a real effort’s heading carries no unhomed note', () => {
  const out = chunks([q('bc/a'), q('bc/b')], { epics: { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'y', 'Y') } });
  assert.doesNotMatch(out[1].html, /section-note/);
});

check('the rows no effort holds are rail entries of their own, under "Everything else"', () => {
  const out = chunks([q('bc/a')], {
    epics: { 'bc/a': E('bc', 'x', 'X') },
    extra: [{ id: '@pr', label: 'Pull requests', rows: [{ key: 'pr:bc#1' }] }],
    pick: '@pr',
  });
  assert.deepEqual(railItems(out), ['bc/x', '@pr']);
  assert.match(out[0].html, /Everything else/);
  assert.deepEqual(keys(out), ['@rail', '@section', 'pr:bc#1']);
  assert.match(out[1].html, /1 item</);
});

check('the rail spans the heading and every card beside it', () => {
  const epics = { 'bc/a': E('bc', 'x', 'X'), 'bc/b': E('bc', 'x', 'X'), 'bc/c': E('bc', 'y', 'Y') };
  assert.match(chunks([q('bc/a'), q('bc/b'), q('bc/c')], { epics })[0].html, /grid-row: span 3/);
});

check('the heading counts the section and says which epic it is', () => {
  const epics = { 'bc/a': E('bc', 'x', 'X', 0), 'bc/b': E('bc', 'x', 'X', 0), 'bc/c': E('bc', 'y', 'Y') };
  const head = chunks([q('bc/a'), q('bc/b'), q('bc/c')], { epics })[1].html;
  assert.match(head, /2 waiting/);
  assert.match(head, /class="pill p0">P0</);
  assert.match(head, /href="\/graph\?ws=bc&amp;id=x"/);
});

check('an epic title cannot write markup into the rail or the heading', () => {
  const epics = { 'bc/a': E('bc', 'x', '<img src=x onerror=1>'), 'bc/b': E('bc', 'y', 'Y') };
  const out = chunks([q('bc/a'), q('bc/b')], { epics });
  assert.doesNotMatch(out[0].html + out[1].html, /<img/);
});

check('a rail entry is a full-size tap target, and the rail is two columns only above phone width', () => {
  assert.match(CSS, /\.rail-item \{[^}]*min-height: var\(--tap\)/);
  assert.match(CSS, /\.list:has\(> \.inbox-rail\) \{[^}]*grid-template-columns: 232px/);
  assert.match(CSS, /@media \(max-width: 719px\) \{\s*\.list:has\(> \.inbox-rail\) \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

console.log(`\n${failures ? `\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\x1b[32mall good\x1b[0m (${ran})`}\n`);
process.exit(failures ? 1 : 0);
