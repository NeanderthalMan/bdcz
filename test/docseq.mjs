#!/usr/bin/env node
/**
 * Reading a run of documents straight through: a sequence, the place you stopped, and
 * read marks tied to a blob (bc-j5mub — public/docseq.js, lib/docread.js).
 *
 *     npm test
 *     node test/docseq.mjs
 *
 * 1. **The sequence.** What a view saves is what the reader loads, minus anything it does
 *    not use; a file finds its neighbours; the first has no previous and the last no next;
 *    a file that is not in the list, or an id nobody wrote, is null. A link carries the
 *    ref, the workspace, the item's bead and the sequence on.
 * 2. **The place.** An unchanged file returns to the saved block. After a rewrite the block
 *    that starts the same way wins, nearest first, and a block that is gone falls back to
 *    the index, clamped. The top of a document is not a place worth keeping.
 *    A one-block document (a .txt is one `<pre>`) keeps its place as a fraction of the
 *    page, and so does a place inside the first block of any document.
 * 3. **A mark names a version.** Same blob is current, a different blob is stale, and a
 *    mark with no blob (carried over from a per-phone tick) is current, never stale.
 * 4. **lib/docread.js.** Set, re-set, clear; kept per workspace; a relative path, a bad
 *    blob and an over-long ref are 400s and write nothing.
 * 5. **Through the real server.** GET and POST `/api/docread`, an unknown workspace is a
 *    400, and the tracker is never touched.
 * 6. **Moving on.** Inside the drawer the next document replaces this one in history;
 *    on its own page it is a new entry.
 * 7. **It is wired in.** The reader and the app load it, doc.js attaches it, the service
 *    worker has it in the shell, and a view gets `ctx.reading` and `docUrl({ seq })`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let failures = 0;
const check = (what, ok, detail = '') => {
  console.log(`${ok ? '  \x1b[32m✓\x1b[0m' : '  \x1b[31m✗\x1b[0m'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
};
const section = (s) => console.log(`\n${s}`);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-docseq-')));
// Before lib/ is imported: the marks are written under here.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

/**
 * The real public/docseq.js in a vm, with a Map for localStorage. `framed` puts the page
 * in an iframe (window.top is not window.self), the way the drawer opens it; `went`
 * records each navigation as [method, url].
 */
function load({ framed = false } = {}) {
  const kv = new Map();
  const window = {};
  window.self = window;
  window.top = framed ? {} : window;
  const went = [];
  const ctx = vm.createContext({
    window,
    document: {},
    location: { assign: (u) => went.push(['assign', u]), replace: (u) => went.push(['replace', u]) },
    localStorage: { getItem: (k) => (kv.has(k) ? kv.get(k) : null), setItem: (k, v) => kv.set(k, String(v)) },
    URLSearchParams,
    setTimeout,
    clearTimeout,
    JSON,
    Date,
  });
  vm.runInContext(read('public/docseq.js'), ctx);
  return { seq: window.beadcause.docseq, kv, went };
}

const ITEMS = [
  { p: '/r/CHAPTER_1.md', label: 'Ch. 1', title: 'The Hunt', bead: 'dv-1', junk: 'x'.repeat(5000) },
  { p: '/r/INTERLUDE_001.md', label: 'Interlude 001', title: '' },
  { p: '/r/CHAPTER_2.md', label: 'Ch. 2', title: 'The Ledger' },
];

section('the sequence');
{
  const { seq, kv } = load();
  check('saving answers true', seq.save('book-3', { title: 'Book 3', ref: 'origin/main', workspace: 'delmar', marks: true, items: ITEMS, extra: 1 }) === true);
  const got = seq.load('book-3');
  check('what was saved is what loads', got?.title === 'Book 3' && got.ref === 'origin/main' && got.workspace === 'delmar' && got.marks === true && got.items.length === 3);
  check('only the fields the reader uses are kept', !/junk|extra/.test(kv.get('beadcause.docseq:book-3')), kv.get('beadcause.docseq:book-3').slice(0, 200));
  check('an id nobody wrote is null', seq.load('nope') === null && seq.load('') === null);
  check('an item with no path is dropped', seq.save('odd', { items: [{ label: 'x' }, null, { p: '/a.md' }] }) && seq.load('odd').items.length === 1);

  check('nothing opened yet is no last document', seq.last('book-3') === '' && seq.last('') === '');
  seq.last('book-3', '/r/CHAPTER_2.md');
  check('the last document opened is kept per sequence', seq.last('book-3') === '/r/CHAPTER_2.md' && seq.last('odd') === '');

  const mid = seq.locate(got, '/r/INTERLUDE_001.md');
  check('a file finds its neighbours', mid?.i === 1 && mid.n === 3 && mid.prev.p === '/r/CHAPTER_1.md' && mid.next.p === '/r/CHAPTER_2.md', JSON.stringify(mid));
  check('the first has no previous', seq.locate(got, '/r/CHAPTER_1.md').prev === null);
  check('the last has no next', seq.locate(got, '/r/CHAPTER_2.md').next === null);
  check('a file not in the list is null', seq.locate(got, '/r/OTHER.md') === null);

  const q = new URLSearchParams(seq.href(got.items[0], got, 'book-3').replace(/^\/doc\?/, ''));
  check('a link carries path, ref, workspace, bead and sequence', q.get('p') === '/r/CHAPTER_1.md' && q.get('ref') === 'origin/main' && q.get('ws') === 'delmar' && q.get('bead') === 'dv-1' && q.get('seq') === 'book-3', String(q));
  const q2 = new URLSearchParams(seq.href(got.items[2], got, 'book-3').replace(/^\/doc\?/, ''));
  check('an item with no bead carries none', !q2.has('bead') && q2.get('ws') === 'delmar');
}

section('the place');
{
  const { seq } = load();
  const texts = ['Title', 'The sky lit wrong that night.', 'She counted the hulls.', 'The tide had turned.', 'She counted the hulls.'];
  const s = (t) => t.slice(0, 48);
  const snip0 = s;
  check('nothing saved is -1', seq.resolve(texts, null) === -1);
  check('an unchanged file returns to the saved block', seq.resolve(texts, { i: 3, s: s(texts[3]) }) === 3);
  const moved = ['Title', 'A new opening paragraph.', ...texts.slice(1)];
  check('after a rewrite the block that starts the same way wins', seq.resolve(moved, { i: 3, s: s(texts[3]) }) === 4);
  check('nearest first when the text repeats', seq.resolve(texts, { i: 3, s: s('She counted the hulls.') }) === 2);
  check('a block that is gone falls back to the index', seq.resolve(texts, { i: 2, s: 'no such text' }) === 2);
  check('and the index is clamped', seq.resolve(texts, { i: 99, s: 'no such text' }) === 4);

  seq.savePos('/r/a.md', { i: 7, s: 'x' });
  check('a place is kept per file', seq.loadPos('/r/a.md')?.i === 7 && seq.loadPos('/r/b.md') === null);
  seq.savePos('/r/a.md', { i: 0, s: 'x' });
  check('the top of a document is not kept', seq.loadPos('/r/a.md') === null);

  // A .txt is drawn as one <pre>: the block index has nowhere to go, the fraction does.
  const one = ['the whole of a plain-text file'];
  seq.savePos('/r/notes.txt', { i: 0, s: snip0(one[0]), f: 0.6 });
  check('a place inside the first block is kept', seq.loadPos('/r/notes.txt')?.f === 0.6, JSON.stringify(seq.loadPos('/r/notes.txt')));
  check('a one-block document returns to its fraction', JSON.stringify(seq.place(one, seq.loadPos('/r/notes.txt'))) === '{"f":0.6}', JSON.stringify(seq.place(one, seq.loadPos('/r/notes.txt'))));
  check('a block past the first is still the place', JSON.stringify(seq.place(texts, { i: 3, s: s(texts[3]), f: 0.2 })) === '{"i":3}');
  check('the top is no place', seq.place(one, { i: 0, f: 0 }) === null && seq.place(one, null) === null);
  check('a fraction past the end is clamped', seq.place(one, { i: 0, f: 7 })?.f === 1);
  seq.savePos('/r/notes.txt', { i: 0, f: 0 });
  check('and scrolling back to the top forgets it', seq.loadPos('/r/notes.txt') === null);

  for (let i = 0; i < 450; i++) seq.savePos(`/r/${i}.md`, { i: 1, s: '' });
  const kept = Array.from({ length: 450 }, (_, i) => seq.loadPos(`/r/${i}.md`)).filter(Boolean).length;
  check('the store is capped', kept === 400, String(kept));
}

section('a mark names a version');
{
  const { seq } = load();
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  check('no mark is nothing', seq.standing(undefined, A) === '');
  check('the same blob is current', seq.standing({ blob: A }, A) === 'current');
  check('a different blob is stale', seq.standing({ blob: A }, B) === 'stale');
  check('a mark with no blob is current, never stale', seq.standing({ blob: '' }, B) === 'current');
}

section('moving on');
{
  const page = load();
  page.seq.go('/doc?p=%2Fr%2FCHAPTER_2.md&seq=book-3');
  check('on its own page the next document is a new history entry', JSON.stringify(page.went) === '[["assign","/doc?p=%2Fr%2FCHAPTER_2.md&seq=book-3"]]', JSON.stringify(page.went));
  const drawn = load({ framed: true });
  drawn.seq.go('/doc?p=%2Fr%2FCHAPTER_2.md&seq=book-3');
  check('inside the drawer it replaces this one', JSON.stringify(drawn.went) === '[["replace","/doc?p=%2Fr%2FCHAPTER_2.md&seq=book-3"]]', JSON.stringify(drawn.went));
  const src = read('public/docseq.js');
  check('both ways on go through it', (src.match(/\bgo\(href\(where\.next/g) || []).length === 2 && !/location\.assign\(href/.test(src));
}

section('lib/docread.js');
{
  const { marksFor, setMark } = await import(path.join(ROOT, 'lib', 'docread.js'));
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  check('nothing marked is {}', JSON.stringify(marksFor('alpha')) === '{}');
  let m = setMark('alpha', { file: '/r/CHAPTER_1.md', blob: A, ref: 'origin/main' }, new Date('2026-12-21T12:00:00Z'));
  check('a mark is blob, ref and when', m['/r/CHAPTER_1.md']?.blob === A && m['/r/CHAPTER_1.md'].ref === 'origin/main' && m['/r/CHAPTER_1.md'].at === '2026-12-21T12:00:00.000Z', JSON.stringify(m));
  m = setMark('alpha', { file: '/r/CHAPTER_1.md', blob: B });
  check('marking again moves the blob', m['/r/CHAPTER_1.md'].blob === B);
  setMark('beta', { file: '/r/x.md' });
  check('kept per workspace', Object.keys(marksFor('alpha')).length === 1 && Object.keys(marksFor('beta')).length === 1 && marksFor('beta')['/r/x.md'].blob === '');
  m = setMark('alpha', { file: '/r/CHAPTER_1.md', read: false });
  check('read: false clears it', !('/r/CHAPTER_1.md' in m) && !('/r/CHAPTER_1.md' in marksFor('alpha')));
  for (const [what, arg] of [
    ['a relative path', { file: 'novel/x.md' }],
    ['no file', {}],
    ['a blob that is not an object name', { file: '/r/x.md', blob: 'main' }],
    ['an over-long ref', { file: '/r/x.md', ref: 'r'.repeat(201) }],
  ]) {
    let status = 0;
    try {
      setMark('alpha', arg);
    } catch (err) {
      status = err.status;
    }
    check(`${what} is a 400`, status === 400, String(status));
  }
  check('and wrote nothing', JSON.stringify(marksFor('alpha')) === '{}');
}

section('through the real server');
{
  const { createApp, listen } = await import(path.join(ROOT, 'lib', 'server.js'));
  const { boundPort } = await import('./helpers/net.mjs');
  const cfg = {
    port: 0,
    host: '127.0.0.1',
    token: 'test-token',
    workspaces: [{ name: 'gamma', dir: path.join(tmp, 'gamma', '.beads') }],
    spaces: [],
    assetRoots: [],
    claudeSessions: false,
    advocates: { enabled: false, workspaces: [] },
    ntfy: {},
  };
  const app = createApp(cfg);
  const servers = listen(cfg, app.handler);
  const port = await boundPort(servers);
  const call = (method, q, body) =>
    fetch(`http://127.0.0.1:${port}/api/docread${q}`, {
      method,
      headers: { 'x-beadcause-token': cfg.token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  const A = 'c'.repeat(40);
  try {
    let res = await call('GET', '?workspace=gamma');
    let out = await res.json();
    check('GET lists a workspace with nothing marked', res.status === 200 && JSON.stringify(out.marks) === '{}', JSON.stringify(out));

    res = await call('POST', '', { workspace: 'gamma', file: '/r/CHAPTER_9.md', blob: A, ref: 'origin/main' });
    out = await res.json();
    check('POST sets a mark and answers the list', res.status === 200 && out.ok && out.marks['/r/CHAPTER_9.md']?.blob === A, JSON.stringify(out));

    res = await call('GET', '?workspace=gamma');
    out = await res.json();
    check('and GET reads it back', out.marks['/r/CHAPTER_9.md']?.ref === 'origin/main');

    res = await call('POST', '', { workspace: 'gamma', file: '/r/CHAPTER_9.md', read: false });
    out = await res.json();
    check('read: false clears it', res.status === 200 && !('/r/CHAPTER_9.md' in out.marks));

    res = await call('GET', '?workspace=nobody');
    await res.arrayBuffer();
    check('an unknown workspace is a 400', res.status === 400, String(res.status));

    res = await call('POST', '', { workspace: 'gamma', file: 'relative.md' });
    await res.arrayBuffer();
    check('a relative path is a 400', res.status === 400, String(res.status));

    check('the tracker was never touched', !fs.existsSync(path.join(tmp, 'gamma')));
  } finally {
    for (const s of servers) s.close();
  }
}

section('it is wired in');
{
  const doc = read('public/doc.js');
  const host = read('public/viewhost.js');
  check('the reader page loads docseq.js before doc.js', read('public/doc.html').indexOf('/docseq.js') > 0 && read('public/doc.html').indexOf('/docseq.js') < read('public/doc.html').indexOf('"/doc.js"'));
  check('the app loads it for the views', /src="\/docseq\.js"/.test(read('public/index.html')));
  check('doc.js attaches it with the seq from the address', /docseq\?\.attach\(out, window\.beadcauseDoc, \{ api, id: params\.get\('seq'\)/.test(doc));
  check('the service worker has it in the shell', /'\/docseq\.js'/.test(read('public/sw.js')));
  check('a view can name a sequence on a link', /docUrl\(p, \{ ref = '', bead = null, seq = '' \}/.test(host) && /q\.set\('seq'/.test(host));
  check('and gets ctx.reading', /reading: \{\s*sequence:/.test(host) && /marks: \(\) =>/.test(host) && /mark: \(file,/.test(host));
  check('the reader styles the nav', /\.doc-seq \{/.test(read('public/style.css')));
}

cleanupTmp(tmp);
if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mall passed\x1b[0m');
