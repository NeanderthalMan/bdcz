/**
 * The learning stores travel between hosts — and Northwind's never leave the laptop.
 *
 * bc-ip8t0.1 measured what moving the personal daemon to studio on 2026-11-17 cost: every
 * `refs/beadcause/*` store stayed on the machine that wrote it. Studio held 70 session
 * archives against the laptop's 1,172, 11 staged debriefs against 323, 21 worker notes
 * against 1,226, and an audit ledger restarted from zero — so a studio worker's
 * `b7e-context` drew on about 2% of what earlier sessions had learned, and bc-ip8t0.3's
 * outcome rollup read every week before 2026-11-18 as missing. Nothing was on origin, and
 * nothing should be: Adam's answer on bc-ip8t0.1 was "cl- workspace content must never
 * leave the laptop … replicate only non-cl- records to studio over tailnet ssh; never push
 * refs/beadcause/* to origin". This file is that answer built (bc-ip8t0.35).
 *
 * ## The hub, and where every family lives
 *
 * One bare repository on a host Adam owns, reached over the tailnet — `stores.hub` in the
 * config, an ssh URL (`ssh://studio/home/…/stores.git`, `studio:stores.git`) or, on the
 * hub host itself, a plain path. Every host fetches from it and pushes to it, so a new
 * host starts with everything the first time it syncs. Each checkout is a namespace on
 * the hub, keyed by its workspace (lib/repos.js's unit key, the same on every host):
 *
 *     refs/beadcause/sessions/bc-1  (in the beadcause checkout)
 *       ⇄  refs/stores/beadcause/sessions/bc-1  (on the hub)
 *
 * **Replicated** (`FAMILIES`): the session archives, staged debriefs, agent notes and their
 * archive, the audit ledger, the curator's ledger, and the derived outcome rollups and
 * skill checks — acceptance 1 of bc-ip8t0.1, plus `outcomes/*` which bc-ip8t0.35 adds.
 *
 * **Projected** (`PROJECTED`, bc-ip8t0.51): the *mixed chains* — `refs/beadcause/agentlogs`,
 * one chain for every workspace the daemon serves, and `refs/beadcause/memory` and `bus/*` in
 * the common repo. A chain whose history holds a cl- record cannot be pushed anywhere
 * without that record going with it, so none of them is pushed. Instead the hub keeps a
 * chain of its own per store, built only from the records that may travel, and each host
 * reads the other's records off it and appends them to its own chain. See "The mixed
 * chains" below.
 *
 * **Kept on the host that wrote them** (`STAYS_HOME`), each for a stated reason.
 *
 * ## The cl- boundary, in three layers, each of which fails closed
 *
 * 1. **Which checkouts.** A workspace whose bead prefix is in `NEVER_LEAVES` (or that is
 *    named in `stores.keepLocal`) is never synced — and neither is any checkout that is
 *    *also* one of its checkouts. A workspace whose prefix cannot be read is skipped too:
 *    "I could not tell" is not "it is not Northwind".
 * 2. **Which refs.** Inside a synced checkout, a per-bead ref (`sessions/<bead>`,
 *    `debrief/<bead>`) whose bead carries an excluded prefix is never pushed and never
 *    imported; a per-workspace ref (`outcomes/<ws>`) for an excluded workspace likewise.
 * 3. **Where to.** `hubProblem` refuses a hub on a public git host, over http(s), or equal
 *    to any remote the checkout already has — so the one way this file pushes cannot be
 *    pointed at origin, by typo or otherwise. Nothing here pushes to any other remote.
 *
 * ## Merging: three-way, per ref, per family
 *
 * A ref's local tip L, its hub tip H, and its *base* B — the hub tip this host last agreed
 * with, kept locally at `refs/storesync/<hub>/base/<key>/…`. Equal: nothing. One an ancestor of
 * the other: a fast-forward, either way. Absent on one side: the base tells a deletion
 * (a staged debrief consumed by an archive, `deletable`) from a ref the other side has
 * never seen. Diverged: the family's own merge, which always produces a commit on top of
 * H, so every push is a fast-forward guarded by `--force-with-lease` — a second host
 * racing this one loses the lease, changes nothing, and is merged on the next tick.
 *
 * - `replay` (sessions): each session commit's tree is a whole snapshot, so the local-only
 *   commits are re-committed on top of the hub's, keeping message, author and dates. A
 *   merge commit would read as one more session to everything that walks the chain.
 * - `entries` (debriefs): the union of the entries by (at, agent, text).
 * - `notes`: per key, three-way against the merge base; both changed, the newer `at` wins.
 * - `ledger` (audits, curator): the cumulative `state.json` merged field by field — sets
 *   unioned, `runs` counted as L + H − base.
 * - `newest` (the derived rollups): the newer tree. The next recompute rebuilds it anyway.
 *
 * ## The mixed chains: projected, never pushed
 *
 * The hub chain of a mixed store is written here, commit by commit, with only the hub's own
 * tip as a parent and only cleared records in its trees and messages — so what a push sends
 * is exactly those records and nothing reachable from the local chain. Coming back, the
 * hub's records that this host lacks are appended to the local chain as new commits. A
 * record's identity is what it says, never which commit holds it, so a record that went out
 * and came back is recognised and not written twice.
 *
 * - `agentlogs`: a `run` record travels when its workspace is one this host serves and has
 *   cleared, and its bead (if any) carries a cleared prefix. Disposals never travel: they
 *   list bodies from every workspace, and a body on another host was never on this one to
 *   dispose of. An imported run carries `host`, the machine whose config dir holds its body,
 *   so lib/agentarchive.js's `runs()` reports it `present: false` and says where it is —
 *   the run happened, and its evidence is on that host, not lost.
 * - `memory`: per agent and key, the newer `at` wins, as two `remember`s on one host would.
 *   An entry travels when it carries a cleared `prefix` (lib/memory.js `writtenFor`); every
 *   entry written before bc-ip8t0.51, and every write made without a bead, has none and stays.
 * - `bus/<topic>`: a message travels on the same `prefix` rule, and lands on the other side
 *   with that side's next `seq`, so a reader's bookmark sees it as new.
 *
 * "Cleared" is stricter than "not excluded": the prefix must be one of a workspace this
 * host serves and could read the prefix of (`boundaryOf` → `cleared`). A prefix nobody
 * here can place is kept home, for the same reason an unreadable workspace is.
 *
 * ## Divergence fails loudly
 *
 * `checkStores` compares every replicated ref with the hub and counts what differs, and
 * reads the per-host heartbeats every sync leaves on the hub (`refs/storehosts/<host>`,
 * counts only, no content) to name a host that has stopped syncing. `b7e-stores --check`
 * exits 1 on either, and the daemon's sweep logs the first divergence and the recovery.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitInput, gitPipe, mainCheckout, mkTree, lsTree, ok, hashObject, readBlobs } from './gitref.js';
import { ensureRepo } from './commonrepo.js';

/** Bead/workspace prefixes whose content never leaves the host that wrote it (bc-ip8t0.1). */
export const NEVER_LEAVES = Object.freeze(['cl']);

/** Where a checkout's stores sit on the hub, per unit key. */
export const HUB_NS = 'refs/stores';
/**
 * The hub's refs as this checkout last fetched them, and the hub tip this host last agreed
 * with per ref — the base of every three-way decision. Both are namespaced by the hub's URL:
 * a base recorded against one hub, read against another, would make every staged debrief
 * the new hub has never seen look like one another host had consumed, and delete it here.
 */
const hubTag = (hub) => crypto.createHash('sha1').update(String(hub)).digest('hex').slice(0, 12);
export const trackNs = (hub) => `refs/storesync/${hubTag(hub)}/hub`;
export const baseNs = (hub) => `refs/storesync/${hubTag(hub)}/base`;
/** Each host's heartbeat on the hub: when it last synced and how many refs per family. */
export const HOSTS_NS = 'refs/storehosts';

const LOCAL_NS = 'refs/beadcause';

/** A host that has not synced for this long is reported by the check. A shut laptop over a weekend is not. */
export const STALE_HOST_MS = 7 * 24 * 3600 * 1000;

/** How often the daemon syncs, unless `stores.seconds` says otherwise. Floor: a minute. */
export const syncEveryMs = (cfg) => Math.max(60, Number(cfg?.stores?.seconds) || 900) * 1000;

/**
 * The replicated families. `rest` is the ref name after `refs/beadcause/`.
 * `per` says what the last path component names, which is what the exclusion reads.
 */
export const FAMILIES = Object.freeze([
  Object.freeze({ id: 'sessions', prefix: 'sessions/', per: 'bead', merge: 'replay' }),
  Object.freeze({ id: 'debriefs', prefix: 'debrief/', per: 'bead', merge: 'entries', deletable: true }),
  Object.freeze({ id: 'notes', prefix: 'agents/', per: 'agent', merge: 'notes' }),
  Object.freeze({ id: 'notes-archive', prefix: 'agents-archive/', per: 'agent', merge: 'notes' }),
  Object.freeze({ id: 'audits', exact: 'audits', merge: 'ledger', ledger: 'audits' }),
  Object.freeze({ id: 'curator', exact: 'curator', merge: 'ledger', ledger: 'curator' }),
  Object.freeze({ id: 'outcomes', prefix: 'outcomes/', per: 'workspace', merge: 'newest' }),
  Object.freeze({ id: 'skillchecks', prefix: 'skillchecks/', per: 'workspace', merge: 'newest' }),
]);

/** The mixed chains, which travel record by record rather than as refs (bc-ip8t0.51). */
export const PROJECTED = Object.freeze({
  agentlogs:
    "run records of a cleared workspace and bead travel onto a hub chain of their own; cl- runs, runs of an unplaced " +
    "workspace and every disposal stay home, and the bodies never travel — an imported run names the host that holds its body",
  memory:
    'entries tagged with a cleared bead prefix travel, newest per agent and key winning; untagged entries (everything ' +
    'written before bc-ip8t0.51, and any write made without a bead) stay home',
  bus: 'messages tagged with a cleared bead prefix travel, renumbered on arrival; untagged messages stay home',
});

/** Every other `refs/beadcause/*` family, and why it stays on the host that wrote it. */
export const STAYS_HOME = Object.freeze({
  foundations: 'the agent definitions are written by the install from its own checkout, not learned',
  'build-refusals': 'a per-host record of builds this host refused',
  'integrity-audits': "a per-host record of the merge queue's audits; the merge bead carries the same result to every host",
  requirements: 'derived from the tracker, which each host reads for itself',
  controls: 'derived from the tracker, which each host reads for itself',
});

/** The family a `refs/beadcause/<rest>` belongs to, or null. */
export function familyOf(rest) {
  const r = String(rest || '');
  for (const f of FAMILIES) {
    if (f.exact && r === f.exact) return f;
    if (f.prefix && r.startsWith(f.prefix) && r.length > f.prefix.length && !r.slice(f.prefix.length).includes('/')) return f;
  }
  return null;
}

/** A bead id's prefix: `cl-a1b2` → `cl`, `nbb-x.1` → `nbb`. */
export const beadPrefix = (bead) => String(bead || '').split('-')[0].toLowerCase();

/**
 * Whether `rest` may travel, given the boundary. `{ prefixes, workspaces }` are what never
 * leaves. A per-bead ref with no prefix at all is refused rather than guessed about.
 */
export function mayTravel(rest, boundary) {
  const f = familyOf(rest);
  if (!f) return false;
  if (!f.per || f.per === 'agent') return true;
  const leaf = String(rest).slice(f.prefix.length);
  if (f.per === 'bead') {
    if (!/^[a-z0-9]+-/i.test(leaf)) return false;
    return !boundary.prefixes.has(beadPrefix(leaf));
  }
  if (f.per === 'workspace') return !boundary.workspaces.has(leaf);
  return false;
}

/* ------------------------------------------------------------------ the boundary */

function readPrefix(beadsDir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(beadsDir, 'metadata.json'), 'utf8'));
    return String(meta?.dolt_database || '').trim().toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * What never leaves this host, from the config: `{ prefixes, workspaces, unknown }`.
 * `unknown` is every workspace whose prefix could not be read — skipped, never assumed.
 * `readPrefixOf` is injectable for tests.
 */
export function boundaryOf(cfg = {}, { readPrefixOf = readPrefix } = {}) {
  const prefixes = new Set([...NEVER_LEAVES, ...(cfg?.stores?.keepLocalPrefixes || []).map((p) => String(p).toLowerCase())]);
  const named = new Set((cfg?.stores?.keepLocal || []).map(String));
  const workspaces = new Set();
  const unknown = new Set();
  const seen = new Map();
  for (const ws of cfg.workspaces || []) {
    const p = ws?.dir ? readPrefixOf(ws.dir) : null;
    if (named.has(ws.name)) {
      workspaces.add(ws.name);
      if (p) prefixes.add(p);
    } else if (!p) unknown.add(ws.name);
    else if (prefixes.has(p)) workspaces.add(ws.name);
    else seen.set(ws.name, p);
  }
  for (const n of named) workspaces.add(n);
  // What a record in a mixed chain must name to travel: a workspace this host serves and
  // has placed, or that workspace's prefix. A prefix kept local by name above wins.
  const cleared = new Set();
  const clearedWs = new Set();
  for (const [n, p] of seen) {
    if (workspaces.has(n) || prefixes.has(p)) continue;
    cleared.add(p);
    clearedWs.add(n);
  }
  return { prefixes, workspaces, unknown, cleared, clearedWs };
}

/** Whether a bead prefix is one a mixed-chain record may travel under. */
export const prefixTravels = (prefix, boundary) => {
  const p = String(prefix || '').toLowerCase();
  return !!p && !!boundary?.cleared?.has(p) && !boundary.prefixes.has(p);
};

const looksLikeBead = (s) => /^[A-Za-z0-9]+-/.test(String(s || ''));

/**
 * Whether one agentlogs record may travel. Only a `run`, only of a cleared workspace, whose
 * key belongs to that workspace, and whose bead — named, or in the key — carries a cleared
 * prefix. Anything this cannot place stays home.
 */
export function runMayTravel(rec, boundary) {
  if (!rec || rec.type !== 'run' || !rec.id) return false;
  const ws = String(rec.workspace || '');
  if (!ws || !boundary?.clearedWs?.has(ws) || boundary.workspaces.has(ws) || boundary.unknown?.has(ws)) return false;
  const [kws, ...tail] = String(rec.key || '').split('/');
  if (kws !== ws) return false;
  const leaf = tail.join('/');
  if (looksLikeBead(leaf) && !prefixTravels(beadPrefix(leaf), boundary)) return false;
  if (rec.bead != null && !(looksLikeBead(rec.bead) && prefixTravels(beadPrefix(rec.bead), boundary))) return false;
  return true;
}

/** A bus topic whose very name points into a workspace that never leaves stays home whatever its messages say. */
export function topicMayTravel(topic, boundary) {
  const t = String(topic || '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(t)) return false;
  for (const p of boundary.prefixes) if (t === p || t.startsWith(`${p}-`)) return false;
  for (const w of boundary.workspaces) if (t.includes(String(w).toLowerCase())) return false;
  return true;
}

const PUBLIC_HOSTS = /(^|[@/.])(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|sr\.ht)([:/]|$)/i;

/**
 * Why `hub` must not be pushed to from this checkout, or '' when it may. `remotes` is every
 * URL the checkout's own remotes carry — the hub is never one of them.
 */
export function hubProblem(hub, remotes = []) {
  const h = String(hub || '').trim();
  if (!h) return 'no hub configured (stores.hub)';
  if (/^https?:\/\//i.test(h) || /^git:\/\//i.test(h)) return `the hub must be reached over ssh or be a local path, not ${h.split(':')[0]}`;
  if (PUBLIC_HOSTS.test(h)) return `refusing a hub on a public git host (${h}) — the learning stores never go to origin`;
  const norm = (u) => String(u).trim().replace(/\/+$/, '').replace(/\.git$/, '');
  if (remotes.some((r) => r && norm(r) === norm(h))) return `refusing a hub that is one of this checkout's own remotes (${h})`;
  return '';
}

/** A hub that is a local path, which `--init` may create. */
export const isLocalHub = (hub) => path.isAbsolute(String(hub || ''));

/* ------------------------------------------------------------------------ git */

/** git with stdin, env and the exit code — push needs its stdout when it fails. */
function run(cwd, args, { input = '', env = null, timeout = 300000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('git', ['-c', 'user.name=beadcause', '-c', 'user.email=beadcause@localhost', ...args], {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err.message) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
    // A child that exits before reading its stdin (rev-parse, a refused push) must not take
    // the process down with an EPIPE: its exit code is the answer.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function refsUnder(cwd, ns) {
  const out = await ok(git(cwd, ['for-each-ref', '--format=%(objectname) %(refname)', `${ns}/`]));
  const map = new Map();
  for (const line of String(out || '').split('\n')) {
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    map.set(line.slice(sp + 1).slice(ns.length + 1), line.slice(0, sp));
  }
  return map;
}

const isAncestor = async (cwd, a, b) => (await run(cwd, ['merge-base', '--is-ancestor', a, b])).code === 0;

async function mergeBase(cwd, a, b) {
  const r = await run(cwd, ['merge-base', a, b]);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

async function commitDate(cwd, sha) {
  return Number((await git(cwd, ['log', '-1', '--format=%ct', sha])).trim()) || 0;
}

async function fileAt(cwd, sha, file) {
  if (!sha) return null;
  return await ok(git(cwd, ['cat-file', '-p', `${sha}:${file}`]));
}

async function jsonAt(cwd, sha, file) {
  const raw = await fileAt(cwd, sha, file);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function mergeCommit(cwd, tree, parents, message) {
  return (await git(cwd, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message])).trim();
}

const blob = (obj) => Buffer.from(JSON.stringify(obj, null, 2) + '\n');

/** Replace (or add) root files in `sha`'s tree; every other entry kept. */
async function treeWith(cwd, sha, files) {
  const rows = (await lsTree(cwd, sha)).filter((r) => !(r.name in files));
  for (const [name, buf] of Object.entries(files)) rows.push({ mode: '100644', type: 'blob', sha: await hashObject(cwd, buf), name });
  return mkTree(cwd, rows);
}

/* --------------------------------------------------------------------- merges */

/** Sessions: the local-only commits re-committed on top of the hub's tip, dates and authors kept. */
async function mergeReplay(cwd, L, H) {
  const list = (await git(cwd, ['rev-list', '--reverse', '--topo-order', `${H}..${L}`])).split('\n').filter(Boolean);
  let tip = H;
  for (const c of list) {
    const raw = await gitInput(cwd, ['cat-file', 'commit', c], '');
    const cut = raw.indexOf('\n\n');
    const header = raw.slice(0, cut);
    const message = raw.slice(cut + 2);
    const tree = /^tree ([0-9a-f]+)$/m.exec(header)[1];
    const who = (kind) => /^(.*) <(.*)> (\d+ [+-]\d{4})$/.exec((new RegExp(`^${kind} (.*)$`, 'm').exec(header) || [])[1] || '');
    const a = who('author');
    const k = who('committer');
    const env = {};
    if (a) Object.assign(env, { GIT_AUTHOR_NAME: a[1], GIT_AUTHOR_EMAIL: a[2], GIT_AUTHOR_DATE: a[3] });
    if (k) Object.assign(env, { GIT_COMMITTER_NAME: k[1], GIT_COMMITTER_EMAIL: k[2], GIT_COMMITTER_DATE: k[3] });
    const r = await run(cwd, ['commit-tree', tree, '-p', tip, '-F', '-'], { input: message, env });
    if (r.code !== 0) throw new Error(`replaying ${c.slice(0, 12)}: ${r.stderr.trim()}`);
    tip = r.stdout.trim();
  }
  return tip;
}

/** Debriefs: the union of both sides' entries. */
async function mergeEntries(cwd, L, H, rest) {
  const [l, h] = await Promise.all([jsonAt(cwd, L, 'debrief.json'), jsonAt(cwd, H, 'debrief.json')]);
  const seen = new Map();
  for (const e of [...(h?.entries || []), ...(l?.entries || [])]) seen.set(`${e.at}\0${e.agent}\0${e.text}`, e);
  const entries = [...seen.values()].sort((x, y) => String(x.at).localeCompare(String(y.at)));
  const bead = l?.bead || h?.bead || rest.split('/').pop();
  const tree = await treeWith(cwd, H, { 'debrief.json': blob({ ...(h || {}), ...(l || {}), bead, entries }) });
  return mergeCommit(cwd, tree, [H, L], `debrief ${bead}: merged across hosts (${entries.length} entries)`);
}

async function notesSide(cwd, sha) {
  if (!sha) return { index: null, files: new Map() };
  const index = await jsonAt(cwd, sha, 'index.json');
  const files = new Map((await lsTree(cwd, `${sha}:notes`)).filter((r) => r.type === 'blob').map((r) => [r.name.replace(/\.json$/, ''), r.sha]));
  return { index, files };
}

/** Notes: three-way per key against the merge base; both changed, the newer `at` wins. */
async function mergeNotes(cwd, L, H) {
  const B = await mergeBase(cwd, L, H);
  const [l, h, b] = await Promise.all([notesSide(cwd, L), notesSide(cwd, H), notesSide(cwd, B)]);
  if (!l.index?.notes || !h.index?.notes) return mergeNewest(cwd, L, H, 'notes');
  const keys = new Set([...Object.keys(l.index.notes), ...Object.keys(h.index.notes), ...l.files.keys(), ...h.files.keys()]);
  const val = (side, k) => JSON.stringify([side.index?.notes?.[k] ?? null, side.files.get(k) ?? null]);
  const notes = {};
  const rows = [];
  for (const k of [...keys].sort()) {
    const [lv, hv, bv] = [val(l, k), val(h, k), val(b, k)];
    let pick;
    if (lv === hv || hv === bv) pick = l;
    else if (lv === bv) pick = h;
    else {
      // Both changed. A deletion on one side loses to an edit on the other: nothing here
      // drops an agent's writing because another host tidied a different version of it.
      const la = Date.parse(l.index.notes[k]?.at || '') || -1;
      const ha = Date.parse(h.index.notes[k]?.at || '') || -1;
      pick = la >= ha ? l : h;
    }
    const entry = pick.index.notes[k];
    const file = pick.files.get(k);
    if (entry) notes[k] = entry;
    if (file) rows.push({ mode: '100644', type: 'blob', sha: file, name: `${k}.json` });
  }
  const notesTree = await mkTree(cwd, rows);
  const newer = (await commitDate(cwd, L)) >= (await commitDate(cwd, H)) ? L : H;
  const top = (await lsTree(cwd, newer)).filter((r) => r.name !== 'notes' && r.name !== 'index.json');
  top.push({ mode: '040000', type: 'tree', sha: notesTree, name: 'notes' });
  top.push({ mode: '100644', type: 'blob', sha: await hashObject(cwd, blob({ ...h.index, ...l.index, notes })), name: 'index.json' });
  const tree = await mkTree(cwd, top);
  return mergeCommit(cwd, tree, [H, L], `notes: merged across hosts (${Object.keys(notes).length} notes)`);
}

const union = (lists, keyOf) => {
  const seen = new Map();
  for (const x of lists.flat()) if (x != null) seen.set(keyOf(x), x);
  return [...seen.values()];
};
const runs = (l, h, b) => Math.max(l || 0, h || 0, (l || 0) + (h || 0) - (b || 0));
const later = (...ats) => ats.filter(Boolean).sort().at(-1) || null;

/** The audit ledger's and the curator's cumulative state, merged. Exported for its tests. */
export function mergeLedgerState(kind, l = {}, h = {}, b = {}) {
  l = l || {};
  h = h || {};
  b = b || {};
  if (kind === 'audits') {
    const audited = union([h.audited || [], l.audited || []], String).slice(-2000);
    return {
      ...h,
      ...l,
      audited,
      candidates: union([h.candidates || [], l.candidates || []], (c) => `${c.slug}\0${c.bead}`),
      misses: union([h.misses || [], l.misses || []], (m) => JSON.stringify(m)),
      missBeads: union([h.missBeads || [], l.missBeads || []], (m) => JSON.stringify(m)),
      runs: runs(l.runs, h.runs, b.runs),
      at: later(l.at, h.at),
    };
  }
  const looked = { ...(h.looked || {}) };
  for (const [id, at] of Object.entries(l.looked || {})) looked[id] = later(at, looked[id]);
  return {
    ...h,
    ...l,
    promoted: { ...(h.promoted || {}), ...(l.promoted || {}) },
    looked,
    runs: runs(l.runs, h.runs, b.runs),
    at: later(l.at, h.at),
  };
}

async function mergeLedger(cwd, L, H, kind) {
  const B = await mergeBase(cwd, L, H);
  const [l, h, b] = await Promise.all([jsonAt(cwd, L, 'state.json'), jsonAt(cwd, H, 'state.json'), jsonAt(cwd, B, 'state.json')]);
  const state = mergeLedgerState(kind, l, h, b);
  const newer = (await commitDate(cwd, L)) >= (await commitDate(cwd, H)) ? L : H;
  const tree = await treeWith(cwd, newer, { 'state.json': blob(state) });
  return mergeCommit(cwd, tree, [H, L], `${kind}: ledgers merged across hosts (${state.runs} runs)`);
}

/** The newer tip's tree, both histories kept. */
async function mergeNewest(cwd, L, H, what) {
  const newer = (await commitDate(cwd, L)) >= (await commitDate(cwd, H)) ? L : H;
  const tree = (await git(cwd, ['rev-parse', `${newer}^{tree}`])).trim();
  return mergeCommit(cwd, tree, [H, L], `${what}: the newer of two hosts' copies`);
}

async function mergeFamily(cwd, fam, L, H, rest) {
  if (fam.merge === 'replay') return mergeReplay(cwd, L, H);
  if (fam.merge === 'entries') return mergeEntries(cwd, L, H, rest);
  if (fam.merge === 'notes') return mergeNotes(cwd, L, H);
  if (fam.merge === 'ledger') return mergeLedger(cwd, L, H, fam.ledger);
  return mergeNewest(cwd, L, H, rest);
}

/* ---------------------------------------------------------------- one checkout */

async function remotesOf(cwd) {
  const out = await ok(git(cwd, ['remote', '-v']));
  return [...new Set(String(out || '').split('\n').map((l) => l.split(/\s+/)[1]).filter(Boolean))];
}

async function fetchHub(cwd, hub, key) {
  const r = await run(cwd, ['fetch', '--no-tags', '--prune', '--quiet', hub, `+${HUB_NS}/${key}/*:${trackNs(hub)}/${key}/*`]);
  if (r.code !== 0) return (r.stderr.trim().split('\n').filter(Boolean).pop() || `git fetch exited ${r.code}`).slice(0, 300);
  return '';
}

const PUSH_BATCH = 150;

/** Push `moves` ([{rest, to, expect}], `to` null to delete) with a lease each; the set that landed. */
async function pushMoves(cwd, hub, key, moves) {
  const landed = new Set();
  const errors = [];
  for (let i = 0; i < moves.length; i += PUSH_BATCH) {
    const batch = moves.slice(i, i + PUSH_BATCH);
    const args = ['push', '--porcelain', '--no-verify', hub];
    for (const m of batch) args.push(`--force-with-lease=${HUB_NS}/${key}/${m.rest}:${m.expect || ''}`);
    for (const m of batch) args.push(`${m.to || ''}:${HUB_NS}/${key}/${m.rest}`);
    const r = await run(cwd, args);
    for (const line of r.stdout.split('\n')) {
      const [flag, spec] = line.split('\t');
      if (!spec || !flag || flag === '!') continue;
      const dst = spec.split(':').pop();
      if (dst.startsWith(`${HUB_NS}/${key}/`)) landed.add(dst.slice(`${HUB_NS}/${key}/`.length));
    }
    if (r.code !== 0) errors.push((r.stderr.trim().split('\n').filter(Boolean).pop() || `git push exited ${r.code}`).slice(0, 300));
  }
  return { landed, errors };
}

/**
 * Plan what one ref needs. Pure over its inputs except for the ancestry and merge calls.
 * Returns `{ push?: {to, expect}, local?: {to, expect}, base }` or null for nothing to do.
 */
async function planRef(cwd, fam, rest, L, H, B) {
  if (L === H) return B === L ? null : { base: L };
  if (!L && H) {
    if (fam.deletable && B === H) return { push: { to: null, expect: H }, base: null, deletedHere: true };
    return { local: { to: H, expect: null }, base: H };
  }
  if (L && !H) {
    if (fam.deletable && B && B === L) return { local: { to: null, expect: L }, base: null };
    return { push: { to: L, expect: null }, base: L };
  }
  if (await isAncestor(cwd, H, L)) return { push: { to: L, expect: H }, base: L };
  if (await isAncestor(cwd, L, H)) return { local: { to: H, expect: L }, base: H };
  const M = await mergeFamily(cwd, fam, L, H, rest);
  return { push: { to: M, expect: H }, local: { to: M, expect: L }, base: M, merged: true };
}

/** Move a ref. `expect` undefined: unconditionally; null: only if it does not exist; a sha: only from it. */
async function setRef(cwd, ref, to, expect = undefined) {
  const zero = '0'.repeat(40);
  const old = expect === undefined ? [] : [expect || zero];
  const args = to ? ['update-ref', ref, to, ...old] : ['update-ref', '-d', ref, ...(expect ? [expect] : [])];
  return (await run(cwd, args)).code === 0;
}

/**
 * Sync one checkout with the hub. Never throws: `{ key, dir, problem }` when it could not,
 * otherwise counts — `pushed`, `pulled`, `merged`, `deleted`, `kept` (refs that stay here),
 * and `errors` for what a lease or a CAS refused (retried next tick).
 */
export async function syncCheckout({ dir, key, hub, boundary }) {
  const out = { key, dir, pushed: 0, pulled: 0, merged: 0, deleted: 0, kept: 0, errors: [], counts: {} };
  try {
    const cwd = await ok(mainCheckout(dir));
    // A workspace whose directory is not a git checkout holds no refs: nothing to sync, not a fault.
    if (!cwd) return { ...out, absent: true };
    out.dir = cwd;
    const problem = hubProblem(hub, await remotesOf(cwd));
    if (problem) return { ...out, problem };
    const fetchErr = await fetchHub(cwd, hub, key);
    if (fetchErr) return { ...out, problem: `could not fetch from the hub: ${fetchErr}` };
    const [local, track, recorded] = await Promise.all([
      refsUnder(cwd, LOCAL_NS),
      refsUnder(cwd, `${trackNs(hub)}/${key}`),
      refsUnder(cwd, `${baseNs(hub)}/${key}`),
    ]);
    // A hub with nothing at all for this checkout is a new (or reset) hub, not one from which
    // every store was deleted: what this host last agreed with it no longer means anything.
    const base = track.size ? recorded : new Map();
    const plans = [];
    for (const rest of new Set([...local.keys(), ...track.keys(), ...base.keys()])) {
      const fam = familyOf(rest);
      if (!fam) continue;
      if (!mayTravel(rest, boundary)) {
        if (local.has(rest)) out.kept++;
        continue;
      }
      try {
        const plan = await planRef(cwd, fam, rest, local.get(rest) || null, track.get(rest) || null, base.get(rest) || null);
        if (plan) plans.push({ rest, fam, ...plan });
      } catch (err) {
        out.errors.push(`${rest}: ${String(err.message || err).split('\n')[0]}`);
      }
    }
    const pushes = plans.filter((p) => p.push).map((p) => ({ rest: p.rest, ...p.push }));
    const { landed, errors } = pushes.length ? await pushMoves(cwd, hub, key, pushes) : { landed: new Set(), errors: [] };
    out.errors.push(...errors);
    for (const p of plans) {
      if (p.push && !landed.has(p.rest)) continue; // lost the lease: the next tick merges again
      if (p.local && !(await setRef(cwd, `${LOCAL_NS}/${p.rest}`, p.local.to, p.local.expect))) {
        out.errors.push(`${p.rest}: moved locally while syncing`);
        continue;
      }
      await setRef(cwd, `${baseNs(hub)}/${key}/${p.rest}`, p.base);
      if (p.push) {
        if (p.push.to) out.pushed++;
        else out.deleted++;
        // Keep the tracking ref honest so a check right after a sync agrees with it.
        await setRef(cwd, `${trackNs(hub)}/${key}/${p.rest}`, p.push.to);
      }
      if (p.local && !p.push) {
        if (p.local.to) out.pulled++;
        else out.deleted++;
      }
      if (p.merged) out.merged++;
    }
    try {
      fold(out, await projectAgentlogs(cwd, { hub, key, boundary }), AGENTLOGS);
    } catch (err) {
      out.errors.push(`${AGENTLOGS}: ${String(err.message || err).split('\n')[0]}`);
    }
    for (const rest of (await refsUnder(cwd, LOCAL_NS)).keys()) {
      const fam = familyOf(rest);
      if (fam && mayTravel(rest, boundary)) out.counts[fam.id] = (out.counts[fam.id] || 0) + 1;
    }
    return out;
  } catch (err) {
    return { ...out, problem: String(err?.message || err).split('\n')[0] };
  }
}

/**
 * Compare one checkout with the hub without changing anything but the tracking refs.
 * `{ key, dir, same, differ: [{rest, state}], problem }`; state is one of
 * `only-here`, `only-on-hub`, `ahead`, `behind`, `diverged`.
 */
export async function checkCheckout({ dir, key, hub, boundary }) {
  const out = { key, dir, same: 0, differ: [] };
  try {
    const cwd = await ok(mainCheckout(dir));
    // A workspace whose directory is not a git checkout holds no refs: nothing to sync, not a fault.
    if (!cwd) return { ...out, absent: true };
    out.dir = cwd;
    const problem = hubProblem(hub, await remotesOf(cwd));
    if (problem) return { ...out, problem };
    const fetchErr = await fetchHub(cwd, hub, key);
    if (fetchErr) return { ...out, problem: `could not fetch from the hub: ${fetchErr}` };
    const [local, track] = await Promise.all([refsUnder(cwd, LOCAL_NS), refsUnder(cwd, `${trackNs(hub)}/${key}`)]);
    for (const rest of new Set([...local.keys(), ...track.keys()])) {
      if (!familyOf(rest) || !mayTravel(rest, boundary)) continue;
      const L = local.get(rest);
      const H = track.get(rest);
      if (L === H) out.same++;
      else if (!H) out.differ.push({ rest, state: 'only-here' });
      else if (!L) out.differ.push({ rest, state: 'only-on-hub' });
      else if (await isAncestor(cwd, H, L)) out.differ.push({ rest, state: 'ahead' });
      else if (await isAncestor(cwd, L, H)) out.differ.push({ rest, state: 'behind' });
      else out.differ.push({ rest, state: 'diverged' });
    }
    const p = await projectAgentlogs(cwd, { hub, key, boundary, dry: true });
    if (p && (p.toHub || p.toLocal)) out.differ.push({ rest: AGENTLOGS, state: 'unsynced', toHub: p.toHub, toLocal: p.toLocal });
    else if (p) out.same++;
    return out;
  } catch (err) {
    return { ...out, problem: String(err?.message || err).split('\n')[0] };
  }
}

/* ---------------------------------------------------- the mixed chains, projected */

/** Where the common repo's projected chains sit on the hub: `memory`, `bus/<topic>`. */
export const SHARED_NS = 'refs/storeshared';
const sharedTrack = (hub) => `refs/storesync/${hubTag(hub)}/shared`;
/** What a sync of the common repo is called in its results and the heartbeat. */
export const COMMON_KEY = '(common)';
const AGENTLOGS = 'agentlogs';
const AGENT_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.json$/;

/** The blobs at `<commit>:<file>` for many commits in one process, in order; null where missing. */
async function filesAt(cwd, commits, file) {
  if (!commits.length) return [];
  const buf = await gitPipe(cwd, ['cat-file', '--batch'], commits.map((c) => `${c}:${file}`).join('\n') + '\n');
  const out = [];
  let at = 0;
  while (at < buf.length && out.length < commits.length) {
    const nl = buf.indexOf(0x0a, at);
    if (nl < 0) break;
    const header = buf.subarray(at, nl).toString('utf8').split(' ');
    at = nl + 1;
    if (header.length < 3 || header[header.length - 1] === 'missing') {
      out.push(null);
      continue;
    }
    const size = Number(header[2]);
    out.push(buf.subarray(at, at + size).toString('utf8'));
    at += size + 1;
  }
  return out;
}

const parseJson = (raw) => {
  try {
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
};

const emptyTree = (cwd) => gitInput(cwd, ['hash-object', '-t', 'tree', '-w', '--stdin'], '').then((x) => x.trim());

async function commitOn(cwd, tree, parent, message, env = null) {
  const r = await run(cwd, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { input: message, env });
  if (r.code !== 0) throw new Error(`commit-tree: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** One push of one ref, leased on the tip this host fetched. True when it landed. */
async function pushLeased(cwd, hub, ref, to, expect) {
  const r = await run(cwd, ['push', '--porcelain', '--no-verify', hub, `--force-with-lease=${ref}:${expect || ''}`, `${to}:${ref}`]);
  return r.code === 0;
}

/**
 * The record-shaped chains: a store is a list of records, oldest first, each with an
 * identity that does not depend on which commit holds it.
 */
const RUNS = {
  async read(cwd, tip) {
    // Strict, never `ok()`: a chain that could not be read must not look empty, or every
    // record on the other side would look missing here and be written a second time.
    const out = await git(cwd, ['log', '--reverse', '--format=%x01%H%x00%B', tip], { timeout: 120000 });
    const recs = [];
    for (const entry of String(out || '').split('\x01')) {
      const nul = entry.indexOf('\0');
      if (nul < 0) continue;
      const message = entry.slice(nul + 1);
      const open = message.indexOf('{');
      const rec = open < 0 ? null : parseJson(message.slice(open));
      if (rec && typeof rec === 'object') recs.push(rec);
    }
    return recs;
  },
  idOf: (r) => `${r.type}\0${r.id || r.at}\0${r.sha256 || ''}`,
  may: (r, boundary) => runMayTravel(r, boundary),
  /** One commit per run, the message the shape lib/agentarchive.js writes; dated as the run was archived. */
  async append(cwd, tip, recs, { stamp } = {}) {
    const tree = await emptyTree(cwd);
    for (const r0 of recs) {
      const r = stamp && !r0.host ? { ...r0, host: stamp } : r0;
      const subject = `agent run · ${r.key} · ${r.agent || 'agent'} · ${r.archivedAt}`;
      const date = Date.parse(r.archivedAt || '');
      const env = Number.isFinite(date) ? { GIT_AUTHOR_DATE: `${Math.floor(date / 1000)} +0000` } : null;
      tip = await commitOn(cwd, tree, tip, `${subject}\n\n${JSON.stringify(r, null, 2)}\n`, env);
    }
    return tip;
  },
};

const BUS = {
  async read(cwd, tip) {
    const commits = String(await git(cwd, ['rev-list', '--reverse', tip])).split('\n').filter(Boolean);
    return (await filesAt(cwd, commits, 'message.json')).map(parseJson).filter((m) => m && typeof m === 'object');
  },
  idOf: (m) => `${m.at}\0${m.from}\0${m.message}`,
  may: (m, boundary) => prefixTravels(m.prefix, boundary),
  /** One commit per message, numbered on from the tip it lands on — lib/memory.js `post`'s shape. */
  async append(cwd, tip, msgs, { topic } = {}) {
    let seq = tip ? Number(parseJson(await fileAt(cwd, tip, 'message.json'))?.seq) || 0 : 0;
    for (const m of msgs) {
      seq += 1;
      const entry = { ...m, seq, topic };
      const tree = await mkTree(cwd, [{ mode: '100644', type: 'blob', sha: await hashObject(cwd, blob(entry)), name: 'message.json' }]);
      tip = await commitOn(cwd, tree, tip, `post ${topic} #${seq} ${m.from}: ${String(m.message || '').replace(/\s+/g, ' ').slice(0, 60)} (from the hub)`);
    }
    return tip;
  },
};

/**
 * Sync one record-shaped chain through its own hub chain. `dry` counts what would move.
 * `{ toHub, toLocal, kept, pushed, pulled, errors }`.
 */
async function projectLog(cwd, kind, { localRef, trackRef, hubRef, hub, boundary, ctx = {}, dry = false }) {
  const out = { toHub: 0, toLocal: 0, kept: 0, pushed: 0, pulled: 0, errors: [] };
  const [L, H] = await Promise.all([refTipOf(cwd, localRef), refTipOf(cwd, trackRef)]);
  const [local, onHub] = await Promise.all([L ? kind.read(cwd, L) : [], H ? kind.read(cwd, H) : []]);
  const hubIds = new Set(onHub.map(kind.idOf));
  const localIds = new Set(local.map(kind.idOf));
  const toHub = [];
  for (const r of local) {
    if (!kind.may(r, boundary)) {
      out.kept++;
      continue;
    }
    const id = kind.idOf(r);
    if (hubIds.has(id)) continue;
    hubIds.add(id);
    toHub.push(r);
  }
  const toLocal = [];
  for (const r of onHub) {
    const id = kind.idOf(r);
    if (localIds.has(id)) continue;
    localIds.add(id);
    toLocal.push(r);
  }
  out.toHub = toHub.length;
  out.toLocal = toLocal.length;
  if (dry) return out;
  if (toHub.length) {
    // Built on the hub's tip alone: nothing reachable from the local chain is a parent.
    const tip = await kind.append(cwd, H, toHub, { ...ctx, stamp: hostName() });
    if (await pushLeased(cwd, hub, hubRef, tip, H)) {
      out.pushed = toHub.length;
      await setRef(cwd, trackRef, tip);
    } else out.errors.push(`${localRef.slice(LOCAL_NS.length + 1)}: the hub moved while syncing`);
  }
  if (toLocal.length) {
    const tip = await kind.append(cwd, L, toLocal, ctx);
    if (await setRef(cwd, localRef, tip, L)) out.pulled = toLocal.length;
    else out.errors.push(`${localRef.slice(LOCAL_NS.length + 1)}: moved locally while syncing`);
  }
  return out;
}

const refTipOf = async (cwd, ref) => (await run(cwd, ['rev-parse', '--verify', '--quiet', ref])).stdout.trim() || null;

/**
 * A tree's rows, and a throw when it cannot be read — unlike `lsTree`, whose `[]` would make
 * a local memory unreadable for one moment look empty, and the import rebuild it from the
 * hub's entries alone.
 */
async function rowsOf(cwd, tip) {
  if (!tip) return [];
  await git(cwd, ['cat-file', '-e', `${tip}^{tree}`]);
  return lsTree(cwd, tip);
}

/** A memory tree as `Map(file → {key: entry})`, the files lib/memory.js writes one per agent kind. */
async function memoryOf(cwd, tip) {
  const files = new Map();
  if (!tip) return files;
  const rows = (await rowsOf(cwd, tip)).filter((r) => r.type === 'blob' && AGENT_FILE.test(r.name));
  const blobs = await readBlobs(cwd, rows.map((r) => r.sha));
  for (const r of rows) {
    const doc = parseJson(blobs.get(r.sha)?.toString('utf8'));
    if (doc && typeof doc === 'object' && !Array.isArray(doc)) files.set(r.name, doc);
    else throw new Error(`memory: ${r.name} could not be read at ${tip.slice(0, 12)}`);
  }
  return files;
}

const newer = (a, b) => !b || String(a?.at || '') > String(b?.at || '');

/** The memory document: per agent and key, the newer `at` wins, and only tagged entries ever reach the hub. */
async function projectMemory(cwd, { localRef, trackRef, hubRef, hub, boundary, dry = false }) {
  const out = { toHub: 0, toLocal: 0, kept: 0, pushed: 0, pulled: 0, errors: [] };
  const [L, H] = await Promise.all([refTipOf(cwd, localRef), refTipOf(cwd, trackRef)]);
  const [local, onHub] = await Promise.all([memoryOf(cwd, L), memoryOf(cwd, H)]);
  const upHub = new Map();
  const upLocal = new Map();
  const put = (m, file, key, e) => m.set(file, { ...(m.get(file) || {}), [key]: e });
  for (const [file, doc] of local) {
    for (const [key, e] of Object.entries(doc)) {
      if (!e || typeof e !== 'object' || !prefixTravels(e.prefix, boundary)) {
        out.kept++;
        continue;
      }
      if (newer(e, onHub.get(file)?.[key])) put(upHub, file, key, e);
    }
  }
  for (const [file, doc] of onHub) {
    for (const [key, e] of Object.entries(doc)) {
      if (e && typeof e === 'object' && newer(e, local.get(file)?.[key])) put(upLocal, file, key, e);
    }
  }
  const count = (m) => [...m.values()].reduce((n, d) => n + Object.keys(d).length, 0);
  out.toHub = count(upHub);
  out.toLocal = count(upLocal);
  if (dry) return out;
  // Each side's commit edits that side's own tree: the hub's never sees a local file.
  async function write(files, updates, parent, message) {
    const rows = (await rowsOf(cwd, parent)).filter((r) => !updates.has(r.name));
    for (const [file, doc] of updates) rows.push({ mode: '100644', type: 'blob', sha: await hashObject(cwd, blob({ ...(files.get(file) || {}), ...doc })), name: file });
    return commitOn(cwd, await mkTree(cwd, rows), parent, message);
  }
  if (out.toHub) {
    const tip = await write(onHub, upHub, H, `memory: ${out.toHub} entr${out.toHub === 1 ? 'y' : 'ies'} from ${hostName()}`);
    if (await pushLeased(cwd, hub, hubRef, tip, H)) {
      out.pushed = out.toHub;
      await setRef(cwd, trackRef, tip);
    } else out.errors.push('memory: the hub moved while syncing');
  }
  if (out.toLocal) {
    const tip = await write(local, upLocal, L, `memory: ${out.toLocal} entr${out.toLocal === 1 ? 'y' : 'ies'} from the hub`);
    if (await setRef(cwd, localRef, tip, L)) out.pulled = out.toLocal;
    else out.errors.push('memory: moved locally while syncing');
  }
  return out;
}

/** The agentlogs chain of one checkout, projected onto `refs/stores/<key>/agentlogs`. */
async function projectAgentlogs(cwd, { hub, key, boundary, dry }) {
  const localRef = `${LOCAL_NS}/${AGENTLOGS}`;
  const trackRef = `${trackNs(hub)}/${key}/${AGENTLOGS}`;
  if (!(await refTipOf(cwd, localRef)) && !(await refTipOf(cwd, trackRef))) return null;
  return projectLog(cwd, RUNS, { localRef, trackRef, hubRef: `${HUB_NS}/${key}/${AGENTLOGS}`, hub, boundary, dry });
}

const fold = (out, p, rest) => {
  if (!p) return;
  out.pushed += p.pushed;
  out.pulled += p.pulled;
  out.kept += p.kept;
  out.errors.push(...p.errors);
  out.projected = { ...(out.projected || {}), [rest]: { pushed: p.pushed, pulled: p.pulled, kept: p.kept } };
};

/** Every projection the common repo holds, each `{ rest, kind?, refs }`. */
async function commonChains(cwd, hub, boundary) {
  const [local, track] = await Promise.all([refsUnder(cwd, LOCAL_NS), refsUnder(cwd, sharedTrack(hub))]);
  const chains = [];
  const topics = new Set();
  for (const rest of [...local.keys(), ...track.keys()]) if (rest.startsWith('bus/') && !rest.slice(4).includes('/')) topics.add(rest.slice(4));
  const refsFor = (rest) => ({ localRef: `${LOCAL_NS}/${rest}`, trackRef: `${sharedTrack(hub)}/${rest}`, hubRef: `${SHARED_NS}/${rest}` });
  if (local.has('memory') || track.has('memory')) chains.push({ rest: 'memory', memory: true, ...refsFor('memory') });
  const kept = [];
  for (const t of [...topics].sort()) {
    if (!topicMayTravel(t, boundary)) {
      if (local.has(`bus/${t}`)) kept.push(`bus/${t}`);
      continue;
    }
    chains.push({ rest: `bus/${t}`, topic: t, ...refsFor(`bus/${t}`) });
  }
  return { chains, kept };
}

/**
 * Sync the common repo's mixed chains — memory and the bus — with the hub. Never throws;
 * the same result shape as `syncCheckout`, keyed `COMMON_KEY`.
 */
export async function syncCommon({ dir, hub, boundary, dry = false }) {
  const out = { key: COMMON_KEY, dir, pushed: 0, pulled: 0, merged: 0, deleted: 0, kept: 0, errors: [], counts: {}, same: 0, differ: [] };
  try {
    if (!dir || !fs.existsSync(path.join(dir, '.git'))) return { ...out, absent: true };
    const problem = hubProblem(hub, await remotesOf(dir));
    if (problem) return { ...out, problem };
    const r = await run(dir, ['fetch', '--no-tags', '--prune', '--quiet', hub, `+${SHARED_NS}/*:${sharedTrack(hub)}/*`]);
    if (r.code !== 0) return { ...out, problem: `could not fetch from the hub: ${(r.stderr.trim().split('\n').pop() || `git fetch exited ${r.code}`).slice(0, 300)}` };
    const { chains, kept } = await commonChains(dir, hub, boundary);
    out.kept += kept.length;
    for (const c of chains) {
      try {
        const p = c.memory
          ? await projectMemory(dir, { ...c, hub, boundary, dry })
          : await projectLog(dir, BUS, { ...c, hub, boundary, ctx: { topic: c.topic }, dry });
        if (dry) {
          if (p.toHub || p.toLocal) out.differ.push({ rest: c.rest, state: 'unsynced', toHub: p.toHub, toLocal: p.toLocal });
          else out.same++;
        } else fold(out, p, c.rest);
        const fam = c.memory ? 'memory' : 'bus';
        out.counts[fam] = (out.counts[fam] || 0) + 1;
      } catch (err) {
        out.errors.push(`${c.rest}: ${String(err.message || err).split('\n')[0]}`);
      }
    }
    return out;
  } catch (err) {
    return { ...out, problem: String(err?.message || err).split('\n')[0] };
  }
}

/** The check's half of `syncCommon`: what would move, and nothing moved. */
export const checkCommon = (opts) => syncCommon({ ...opts, dry: true });

/** The common repo, if there is one to sync — `~/.config/beadcause`, made by lib/commonrepo.js. */
async function defaultCommon() {
  try {
    return await ensureRepo();
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- hosts, the hub */

export const hostName = () => os.hostname().replace(/\.local$/, '').replace(/[^A-Za-z0-9._-]/g, '-') || 'host';

/** Leave this host's heartbeat on the hub: when, and how many refs per key and family. No content. */
async function heartbeat(cwd, hub, host, results, now) {
  const keys = {};
  for (const r of results) if (!r.problem && !r.absent) keys[r.key] = r.counts;
  const tree = await mkTree(cwd, [{ mode: '100644', type: 'blob', sha: await hashObject(cwd, blob({ host, at: new Date(now).toISOString(), keys })), name: 'host.json' }]);
  const commit = (await git(cwd, ['commit-tree', tree, '-m', `stores: ${host} synced`])).trim();
  const r = await run(cwd, ['push', '--no-verify', '--quiet', '--force', hub, `${commit}:${HOSTS_NS}/${host}`]);
  return r.code === 0;
}

/** Every host's last heartbeat on the hub: `[{host, at, keys}]`. */
export async function hostsOnHub(cwd, hub) {
  const r = await run(cwd, ['fetch', '--no-tags', '--prune', '--quiet', hub, `+${HOSTS_NS}/*:refs/storesync/${hubTag(hub)}/hosts/*`]);
  if (r.code !== 0) return null;
  const refs = await refsUnder(cwd, `refs/storesync/${hubTag(hub)}/hosts`);
  const out = [];
  for (const [host, c] of refs) out.push({ host, at: null, keys: {}, ...((await jsonAt(cwd, c, 'host.json')) || {}) });
  return out;
}

/** Create a local bare hub if it does not exist. Only a local path; a remote hub is made on its host. */
export async function initHub(hub) {
  if (!isLocalHub(hub)) throw new Error(`run --init on the hub's own host, with a local path (got ${hub})`);
  if (fs.existsSync(path.join(hub, 'HEAD'))) return { hub, created: false };
  fs.mkdirSync(hub, { recursive: true });
  const r = await run(hub, ['init', '--bare', '--quiet']);
  if (r.code !== 0) throw new Error(`git init --bare: ${r.stderr.trim()}`);
  return { hub, created: true };
}

/**
 * The units this host syncs, each `{ key, workspace, dir }`, and those it will not with why.
 * `checkoutsOf` is lib/skills.js's.
 */
export function unitsToSync(cfg, checkoutsOf, boundary) {
  const units = [];
  const skipped = [];
  const excludedDirs = new Set();
  const real = (d) => {
    try {
      return fs.realpathSync(d);
    } catch {
      return path.resolve(d);
    }
  };
  for (const ws of cfg.workspaces || []) {
    if (!boundary.workspaces.has(ws.name) && !boundary.unknown.has(ws.name)) continue;
    for (const c of checkoutsOf(cfg, ws)) if (c.dir) excludedDirs.add(real(c.dir));
  }
  const seen = new Set();
  for (const ws of cfg.workspaces || []) {
    if (boundary.workspaces.has(ws.name)) {
      skipped.push({ workspace: ws.name, why: 'never leaves this host (bc-ip8t0.1)' });
      continue;
    }
    if (boundary.unknown.has(ws.name)) {
      skipped.push({ workspace: ws.name, why: 'its bead prefix could not be read, so it cannot be shown not to be Northwind' });
      continue;
    }
    for (const c of checkoutsOf(cfg, ws)) {
      if (!c.dir) continue;
      const d = real(c.dir);
      if (excludedDirs.has(d)) {
        skipped.push({ workspace: ws.name, why: `${c.dir} is also a checkout of a workspace that never leaves` });
        continue;
      }
      if (seen.has(d)) continue;
      seen.add(d);
      if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)?$/.test(c.key)) {
        skipped.push({ workspace: ws.name, why: `unit key ${c.key} is not a safe ref name` });
        continue;
      }
      units.push({ key: c.key, workspace: ws.name, dir: c.dir });
    }
  }
  return { units, skipped };
}

/** One full pass: every unit synced, then this host's heartbeat. */
export async function syncAll({ cfg, checkoutsOf, now = Date.now(), readPrefixOf, commonDir } = {}) {
  const hub = cfg?.stores?.hub;
  const boundary = boundaryOf(cfg, readPrefixOf ? { readPrefixOf } : {});
  const { units, skipped } = unitsToSync(cfg, checkoutsOf, boundary);
  const results = [];
  for (const u of units) results.push({ workspace: u.workspace, ...(await syncCheckout({ ...u, hub, boundary })) });
  const common = commonDir === undefined ? await defaultCommon() : commonDir;
  if (common) results.push({ workspace: null, ...(await syncCommon({ dir: common, hub, boundary })) });
  const anchor = results.find((r) => !r.problem && !r.absent)?.dir;
  const beat = anchor ? await heartbeat(anchor, hub, hostName(), results, now) : false;
  return { hub, host: hostName(), results, skipped, heartbeat: beat };
}

/** The check: every unit against the hub, plus hosts that have stopped syncing. `diverged` is the verdict. */
export async function checkAll({ cfg, checkoutsOf, now = Date.now(), readPrefixOf, commonDir } = {}) {
  const hub = cfg?.stores?.hub;
  const boundary = boundaryOf(cfg, readPrefixOf ? { readPrefixOf } : {});
  const { units, skipped } = unitsToSync(cfg, checkoutsOf, boundary);
  const results = [];
  for (const u of units) results.push({ workspace: u.workspace, ...(await checkCheckout({ ...u, hub, boundary })) });
  const common = commonDir === undefined ? await defaultCommon() : commonDir;
  if (common) results.push({ workspace: null, ...(await checkCommon({ dir: common, hub, boundary })) });
  const anchor = results.find((r) => !r.problem && !r.absent)?.dir;
  const hosts = anchor ? (await hostsOnHub(anchor, hub)) || [] : [];
  const stale = hosts.filter((h) => !h.at || now - Date.parse(h.at) > STALE_HOST_MS);
  const differ = results.reduce((n, r) => n + r.differ.length, 0);
  const problems = results.filter((r) => r.problem);
  return { hub, host: hostName(), results, skipped, hosts, stale, differ, problems: problems.length, diverged: differ > 0 || stale.length > 0 || problems.length > 0 };
}

/**
 * The daemon's half: a pass every `stores.seconds` (15 minutes by default) when `stores.hub`
 * is set, with a latch against a doubled pass. Quiet when it works; a checkout that starts
 * failing, or a sync that leaves refs still differing, is logged once, and so is the recovery.
 */
export function createStoreSync({ cfg, checkoutsOf, log = console, observing = false }) {
  let running = null;
  let lastAt = 0;
  const failing = new Map();
  async function pass(now) {
    const out = await syncAll({ cfg, checkoutsOf, now });
    for (const r of out.results) {
      const bad = r.problem || (r.errors.length ? r.errors[0] : '');
      const was = failing.get(r.key);
      if (bad && !was) log.error(`[stores] ${r.key}: ${bad}`);
      if (!bad && was) log.log?.(`[stores] ${r.key}: syncing with the hub again`);
      if (bad) failing.set(r.key, bad);
      else failing.delete(r.key);
      if (r.pushed || r.pulled || r.merged) log.log?.(`[stores] ${r.key}: ${r.pushed} pushed, ${r.pulled} pulled, ${r.merged} merged`);
    }
    return out;
  }
  return {
    trouble: () => [...failing.entries()].map(([key, problem]) => ({ key, problem })),
    sweep(now = Date.now()) {
      if (observing || running || !cfg?.stores?.hub) return running;
      if (now - lastAt < syncEveryMs(cfg)) return null;
      lastAt = now;
      running = pass(now)
        .catch((err) => log.error(`[stores] sweep failed: ${String(err?.message || err).split('\n')[0]}`))
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}
