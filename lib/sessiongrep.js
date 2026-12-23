/**
 * Has an earlier session already worked this out? A lexical search over the raw
 * session archive (`refs/beadcause/sessions/*`), keyed on bead id and family prefix.
 *
 * bc-ll2ic.1, from bc-ll2ic's measurement. Of the four re-derivation cases `lib/prior.js`
 * names, plain keyword search over the archive found the earlier session in three
 * (bc-zjab.1, bc-y3qk.4, bc-bmry.4), and every hit came from the bead id or the family
 * prefix (`/bc-y3qk\.[0-9]/`) — topic words were noise. The one miss (bc-5e85) lived only
 * in a pull request body, which `b7e-prior` already reads. So this does the two things
 * that worked and nothing else, with no model in it:
 *
 *   - **A bead** (`b7e-sessions bc-y3qk.4`): the archived sessions of that bead, its
 *     parent and its siblings (and its children), each with outcome, branch, commits,
 *     the pull request its log named, and the head of its memory.md.
 *   - **Free words** (`b7e-sessions grep stuck sync bc-y3qk`): `git grep` over every
 *     archived session.log and memory.md, ranked bead-id matches, then family-prefix
 *     matches, then prose.
 *
 * ## Only the past counts
 *
 * `before` (default: now) drops every archive commit written at or after it. That is what
 * makes the tool replayable — "as of 2026-08-18 16:32Z" shows what a session starting then
 * could have found, and not the run that was written afterwards about the same bead.
 *
 * ## One machine's archive, said plainly
 *
 * The archive is per-machine: the studio holds the sessions it ran, the Mac the ones it
 * ran, and the two have different histories. Every answer therefore opens with which
 * archive it read — host, refs, and the span of dates — and `--from <host>[:<path>]` reads
 * another host's by fetching its session refs into a cache bare repo (an incremental
 * fetch, a couple of seconds for 1,200 refs) and searching that. Several `--from`s search
 * several archives and print one section for each. Without one, only this machine's is
 * read, and the output says the others were not.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { git, gitPipe, ok, mainCheckout } from './gitref.js';

const execFileP = promisify(execFile);

export const REF_PREFIX = 'refs/beadcause/sessions';
const GLOB = `${REF_PREFIX}/*`;
/** How many bytes of memory.md the "head" shows. */
const HEAD_CHARS = 600;
/** Commits per `git grep` invocation — keeps the argument list far below the OS limit. */
const GREP_CHUNK = 250;
/** A deliver.js pull request URL. `pull/new/<branch>` (git's push hint) has no number, so never matches. */
const PULL_URL = 'https://github\\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[0-9]+';

/** Does this look like a bead id (`bc-zjab`, `bc-zjab.1`, `bc-1kwl.17`)? */
export const looksLikeBead = (s) => /^[a-z]{1,6}-[a-z0-9]{2,8}(\.\d+)*$/i.test(String(s || ''));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The parent id of a dotted bead (`bc-y3qk.4` → `bc-y3qk`), or null for a root. */
export const parentOf = (id) => (/\.\d+$/.test(id) ? id.replace(/\.\d+$/, '') : null);

/**
 * How `other` stands to `id`: self, parent, sibling, child — or null when unrelated.
 * Lexical, off the dotted id alone: that is the family prefix the measurement found.
 */
export function relation(id, other) {
  if (!id || !other) return null;
  if (id === other) return 'self';
  const parent = parentOf(id);
  if (parent && other === parent) return 'parent';
  if (parent && parentOf(other) === parent) return 'sibling';
  if (parentOf(other) === id) return 'child';
  return null;
}
const RELATION_ORDER = { self: 0, parent: 1, sibling: 2, child: 3 };

/** The last pull request URL a session's log or memory names, as `{number, url}`. */
export function pullIn(...texts) {
  let found = null;
  for (const t of texts) {
    for (const m of String(t || '').matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\b/g)) {
      found = { number: Number(m[1]), url: m[0] };
    }
  }
  if (found) return found;
  // A debrief often says "delivered as PR #480" without the link; the number alone is still
  // the answer to "was it delivered, and as what".
  for (const t of texts) {
    for (const m of String(t || '').matchAll(/\b(?:PR|pull request) #(\d+)\b/gi)) found = { number: Number(m[1]), url: null };
  }
  return found;
}

/**
 * `cat-file --batch` over `<commit>:<path>` specs, as Map spec → Buffer. Answers come back in
 * the order asked, one header per spec (`<sha> blob <size>`, or `<spec> missing`), which is
 * why this is not gitref's `readBlobs`: that one keys by object id, and two sessions that
 * wrote identical files would collapse into one.
 */
async function readSpecs(dir, specs) {
  const found = new Map();
  if (!specs.length) return found;
  const buf = await gitPipe(dir, ['cat-file', '--batch'], specs.join('\n') + '\n');
  let at = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) break;
    const header = buf.subarray(at, nl).toString('utf8').split(' ');
    at = nl + 1;
    if (header[header.length - 1] === 'missing' || header.length < 3) continue;
    const size = Number(header[2]);
    found.set(spec, buf.subarray(at, at + size));
    at += size + 1;
  }
  return found;
}

/** Read `meta.json` and `memory.md` and the pull request line for a set of archive commits. */
async function readSessions(dir, commits) {
  const specs = commits.flatMap((c) => [`${c.commit}:meta.json`, `${c.commit}:memory.md`]);
  const blobs = await readSpecs(dir, specs);
  const text = (spec) => (blobs.has(spec) ? blobs.get(spec).toString('utf8') : null);
  const out = [];
  for (const c of commits) {
    let meta = null;
    try {
      meta = JSON.parse(text(`${c.commit}:meta.json`) || 'null');
    } catch {
      meta = null;
    }
    if (!meta) continue;
    const memory = text(`${c.commit}:memory.md`);
    out.push({
      bead: meta.bead || c.bead,
      commit: c.commit,
      at: c.at,
      title: meta.title || '',
      outcome: meta.outcome || '(unrecorded)',
      branch: meta.branch || null,
      commits: Array.isArray(meta.commits) ? meta.commits : [],
      startedAt: meta.startedAt || null,
      endedAt: meta.endedAt || null,
      pr: null,
      memoryPr: pullIn(memory),
      memoryHead: memory ? memory.trim().slice(0, HEAD_CHARS) : null,
    });
  }
  return out;
}

/**
 * `git grep` over archive commits, a chunk at a time, reporting failures. Exit 1 is git's
 * "no match". Anything else counts as a failure and is returned rather than read as "no hits":
 * another exit code, a timeout, an overflowing buffer, or an `error:` on stderr. That last one
 * matters because git reports an unreadable blob there, exits 0 and searches the rest of the chunk.
 */
async function grepChunks(dir, commits, args, files, onLine) {
  const failures = [];
  for (let i = 0; i < commits.length; i += GREP_CHUNK) {
    const chunk = commits.slice(i, i + GREP_CHUNK);
    let stdout = '';
    let stderr = '';
    try {
      ({ stdout, stderr } = await execFileP('git', ['grep', ...args, ...chunk, '--', ...files], { cwd: dir, timeout: 120000, maxBuffer: 64 * 1024 * 1024 }));
    } catch (e) {
      stdout = e.stdout || '';
      stderr = String(e.stderr || '');
      if (!(e.code === 1 && !stderr.trim())) {
        failures.push({ commits: chunk.length, reason: stderr.trim().split('\n')[0] || (e.killed ? 'timed out' : e.message) });
        stderr = '';
      }
    }
    if (stderr.trim()) failures.push({ commits: chunk.length, reason: stderr.trim().split('\n')[0] });
    for (const line of String(stdout).split('\n')) if (line) onLine(line);
  }
  return failures;
}

/**
 * Fill in the pull request each shown session delivered. The github `/pull/N` URL that
 * deliver.js prints into session.log wins. memory.md's own URL or "PR #N" counts only when the
 * log names none, because a debrief may mention some other pull request in passing. This runs
 * one `git grep -o` per chunk of rows and never `git show`s a whole log.
 */
async function attachPulls(dir, rows) {
  const fromLog = new Map();
  const failures = await grepChunks(
    dir,
    rows.map((r) => r.commit),
    ['-a', '-o', '-E', '-e', PULL_URL],
    ['session.log'],
    (line) => {
      const m = line.match(/^([0-9a-f]{40}):session\.log:(.*\/pull\/(\d+))$/);
      if (m) fromLog.set(m[1], { number: Number(m[3]), url: m[2] }); // the last one in the log wins
    }
  );
  for (const r of rows) {
    r.pr = fromLog.get(r.commit) || r.memoryPr || null;
    delete r.memoryPr;
  }
  return failures;
}

/** Every archive commit older than `before` — `{commit, at}` newest first. */
async function archiveCommits(dir, before) {
  const out = await ok(git(dir, ['log', `--glob=${GLOB}`, '--format=%H%x00%ct']));
  return (out || '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [commit, ct] = l.split('\0');
      return { commit, at: Number(ct) * 1000 };
    })
    .filter((c) => c.at < before);
}

/** What one archive holds, for the line that says which archive was searched. */
export async function describeArchive(dir, before = Date.now()) {
  const refs = await ok(git(dir, ['for-each-ref', '--format=%(refname:strip=3)', REF_PREFIX]));
  const names = (refs || '').split('\n').filter(Boolean);
  const commits = await archiveCommits(dir, before);
  const ats = commits.map((c) => c.at);
  return {
    refs: names.length,
    names: new Set(names),
    sessions: commits.length,
    oldest: ats.length ? Math.min(...ats) : null,
    newest: ats.length ? Math.max(...ats) : null,
  };
}

/**
 * The archived sessions of a bead, its parent, its siblings and its children, written
 * before `before`. Ordered self first, then parent, siblings, children; within a bead,
 * oldest attempt first and numbered.
 *
 * The brief tells every worker to run this, and a child of a wide epic can have hundreds of
 * siblings, so the lookup is bounded. It runs one `git log` over all the family's refs and one
 * `cat-file --batch`, and shows at most `limit` sibling and child sessions, the newest ones.
 * The bead's own sessions and its parent's are always shown in full. `omitted` counts the rest.
 */
export async function sessionsOfBead(dir, id, { before = Date.now(), names = null, limit = 12 } = {}) {
  if (!names) names = (await describeArchive(dir, before)).names;
  const wanted = [...names].filter((n) => relation(id, n));
  if (!wanted.length) return { sessions: [], omitted: 0, failures: [] };
  const log = await ok(git(dir, ['log', '--source', '--format=%H%x00%ct%x00%S', ...wanted.map((b) => `${REF_PREFIX}/${b}`)]));
  const commits = (log || '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [commit, ct, src] = l.split('\0');
      return { commit, at: Number(ct) * 1000, bead: String(src || '').replace(`${REF_PREFIX}/`, '') };
    })
    .filter((c) => c.at < before);
  const perBead = new Map();
  for (const s of await readSessions(dir, commits)) {
    if (!perBead.has(s.bead)) perBead.set(s.bead, []);
    perBead.get(s.bead).push(s);
  }
  const rows = [];
  for (const [bead, list] of perBead) {
    const rel = relation(id, bead);
    if (!rel) continue;
    list.sort((a, b) => a.at - b.at);
    list.forEach((s, i) => rows.push({ ...s, relation: rel, attempt: i + 1, attempts: list.length }));
  }
  const close = rows.filter((r) => r.relation === 'self' || r.relation === 'parent');
  const far = rows.filter((r) => r.relation !== 'self' && r.relation !== 'parent').sort((a, b) => b.at - a.at);
  const shown = [...close, ...far.slice(0, limit)];
  const failures = await attachPulls(dir, shown);
  const byBead = (a, b) =>
    RELATION_ORDER[a.relation] - RELATION_ORDER[b.relation] ||
    a.bead.localeCompare(b.bead, 'en', { numeric: true }) ||
    a.attempt - b.attempt;
  return { sessions: shown.sort(byBead), omitted: Math.max(0, far.length - limit), failures };
}

/**
 * `git grep` for one pattern kind across the commits; returns `{hits, failures}`, where hits
 * maps commit → first hit. `--max-count=1` stops at the first matching line of each file, so
 * a common word costs at most two lines per session, not every line it appears on.
 */
async function grepCommits(dir, commits, patterns, { fixed }) {
  const hits = new Map();
  const args = ['-I', '-i', '-n', '--max-count=1', fixed ? '-F' : '-E', ...patterns.flatMap((p) => ['-e', p])];
  const failures = await grepChunks(dir, commits.map((c) => c.commit), args, ['session.log', 'memory.md'], (line) => {
    {
      const m = line.match(/^([0-9a-f]{40}):(session\.log|memory\.md):(\d+):(.*)$/);
      if (!m) return;
      // memory.md is the session's own conclusion; prefer it as the quoted line.
      const prior = hits.get(m[1]);
      if (!prior || (m[2] === 'memory.md' && prior.file !== 'memory.md')) {
        hits.set(m[1], { file: m[2], line: Number(m[3]), text: m[4].replace(/[^\x20-\x7e\u00a0-\uffff]/g, ' ').trim().slice(0, 240) });
      }
    }
  });
  return { hits, failures };
}

/**
 * The ERE `git grep -E` uses to find `id` itself in a session's text. Neither side may touch
 * another id character, '.' included: `bc-zjab` does not match inside `bc-zjab.10` or
 * `bc-zjab.1.3`, and `bc-zjab.1` not inside `bc-zjab.12`. A '.' right after the id still
 * counts when what follows it is not an id character (or the line ends), so `bc-zjab.` closing
 * a sentence is a hit.
 */
export function exactIdPattern(id) {
  return `(^|[^A-Za-z0-9_.-])${escapeRe(id)}($|[^A-Za-z0-9_.-]|\\.($|[^A-Za-z0-9_-]))`;
}

/**
 * Free-word search. Bead ids among the words rank first (the bead's own sessions, then its family's, then
 * sessions whose text names the id or the family prefix), then prose; ties go to more distinct words, then to the newer session.
 */
export async function grepSessions(dir, words, { before = Date.now(), limit = 12, names = null } = {}) {
  if (!names) names = (await describeArchive(dir, before)).names;
  const ids = words.filter((w) => looksLikeBead(w) && (/\d/.test(w) || names.has(w)));
  const prose = words.filter((w) => !ids.includes(w));
  const commits = await archiveCommits(dir, before);
  if (!commits.length) return { rows: [], total: 0, failures: [] };

  const idPatterns = ids.map(exactIdPattern);
  const familyPatterns = ids.map((id) => `(^|[^A-Za-z0-9_.-])${escapeRe(parentOf(id) || id)}\\.[0-9]`);
  const failures = [];
  const search = async (patterns, fixed) => {
    if (!patterns.length) return new Map();
    const r = await grepCommits(dir, commits, patterns, { fixed });
    failures.push(...r.failures);
    return r.hits;
  };
  const idHits = await search(idPatterns, false);
  const famHits = await search(familyPatterns, false);
  const wordHits = new Map();
  for (const w of prose) wordHits.set(w, await search([w], true));

  const touched = new Set([...idHits.keys(), ...famHits.keys(), ...[...wordHits.values()].flatMap((m) => [...m.keys()])]);
  const at = new Map(commits.map((c) => [c.commit, c.at]));
  const sessions = await readSessions(dir, [...touched].map((commit) => ({ commit, at: at.get(commit), bead: null })));
  const rows = sessions.map((s) => {
    const rel = ids.map((id) => relation(id, s.bead)).filter(Boolean);
    // 0: the session is of a bead you named. 1: of its parent, sibling or child. 2: its text
    // names the id or the family prefix. 3: prose only.
    const matchedWords = prose.filter((w) => wordHits.get(w).has(s.commit));
    const tier = rel.includes('self') ? 0 : rel.length ? 1 : idHits.has(s.commit) || famHits.has(s.commit) ? 2 : 3;
    const hit = idHits.get(s.commit) || famHits.get(s.commit) || prose.map((w) => wordHits.get(w).get(s.commit)).find(Boolean) || null;
    return { ...s, tier, matchedWords, hit };
  });
  rows.sort((a, b) => a.tier - b.tier || b.matchedWords.length - a.matchedWords.length || b.at - a.at);
  const shown = rows.slice(0, limit);
  failures.push(...(await attachPulls(dir, shown)));
  return { rows: shown, total: rows.length, failures };
}

// ── other hosts ───────────────────────────────────────────────────────────

const cacheRoot = () => path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'beadcause', 'session-archive');

/**
 * Resolve `--from`: a local repo path is read in place; `host` or `host:path` is fetched
 * (just the session refs) into a cache bare repo and read from there. A host given
 * without a path is assumed to keep its checkout at the same place under its home
 * directory as this one does here.
 */
export async function openArchive(spec, { fetch = true } = {}) {
  if (!spec) {
    const dir = await mainCheckout(process.cwd());
    return { dir, label: `${os.hostname()} (this machine)`, note: null };
  }
  if (fs.existsSync(spec)) return { dir: path.resolve(spec), label: path.resolve(spec), note: null };
  const [host, ...rest] = spec.split(':');
  const here = await mainCheckout(process.cwd());
  const remotePath = rest.join(':') || path.relative(os.homedir(), here);
  const dir = path.join(cacheRoot(), `${host.replace(/[^\w.-]/g, '_')}.git`);
  let note = null;
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    await git(dir, ['init', '--bare', '-q']);
  }
  if (fetch) {
    try {
      await git(dir, ['fetch', '-q', `${host}:${remotePath}`, `+${GLOB}:${GLOB}`], { timeout: 180000 });
    } catch (e) {
      const have = await ok(git(dir, ['for-each-ref', '--count=1', REF_PREFIX]));
      if (!have) throw new Error(`could not read ${host}'s session archive (${e.message}) and there is no cached copy`);
      note = `could not refresh ${host}'s archive (${e.message}); this is the copy cached by an earlier fetch`;
    }
  }
  return { dir, label: host, note };
}

// ── printing ──────────────────────────────────────────────────────────────

const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '?');
const stamp = (ms) => (ms ? new Date(ms).toISOString().replace(/:\d\d\.\d+Z$/, 'Z') : '?');

export function renderHeader(label, info, before, note) {
  const span = info.sessions ? `${info.sessions} archived sessions, ${day(info.oldest)} … ${day(info.newest)}` : 'no archived sessions';
  const lines = [`archive searched: ${label} — ${info.refs} refs, ${span}; written before ${stamp(before)}`];
  if (note) lines.push(`  ! ${note}`);
  return lines;
}

/** A failed `git grep` batch is reported, never passed off as "no hits". */
export function renderFailures(failures = []) {
  if (!failures.length) return [];
  const n = failures.reduce((t, f) => t + f.commits, 0);
  return [`  ! git grep failed on ${failures.length} batch${failures.length > 1 ? 'es' : ''} (${n} sessions), so results may be missing: ${failures[0].reason}`];
}

/**
 * The command that prints a session's whole log. Without `--from` the archive is this
 * checkout's, which every worktree shares. A `--from` archive is another repo (often the
 * cache bare repo), so the line names it with `-C` or the commit would not be found.
 */
export function readItLine(commit, gitDir = null) {
  const quoted = gitDir && (/^[\w./~-]+$/.test(gitDir) ? gitDir : `'${gitDir.replace(/'/g, `'\\''`)}'`);
  return `  read it: git${quoted ? ` -C ${quoted}` : ''} cat-file -p ${commit.slice(0, 12)}:session.log`;
}

export function renderSession(s, { withRelation = true, gitDir = null } = {}) {
  const lines = [];
  const rel = withRelation && s.relation && s.relation !== 'self' ? ` (${s.relation})` : '';
  const attempt = s.attempts > 1 ? ` · attempt ${s.attempt} of ${s.attempts}` : '';
  lines.push(`${s.bead}${rel}${attempt} · ${s.outcome} · ${stamp(s.at)}`);
  if (s.title) lines.push(`  ${s.title}`);
  lines.push(`  branch:  ${s.branch || '(none)'}`);
  const shown = s.commits.slice(0, 8).map((c) => c.slice(0, 8));
  lines.push(`  commits: ${s.commits.length ? `${s.commits.length} — ${shown.join(' ')}${s.commits.length > 8 ? ' …' : ''}` : 'none'}`);
  lines.push(`  PR:      ${s.pr ? `#${s.pr.number}${s.pr.url ? ` ${s.pr.url}` : ''}` : '(none named in its log)'}`);
  const mem = s.memoryHead ? s.memoryHead.replace(/\s+/g, ' ') : '(no memory.md — it left no debrief)';
  lines.push(`  memory:  ${mem}`);
  lines.push(readItLine(s.commit, gitDir));
  return lines;
}

export function renderGrepRow(s, { gitDir = null } = {}) {
  const tier = ['bead', 'family', 'mentions id', 'words'][s.tier];
  const lines = [`[${tier}] ${s.bead} · ${s.outcome} · ${stamp(s.at)} · ${s.branch || 'no branch'}${s.pr ? ` · PR #${s.pr.number}` : ''}`];
  if (s.title) lines.push(`  ${s.title}`);
  if (s.hit) lines.push(`  ${s.hit.file}:${s.hit.line}: ${s.hit.text}`);
  lines.push(readItLine(s.commit, gitDir));
  return lines;
}

// ── the command ───────────────────────────────────────────────────────────

export const ARCHIVE_USAGE = `Archive search:
  b7e-sessions <bead-id>                 the archived sessions of that bead, its parent and siblings
       b7e-sessions grep <words...>            search every archived session.log / memory.md
       options: [--from <host[:path]>]...  [--before <iso time>]  [--limit N]  [--no-fetch]  [--json]

Searches the raw session archive (refs/beadcause/sessions/*) — what earlier sessions did, said and
left unfinished. Bead ids rank above prose; only archives written before --before (default: now)
count. A bead lookup shows at most --limit sibling and child sessions; the bead's own and its
parent's are always shown. The archive is per machine: --from names another host to read instead
(e.g. --from laptop), whose session refs are fetched into a cache first; without it, this
machine's is read. The output says which archives were searched, and says so when a git grep
failed. No models; plain git.`;

/** Parse argv for the archive modes. Returns null when it is not one (the table is). */
export function parseArgs(argv) {
  const opts = { from: [], before: Date.now(), limit: 12, fetch: true, json: false, grep: false, words: [] };
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    if (a === '--from') opts.from.push(rest.shift());
    else if (a === '--before') {
      const t = Date.parse(rest.shift());
      if (!Number.isFinite(t)) throw new Error('--before needs an ISO time, e.g. 2026-08-18T16:32:00Z');
      opts.before = t;
    } else if (a === '--limit') opts.limit = Math.max(1, Number(rest.shift()) || 12);
    else if (a === '--no-fetch') opts.fetch = false;
    else if (a === '--json') opts.json = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.words.push(a);
  }
  // An explicit `grep` verb always means a text search, even of one bead-shaped word
  // (`grep stuck-sync`, `grep bc-y3qk.4`) — only a bare word may become a bead lookup.
  if (opts.words[0] === 'grep') {
    opts.words.shift();
    opts.grep = true;
  }
  opts.words = opts.words.flatMap((w) => w.split(/\s+/)).filter(Boolean);
  if (opts.from.some((f) => !f)) throw new Error('--from needs a host');
  return opts;
}

/** Is this argv an archive query rather than the live-session table? */
export const isArchiveQuery = (argv) => argv.some((a) => !a.startsWith('-')) && !argv.includes('--watch');

export async function runArchive(argv, { out = (s) => console.log(s) } = {}) {
  const opts = parseArgs(argv);
  if (!opts.words.length) throw new Error('name a bead id or some words to search for');
  const specs = opts.from.length ? opts.from : [null];
  const sections = [];
  for (const spec of specs) {
    const archive = await openArchive(spec, { fetch: opts.fetch });
    const info = await describeArchive(archive.dir, opts.before);
    const bead = !opts.grep && opts.words.length === 1 && looksLikeBead(opts.words[0]) ? opts.words[0] : null;
    const section = { label: archive.label, note: archive.note, info, gitDir: spec ? archive.dir : null };
    if (bead) Object.assign(section, await sessionsOfBead(archive.dir, bead, { before: opts.before, names: info.names, limit: opts.limit }));
    else Object.assign(section, await grepSessions(archive.dir, opts.words, { before: opts.before, limit: opts.limit, names: info.names }));
    section.mode = bead ? 'bead' : 'grep';
    sections.push(section);
  }
  if (opts.json) {
    out(JSON.stringify({ before: new Date(opts.before).toISOString(), query: opts.words, archives: sections.map(({ info, ...s }) => ({ ...s, refs: info.refs, sessionsInArchive: info.sessions, oldest: info.oldest, newest: info.newest })) }, null, 2));
    return 0;
  }
  for (const s of sections) {
    for (const l of renderHeader(s.label, s.info, opts.before, s.note)) out(l);
    for (const l of renderFailures(s.failures)) out(l);
    out('');
    if (s.mode === 'bead') {
      if (!s.sessions.length) out(`  no archived session of ${opts.words[0]}, its parent, siblings or children in this archive.`);
      for (const sess of s.sessions) {
        for (const l of renderSession(sess, { gitDir: s.gitDir })) out(l);
        out('');
      }
      if (s.omitted) out(`  … ${s.omitted} older sibling or child sessions not shown (raise --limit)`);
    } else {
      if (!s.rows.length) out(`  nothing in this archive matches: ${opts.words.join(' ')}`);
      for (const r of s.rows) {
        for (const l of renderGrepRow(r, { gitDir: s.gitDir })) out(l);
        out('');
      }
      if (s.total > s.rows.length) out(`  … ${s.total - s.rows.length} more matches (raise --limit)`);
    }
  }
  if (!opts.from.length) out('Only this machine\'s archive was searched; another host\'s is not (add --from <host>, e.g. --from laptop).');
  return 0;
}
