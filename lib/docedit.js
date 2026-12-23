/**
 * Two questions an editor asks of a repo's documents, answered from git — bc-r1d9x.
 *
 * The reader reads one file at a ref (lib/docref.js). Editing a long work needs two
 * things that one file cannot answer:
 *
 * - **Where else is this?** `searchAtRef(dir, ref, q)` — every line under a directory, as
 *   the ref has it, that holds a phrase. `git grep` on the commit, so what is searched is
 *   what was merged and not whatever a checkout happens to hold.
 * - **What changed?** `diffOf(file, { from, to, commit })` — one file between two blobs,
 *   two refs, or across one commit, as words added and removed inside the paragraphs that
 *   moved. Prose is one line per paragraph, so a line diff says "this paragraph changed"
 *   and nothing about how; `--word-diff=porcelain` says how.
 *
 * Both take the same care docref.js does: the path decides the repo (a worktree path maps
 * to its main repo), the caller's `allowed` is the reach check, refs go through
 * `checkRef`, and git is run by `execFile` with the phrase after `-e`, never a shell.
 * Only documents are searched (`.md`, `.markdown`, `.txt`): the route exists for prose.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { blobSha, checkRef, locate } from './docref.js';

const run = promisify(execFile);
const SHA_RE = /^[0-9a-f]{7,64}$/;
const FULL_SHA = /^[0-9a-f]{40,64}$/;
const TEXT_EXT = new Set(['.md', '.markdown', '.txt']);
const fail = (status, message) => Object.assign(new Error(message), { status });

export const SEARCH_MAX = 400;
const LINE_CAP = 320;
const DIFF_BYTES = 4 * 1024 * 1024;

const git = (cwd, args, opts = {}) => run('git', args, { cwd, timeout: 20000, maxBuffer: 64 * 1024 * 1024, ...opts });

async function commitOf(repo, ref) {
  // HEAD is the routes' default and check-ref-format --branch refuses it, so it is taken
  // here by name, ahead of checkRef. It is the checkout's own HEAD, never origin/HEAD.
  const name = ref === 'HEAD' ? ref : await checkRef(ref, repo);
  const tries = SHA_RE.test(name) || name === 'HEAD' ? [name] : [name, `origin/${name}`];
  for (const t of tries) {
    try {
      const { stdout } = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${t}^{commit}`]);
      return { commit: stdout.trim(), ref: t };
    } catch {
      // not this one
    }
  }
  throw fail(404, `no such ref in ${path.basename(repo)}: ${name}`);
}

function absolute(raw) {
  let p = String(raw || '');
  if (p.startsWith('file://')) p = decodeURIComponent(new URL(p).pathname);
  if (!path.isAbsolute(p)) throw fail(400, 'an absolute path is required');
  return p;
}

/** A line of a hit, cut around the phrase so a 2,000-character paragraph shows the match. */
function around(text, q) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= LINE_CAP) return s;
  const at = Math.max(0, s.toLowerCase().indexOf(q.toLowerCase()));
  const start = Math.max(0, Math.min(at - 110, s.length - LINE_CAP));
  const cut = s.slice(start, start + LINE_CAP);
  return `${start ? '…' : ''}${cut}${start + LINE_CAP < s.length ? '…' : ''}`;
}

/**
 * Every line under `rawDir` at `ref` that holds `q`, case-insensitively, as a fixed string.
 * With no `ref` it searches the checkout's HEAD, which is what `/api/docsearch` without
 * `ref=` means.
 *
 * Resolves to `{ ref, commit, q, hits: [{ file, rel, line, text, find }], files, total,
 * truncated }`. `file` is the absolute path the document has in the repo's working tree —
 * what the reader's `p=` takes. `text` is the line cut around the match; `find` is the
 * start of the line with its markdown marks off, for the reader's `find=`.
 */
export async function searchAtRef(rawDir, ref, q, { allowed, max = SEARCH_MAX } = {}) {
  const phrase = String(q ?? '').trim();
  if (phrase.length < 2) throw fail(400, 'a search needs at least two characters');
  if (phrase.length > 200 || /[\n\r\0]/.test(phrase)) throw fail(400, 'a search is one line of at most 200 characters');
  const dir = absolute(rawDir);
  // `locate` takes a file's path: ask about a name inside the directory.
  const where = locate(path.join(dir, '.search'));
  if (!where) throw fail(404, 'not inside a git repository');
  const repo = await fsp.realpath(where.repo);
  const rel = path.posix.dirname(where.rel);
  const would = rel === '.' ? repo : path.join(repo, ...rel.split('/'));
  if (allowed && !(await allowed(would))) throw fail(403, 'path not in assetRoots');
  const at = await commitOf(repo, ref || 'HEAD');

  let stdout = '';
  try {
    ({ stdout } = await git(repo, ['grep', '-n', '-I', '-F', '-i', '-z', '--no-color', '-e', phrase, at.commit, '--', ...docSpecs(rel)]));
  } catch (err) {
    // 1 is "nothing matched", and says so with no stderr.
    if (err.code !== 1 || String(err.stderr || '').trim()) throw fail(500, `git grep failed: ${String(err.stderr || err.message).trim().slice(0, 200)}`);
  }
  const hits = [];
  const files = new Set();
  let total = 0;
  // With -z a hit is `<commit>:<path>\0<line>\0<text>\n`.
  const re = /([^\0\n]+)\0(\d+)\0([^\n]*)\n/g;
  for (let m; (m = re.exec(stdout)); ) {
    const file = m[1].slice(m[1].indexOf(':') + 1);
    if (!TEXT_EXT.has(path.extname(file).toLowerCase())) continue;
    total++;
    files.add(file);
    if (hits.length >= max) continue;
    hits.push({
      file: path.join(repo, ...file.split('/')),
      rel: file,
      line: Number(m[2]),
      text: around(m[3], phrase),
      find: plainStart(m[3]),
    });
  }
  return { ref: at.ref, commit: at.commit, q: phrase, hits, files: files.size, total, truncated: total > hits.length };
}

/** A literal directory as glob pathspecs for the documents under it, so git greps only them. */
export function docSpecs(rel) {
  // In a :(glob) pathspec a backslash makes the next character literal, so a directory
  // named with *, ? or [ is that directory and nothing else; the prefix also means a name
  // starting with : is never read as pathspec magic.
  const dir = rel === '.' ? '' : `${String(rel).replace(/[\\*?[\]]/g, '\\$&')}/`;
  return [...TEXT_EXT].map((ext) => `:(glob)${dir}**/*${ext}`);
}

/** The first words of a source line as the page shows them: markdown marks off. */
export function plainStart(line, n = 80) {
  return String(line)
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
}

/**
 * `side` as a blob of `rel`. `file` is the path the caller named, which is where the
 * text on disk is read from: for a path under `.claude/worktrees/<name>/` that is the
 * worktree's copy, not the main checkout's, though the repo (and so the object store and
 * the reach check) is the main one.
 */
async function blobAt(repo, rel, side, file) {
  const s = String(side ?? '');
  if (FULL_SHA.test(s)) {
    let type = '';
    try {
      ({ stdout: type } = await git(repo, ['cat-file', '-t', s]));
    } catch {
      // not an object in the store
    }
    if (type.trim() === 'blob') {
      // Only a version this path has had: a blob name is not a key to the whole store.
      if (await pathHad(repo, rel, s, file)) return { blob: s, name: s.slice(0, 10) };
      throw fail(404, `${s.slice(0, 10)} is not a version of ${rel}`);
    }
    // The working-tree text, which a read from disk names by its blob sha even when it
    // is not committed (the reader's X-Blob-Sha).
    const disk = await onDisk(file);
    if (disk && blobSha(disk) === s) return { blob: s, name: 'on disk', bytes: disk };
    // not a blob here and not the file on disk: fall through and read it as a commit
  }
  const at = await commitOf(repo, s);
  try {
    const { stdout } = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${at.commit}:${rel}`]);
    return { blob: stdout.trim(), name: at.ref, commit: at.commit };
  } catch {
    throw fail(404, `${rel} is not on ${at.ref}`);
  }
}

/**
 * Whether `rel` has ever held blob `sha`, on any ref, or holds it on disk now.
 *
 * `-m` diffs a merge against each parent, which `git log` does not do by default: a text
 * that exists only as a hand-resolved merge result is introduced by the merge and by no
 * other commit, so without it that blob reads as never having been this file's.
 */
async function pathHad(repo, rel, sha, file) {
  try {
    const { stdout } = await git(repo, ['log', '--all', '-m', '--format=%H', '-n', '1', `--find-object=${sha}`, '--', `:(literal)${rel}`]);
    if (stdout.trim()) return true;
  } catch {
    // fall through to the disk
  }
  const disk = await onDisk(file);
  return Boolean(disk && blobSha(disk) === sha);
}

async function onDisk(file) {
  try {
    return await fsp.readFile(file);
  } catch {
    return null;
  }
}

/** The word diff of two sides when one is only on disk: both as files, git diff --no-index. */
async function diffWithDisk(repo, a, b) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'docdiff-'));
  try {
    const file = async (side, name) => {
      const f = path.join(dir, name);
      if (side.bytes) await fsp.writeFile(f, side.bytes);
      else {
        const { stdout } = await git(repo, ['cat-file', 'blob', side.blob], { encoding: 'buffer' });
        await fsp.writeFile(f, stdout);
      }
      return f;
    };
    const fa = await file(a, 'a');
    const fb = await file(b, 'b');
    try {
      const { stdout } = await git(repo, ['diff', '--no-index', '--no-color', '--no-ext-diff', '--word-diff=porcelain', '-U0', fa, fb]);
      return stdout;
    } catch (err) {
      // --no-index exits 1 when the files differ, which here they do.
      if (err.code === 1) return String(err.stdout || '');
      throw fail(500, `git diff failed: ${String(err.stderr || err.message).trim().slice(0, 200)}`);
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/**
 * `git diff --word-diff=porcelain` as paragraphs of parts.
 *
 * A hunk is `{ line, paras }`: `line` the paragraph's line in the new file, `paras` a
 * list of paragraphs, each a list of `{ op: ' ' | '+' | '-', text }`.
 */
export function parseWordDiff(text) {
  const hunks = [];
  let hunk = null;
  let para = [];
  let added = 0;
  let removed = 0;
  const words = (s) => (s.match(/\S+/g) || []).length;
  const endPara = () => {
    if (hunk && para.length) hunk.paras.push(para);
    para = [];
  };
  for (const line of String(text).split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      endPara();
      hunk = { line: Number(h[1]), paras: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const op = line[0];
    if (op === '~') endPara();
    else if (op === ' ' || op === '+' || op === '-') {
      const s = line.slice(1);
      if (!s) continue;
      if (op === '+') added += words(s);
      if (op === '-') removed += words(s);
      para.push({ op, text: s });
    }
  }
  endPara();
  return { hunks: hunks.filter((x) => x.paras.length), added, removed };
}

/**
 * One file between two versions.
 *
 * `from` and `to` are each a blob name (40 hex) or a ref; `commit` instead of both means
 * "across this commit" — its first parent against it. Resolves to `{ from, to, same,
 * hunks, added, removed, truncated }`, where `from` and `to` are `{ blob, name }`.
 */
export async function diffOf(rawFile, { from = '', to = '', commit = '' } = {}, { allowed } = {}) {
  const file = path.resolve(absolute(rawFile));
  const where = locate(file);
  if (!where) throw fail(404, 'not inside a git repository');
  const repo = await fsp.realpath(where.repo);
  const would = path.join(repo, ...where.rel.split('/'));
  if (allowed && !(await allowed(would))) throw fail(403, 'path not in assetRoots');

  let a;
  let b;
  if (commit) {
    if (!SHA_RE.test(String(commit))) throw fail(400, 'commit is a full or short object name');
    const at = await commitOf(repo, commit);
    let parent = '';
    try {
      ({ stdout: parent } = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${at.commit}^`]));
    } catch {
      throw fail(404, `${String(commit).slice(0, 12)} has no parent to compare with`);
    }
    b = await blobAt(repo, where.rel, at.commit, file);
    try {
      a = await blobAt(repo, where.rel, parent.trim(), file);
    } catch (err) {
      if (err.status !== 404) throw err;
      throw fail(404, `${where.rel} was added in ${String(commit).slice(0, 12)}: there is no earlier text`);
    }
    b.name = String(commit).slice(0, 12);
    a.name = `before ${b.name}`;
  } else {
    if (!from || !to) throw fail(400, 'from and to, or commit, are required');
    a = await blobAt(repo, where.rel, from, file);
    b = await blobAt(repo, where.rel, to, file);
  }
  const ends = { from: { blob: a.blob, name: a.name }, to: { blob: b.blob, name: b.name } };
  if (a.blob === b.blob) return { ...ends, same: true, hunks: [], added: 0, removed: 0, truncated: false };

  let stdout = '';
  if (a.bytes || b.bytes) {
    stdout = await diffWithDisk(repo, a, b);
  } else {
    try {
      ({ stdout } = await git(repo, ['diff', '--no-color', '--no-ext-diff', '--word-diff=porcelain', '-U0', a.blob, b.blob]));
    } catch (err) {
      // `git diff` between two blobs exits 0 either way; anything else is a real failure.
      throw fail(500, `git diff failed: ${String(err.stderr || err.message).trim().slice(0, 200)}`);
    }
  }
  const truncated = stdout.length > DIFF_BYTES;
  const parsed = parseWordDiff(truncated ? stdout.slice(0, DIFF_BYTES) : stdout);
  return { ...ends, same: false, ...parsed, truncated };
}
