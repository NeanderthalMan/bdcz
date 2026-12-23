/**
 * Every earlier attempt at a bead, in one short digest — bc-jdmuj.
 *
 * bc-ip8t0.14 gave a retry the *last* attempt's outcome (lib/attemptoutcome.js): its
 * reason, the advocate's note, the model, the last error. The record keeps up to `KEEP`
 * outcomes, and the other four were never shown. Nor was what any attempt actually
 * *tried* — its branch and the files it touched — or which gate it failed, although the
 * gate-run records (lib/gaterun.js) name the failing suites. And the history a worker can
 * pull for itself (debriefs, `b7e-prior`) is weakest exactly when it is needed, because a
 * window that died seldom wrote a debrief.
 *
 * This is the idea-evolution half of *ScientistTwo* (arXiv 2609.19644, §3.3): the next
 * round is built from **all** past traces, the failures as well as the successes. The
 * digest is one block per attempt, oldest first:
 *
 *     attempt number · model and effort · how it ended (`reason`) · verdict
 *     what it tried: branch, files its diff touched, the first line of its debrief or last words
 *     which gate failed: the failing suites of its gate-run record, or "no gate run"
 *
 * ## Tying evidence to an attempt
 *
 * An outcome carries `at` — when the advocate ended that window — and `startedAt`, when it
 * opened (absent on a record written before bc-xl7n.386.1). Nothing on it names its branch
 * or its gate runs. So evidence is assigned **by time**, and each attempt k gets one
 * window, `(cut[k−1], cut[k]]`, so no moment is ever claimed by two attempts:
 *
 * - `cut[k]` is attempt k's end plus `GRACE_MS`. The grace is there because a debrief is
 *   archived, and a branch's last commit can land, a moment after the advocate writes the
 *   outcome.
 * - …unless attempt k+1 *started* inside that grace. Then `cut[k]` is attempt k+1's
 *   start: a fast retry's own commits and gate runs are the retry's, not the attempt it
 *   replaced. Without a `startedAt` the grace stands.
 * - Attempt 1's window opens at its own `startedAt` when the record has one. Without it,
 *   nothing says when attempt 1 began, and the window is **open on the left**: evidence
 *   from before it is pinned on attempt 1 rather than dropped, because outcomes are
 *   cleared on every delivery (`clearOutcomes`), so what came before the first kept
 *   outcome is more likely its own than anybody else's.
 *
 * - **Gate runs** are the ones whose worktree slug or `start.branch` the bead owns
 *   (`ownsBranch`, the one rule the repo uses for that), timed by their `start` line. The
 *   latest run in an attempt's window is that attempt's gate.
 * - **Branches** are the bead's own (`branchesFor` in lib/prior.js), timed by their newest
 *   commit. The latest gate run's branch wins where both exist.
 * - **Debriefs** are `readDebriefs` in lib/sessionlog.js, timed by when the window wrote
 *   them (`writtenAt`): the newest `<agent> · <when>` heading `renderDebrief` put on an
 *   entry. Only when no heading carries a time does the row's own `at` stand — the archive
 *   commit's date — which can trail the outcome by more than `GRACE_MS` when the archive
 *   ran late, and then the debrief lands on the next attempt or on none.
 *
 * ## The verdict
 *
 * bc-apt0c is what judges a failed run (approach-wrong / execution-broken / good). It
 * writes `verdict` onto the outcome record — a string, or `{ kind, why }`. Until then an
 * outcome has none and the block shows the `reason` alone. An `approach-wrong` attempt is
 * marked **do not repeat**, and that mark survives the budget: it is the one thing the
 * oldest attempt is never cut down past.
 *
 * ## The budget
 *
 * `DIGEST_WORDS` words in all. Each block is drawn whole; while the digest is over, the
 * oldest attempt still whole is cut to one line. With `KEEP` = 5 attempts, five one-liners
 * fit with room to spare, so nothing is dropped outright.
 *
 * `attemptsFrom` and `attemptDigest` are pure, and are what `test/attemptdigest.mjs`
 * drives. `gatherAttempts` is the I/O that feeds them; it never throws, because the digest
 * is advice to a retry and a window must still open without it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REASONS, readOutcomes } from './attemptoutcome.js';
import { listRunFiles, readRun } from './gaterun.js';
import { ownsBranch } from './notinmain.js';
import { branchesFor } from './prior.js';
import { readDebriefs } from './sessionlog.js';
import { git, ok, mainCheckout } from './gitref.js';

/** The whole digest's word budget. */
export const DIGEST_WORDS = 350;
/** How long after an outcome evidence still counts as that attempt's. */
export const GRACE_MS = 15 * 60 * 1000;
/** How many touched files one block names before saying "and N more". */
export const FILES_SHOWN = 5;
/** How many failing suites one block names before saying "and N more". */
export const SUITES_SHOWN = 4;
/** How long the quoted first line of a debrief or last words may be. */
export const SAID_CHARS = 160;

/** The verdicts bc-apt0c gives a failed run, and what each tells the next one. */
export const VERDICTS = Object.freeze({
  'approach-wrong': 'the approach itself was wrong',
  'execution-broken': 'the approach was right and the execution broke',
  good: 'the work was judged good',
});

const time = (v) => {
  if (v == null || v === '') return NaN;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : NaN;
};

const words = (s) => (String(s || '').match(/\S+/g) || []).length;

const clip = (s, n) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The first line of a block of text that says anything — a heading's `#`s stripped. */
export function firstLine(text) {
  for (const l of String(text || '').split('\n')) {
    const t = l.replace(/^[#>*\-\s]+/, '').trim();
    // `renderDebrief` heads each entry with `<agent> · <when>`, which says nothing.
    if (t && !/^\S+ · \d{4}-\d\d-\d\dT\S*$/.test(t)) return t;
  }
  return '';
}

/** `approach-wrong` from a verdict that is a string or `{ kind }`; null when there is none. */
export function verdictOf(outcome) {
  const v = outcome?.verdict;
  const kind = typeof v === 'string' ? v : v?.kind || v?.verdict || '';
  return VERDICTS[kind] ? kind : null;
}

/**
 * When attempt i's window closes — its end plus `grace`, or the next attempt's start
 * when that falls inside the grace. NaN when the outcome has no usable `at`.
 */
function cutAfter(outcomes, i, grace) {
  const end = time(outcomes[i]?.at);
  if (!Number.isFinite(end)) return NaN;
  const next = time(outcomes[i + 1]?.startedAt);
  return Number.isFinite(next) && next >= end && next < end + grace ? next : end + grace;
}

/**
 * Which attempt each item belongs to, by time — an array per outcome, each item in the
 * order it was given. `when(item)` is its timestamp. `outcomes` is oldest first, as
 * `readOutcomes` returns them. Attempt i's window is `(cut[i−1], cut[i]]`, so the windows
 * never overlap. See the header for why the windows are what they are.
 */
export function assignByTime(outcomes, items, when, { grace = GRACE_MS } = {}) {
  const cuts = outcomes.map((_, i) => cutAfter(outcomes, i, grace));
  // Attempt 1's left edge: its own start when the record has one, else open (the header).
  const first = time(outcomes[0]?.startedAt);
  const out = outcomes.map(() => []);
  for (const item of items || []) {
    const t = time(when(item));
    if (!Number.isFinite(t)) continue;
    for (let i = 0; i < cuts.length; i++) {
      if (!Number.isFinite(cuts[i])) continue;
      const inside = i === 0 ? !(t < first) : t > cuts[i - 1];
      if (inside && t <= cuts[i]) {
        out[i].push(item);
        break;
      }
    }
  }
  return out;
}

/**
 * When the window wrote a debrief: the newest time among the `<agent> · <when>` headings
 * `renderDebrief` puts on each entry, as ISO, or null when no heading carries one. An
 * archived row's own `at` is the archive commit's date, which can trail the window.
 */
export function debriefWrittenAt(text) {
  let best = NaN;
  for (const m of String(text || '').matchAll(/^\S+ · (\d{4}-\d\d-\d\dT\S+)$/gm)) {
    const t = time(m[1]);
    if (Number.isFinite(t) && !(t <= best)) best = t;
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

/** A debrief's time: when its window wrote it where the text says, else the row's `at`. */
const debriefTime = (d) => d?.writtenAt || debriefWrittenAt(d?.text) || d?.at;

/**
 * One record per attempt, oldest first — pure.
 *
 * `runs` are `readRun` summaries already filtered to this bead; `branches` are
 * `{ branch, committedAt, files }` with `files` as `[{ path, added, removed }]`;
 * `debriefs` are `{ at, text }`, timed by `debriefTime`. Every one of them is optional.
 */
export function attemptsFrom(outcomes, { runs = [], branches = [], debriefs = [], grace = GRACE_MS } = {}) {
  const list = (outcomes || []).filter((o) => o && REASONS[o.reason]);
  const runsBy = assignByTime(list, runs, (r) => r.startedAt, { grace });
  const branchesBy = assignByTime(list, branches, (b) => b.committedAt, { grace });
  const debriefsBy = assignByTime(list, debriefs, debriefTime, { grace });
  return list.map((o, i) => {
    const gate = [...runsBy[i]].sort((a, b) => time(a.startedAt) - time(b.startedAt)).at(-1) || null;
    const branchRows = [...branchesBy[i]].sort((a, b) => time(a.committedAt) - time(b.committedAt));
    const branchRow = (gate && branchRows.find((b) => b.branch === gate.branch)) || branchRows.at(-1) || null;
    const debrief = [...debriefsBy[i]].sort((a, b) => time(debriefTime(a)) - time(debriefTime(b))).at(-1) || null;
    const said = debrief ? firstLine(debrief.text) : firstLine(o.lastWords || o.detail);
    return {
      // By position and not by the outcome's own `attempt`: the advocate does not charge a
      // parked or vanished window an attempt, so several records can share one number,
      // and the reader needs to tell them apart.
      n: i + 1,
      at: o.at || null,
      model: o.model || null,
      effort: o.effort || null,
      reason: o.reason,
      why: o.why || '',
      verdict: verdictOf(o),
      verdictWhy: typeof o.verdict === 'object' && o.verdict ? clip(o.verdict.why || '', SAID_CHARS) : '',
      branch: gate?.branch || branchRow?.branch || null,
      files: branchRow?.files || gate?.files || null,
      tip: branchRow?.tip || null,
      gate: gate
        ? {
            runId: gate.runId,
            status: gate.status,
            // bc-apt0c: the verdict calls a run `good` only when its green gate ran on the
            // branch's current tip, so both are kept.
            sha: gate.sha || null,
            failed: gate.failed || [],
            done: gate.done ?? null,
            total: gate.total ?? null,
          }
        : null,
      said: clip(said, SAID_CHARS),
      saidFrom: debrief ? 'debrief' : o.lastWords ? 'last words' : o.detail ? 'last error' : null,
    };
  });
}

const ran = (a) => [a.model, a.effort ? `effort ${a.effort}` : ''].filter(Boolean).join(', ');

function list(items, shown, fmt = (x) => x) {
  const head = items.slice(0, shown).map(fmt).join(', ');
  return items.length > shown ? `${head} and ${items.length - shown} more` : head;
}

function gateText(gate) {
  if (!gate) return 'no gate run';
  if (gate.failed.length) return `failed ${list(gate.failed, SUITES_SHOWN, (s) => `\`${s}\``)}`;
  if (gate.status === 'ok') return `passed${gate.total ? ` (${gate.total} suites)` : ''}`;
  if (gate.status === 'running') return `never finished (${gate.done ?? 0}${gate.total ? `/${gate.total}` : ''} suites, none red)`;
  return `ended ${gate.status}`;
}

function filesText(files) {
  if (!files || !files.length) return '';
  const add = files.reduce((s, f) => s + (Number(f.added) || 0), 0);
  const del = files.reduce((s, f) => s + (Number(f.removed) || 0), 0);
  const each = list(files, FILES_SHOWN, (f) => (f.added == null ? f.path : `${f.path} +${f.added} −${f.removed}`));
  return `${files.length} file${files.length === 1 ? '' : 's'} (+${add} −${del}): ${each}`;
}

const head = (a) => {
  const verdict = a.verdict ? ` · verdict \`${a.verdict}\`` : '';
  const mark = a.verdict === 'approach-wrong' ? ' — **do not repeat this approach**' : '';
  return `**Attempt ${a.n}**${ran(a) ? ` — ${ran(a)}` : ''} · ended \`${a.reason}\`${verdict}${mark}`;
};

/** One attempt as a whole block. */
export function attemptBlock(a) {
  const lines = [head(a)];
  if (a.verdict) lines.push(`- verdict: ${VERDICTS[a.verdict]}${a.verdictWhy ? ` — ${a.verdictWhy}` : ''}`);
  else if (a.why) lines.push(`- the advocate's note: ${clip(a.why, SAID_CHARS)}`);
  const tried = [a.branch ? `branch \`${a.branch}\`` : 'no branch found', filesText(a.files)].filter(Boolean).join('; ');
  lines.push(`- tried: ${tried}`);
  lines.push(`- gate: ${gateText(a.gate)}`);
  if (a.said) lines.push(`- ${a.saidFrom}: "${a.said}"`);
  return lines.join('\n');
}

/** One attempt as one line — what the budget cuts the oldest to. */
export function attemptLine(a) {
  const bits = [head(a)];
  if (a.branch) bits.push(`branch \`${a.branch}\``);
  bits.push(a.gate ? `gate ${gateText(a.gate)}` : 'no gate run');
  return bits.join(' · ');
}

/**
 * The last attempt in a retry brief whose `outcomeBrief` already quotes its last error or
 * last words: `attemptLine`, plus its debrief, which `outcomeBrief` does not carry.
 */
function toldLine(a) {
  const line = attemptLine(a);
  return a.said && a.saidFrom === 'debrief' ? `${line} · debrief: "${a.said}"` : line;
}

/**
 * The digest — '' when there are no attempts. Pure. `attempts` is `attemptsFrom`'s
 * output, oldest first; the budget is `words` words. See the header.
 *
 * `lastTold` (bc-xl7n.395.3) is for a retry brief whose `outcomeBrief` already tells the
 * last attempt in full: that one stays, as one line — its verdict and "do not repeat"
 * mark, its gate's failed suites, its debrief — and the intro says the blocks are the
 * attempts before it.
 */
export function attemptDigest(attempts, { words: budget = DIGEST_WORDS, lastTold = false } = {}) {
  const all = (attempts || []).filter(Boolean);
  if (!all.length) return '';
  const last = lastTold ? all.length - 1 : -1;
  const intro = lastTold
    ? `**Every attempt before the last at this bead, oldest first** (${all.length} recorded; the last, told above, closes the list in one line). Build on what they found; do not walk an approach marked "do not repeat" again.`
    : `**Every earlier attempt at this bead, oldest first** (${all.length} recorded). Build on what they found; do not walk an approach marked "do not repeat" again.`;
  const whole = all.map((_, i) => i !== last);
  const draw = () => [intro, ...all.map((a, i) => (i === last ? toldLine(a) : whole[i] ? attemptBlock(a) : attemptLine(a)))].join('\n\n');
  let text = draw();
  for (let i = 0; i < all.length && words(text) > budget; i++) {
    whole[i] = false;
    text = draw();
  }
  return `\n${text}\n`;
}

/* ------------------------------------------------------------------------- I/O */

/** `[{ path, added, removed }]` between two commits, or null when git cannot say. */
export async function diffFiles(cwd, from, to) {
  if (!cwd || !from || !to) return null;
  const out = await ok(git(cwd, ['diff', '--numstat', `${from}...${to}`]));
  if (out == null) return null;
  return String(out)
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [a, d, ...p] = l.split('\t');
      const bin = a === '-';
      return { path: p.join('\t'), added: bin ? null : Number(a), removed: bin ? null : Number(d) };
    });
}

/**
 * The `start` line of a run file, read from its head alone; null when there is none.
 *
 * Called for nearly every file under .claude/gate-runs on each `gatherAttempts`, on the
 * advocate's event loop, so it reads in small chunks and stops at the first newline, and
 * remembers the answer by filename: a run's `start` line is its first and is never
 * rewritten (bc-xl7n.402.2). A head with no newline yet — a run still being opened — is
 * not cached.
 */
export function runStart(file) {
  if (startCache.has(file)) return startCache.get(file);
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const chunks = [];
    let total = 0;
    let whole = false;
    while (total < START_BYTES) {
      const buf = Buffer.allocUnsafe(Math.min(START_CHUNK, START_BYTES - total));
      const n = fs.readSync(fd, buf, 0, buf.length, total);
      if (!n) break;
      const nl = buf.subarray(0, n).indexOf(10);
      chunks.push(buf.subarray(0, nl < 0 ? n : nl));
      total += n;
      if (nl >= 0) {
        whole = true;
        break;
      }
    }
    let obj = null;
    try {
      obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      /* not a run file's head, or not all of it yet */
    }
    const got = obj?.type === 'start' ? obj : null;
    if (whole) {
      if (startCache.size >= START_CACHE_MAX) startCache.clear();
      startCache.set(file, got);
    }
    return got;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
/** The most of a run file's head read for its `start` line, selected-suite list and all. */
const START_BYTES = 256 * 1024;
/** How much is read at a time; most `start` lines fit in the first. */
const START_CHUNK = 4 * 1024;
/** `runStart` by path. Cleared whole when it would pass the cap, which only a huge run directory reaches. */
const startCache = new Map();
const START_CACHE_MAX = 20000;

/** Every gate-run summary under `runsDir` whose worktree slug or `start.branch` this bead owns. */
export function gateRunsFor(runsDir, bead) {
  const out = [];
  for (const file of listRunFiles(runsDir)) {
    // The worktree slug leads the filename, so most runs are owned without a full read.
    // A worktree whose name lacks the bead's tag can still be on the bead's branch, so the
    // rest are owned by the branch their `start` line names (bc-xl7n.386.3).
    const stem = path.basename(file, '.jsonl');
    const slug = stem.replace(/-\d{8}T\d{9}Z-[a-z0-9]+$/i, '');
    if (!ownsBranch(bead, slug)) {
      const br = runStart(file)?.branch;
      if (!br || !ownsBranch(bead, br)) continue;
    }
    try {
      out.push(readRun(file));
    } catch {
      /* unreadable run: not evidence about anything */
    }
  }
  return out;
}

/**
 * Everything `attemptsFrom` takes, read off the disk and the repo, and its result.
 * `[]` when the bead has no recorded outcome. Never throws.
 *
 * `dir` is any checkout of the bead's repo; gate runs, branches and debriefs are all read
 * through its main checkout.
 */
export async function gatherAttempts({ workspace, bead, dir, configDir, outcomes = null }) {
  try {
    const list = outcomes || readOutcomes(workspace, bead, configDir ? { dir: configDir } : {});
    if (!list.length) return [];
    const main = dir ? await ok(mainCheckout(dir)) : null;
    if (!main) return attemptsFrom(list);
    const runsDir = path.join(main, '.claude', 'gate-runs');
    const runs = fs.existsSync(runsDir) ? gateRunsFor(runsDir, bead) : [];
    for (const r of runs) r.files = r.sha && r.mergeBase ? await diffFiles(main, r.mergeBase, r.sha) : null;
    const owned = (await ok(branchesFor(main, bead))) || [];
    const branches = [];
    for (const b of owned) {
      branches.push({ branch: b.branch, committedAt: b.committedAt, tip: b.tip || null, files: b.tip && b.base ? await diffFiles(main, b.base, b.tip) : null });
    }
    const debriefs = (await ok(readDebriefs(main, [bead], { perBead: list.length + 1, scan: 15 }))) || [];
    return attemptsFrom(list, { runs, branches, debriefs });
  } catch {
    return [];
  }
}
