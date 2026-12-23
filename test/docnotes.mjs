#!/usr/bin/env node
/**
 * The reader's notes layer — anchoring a page selection in the markdown SOURCE, and the
 * `docnotes` block a batch is sent as (bc-03vg2.2, public/docnotes.js).
 *
 *     npm test
 *     node test/docnotes.mjs
 *
 * The real public/docnotes.js in a vm. The selections are not made up: each is cut out
 * of what the real `marked` renders the fixture to, with the tags stripped — the text a
 * finger actually selects — so a projection that drifts from the renderer fails here
 * rather than on the phone.
 *
 * 1. **A quote is verbatim source**, and `source.slice(start, end)` is it. Across
 *    emphasis, a link, a heading that starts with a number, an entity and a tilde.
 * 2. **An emphasis marker is never cut in half** — replacing the quote leaves no stray `**`.
 * 3. **A repeated phrase is told apart by what surrounds it**, and when nothing can tell
 *    the copies apart the answer is a refusal, not a guess.
 * 4. **`section` and `line`** are the nearest heading above and the 1-based source line.
 * 5. **The block parses as YAML** into exactly the epic's shape, whatever the prose holds
 *    — quotes, colons, newlines, a leading dash.
 * 6. **Held notes are found again** (bc-xl7n.421.1): notes kept under the key from before
 *    links carried ws= come back on a ws= link, and notes re-keyed onto a freshly filed
 *    bead come back on a reload of the same bead-less URL, which sends to that bead
 *    rather than filing a second one.
 * 7. **A double tap on Send files one bead** (bc-xl7n.421.2).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { marked } from 'marked';
import YAML from 'yaml';

const HERE = path.dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (what, ok, detail = '') => {
  console.log(`${ok ? '  \x1b[32m✓\x1b[0m' : '  \x1b[31m✗\x1b[0m'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
};
const section = (s) => console.log(`\n${s}`);

const ctx = vm.createContext({ JSON, String, Number, Math, Map, Set, Array, Object, RegExp, setTimeout, clearTimeout });
vm.runInContext(fs.readFileSync(path.join(HERE, '..', 'public', 'docnotes.js'), 'utf8'), ctx, { filename: 'docnotes.js' });
const { anchor, format, project } = ctx.beadcause.docnotes;

const SOURCE = [
  '# Chapter 25',
  '',
  '## 3. The Sky Lit Wrong',
  '',
  'The sky lit wrong that night, and **nobody on the ridge** said a word.',
  'Mara read the [ledger](notes/ledger.md) twice & put it down.',
  '',
  '> She said: "not yet" — and meant ~60 minutes.',
  '',
  '- one line_item here',
  '- the sky lit wrong again',
  '',
  '## 4. Morning',
  '',
  'It was quiet. It was quiet.',
  '',
].join('\n');

// What the page shows: the real renderer, tags stripped, entities decoded, whitespace
// collapsed — the same thing Selection.toString() hands the layer.
const page = marked
  .parse(SOURCE, { gfm: true, breaks: false })
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ');
const around = (sel, nth = 0) => {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = page.indexOf(sel, at + 1);
  if (at < 0) throw new Error(`fixture: "${sel}" is not on the page`);
  return { seenBefore: page.slice(Math.max(0, at - 200), at), seenAfter: page.slice(at + sel.length, at + sel.length + 200) };
};

section('a quote is the source, verbatim');
{
  const cases = [
    ['plain prose', 'The sky lit wrong that night', 'The sky lit wrong that night'],
    ['across bold', 'and nobody on the ridge said', 'and **nobody on the ridge** said'],
    ['across a link', 'read the ledger twice & put', 'read the [ledger](notes/ledger.md) twice & put'],
    ['a heading that starts with a number', '3. The Sky Lit Wrong', '3. The Sky Lit Wrong'],
    ['a quote with a tilde and quotes', 'She said: "not yet" — and meant ~60 minutes.', 'She said: "not yet" — and meant ~60 minutes.'],
    ['snake_case stays itself', 'one line_item here', 'one line_item here'],
    ['across two paragraphs', 'twice & put it down. She said', 'twice & put it down.\n\n> She said'],
  ];
  for (const [what, sel, want] of cases) {
    const a = anchor(SOURCE, sel, around(sel));
    check(`${what}`, a.ok && a.quote === want && SOURCE.slice(a.start, a.end) === a.quote, JSON.stringify(a));
  }
}

section('emphasis is never cut in half');
{
  const sel = 'nobody on the ridge said';
  const a = anchor(SOURCE, sel, around(sel));
  check('a selection starting inside bold takes in the opening marker', a.ok && a.quote === '**nobody on the ridge** said', a.quote);
  const edited = SOURCE.slice(0, a.start) + 'everyone said' + SOURCE.slice(a.end);
  check('and replacing it leaves no stray marker', !/\*\*/.test(edited.split('\n')[4]), edited.split('\n')[4]);
  const inner = anchor(SOURCE, 'nobody on the ridge', around('nobody on the ridge'));
  check('a selection exactly inside a pair keeps the emphasis outside it', inner.ok && inner.quote === 'nobody on the ridge', inner.quote);
}

section('repeats');
{
  const first = anchor(SOURCE, 'sky lit wrong', around('sky lit wrong', 0));
  check('the first "sky lit wrong" is picked by the text around it', first.ok && first.line === 5, JSON.stringify(first));
  const later = anchor(SOURCE, 'sky lit wrong', around('sky lit wrong', 1));
  check('and the second, in the list, by its own', later.ok && later.line === 11, JSON.stringify(later));
  const twin = anchor(SOURCE, 'It was quiet.', { seenBefore: '', seenAfter: '' });
  check('with nothing to tell two copies apart, it refuses', !twin.ok && /2 times/.test(twin.why), JSON.stringify(twin));
  const told = anchor(SOURCE, 'It was quiet.', around('It was quiet.', 1));
  check('and with the page around it, it picks the second', told.ok && SOURCE.slice(told.start - 1, told.start) === ' ', JSON.stringify(told));
  const none = anchor(SOURCE, 'a sentence nobody wrote', {});
  check('text that is not in the source is refused with a sentence', !none.ok && /can't be found/.test(none.why));
}

section('section and line');
{
  const a = anchor(SOURCE, 'Mara read the ledger', around('Mara read the ledger'));
  check('section is the nearest heading above', a.section === '## 3. The Sky Lit Wrong', a.section);
  check('line is 1-based', a.line === 6, String(a.line));
  check('before and after are the source either side', SOURCE.endsWith(a.after) || SOURCE.includes(a.before + a.quote + a.after));
  const b = anchor(SOURCE, 'It was quiet. It was', around('It was quiet. It was'));
  check('a later section is its own', b.section === '## 4. Morning', b.section);
}

section('plain text is anchored as itself');
{
  const txt = 'a *literal* star\nand [not a link](x)\n';
  const a = anchor(txt, 'a *literal* star and [not', { markdown: false });
  check('no markdown is stripped from a .txt', a.ok && a.quote === 'a *literal* star\nand [not', JSON.stringify(a));
  check('project keeps a map for every character it emits', project(txt, { markdown: false }).map.length === project(txt, { markdown: false }).plain.length);
}

section('the docnotes block');
{
  const notes = [
    { kind: 'suggest', section: '## 3. The Sky Lit Wrong', line: 5, quote: 'The sky lit wrong', before: '', after: ' that night', replacement: 'The sky burned: "wrong"' },
    { kind: 'comment', section: '## 3. The Sky Lit Wrong', line: 8, quote: 'She said: "not yet"', before: '> ', after: ' — and', note: '- is this line\nfrom chapter 2?' },
    { kind: 'suggest', line: 15, quote: 'It was quiet.', before: '', after: ' It', replacement: '' },
  ];
  const body = format({ file: '/Users/a/loremia/CHAPTER 25.md', ref: 'worktree-agent-aa1', blob: 'a'.repeat(40), notes });
  const m = /```docnotes\n([\s\S]*?)\n```/.exec(body);
  check('one fenced docnotes block', Boolean(m) && body.split('```docnotes').length === 2, body);
  let doc = null;
  try {
    doc = YAML.parse(m[1]);
  } catch (err) {
    check('it parses as YAML', false, err.message);
  }
  check('it parses as YAML', Boolean(doc));
  check('file, ref and blob', doc?.file === '/Users/a/loremia/CHAPTER 25.md' && doc?.ref === 'worktree-agent-aa1' && doc?.blob === 'a'.repeat(40), JSON.stringify(doc));
  check('every note, in order, with its kind', doc?.notes?.map((n) => n.kind).join(',') === 'suggest,comment,suggest');
  check('quotes, colons and newlines survive', doc?.notes?.[0]?.replacement === 'The sky burned: "wrong"' && doc?.notes?.[1]?.note === '- is this line\nfrom chapter 2?');
  check('an empty replacement is kept (it means delete)', doc?.notes?.[2]?.replacement === '');
  check('a comment carries no replacement', !('replacement' in (doc?.notes?.[1] || {})));
  check('line is a number', doc?.notes?.[0]?.line === 5);
  const noref = format({ file: '/x.md', ref: '', blob: '', notes: [notes[1]] });
  check('ref and blob are omitted when there are none', !/^ref:/m.test(noref) && !/^blob:/m.test(noref));
  check('the lead line counts the notes', /^3 notes on CHAPTER 25\.md at worktree-agent-aa1/.test(body) && /^1 note on x\.md/.test(noref), body.split('\n')[0]);
}

/* --------------------------------------------- attach(), on a page made of stubs */

// Just enough DOM for attach(): elements whose innerHTML is a string, and a
// querySelector that hands back one stub button per class the markup holds.
function fakePage() {
  const make = () => {
    const el = {
      hidden: false,
      disabled: false,
      textContent: '',
      style: {},
      dataset: {},
      _html: '',
      _found: new Map(),
      _on: {},
      addEventListener(type, fn) {
        (el._on[type] ||= []).push(fn);
      },
      setAttribute() {},
      remove() {},
      click() {
        for (const fn of el._on.click || []) fn({ currentTarget: el, target: el, preventDefault() {} });
      },
      querySelector(sel) {
        const cls = sel.replace(/^\./, '');
        if (!new RegExp(`class="[^"]*\\b${cls}\\b`).test(el._html)) return null;
        if (!el._found.has(cls)) el._found.set(cls, make());
        return el._found.get(cls);
      },
      querySelectorAll: () => [],
    };
    Object.defineProperty(el, 'innerHTML', {
      get: () => el._html,
      set: (v) => {
        el._html = v;
        el._found = new Map();
      },
    });
    return el;
  };
  const d = { createElement: make, addEventListener() {}, removeEventListener() {}, getSelection: () => null };
  d.body = { ...make(), append() {} };
  const body = { ownerDocument: d, contains: () => false };
  return { d, body };
}

function freshNotes() {
  const items = new Map();
  const localStorage = {
    getItem: (k) => (items.has(k) ? items.get(k) : null),
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: (k) => items.delete(k),
  };
  const c = vm.createContext({ JSON, String, Number, Math, Map, Set, Array, Object, RegExp, Promise, setTimeout, clearTimeout, localStorage });
  vm.runInContext(fs.readFileSync(path.join(HERE, '..', 'public', 'docnotes.js'), 'utf8'), c, { filename: 'docnotes.js' });
  return { dn: c.beadcause.docnotes, items };
}

// A fake daemon: counts bead creates, and fails /api/comment while `fail` is set.
function fakeApi({ fail = false, slow = 0 } = {}) {
  const calls = { create: 0, comments: [] };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const api = async (url, init = {}) => {
    if (slow) await new Promise((r) => setTimeout(r, slow));
    if (url === '/api/bead/create') {
      calls.create++;
      return reply(200, { id: `${JSON.parse(init.body).workspace}-n${calls.create}` });
    }
    if (url === '/api/comment') {
      const b = JSON.parse(init.body);
      calls.comments.push(b);
      return api.fail ? reply(500, { error: 'boom' }) : reply(200, {});
    }
    return reply(404, {});
  };
  api.fail = fail;
  api.calls = calls;
  return api;
}

const NOTE = { kind: 'comment', line: 5, quote: 'The sky lit wrong', before: '', after: '', note: 'hm' };
const DOC = { source: SOURCE, file: '/Users/a/delmar/MANUSCRIPT.md', ref: '' };
const countIn = (html) => (/(\d+) notes?</.exec(html) || [])[1];

function mount(dn, doc, api) {
  const page = fakePage();
  const made = [];
  const orig = page.d.createElement;
  page.d.createElement = () => {
    const el = orig();
    made.push(el);
    return el;
  };
  const handle = dn.attach(page.body, doc, { api });
  return { handle, tray: made[1] };
}

section('held notes are found again');
{
  // (a) notes taken before #710, under "no workspace", opened now from a repo view's ws= link
  const { dn, items } = freshNotes();
  const legacy = dn.keyFor({ ...DOC, workspace: '', bead: '' });
  items.set(legacy, JSON.stringify([NOTE]));
  const { handle, tray } = mount(dn, { ...DOC, workspace: 'delmar' }, fakeApi());
  check('a ws= link shows the notes held under the old key', countIn(tray.innerHTML) === '1', tray.innerHTML);
  check('and they now live under the ws= key', items.has(dn.keyFor({ ...DOC, workspace: 'delmar' })) && !items.has(legacy));
  handle.detach();
}
{
  // (b) a bead is filed, the comment fails, the page is reloaded on the same URL
  const { dn, items } = freshNotes();
  items.set(dn.keyFor({ ...DOC, workspace: 'delmar' }), JSON.stringify([NOTE]));
  const api = fakeApi({ fail: true });
  const first = mount(dn, { ...DOC, workspace: 'delmar' }, api);
  await first.tray.querySelector('.dn-send').click();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 5 && !/Not sent/.test(first.tray.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
  check('the failed send says the notes are kept', /Not sent/.test(first.tray.innerHTML) && api.calls.create === 1, first.tray.innerHTML);
  first.handle.detach();

  api.fail = false;
  const again = mount(dn, { ...DOC, workspace: 'delmar' }, api);
  check('a reload of the same bead-less URL still shows them', countIn(again.tray.innerHTML) === '1', again.tray.innerHTML);
  again.tray.querySelector('.dn-send').click();
  for (let i = 0; i < 20 && !/Sent 1 note/.test(again.tray.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
  check('and Send posts to the bead already filed, not a second one', api.calls.create === 1 && api.calls.comments.at(-1)?.id === 'delmar-n1', JSON.stringify(api.calls));
  check('nothing is left held once it is sent', ![...items.keys()].some((k) => k.startsWith('beadcause.docnotes')), JSON.stringify([...items.keys()]));
  again.handle.detach();

  // with everything sent, the next batch on this document starts from no bead again
  items.set(dn.keyFor({ ...DOC, workspace: 'delmar' }), JSON.stringify([NOTE]));
  const later = mount(dn, { ...DOC, workspace: 'delmar' }, api);
  later.tray.querySelector('.dn-send').click();
  for (let i = 0; i < 20 && !/Sent 1 note/.test(later.tray.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
  check('a later batch, after all was sent, files its own bead', api.calls.create === 2, JSON.stringify(api.calls));
  later.handle.detach();
}

section('a double tap on Send');
{
  const { dn, items } = freshNotes();
  items.set(dn.keyFor({ ...DOC, workspace: 'delmar' }), JSON.stringify([NOTE]));
  const api = fakeApi({ slow: 10 });
  const { handle, tray } = mount(dn, { ...DOC, workspace: 'delmar' }, api);
  const btn = tray.querySelector('.dn-send');
  btn.click();
  check('Send is disabled before the bead is filed', btn.disabled === true);
  btn.click();
  for (let i = 0; i < 40 && !/Sent 1 note/.test(tray.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
  check('two taps file one bead and post once', api.calls.create === 1 && api.calls.comments.length === 1, JSON.stringify(api.calls));
  handle.detach();
}

section("the tray's height, for Listen's bar (bc-xl7n.450.1)");
{
  // Listen stacks above the tray, so it needs the tray's real height: a failed send's
  // message row makes it taller than the one row it is collapsed.
  const { dn, items } = freshNotes();
  items.set(dn.keyFor({ ...DOC, workspace: 'delmar' }), JSON.stringify([NOTE]));
  const page = fakePage();
  const props = {};
  page.d.documentElement = { style: { setProperty: (k, v) => (props[k] = v) } };
  const made = [];
  const orig = page.d.createElement;
  page.d.createElement = () => {
    const el = orig();
    made.push(el);
    return el;
  };
  const api = fakeApi({ fail: true });
  const handle = dn.attach(page.body, { ...DOC, workspace: 'delmar' }, { api });
  const tray = made[1];
  check('a drawn tray publishes its height', props['--dn-tray-h'] === '0px', JSON.stringify(props));
  tray.offsetHeight = 93;
  await tray.querySelector('.dn-send').click();
  for (let i = 0; i < 20 && !/Not sent/.test(tray.innerHTML); i++) await new Promise((r) => setTimeout(r, 5));
  check('a failed send publishes the taller tray', props['--dn-tray-h'] === '93px', JSON.stringify(props));
  handle.detach();
}

if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mall passed\x1b[0m');
