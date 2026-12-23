#!/usr/bin/env node
/**
 * Search and diff over a repo's documents, and the reader's use of them (bc-r1d9x —
 * lib/docedit.js, public/doc.js, public/readaloud.js, public/docseq.js).
 *
 *     npm test
 *     node test/docedit.mjs
 *
 * A throwaway repo holds a small novel: two chapters and a script, then a commit that
 * rewrites one paragraph, and a branch with a third chapter.
 *
 * 1. **Search.** A phrase is found at the ref, whatever its case, by file and line, with
 *    the line cut around the match and a `find` the reader can open at. Only documents
 *    are searched, only under the directory asked for, and only as the ref has them. A
 *    phrase with a quote, a dash or a regex in it is a fixed string. Nothing found is an
 *    empty list, not an error.
 * 2. **Diff.** Between two refs, between two blobs, and across one commit: the words
 *    added and removed, inside the paragraph that changed. Two names for the same text
 *    are `same`. A file added by the commit has no earlier text and says so.
 * 3. **The word diff parses.** Porcelain in, paragraphs of parts out.
 * 4. **Through the real server.** Both routes; the reach is `/api/asset`'s (403 outside
 *    `assetRoots`, 415 for a type the reader would not open); a bad ref is a 400.
 * 5. **It is wired in.** doc.js reads `find`, `diff`, `diffc` and `listen`; readaloud
 *    exports `listen` and `onEnd` and calls the hooks only at a natural end; docseq takes
 *    `keepPlace`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (f) => pathToFileURL(path.join(ROOT, 'lib', f)).href;
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let failures = 0;
const check = (what, ok, detail = '') => {
  console.log(`${ok ? '  \x1b[32m✓\x1b[0m' : '  \x1b[31m✗\x1b[0m'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
};
const section = (s) => console.log(`\n${s}`);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-docedit-')));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });
const repo = path.join(tmp, 'repo');
const other = path.join(tmp, 'other');
const G = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const LONG = `${'The fleet stood off the bar while the tide made. '.repeat(12)}Kestrel signalled at last, and the pilots went down. ${'Nobody on the quay looked up. '.repeat(10)}`;
const CH1_OLD = `# Chapter 1\n\n## 1. The Hunt\n\nAchuri counted the herd twice and trusted neither count.\n\n${LONG}\n\nThe *Kestrel* lay at the lower quay.\n`;
const CH1_NEW = CH1_OLD.replace('counted the herd twice and trusted neither count', 'counted the herd once and let it stand');
const CH2 = `# Chapter 2\n\n- She asked: "is the kestrel yours?"\n\nA line with a (paren and a [bracket.\n`;

fs.mkdirSync(path.join(repo, 'novel', 'book'), { recursive: true });
fs.mkdirSync(path.join(repo, 'notes'), { recursive: true });
G(repo, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(repo, 'novel', 'book', 'CHAPTER_1.md'), CH1_OLD);
fs.writeFileSync(path.join(repo, 'novel', 'book', 'CHAPTER_2.md'), CH2);
fs.writeFileSync(path.join(repo, 'novel', 'book', 'build.py'), '# kestrel\n');
fs.writeFileSync(path.join(repo, 'notes', 'aside.md'), 'The kestrel is a bird.\n');
G(repo, 'add', '-A');
G(repo, 'commit', '-q', '-m', 'first');
const first = G(repo, 'rev-parse', 'HEAD');
const blobOld = G(repo, 'rev-parse', 'HEAD:novel/book/CHAPTER_1.md');
fs.writeFileSync(path.join(repo, 'novel', 'book', 'CHAPTER_1.md'), CH1_NEW);
G(repo, 'add', '-A');
G(repo, 'commit', '-q', '-m', 'rewrite');
const second = G(repo, 'rev-parse', 'HEAD');
const blobNew = G(repo, 'rev-parse', 'HEAD:novel/book/CHAPTER_1.md');
G(repo, 'checkout', '-q', '-b', 'draft');
fs.writeFileSync(path.join(repo, 'novel', 'book', 'CHAPTER_3.md'), '# Chapter 3\n\nOnly on the branch: the Kestrel sails.\n');
G(repo, 'add', '-A');
G(repo, 'commit', '-q', '-m', 'three');
const third = G(repo, 'rev-parse', 'HEAD');
G(repo, 'checkout', '-q', 'main');
// The working tree says something the ref does not.
fs.writeFileSync(path.join(repo, 'novel', 'book', 'CHAPTER_2.md'), `${CH2}\nUncommitted zebra.\n`);

fs.mkdirSync(other);
G(other, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(other, 'x.md'), 'kestrel\n');
// A directory whose name is a glob that also matches its sibling: `b[1]` is not `b1`.
fs.mkdirSync(path.join(other, 'b[1]'));
fs.mkdirSync(path.join(other, 'b1'));
fs.writeFileSync(path.join(other, 'b[1]', 'y.md'), 'kestrel\n');
fs.writeFileSync(path.join(other, 'b1', 'z.md'), 'kestrel\n');
G(other, 'add', '-A');
G(other, 'commit', '-q', '-m', 'x');

const NOVEL = path.join(repo, 'novel');
const CH1 = path.join(repo, 'novel', 'book', 'CHAPTER_1.md');
const status = async (fn) => {
  try {
    await fn();
    return 0;
  } catch (err) {
    return err.status || -1;
  }
};

section('search');
{
  const { searchAtRef, plainStart, docSpecs } = await import(LIB('docedit.js'));
  const got = await searchAtRef(NOVEL, 'main', 'kestrel');
  check('finds the phrase in both chapters, whatever its case', got.total === 3 && got.files === 2, JSON.stringify(got.hits.map((h) => [h.rel, h.line])));
  check('names the commit it searched', got.commit === second && got.ref === 'main');
  const hit = got.hits.find((h) => h.rel.endsWith('CHAPTER_2.md'));
  check('a hit carries the absolute path the reader opens', hit?.file === path.join(repo, 'novel', 'book', 'CHAPTER_2.md') && hit.line === 3, JSON.stringify(hit));
  check('and a find with the list mark off', hit?.find === 'She asked: "is the kestrel yours?"', hit?.find);
  const long = got.hits.find((h) => h.text.includes('signalled'));
  check('a long paragraph is cut around the match', long && long.text.length <= 322 && /Kestrel signalled/.test(long.text) && long.text.startsWith('…'), long?.text.slice(0, 60));
  check('a script is not a document', !got.hits.some((h) => h.rel.endsWith('.py')));
  check('nothing outside the directory', !got.hits.some((h) => h.rel.startsWith('notes/')));
  check('the whole repo, from its root', (await searchAtRef(repo, 'main', 'kestrel')).total === 4);
  check('what is only in the working tree is not found', (await searchAtRef(NOVEL, 'main', 'zebra')).total === 0);
  check('what is only on the branch is found there', (await searchAtRef(NOVEL, 'draft', 'sails')).total === 1 && (await searchAtRef(NOVEL, 'main', 'sails')).total === 0);
  // The route passes `ref=` through as it came, so null is exactly a request without one.
  const noRef = await searchAtRef(NOVEL, null, 'kestrel');
  check('with no ref, the checkout HEAD (what /api/docsearch without ref= asks)', noRef.total === 3 && noRef.commit === second && noRef.ref === 'HEAD', JSON.stringify([noRef.total, noRef.ref]));
  check('HEAD by name is taken too', (await searchAtRef(NOVEL, 'HEAD', 'kestrel')).total === 3);
  check('at a commit', (await searchAtRef(NOVEL, third.slice(0, 10), 'sails')).total === 1);
  check('a paren and a bracket are a fixed string', (await searchAtRef(NOVEL, 'main', '(paren and a [bracket.')).total === 1);
  check('a phrase that starts with a dash is not a flag', (await searchAtRef(NOVEL, 'main', '- She asked')).total === 1);
  check('a quote in the phrase', (await searchAtRef(NOVEL, 'main', '"is the kestrel')).total === 1);
  check('truncated says so', (await searchAtRef(NOVEL, 'main', 'kestrel', { max: 1 })).truncated === true);
  check('one character is a 400', (await status(() => searchAtRef(NOVEL, 'main', 'k'))) === 400);
  check('a newline is a 400', (await status(() => searchAtRef(NOVEL, 'main', 'a\nb'))) === 400);
  check('a bad ref is a 400', (await status(() => searchAtRef(NOVEL, '--all', 'kestrel'))) === 400);
  check('an unknown ref is a 404', (await status(() => searchAtRef(NOVEL, 'nope', 'kestrel'))) === 404);
  check('a relative path is a 400', (await status(() => searchAtRef('novel', 'main', 'kestrel'))) === 400);
  check('the reach check is asked about the directory', (await status(() => searchAtRef(NOVEL, 'main', 'kestrel', { allowed: (d) => d !== NOVEL }))) === 403);
  const odd = await searchAtRef(path.join(other, 'b[1]'), 'main', 'kestrel');
  check('a directory named like a glob is that directory alone', odd.total === 1 && odd.hits[0].rel === 'b[1]/y.md', JSON.stringify(odd.hits.map((h) => h.rel)));
  check('git is asked for the documents only, the directory literal', JSON.stringify(docSpecs('a[b]*')) === JSON.stringify([':(glob)a\\[b\\]\\*/**/*.md', ':(glob)a\\[b\\]\\*/**/*.markdown', ':(glob)a\\[b\\]\\*/**/*.txt']), JSON.stringify(docSpecs('a[b]*')));
  check('plainStart takes heading, emphasis and link marks off', plainStart('## 3. *The* [Sky](x.md) `lit`') === '3. The Sky lit', plainStart('## 3. *The* [Sky](x.md) `lit`'));
}

section('diff');
{
  const { diffOf } = await import(LIB('docedit.js'));
  const byRef = await diffOf(CH1, { from: first, to: 'main' });
  const flat = byRef.hunks.flatMap((h) => h.paras).flat();
  check('between two refs: one paragraph changed', byRef.same === false && byRef.hunks.length === 1 && byRef.hunks[0].paras.length === 1, JSON.stringify(byRef.hunks).slice(0, 300));
  check('the words removed and added are named', flat.some((x) => x.op === '-' && /twice/.test(x.text)) && flat.some((x) => x.op === '+' && /once/.test(x.text)), JSON.stringify(flat));
  check('the unchanged words of the paragraph are kept around them', flat.some((x) => x.op === ' ' && /Achuri counted the herd/.test(x.text)));
  check('counts words, not lines', byRef.added === 4 && byRef.removed === 4, `${byRef.added} ${byRef.removed}`);
  check('names the line in the new file', byRef.hunks[0].line === 5, String(byRef.hunks[0].line));
  check('names both blobs', byRef.from.blob === blobOld && byRef.to.blob === blobNew);
  const byBlob = await diffOf(CH1, { from: blobOld, to: blobNew });
  const ch2Blob = G(repo, 'rev-parse', 'main:novel/book/CHAPTER_2.md');
  check('a blob this file never had is a 404, whatever p says', (await status(() => diffOf(CH1, { from: ch2Blob, to: 'main' }))) === 404);
  check('and so is it as to=', (await status(() => diffOf(CH1, { from: 'main', to: ch2Blob }))) === 404);
  {
    // Uncommitted edits: the reader names the file on disk by the blob sha of its bytes,
    // which is in no object store.
    const { blobSha } = await import(LIB('docref.js'));
    const edited = CH1_NEW.replace('let it stand', 'let it stand for good');
    fs.writeFileSync(CH1, edited);
    try {
      const sha = blobSha(Buffer.from(edited));
      const vsDisk = await diffOf(CH1, { from: 'main', to: sha });
      const added = vsDisk.hunks.flatMap((h) => h.paras).flat().filter((x) => x.op === '+').map((x) => x.text).join(' ');
      check('to= the uncommitted file on disk diffs against it', /for good/.test(added) && vsDisk.to.name === 'on disk', JSON.stringify([added, vsDisk.to]));
      const back = await diffOf(CH1, { from: sha, to: 'main' });
      check('from= it too', back.removed === vsDisk.added && back.from.name === 'on disk', JSON.stringify([back.removed, vsDisk.added]));
      check('a blob that is neither in the store nor on disk is still a 404', (await status(() => diffOf(CH1, { from: 'main', to: '0'.repeat(40) }))) === 404);
    } finally {
      fs.writeFileSync(CH1, CH1_NEW);
    }
  }
  {
    // A worktree under .claude/worktrees/<name>/ maps to the main repo, but its text on
    // disk is its own: the reader names that by X-Blob-Sha, so the diff reads it there.
    const { blobSha } = await import(LIB('docref.js'));
    const wt = path.join(repo, '.claude', 'worktrees', 'w');
    G(repo, 'worktree', 'add', '-q', '-b', 'wt', wt, 'main');
    const wtCH1 = path.join(wt, 'novel', 'book', 'CHAPTER_1.md');
    try {
      const edited = CH1_NEW.replace('let it stand', 'let it stand in the worktree');
      fs.writeFileSync(wtCH1, edited);
      const sha = blobSha(Buffer.from(edited));
      let got = null;
      let err = null;
      try {
        got = await diffOf(wtCH1, { from: 'main', to: sha });
      } catch (e) {
        err = e;
      }
      const added = (got?.hunks || []).flatMap((h) => h.paras).flat().filter((x) => x.op === '+').map((x) => x.text).join(' ');
      check('an uncommitted edit in a worktree diffs against the worktree copy', /in the worktree/.test(added) && got.to.name === 'on disk', err ? `${err.status} ${err.message}` : JSON.stringify([added, got.to]));
      check('the reach check is still asked about the main repo path', (await status(() => diffOf(wtCH1, { from: 'main', to: sha }, { allowed: (p) => p !== CH1 }))) === 403);
      check('the main checkout copy is not what a worktree path reads', (await status(() => diffOf(CH1, { from: 'main', to: sha }))) === 404);

      // A text that exists only as a hand-resolved merge: no commit but the merge
      // introduced it, and git log does not diff merges unless asked to.
      G(wt, 'checkout', '-q', '--', '.');
      G(wt, 'checkout', '-q', '-b', 'side', 'main');
      fs.writeFileSync(wtCH1, CH1_NEW.replace('let it stand', 'let it stand, said the side'));
      G(wt, 'commit', '-q', '-am', 'side');
      G(wt, 'checkout', '-q', 'wt');
      fs.writeFileSync(wtCH1, CH1_NEW.replace('let it stand', 'let it stand, said the trunk'));
      G(wt, 'commit', '-q', '-am', 'trunk');
      try {
        G(wt, 'merge', '-q', '--no-edit', 'side');
      } catch {
        // the conflict is the point
      }
      fs.writeFileSync(wtCH1, CH1_NEW.replace('let it stand', 'let it stand, said both of them'));
      G(wt, 'add', '-A');
      G(wt, 'commit', '-q', '--no-edit');
      const resolved = G(wt, 'rev-parse', 'HEAD:novel/book/CHAPTER_1.md');
      let merged = null;
      try {
        merged = await diffOf(CH1, { from: resolved, to: 'main' });
      } catch (e) {
        err = e;
      }
      check('a blob that is only a merge resolution is a version of the file', merged && merged.from.blob === resolved && merged.removed > 0, merged ? JSON.stringify(merged.from) : `${err?.status} ${err?.message}`);
    } finally {
      G(repo, 'worktree', 'remove', '--force', wt);
    }
  }
  check('between two blobs: the same answer',JSON.stringify(byBlob.hunks) === JSON.stringify(byRef.hunks));
  const mixed = await diffOf(CH1, { from: blobOld, to: 'main' });
  check('a blob against a ref', mixed.added === 4);
  const across = await diffOf(CH1, { commit: second.slice(0, 12) });
  check('across one commit', across.added === 4 && across.from.blob === blobOld && across.to.blob === blobNew);
  check('the same text under two names is same', (await diffOf(CH1, { from: second, to: 'main' })).same === true);
  check('a commit that did not touch the file is same', (await diffOf(path.join(repo, 'novel', 'book', 'CHAPTER_2.md'), { commit: second })).same === true);
  check('a file the commit added has no earlier text (404)', (await status(() => diffOf(path.join(repo, 'novel', 'book', 'CHAPTER_3.md'), { commit: third }))) === 404);
  check('the first commit has no parent (404)', (await status(() => diffOf(CH1, { commit: first }))) === 404);
  check('a file not on a side is a 404', (await status(() => diffOf(path.join(repo, 'novel', 'book', 'CHAPTER_3.md'), { from: 'main', to: 'draft' }))) === 404);
  check('neither from/to nor commit is a 400', (await status(() => diffOf(CH1, { from: first }))) === 400);
  check('a commit that is not an object name is a 400', (await status(() => diffOf(CH1, { commit: 'main' }))) === 400);
  check('to=HEAD, as the reader sends for a file it has no blob or ref for', (await diffOf(CH1, { from: first, to: 'HEAD' })).added === 4);
  check('from=HEAD', (await diffOf(CH1, { from: 'HEAD', to: first })).removed === 4);
  check('a bad ref is a 400', (await status(() => diffOf(CH1, { from: 'a..b', to: 'main' }))) === 400);
  check('the reach check is asked about the file', (await status(() => diffOf(CH1, { from: first, to: 'main' }, { allowed: () => false }))) === 403);
}

section('the word diff parses');
{
  const { parseWordDiff } = await import(LIB('docedit.js'));
  const p = parseWordDiff('diff --git a/x b/x\n@@ -3 +3 @@\n one \n-two\n+three four\n five\n~\n@@ -9,0 +10 @@\n+a whole new paragraph\n~\n');
  check('two hunks', p.hunks.length === 2 && p.hunks[0].line === 3 && p.hunks[1].line === 10);
  check('a paragraph is its parts in order', p.hunks[0].paras[0].map((x) => x.op).join('') === ' -+ ');
  check('added and removed are word counts', p.added === 6 && p.removed === 1, `${p.added} ${p.removed}`);
  check('nothing in is nothing out', parseWordDiff('').hunks.length === 0);
}

section('through the real server');
{
  const { createApp, listen } = await import(LIB('server.js'));
  const { boundPort } = await import('./helpers/net.mjs');
  const cfg = {
    port: 0,
    host: '127.0.0.1',
    token: 'test-token',
    workspaces: [],
    spaces: [],
    assetRoots: [repo],
    claudeSessions: false,
    advocates: { enabled: false, workspaces: [] },
    ntfy: {},
  };
  const app = createApp(cfg);
  const servers = listen(cfg, app.handler);
  const port = await boundPort(servers);
  const get = (route, q) => fetch(`http://127.0.0.1:${port}${route}?${new URLSearchParams(q)}`, { headers: { 'x-beadcause-token': cfg.token } });
  try {
    let res = await get('/api/docsearch', { p: NOVEL, ref: 'main', q: 'Kestrel' });
    let body = await res.json();
    check('GET /api/docsearch answers the hits', res.status === 200 && body.total === 3 && body.hits[0].file.startsWith(repo), `${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    res = await get('/api/docsearch', { p: NOVEL, q: 'Kestrel' });
    body = await res.json();
    check('GET /api/docsearch with no ref= searches HEAD', res.status === 200 && body.total === 3 && body.ref === 'HEAD', `${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    res = await get('/api/docsearch', { p: other, ref: 'main', q: 'kestrel' });
    await res.arrayBuffer();
    check('a directory outside assetRoots is a 403', res.status === 403, String(res.status));
    res = await get('/api/docsearch', { p: NOVEL, ref: 'x;touch pwn', q: 'kestrel' });
    body = await res.json();
    check('a bad ref is a 400 with a sentence', res.status === 400 && /not a git ref/.test(body.error || ''), `${res.status}`);
    res = await get('/api/docsearch', { p: NOVEL, ref: 'main', q: '' });
    await res.arrayBuffer();
    check('no phrase is a 400', res.status === 400);
    res = await get('/api/docsearch', { p: NOVEL, ref: 'main', q: 'kestrel' });
    check('without a token it is refused', (await fetch(`http://127.0.0.1:${port}/api/docsearch?p=${encodeURIComponent(NOVEL)}&ref=main&q=kestrel`)).status === 401);
    await res.arrayBuffer();

    res = await get('/api/docdiff', { p: CH1, from: blobOld, to: 'main' });
    body = await res.json();
    check('GET /api/docdiff answers the words', res.status === 200 && body.added === 4 && body.removed === 4 && body.hunks.length === 1, `${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    res = await get('/api/docdiff', { p: CH1, commit: second });
    body = await res.json();
    check('and across a commit', res.status === 200 && body.added === 4);
    res = await get('/api/docdiff', { p: path.join(other, 'x.md'), from: 'main', to: 'main' });
    await res.arrayBuffer();
    check('a file outside assetRoots is a 403', res.status === 403, String(res.status));
    res = await get('/api/docdiff', { p: path.join(repo, 'novel', 'book', 'build.py'), from: first, to: 'main' });
    await res.arrayBuffer();
    check('a type the reader would not open is a 415', res.status === 415, String(res.status));
    res = await get('/api/docdiff', { p: CH1 });
    await res.arrayBuffer();
    check('nothing to compare is a 400', res.status === 400);
  } finally {
    for (const s of servers) s.close();
  }
}

section('it is wired in');
{
  const doc = read('public/doc.js');
  const ra = read('public/readaloud.js');
  const seq = read('public/docseq.js');
  check('doc.js reads find, hl, diff, diffc and listen', ["params.get('find')", "params.get('hl')", "params.get('diff')", "params.get('diffc')", "params.get('listen')"].every((s) => doc.includes(s)));
  check('a passage in the address is not overridden by the saved place', /keepPlace: !find/.test(doc) && /keepPlace = true/.test(seq) && /restore \? resolve\(/.test(seq));
  check('and a find= visit does not write the saved place over it', /if \(!restore\) return;/.test(seq));
  check('the changes panel asks /api/docdiff', /\/api\/docdiff\?/.test(doc));
  check('the next document is opened with listen=1', /&listen=1/.test(doc) && /ra\.onEnd\(/.test(doc));
  check('readaloud exports listen, reading and onEnd', /\n    listen,\n/.test(ra) && /reading: \(\) => Boolean\(S\)/.test(ra) && /onEnd: \(fn\)/.test(ra));
  const stop = ra.slice(ra.indexOf('function stop()'), ra.indexOf('function stop()') + 400);
  check('stopping is not an end: only finished() calls the hooks', !/enders/.test(stop) && /for \(const fn of enders\)/.test(ra.slice(ra.indexOf('function finished()'), ra.indexOf('function finished()') + 500)));
  check('the cache was bumped with a note', fs.existsSync(path.join(ROOT, 'docs', 'sw-cache', `${read('public/sw.js').match(/beadcause-(v\d+)/)[1]}.md`)));
  check('both routes are in the API table', /`\/api\/docsearch`/.test(read('docs/operations.md')) && /`\/api\/docdiff`/.test(read('docs/operations.md')));
}

cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m` : '\n\x1b[32mall passed\x1b[0m');
process.exit(failures ? 1 : 0);
