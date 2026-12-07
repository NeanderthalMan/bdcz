/**
 * Did a shipped command actually stop the work it was built to replace? (bc-ip8t0.16)
 *
 * The session audit (lib/sessionaudit.js) closes one loop: repeated manual work becomes a
 * `skill-candidate` bead and, endorsed, a `b7e-<verb>` command. Nothing ever asked the
 * question after that — whether sessions now *call* the command or keep doing the job by
 * hand. lib/skills.js listed the two numbers that would say so ("time to adopt", "cost
 * before and after") as untracked. This file is those numbers.
 *
 * ## The four facts, and where each one already is
 *
 * - **When a command shipped.** The merge that added `bin/<command>` to the base branch:
 *   one `git log --first-parent` over `bin/`, so the date is the moment it reached `main`,
 *   not the moment somebody started writing it on a branch (`shipDates`).
 * - **Who calls it.** The call log, lib/skillcall.js — one line per `b7e-*` run, with the
 *   session and the bead.
 * - **Who still does it by hand.** The audit ledger's misses: a session that had the
 *   command and hand-rolled its work anyway.
 * - **What a session cost.** The session archive's `meta.json` — `tokens` for every run,
 *   and `promptBytes` (the brief's size) for every run archived since this landed.
 *
 * ## The check, once per command
 *
 * `CHECK_AFTER_DAYS` after a candidate's command merges, its first window is over and it
 * is checked: calls and calling sessions inside the window against misses and the sessions
 * they cite, plus the cost of a session either side of the ship. The result is written
 * once to `refs/beadcause/skillchecks/<workspace>` and never recomputed — a check is a
 * claim about a fixed window, and a number that drifted every six hours as the call log
 * rotated would be a number nobody could cite. The rollup (lib/outcomes.js) carries the
 * stored checks, which is how they reach the Outcomes section of the Skills page.
 *
 * **The window starts when both the command and the call log exist.** The log began in
 * 2026-11 (bc-dgx7.6) and most commands shipped before that, so a window counted from the
 * merge would be a month nobody was counting, and "nobody called it" would be false. Such
 * a command is checked over the first `CHECK_AFTER_DAYS` the log covers instead, and the
 * check says so (`late: true`). Misses are counted over the same window, so the two sides
 * of the comparison are always the same days; cost before and after stays anchored on the
 * merge itself, because that is the change it is measuring. No call log at all is not a
 * check that comes due.
 */
import { git, ok, mainCheckout, writeTree, commitToRef, readRefFile, refTip } from './gitref.js';
import { readLedger, skillLibrary, CANDIDATE_LABEL } from './sessionaudit.js';
import { readCalls } from './skillcall.js';
import { supersededBy } from './superseded.js';
import { REVOKED_PREFIX } from './verdict.js';

/** How long after a command merges before its first window is judged. */
export const CHECK_AFTER_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export const CHECKS_PREFIX = 'refs/beadcause/skillchecks';
export const CHECKS_FILE = 'checks.json';
export const checksRef = (workspace) => `${CHECKS_PREFIX}/${String(workspace).replace(/[^A-Za-z0-9._-]/g, '_')}`;

/** A candidate's command, off the front of the title lib/sessionaudit.js writes. */
const COMMAND_RE = /^(b7e-[a-z][a-z0-9-]{1,23})\b/;
const commandOf = (title) => String(title || '').match(COMMAND_RE)?.[1] || '';

/** The verdicts, and what each one means — drawn under the table, so they cannot drift. */
export const VERDICTS = {
  adopted: 'Called in the window, by more sessions than were still seen doing it by hand.',
  'still-by-hand': 'Sessions were still seen doing its work by hand at least as often as they called it.',
  unused: 'Nothing called it in the window, and no session was seen doing its work by hand either.',
};

/** When a command's window opens: its merge, or the call log's first line if that is later. */
export function windowStart(shippedAt, since) {
  if (!since) return null;
  return t(since) > t(shippedAt) ? new Date(t(since)).toISOString() : new Date(t(shippedAt)).toISOString();
}

const t = (iso) => Date.parse(iso || '');
const median = (values) => {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};
const tokensOf = (tk) => ['input', 'cacheCreation', 'cacheRead', 'output'].reduce((n, k) => n + (Number(tk?.[k]) || 0), 0);

/**
 * When each command reached the base branch: `{ <command>: ISO }`, from one `git log`.
 *
 * `--first-parent` with first-parent diffs is what makes the date the *merge*: the add is
 * seen on the merge commit that brought the branch in, not on the branch commit that wrote
 * the file. The base is `origin/main`, else a local `main`, else `HEAD` — never the main
 * checkout's current branch on its own, which may be anybody's feature branch.
 */
export async function shipDates(dir) {
  const main = (await ok(mainCheckout(dir))) || dir;
  let base = null;
  for (const ref of ['origin/main', 'main', 'HEAD']) {
    if ((await ok(git(main, ['rev-parse', '--verify', '--quiet', ref])))?.trim()) {
      base = ref;
      break;
    }
  }
  if (!base) return {};
  const out = await ok(
    git(main, ['log', '--first-parent', '--diff-merges=first-parent', '--diff-filter=A', '--format=%x00%cI', '--name-only', base, '--', 'bin/'])
  );
  return parseShipLog(out || '');
}

/** `%x00<date>\n\n<file>…` blocks, newest first → the *earliest* add of each command. */
export function parseShipLog(text) {
  const found = {};
  for (const chunk of String(text).split('\0')) {
    const [date, ...files] = chunk.split('\n');
    const at = date.trim();
    if (!Number.isFinite(t(at))) continue;
    for (const f of files) {
      const m = /^bin\/(b7e-[a-z][a-z0-9-]*)(?:\.(?:js|mjs|sh))?$/.exec(f.trim());
      if (!m) continue;
      const iso = new Date(t(at)).toISOString();
      if (!found[m[1]] || iso < found[m[1]]) found[m[1]] = iso;
    }
  }
  return found;
}

/**
 * The candidates whose command shipped, one row per command — the bead that proposed it,
 * and when it merged. A declined or superseded candidate is not the author of whatever
 * command later carries its name.
 */
export function shippedCandidates({ candidates = [], ships = {}, library = null } = {}) {
  const out = new Map();
  for (const c of candidates) {
    const command = c.command || commandOf(c.title);
    if (!command || !ships[command]) continue;
    if (library && !library.includes(command)) continue;
    if (c.state === 'declined' || c.state === 'superseded') continue;
    const prev = out.get(command);
    // The oldest candidate is the one whose evidence the command answered.
    if (!prev || String(c.at || c.created_at || '') < String(prev.filedAt || '')) {
      out.set(command, { command, candidate: c.id, filedAt: c.at || c.created_at || null, shippedAt: ships[command] });
    }
  }
  return [...out.values()].sort((a, b) => a.shippedAt.localeCompare(b.shippedAt));
}

/**
 * Time to adopt: from the merge to the first call by a session that did not build it.
 * The builder is the candidate's own bead — its window runs the command while writing it.
 * `null` with a reason when the log does not reach back to the ship, because a first call
 * seen in a log that began later is not a first call.
 */
export function adoptionOf({ command, candidate, shippedAt }, calls = [], since = null) {
  const from = t(shippedAt);
  const first = calls
    .filter((c) => c.skill === command && c.session && c.bead !== candidate && t(c.at) >= from)
    .reduce((min, c) => (!min || c.at < min ? c.at : min), null);
  const covered = Boolean(since && t(since) <= from);
  if (first && covered) return { firstCallAt: first, adoptDays: Math.round(((t(first) - from) / DAY_MS) * 10) / 10, covered };
  return { firstCallAt: first, adoptDays: null, covered };
}

/** Median tokens and prompt bytes of worker sessions started in [from, to). */
function costIn(sessions, from, to) {
  const list = sessions.filter((s) => {
    const at = t(s.startedAt || s.endedAt);
    return Number.isFinite(at) && at >= from && at < to;
  });
  const prompt = list.map((s) => Number(s.promptBytes)).filter((n) => Number.isFinite(n) && n > 0);
  return {
    sessions: list.length,
    medianTokens: median(list.map((s) => tokensOf(s.tokens)).filter((n) => n > 0)),
    medianPromptBytes: median(prompt),
    withPromptBytes: prompt.length,
  };
}

/**
 * One command's check — pure, so a suite can hand it every shape of history.
 *
 * `calls` is the call log, `since` when it began; `misses` the audit ledgers' miss rows
 * (`{ existing, sessions, at }`); `sessions` the archive's `meta.json` objects.
 */
export function checkOne(row, { calls = [], since = null, misses = [], sessions = [], now = Date.now(), days = CHECK_AFTER_DAYS } = {}) {
  const shipped = t(row.shippedAt);
  const start = windowStart(row.shippedAt, since) || row.shippedAt;
  const from = t(start);
  const to = from + days * DAY_MS;
  const inWindow = (at) => {
    const x = t(at);
    return Number.isFinite(x) && x >= from && x < to;
  };
  const mine = calls.filter((c) => c.skill === row.command && inWindow(c.at));
  const callSessions = new Set(mine.map((c) => c.session).filter(Boolean));
  const byHand = misses.filter((m) => (m.existing || m.slug) === row.command && inWindow(m.at));
  const handSessions = new Set(byHand.flatMap((m) => m.sessions || []));
  let verdict;
  if (!mine.length && !byHand.length) verdict = 'unused';
  else if (handSessions.size >= callSessions.size && byHand.length) verdict = 'still-by-hand';
  else verdict = 'adopted';
  return {
    command: row.command,
    candidate: row.candidate,
    shippedAt: row.shippedAt,
    windowDays: days,
    windowStart: new Date(from).toISOString(),
    windowEnd: new Date(to).toISOString(),
    late: from > shipped,
    checkedAt: new Date(now).toISOString(),
    callLogFrom: since,
    calls: mine.length,
    callSessions: callSessions.size,
    byHand: byHand.length,
    byHandSessions: handSessions.size,
    ...adoptionOf(row, calls, since),
    cost: { before: costIn(sessions, shipped - days * DAY_MS, shipped), after: costIn(sessions, shipped, shipped + days * DAY_MS) },
    verdict,
  };
}

/** The rows whose window is over and that have no stored check yet. No log, nothing due. */
export function dueChecks(rows, done = [], now = Date.now(), { since = null, days = CHECK_AFTER_DAYS } = {}) {
  const have = new Set(done.map((c) => c.command));
  return rows.filter((r) => {
    const start = windowStart(r.shippedAt, since);
    return start && !have.has(r.command) && now - t(start) >= days * DAY_MS;
  });
}

/** The stored checks for a workspace, oldest first. */
export async function readChecks(dir, workspace) {
  const main = await ok(mainCheckout(dir));
  if (!main) return [];
  const raw = await readRefFile(main, checksRef(workspace), CHECKS_FILE);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function storeChecks(dir, workspace, list, added) {
  const main = await mainCheckout(dir);
  const ref = checksRef(workspace);
  const expect = (await refTip(main, ref)) || '';
  const tree = await writeTree(main, [[CHECKS_FILE, Buffer.from(JSON.stringify(list, null, 1) + '\n')]]);
  const msg = [`skill checks ${workspace} · ${added.length} new`, '', ...added.map((c) => `${c.command} ${c.verdict} (${c.calls} call(s), ${c.byHand} miss(es))`)].join('\n');
  return commitToRef(main, ref, tree, msg, { expect });
}

/**
 * Run every check that has come due and store it; return all of them plus the live
 * time-to-adopt per shipped candidate. Never throws past a read — a store that would not
 * take the commit is reported, and the next pass tries again because nothing was stored.
 */
export async function runChecks({ dir, workspace, candidates = [], library = null, ships = null, calls = [], misses = [], sessions = [], now = Date.now(), store = true } = {}) {
  const since = calls.reduce((min, c) => (!min || c.at < min ? c.at : min), null);
  const shipped = shippedCandidates({ candidates, ships: ships || (await shipDates(dir)), library });
  const done = await readChecks(dir, workspace);
  const added = dueChecks(shipped, done, now, { since }).map((row) => checkOne(row, { calls, since, misses, sessions, now }));
  let problem = '';
  if (added.length && store) {
    try {
      await storeChecks(dir, workspace, [...done, ...added], added);
    } catch (err) {
      problem = `the checks could not be stored — ${String(err?.message || err).split('\n')[0]}`;
    }
  }
  const checks = [...done, ...added];
  const adoption = shipped.map((r) => ({
    command: r.command,
    candidate: r.candidate,
    shippedAt: r.shippedAt,
    ...adoptionOf(r, calls, since),
    dueAt: since ? new Date(t(windowStart(r.shippedAt, since)) + CHECK_AFTER_DAYS * DAY_MS).toISOString() : null,
    checked: done.some((c) => c.command === r.command) || added.some((c) => c.command === r.command),
  }));
  return { checks, added, adoption, summary: summarise(checks), problem };
}

/** The verdict counts, and the before/after medians across every check that has both. */
export function summarise(checks = []) {
  const verdicts = Object.fromEntries(Object.keys(VERDICTS).map((v) => [v, 0]));
  for (const c of checks) if (c.verdict in verdicts) verdicts[c.verdict] += 1;
  const pair = (k) => {
    const both = checks.filter((c) => c.cost?.before?.[k] != null && c.cost?.after?.[k] != null);
    return { n: both.length, before: median(both.map((c) => c.cost.before[k])), after: median(both.map((c) => c.cost.after[k])) };
  };
  return { checks: checks.length, verdicts, tokens: pair('medianTokens'), promptBytes: pair('medianPromptBytes') };
}

/** A tracker row's candidate state, by the rules lib/skills.js `candidateState` keeps. */
const stateOf = (row) =>
  supersededBy(row) ? 'superseded' : String(row.close_reason || '').startsWith(REVOKED_PREFIX) ? 'declined' : 'other';

/**
 * The whole check for one workspace, from what lib/outcomes.js already holds — every
 * tracker row and every session `meta.json` — plus what only this needs: the library and
 * the ship dates of the first checkout, every checkout's audit misses, and the call log.
 * What the rollup stores as `skills`.
 */
export async function skillEffect({ dirs = [], workspace, beads = [], sessions = [], calls = null, now = Date.now(), store = true } = {}) {
  const dir = dirs[0];
  if (!dir) return null;
  const candidates = beads
    .filter((b) => (b.labels || []).includes(CANDIDATE_LABEL))
    .map((b) => ({ id: b.id, title: b.title, at: b.created_at, state: stateOf(b) }));
  const library = await skillLibrary(dir);
  const misses = [];
  for (const d of [...new Set(dirs)]) {
    const ledger = await readLedger(d).catch(() => null);
    for (const m of ledger?.misses || []) misses.push(m);
  }
  const out = await runChecks({ dir, workspace, candidates, library, calls: calls || readCalls(), misses, sessions, now, store });
  return {
    checkAfterDays: CHECK_AFTER_DAYS,
    verdicts: VERDICTS,
    summary: out.summary,
    checks: out.checks,
    adoption: out.adoption,
    problem: out.problem,
  };
}
