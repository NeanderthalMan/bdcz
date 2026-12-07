/**
 * Whether the skill library is being used — the numbers behind the Skills view.
 *
 * bc-dgx7.5. The epic's loop is: a session ends, the audit agent reads its archive next
 * to the ones before it (lib/sessionaudit.js), a repeated shape is filed as a candidate
 * bead, an endorsed candidate ships as a `b7e-<verb>` command every agent can call, and
 * agents call it instead of doing the work by hand. This file is the read of that loop's
 * *state* — the one place the programme is visible from a phone.
 *
 * ## The hard part is the denominator, not the query
 *
 * For its first version the middle of that pipeline was not instrumented: nothing knew how
 * many times a command was run, by which session, or whether it had been run at all this
 * month, and four of the six numbers this view was asked for are downstream of that one
 * fact. bc-dgx7.6 records it now — a line per `b7e-*` call (lib/skillcall.js) — so calls,
 * distinct sessions, last call and dead skills are counts. What is still not measured
 * stays drawn as such.
 *
 * A screen that quietly omitted them would be read as a screen showing everything there
 * is, and the reader would conclude — from a page whose candidate list is honest and
 * whose adoption section simply is not there — that adoption is fine. That is the same
 * failure public/requirements.js was built to avoid, and it takes the same answer: **what
 * is not measured is drawn, named, and labelled untracked**, next to the bead that would
 * measure it. `UNTRACKED` below is that list, and it is data rather than prose in the page
 * so a test can assert every entry names something and so the page cannot drift from it.
 *
 * ## What *is* measured, and where it comes from
 *
 * Four sources, none of them this file's — it writes nothing:
 *
 * - **The call log.** `readCalls` in lib/skillcall.js: one line per `b7e-*` call, with its
 *   session, bead, agent, host, `where` it ran from and the command it ran `via`, if any.
 *   One file per machine rather than per checkout: worktree and nested calls land in the
 *   same file as the main checkout's, and only test traffic is left out.
 *
 * - **The library.** `skillLibrary` in lib/sessionaudit.js: the `b7e-*` commands in a
 *   checkout's `bin/` and in its `package.json` bin map. Beadcause's own is over a
 *   hundred and fifty commands now; another checkout's may well be empty, and for that one empty is
 *   the honest answer rather than a failure.
 * - **The candidates.** One `bd list --label skill-candidate` per workspace, closed rows
 *   included, because a *declined* candidate is one of the four counts asked for and a
 *   declined bead is a closed one. Their four states are read off fields that already
 *   exist rather than a status this file invents — see `candidateState`.
 * - **The audit ledger.** `readLedger` in lib/sessionaudit.js, per checkout: how many runs
 *   there have been, how many session archives have been read, and every *miss* — a
 *   session that hand-rolled something the library already covers. Misses are the one
 *   adoption number that exists today, and against an empty library there can be none of
 *   them by construction, which the page says out loud for any checkout whose library is
 *   empty rather than drawing a proud zero.
 *
 * ## Per checkout, because that is the grain the evidence has
 *
 * A workspace is one beads graph and may be forty checkouts (lib/repos.js). Candidates are
 * a fact about the *graph* — one query answers for all forty. The library and the ledger
 * are facts about a *checkout*: `bin/` is a directory in one repo, and the audit ref is
 * written into whichever checkout the session it read was archived in. So the fan-out is
 * over `repoUnits` and the payload keeps both grains apart rather than summing them into
 * a number that is true of nothing.
 *
 * Nothing here writes, and nothing here starts an agent. Forcing an audit run is a
 * different act with a different cost — minutes and real money — and it is not a control
 * this page should carry, for the reason public/requirements.js carries no promote button.
 */
import { readLedger, skillLibrary, options as auditOptions, CANDIDATE_LABEL, MIN_SESSIONS } from './sessionaudit.js';
import { repoUnits } from './repos.js';
import { resolveSessionDir } from './session.js';
import { supersededBy } from './superseded.js';
import { REVOKED_PREFIX } from './verdict.js';
import { UNENDORSED } from './endorse.js';
import { readCalls, callStats } from './skillcall.js';
import { readRollup } from './outcomes.js';
import { shipDates, adoptionOf } from './skilleffect.js';

/** The label every candidate carries, and the floor a finding is filed at. */
export { CANDIDATE_LABEL, MIN_SESSIONS };

/** How many checkouts are read at once. Three `git` calls each; forty repos is a sweep. */
const CONCURRENCY = 8;

/** A candidate's command, off the front of the title `candidateBead` writes. */
const COMMAND_RE = /^(b7e-[a-z][a-z0-9-]{1,23})\b/;

/**
 * The four states a candidate is counted in, in the order they are decided — and every
 * one of them is read off a field something else already writes.
 *
 * The order is the whole of the logic, because the three markers overlap on purpose:
 *
 * - **superseded** first. `superseded-by:` is the label a worker writes when the job turns
 *   out to be another bead's (lib/superseded.js), and the bead keeps whatever else it had
 *   — it may still be held, and it may be closed. Nothing else here is true of it.
 * - **declined** next, and it is a *close reason* rather than a label. A revoke closes the
 *   bead and deliberately leaves `unendorsed` on it (lib/verdict.js), so a marker test
 *   would count every declined candidate as one still waiting. `REVOKED_PREFIX` is fixed
 *   for exactly this reason: so the class is readable at a glance.
 * - **waiting** — still carrying the hold, which is where every candidate arrives.
 * - **accepted** is what is left. Not "built": endorsing a candidate is agreeing it is
 *   work worth doing, and whether the command exists is the library's answer rather than
 *   this one's. A candidate that has since shipped is accepted *and* closed, and the row
 *   says both.
 */
export const CANDIDATE_STATES = ['waiting', 'accepted', 'declined', 'superseded'];

export function candidateState(issue = {}) {
  if (supersededBy(issue)) return 'superseded';
  if (String(issue.close_reason || '').startsWith(REVOKED_PREFIX)) return 'declined';
  const labels = Array.isArray(issue.labels) ? issue.labels : [];
  if (labels.includes(UNENDORSED)) return 'waiting';
  return 'accepted';
}

/** The command a candidate proposes, or `''` for one whose title was rewritten. */
export const commandOf = (issue = {}) => String(issue.title || '').match(COMMAND_RE)?.[1] || '';

/**
 * The numbers this view was asked for that nothing records — said out loud, with the bead.
 *
 * Every entry names what would have to exist for the number to be real, because "not
 * tracked" on its own reads like an apology and this is a plan. `owed` is a bead in
 * *this* repo whatever workspace is on screen.
 *
 * Empty since bc-ip8t0.16: both rows it held are measured now, and `MEASURED` says where
 * each one went so a reader of the old screen can find it. A metric that falls out of
 * measurement again belongs back here, with its bead.
 */
export const UNTRACKED = [];

/** The rows UNTRACKED used to hold, and where each is now read from. */
export const MEASURED = [
  {
    id: 'adopt',
    metric: 'Time to adopt — a skill landing to its first call by a session that did not build it',
    from: 'The merge that added bin/<command> to main (lib/skilleffect.js `shipDates`), and the first call in the call log by a bead other than the candidate that built it. Drawn per command in the library; unknown for a command that shipped before the log began.',
    by: 'bc-ip8t0.16',
  },
  {
    id: 'bytes',
    metric: 'Prompt bytes removed, and cost per session before and after',
    from: 'The session archive: `promptBytes` (the brief, recorded since bc-ip8t0.16) and `tokens` of the worker sessions in the 30 days either side of each candidate command merging. Stored once per command in its effectiveness check, and drawn with the outcome rollup.',
    by: 'bc-ip8t0.16',
  },
];

/**
 * A skill with no recorded call in this many days is dead — but only once recording has
 * itself run that long. Before then "no call" is "not recorded yet", and calling it dead
 * would retire commands that are working.
 */
export const DEAD_DAYS = 30;

/**
 * What the call log (lib/skillcall.js) says about one library: per command, its calls,
 * distinct sessions and last call; and across it, since when anything was recorded and
 * which commands are dead. `calls` is the log, oldest first.
 */
export function usageOf(library = [], calls = [], now = Date.now()) {
  const stats = callStats(calls);
  const since = calls.reduce((min, c) => (!min || c.at < min ? c.at : min), null);
  const cutoff = new Date(now - DEAD_DAYS * 86400000).toISOString();
  const ready = Boolean(since && since <= cutoff);
  const per = {};
  for (const command of library) per[command] = stats[command] || { calls: 0, sessions: 0, lastAt: null, firstAt: null };
  const sessions = new Set(calls.filter((c) => c.session && library.includes(c.skill)).map((c) => c.session));
  return {
    since,
    total: calls.filter((c) => library.includes(c.skill)).length,
    sessions: sessions.size,
    deadDays: DEAD_DAYS,
    deadReady: ready,
    dead: ready ? library.filter((c) => !per[c].lastAt || per[c].lastAt < cutoff) : [],
    per,
  };
}

/** Every checkout of one workspace — one per approved repo, or the workspace's own. */
export function checkoutsOf(cfg, ws) {
  const out = [];
  for (const unit of repoUnits(cfg, ws.name)) {
    let dir = null;
    let problem = '';
    try {
      dir = unit.repo ? unit.repo.dir : resolveSessionDir(cfg, ws);
    } catch (err) {
      problem = String(err?.message || err).split('\n')[0];
    }
    out.push({ key: unit.key, workspace: ws.name, repo: unit.repo?.name || '', dir, problem });
  }
  return out;
}

/** One worker per item with a ceiling on how many are in flight at once. */
async function pool(items, worker, limit = CONCURRENCY) {
  const out = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}

/**
 * One checkout's library and ledger. Never throws — a repo that has moved is a row on the
 * screen saying so, not a page that will not draw.
 */
export async function readCheckout(where) {
  const row = { ...where, library: [], runs: 0, audited: 0, misses: [], filed: 0, at: null };
  if (!where.dir) return { ...row, problem: where.problem || 'this workspace names no checkout' };
  try {
    const [library, ledger] = await Promise.all([skillLibrary(where.dir), readLedger(where.dir)]);
    return {
      ...row,
      library,
      runs: Number(ledger.runs) || 0,
      audited: (ledger.audited || []).length,
      misses: ledger.misses || [],
      filed: (ledger.candidates || []).length,
      at: ledger.at || null,
      problem: '',
    };
  } catch (err) {
    return { ...row, problem: String(err?.message || err).split('\n')[0] };
  }
}

/**
 * One workspace's candidate beads, newest-filed first. Never throws.
 *
 * `bd.listLabelAny` takes the **workspace object**, not its name — every `bd.*` call does,
 * and `assertWorkspaceObject` refuses a string with a sentence naming bc-ygwa. Passing the
 * name here is caught by nothing else: the throw lands in the catch below, comes back as
 * one line in `errors[]`, and the screen draws a candidate list that is empty because the
 * query never ran. Which is exactly how it read on the first live run of this file.
 */
export async function readCandidates(bd, ws) {
  let rows = [];
  try {
    rows = (await bd.listLabelAny(ws, CANDIDATE_LABEL)) || [];
  } catch (err) {
    return { rows: [], problem: String(err?.message || err).split('\n')[0] };
  }
  const out = rows
    .filter(Boolean)
    .map((r) => ({
      id: r.id,
      workspace: ws.name,
      title: String(r.title || ''),
      command: commandOf(r),
      state: candidateState(r),
      status: String(r.status || ''),
      priority: Number.isFinite(r.priority) ? r.priority : null,
      at: r.created_at || null,
      movedAt: r.updated_at || r.created_at || null,
      closeReason: String(r.close_reason || '').slice(0, 240),
      supersededBy: supersededBy(r) || '',
    }))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return { rows: out, problem: '' };
}

/**
 * The whole screen, for the workspaces a request picked.
 *
 * The two grains stay apart: `candidates` is per workspace (one beads graph answers for
 * every repo in it) and `checkouts` is per repo (a `bin/` and an audit ref are facts about
 * a directory). `library` is the union across checkouts, each command carrying where it
 * was found, because "which repos ship this command" is a question and a bare list of
 * names is not an answer to it.
 */
export async function skillsView(bd, cfg, picked = [], { calls = null, now = Date.now() } = {}) {
  const errors = [];
  const wsList = (picked || []).filter(Boolean);

  const checkouts = (
    await pool(
      wsList.flatMap((ws) => checkoutsOf(cfg, ws)),
      readCheckout
    )
  ).filter(Boolean);
  for (const c of checkouts) if (c.problem) errors.push(`${c.key}: ${c.problem}`);

  const found = new Map();
  for (const c of checkouts) {
    for (const command of c.library) {
      if (!found.has(command)) found.set(command, { command, where: [], candidate: null });
      found.get(command).where.push(c.key);
    }
  }

  // All at once, the way lib/endorsequeue.js sweeps the same shape of query: these are
  // one `bd list` each and reads do not contend for Dolt's writer lock. Sequentially it
  // is ten workspaces' worth of process startup in series, and on a Mac with a dozen
  // sessions running that measured 149 seconds — inside `cache.read`'s 150-second ceiling
  // by one second, which is not a margin.
  const candidates = (
    await Promise.all(
      wsList.map(async (ws) => {
        const { rows, problem } = await readCandidates(bd, ws);
        if (problem) errors.push(`${ws.name}: ${problem}`);
        return rows;
      })
    )
  ).flat();
  // `at` is millisecond-resolution; two candidates filed in the same cataloguing pass
  // can tie on it, and the "first wins" attribution below would then pick by accidental
  // workspace-fetch order instead. id breaks the tie deterministically.
  candidates.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) || String(a.id).localeCompare(String(b.id)));

  // Which candidate proposed a command that now exists. It is the only link there is
  // between the two halves of the pipeline today, and the nearest thing to a time-to-ship
  // — the shipping *moment* is what is missing, not the pairing.
  for (const row of candidates) {
    const hit = row.command && found.get(row.command);
    if (hit && !hit.candidate) hit.candidate = { id: row.id, workspace: row.workspace, state: row.state };
  }

  const counts = { filed: candidates.length };
  for (const state of CANDIDATE_STATES) counts[state] = candidates.filter((c) => c.state === state).length;

  const o = auditOptions(cfg);
  const misses = checkouts.flatMap((c) => (c.misses || []).map((m) => ({ ...m, key: c.key })));
  const audited = checkouts.reduce((n, c) => n + c.audited, 0);
  const runs = checkouts.reduce((n, c) => n + c.runs, 0);
  const lastAt =
    checkouts
      .map((c) => c.at)
      .filter(Boolean)
      .sort()
      .pop() || null;

  // The call log is one file per machine, not per checkout: every window runs the main
  // checkout's bin/, whichever repo it is working in. `calls` is for a caller (a suite)
  // that has its own.
  const log = calls || readCalls();
  const usage = usageOf([...found.keys()], log, now);
  for (const entry of found.values()) entry.usage = usage.per[entry.command];

  // bc-ip8t0.16 — when each command reached main, and how long until a session that did
  // not build it first called it. One `git log` per checkout; the earliest merge wins for
  // a command more than one repo ships.
  const ships = {};
  for (const c of checkouts) {
    if (!c.dir || c.problem) continue;
    const dates = await shipDates(c.dir).catch(() => ({}));
    for (const [command, at] of Object.entries(dates)) if (!ships[command] || at < ships[command]) ships[command] = at;
  }
  for (const entry of found.values()) {
    entry.shippedAt = ships[entry.command] || null;
    entry.adoption = entry.shippedAt
      ? adoptionOf({ command: entry.command, candidate: entry.candidate?.id || '', shippedAt: entry.shippedAt }, log, usage.since)
      : null;
  }

  // The weekly outcome rollup (lib/outcomes.js, bc-ip8t0.3), read as stored — computing it
  // is the daemon sweep's job, and a page paint must not cost a `gh pr list` per repo.
  // One per workspace, from the first checkout that has a directory, which is where the
  // sweep stores it.
  const outcomes = (
    await Promise.all(
      wsList.map(async (ws) => {
        const dir = checkoutsOf(cfg, ws).find((c) => c.dir)?.dir;
        const data = dir ? await readRollup(dir, ws.name).catch(() => null) : null;
        // The flake sweep's CI-log cache and weekly counts are its own bookkeeping for the
        // next pass (lib/flakerate.js) — months of runs the page never draws.
        if (data?.flakes) data.flakes = { ...data.flakes, ci: undefined, weekly: undefined };
        return { workspace: ws.name, data };
      })
    )
  ).filter((o) => o.data);

  return {
    outcomes,
    library: [...found.values()].sort((a, b) => a.command.localeCompare(b.command)),
    usage: { since: usage.since, total: usage.total, sessions: usage.sessions, deadDays: usage.deadDays, deadReady: usage.deadReady, dead: usage.dead },
    candidates: { counts, rows: candidates },
    audit: {
      runs,
      audited,
      misses,
      lastAt,
      enabled: o.enabled,
      every: o.every,
      cooldownMinutes: Math.round(o.cooldownMs / 60000),
      max: o.max,
      minSessions: MIN_SESSIONS,
    },
    checkouts: checkouts.map(({ misses: _misses, ...rest }) => rest),
    untracked: UNTRACKED,
    measured: MEASURED,
    errors,
  };
}
