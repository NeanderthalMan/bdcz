/**
 * The weekly outcome rollup — the scoreboard every other change is judged against (bc-ip8t0.3).
 *
 * Nothing in beadcause tracked outcome quality over time. Attempt counters, merge-queue
 * attempts, `ctx:*` labels and the skill-call log are all *current state*; none of them is
 * a series, so no change to the brief, the gates, the tools or the model routing could be
 * shown to have helped. This file turns what is already recorded into one record per week
 * per workspace, and keeps it.
 *
 * ## Where each number comes from
 *
 * Four sources, all of them already written by something else — this file stores nothing
 * it did not derive:
 *
 * - **The session archive** (`refs/beadcause/sessions/<bead>`, lib/sessionlog.js): one
 *   commit per worker run, whose `meta.json` carries the outcome, the model, the tier, the
 *   tokens and the start and end. Every commit on every chain is read, not just the tips.
 * - **Pull requests** from `gh pr list --state all`: when each opened, merged or closed
 *   unmerged, and the branch, which names the bead.
 * - **Merge-beads** (lib/mergebead.js) from the tracker: the queue's `attempts` on each,
 *   which is what "first pass" is read from.
 * - **Every bead** from the tracker: which questions were filed, and when.
 *
 * ## What each metric means, exactly
 *
 * Written down because a scoreboard whose definitions drift is worse than none: a week
 * that looks better because the counting changed is the precise failure this exists to
 * prevent. `DEFINITIONS` below is the same text the page draws under the chart.
 *
 * ## Gaps are gaps
 *
 * A week a source did not cover is not a week where nothing happened. Every source states
 * the span it covers (`sources.<name>.from/to`), every week names the sources it is
 * `missing`, and a metric whose source is missing for a week is `null` — never `0`. A week
 * no source covers at all is `gap: true`, and the page draws it as a break in the line.
 * The session archive on any one host is partial while the stores are split across
 * machines (bc-ip8t0.1), and this is how that shows instead of reading as a quiet month.
 *
 * ## Where it is kept
 *
 * `refs/beadcause/outcomes/<workspace>` in the workspace's first checkout, a commit per
 * recompute whose tree is one `rollup.json` — the same shape as every other learning store
 * (lib/gitref.js), so whatever replicates `refs/beadcause/*` carries it too, and one ref per
 * workspace means a sync that must keep one workspace's records on one machine can name
 * exactly the refs it may move. History is the commit chain: `git log` on the ref is every
 * rollup ever computed, so a past week's number can be checked against what it said then.
 */
import { execFile } from 'node:child_process';
import { git, gitInput, ok, mainCheckout, writeTree, commitToRef, readRefFile, refTip } from './gitref.js';
import { isMergeBead, queueState } from './mergebead.js';
import { skillEffect } from './skilleffect.js';
import { flakeReport, DEFINITIONS as FLAKE_DEFINITIONS } from './flakerate.js';
import { autoEndorseAllowed } from './spaces.js';
import { retireSweep } from './skillretire.js';
import { COVERAGE_DEFINITIONS, coverage as incidentCoverage } from './incidentsweep.js';

export const OUTCOMES_PREFIX = 'refs/beadcause/outcomes';
export const ROLLUP_FILE = 'rollup.json';
/** Bumped whenever a definition changes, so two rollups that disagree can say why. */
export const ROLLUP_VERSION = 3; // 2: carries `incidents` coverage (bc-ip8t0.18); 3: carries `flakes` and the weekly false-red rate (bc-ip8t0.21)
/** How stale the stored rollup may get before the daemon's sweep recomputes it. */
export const RECOMPUTE_MS = 6 * 60 * 60 * 1000;
/** lib/advocate.js's default `maxAttemptsPerBead`, used when the config names none. */
export const DEFAULT_ATTEMPT_CAP = 2;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export const outcomesRef = (workspace) => `${OUTCOMES_PREFIX}/${String(workspace).replace(/[^A-Za-z0-9._-]/g, '_')}`;

export const DEFINITIONS = {
  deliveries: 'Worker sessions that ended delivered — a pull request opened and queued.',
  handbackRate: 'Sessions that ended handing the work back (a question or a decision), over all sessions that ended.',
  declineRate: 'Pull requests closed without merging, over pull requests merged or closed that week.',
  attemptsPerMergedBead: 'For each bead whose pull request merged that week, the worker sessions archived against it up to the merge — averaged.',
  firstPassRate: 'Merge-queue merges that landed on the first try (no attempt spent on a red check or a conflict), over all queue merges that week.',
  readyToMerge: 'Hours from a pull request opening to its merge — median and p90, by the week it merged.',
  questionsPerBead: 'Questions filed (beads labelled human, not merge-beads), over distinct beads that had a worker session that week.',
  retiredAtCap: 'Beads whose session count reached the attempt cap that week without any of those sessions delivering.',
  tokensPerMergedBead: 'All tokens (input, cache write, cache read, output) of the sessions counted in attempts per merged bead, over those beads.',
  falseRedRate: FLAKE_DEFINITIONS.falseRedRate,
};

/** Monday 00:00 UTC of the week holding `at`, as `YYYY-MM-DD`; null for an unreadable date. */
export function weekOf(at) {
  const t = typeof at === 'number' ? at : Date.parse(at || '');
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/** Every week from `from` to `to` inclusive, both as `weekOf` keys. */
export function weeksBetween(from, to) {
  const out = [];
  if (!from || !to) return out;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += WEEK_MS) out.push(weekOf(t));
  return out;
}

/**
 * The model family — `opus`, `sonnet`, `haiku`, `fable`. A session's `model` is the alias it
 * was routed to (`opus[1m]`) and its `ran` the id it actually ran (`claude-opus-5-5`); both
 * name the same column, and `[1m]` is a context window, not a different model.
 */
export const modelName = (m) => {
  const s = String(m || '').toLowerCase();
  return /\b(?:claude-)?(opus|sonnet|haiku|fable)\b/.exec(s.replace(/[-[]/g, ' '))?.[1] || (s.trim() ? s.replace(/\[[^\]]*\]$/, '').trim() : 'unknown');
};

/** The model a session actually ran (`ran`), else the one it was routed to. */
export const sessionModel = (meta) => modelName((Array.isArray(meta?.ran) && meta.ran[0]) || meta?.model);
export const sessionTier = (meta) => String(meta?.tier || '').trim() || 'none';

/** Total tokens of one session's `tokens` block. */
export const tokensOf = (t) =>
  ['input', 'cacheCreation', 'cacheRead', 'output'].reduce((n, k) => n + (Number(t?.[k]) || 0), 0);

/** The bead a branch was cut for — `bc-ip8t0.10-one-word` → `bc-ip8t0.10`. */
export function beadOfBranch(branch, prefixes = null) {
  const m = /^([a-z][a-z0-9]*-[a-z0-9]+(?:\.\d+)*)(?:-|$)/.exec(String(branch || ''));
  if (!m) return null;
  if (prefixes && !prefixes.some((p) => m[1].startsWith(`${p}-`))) return null;
  return m[1];
}

/**
 * `Merge #503 — bc-ip8t0.32: …` → `{ pr: 503, bead: 'bc-ip8t0.32' }`, and the same for a
 * stranded card retitled `Re-land #503 — …` (bc-xl7n.321.3).
 */
export function mergeBeadSubject(title) {
  const m = /^(?:Merge|Re-land) #(\d+)\??\s*[—-]\s*([a-z][a-z0-9]*-[a-z0-9]+(?:\.\d+)*)/.exec(String(title || ''));
  return m ? { pr: Number(m[1]), bead: m[2] } : null;
}

/** Nearest-rank percentile of a list of numbers; null for an empty one. */
export function percentile(values, p) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
}

const ratio = (num, den) => (den > 0 ? num / den : null);
const round = (n, places = 3) => (n == null ? null : Math.round(n * 10 ** places) / 10 ** places);

/** Earliest and latest of some ISO dates, or nulls. */
function span(dates) {
  const ok = dates.filter((d) => Number.isFinite(Date.parse(d || ''))).sort();
  return { from: ok[0] || null, to: ok[ok.length - 1] || null, n: dates.length };
}

/**
 * The rollup itself — pure, so the tests can hand it every shape of history.
 *
 * `sessions`: `meta.json` objects. `prs`: `{ number, createdAt, mergedAt, closedAt, state,
 * headRefName }`. `beads`: tracker rows (`bd list --json`). `available`: which sources
 * could be read at all — a source that failed is missing for every week, not empty.
 */
export function rollup({ sessions = [], prs = [], beads = [], available = {}, now = Date.now(), attemptCap = DEFAULT_ATTEMPT_CAP, prefixes = null } = {}) {
  const have = { sessions: true, prs: true, beads: true, ...available };
  const runs = sessions
    .filter((s) => s && s.bead && Number.isFinite(Date.parse(s.startedAt || s.endedAt || '')))
    .map((s) => ({ ...s, at: s.endedAt || s.startedAt, model: sessionModel(s), tier: sessionTier(s) }))
    .sort((a, b) => String(a.startedAt || a.at).localeCompare(String(b.startedAt || b.at)));

  // The model and tier a bead's events are attributed to: its last delivering session, else
  // its last session. One answer per bead, so a pull request and the question that preceded
  // it land in the same column.
  const byBead = new Map();
  for (const r of runs) {
    if (!byBead.has(r.bead)) byBead.set(r.bead, []);
    byBead.get(r.bead).push(r);
  }
  const attribution = (bead) => {
    const list = byBead.get(bead) || [];
    const pick = [...list].reverse().find((r) => r.outcome === 'delivered') || list[list.length - 1];
    return pick ? { model: pick.model, tier: pick.tier } : { model: 'unknown', tier: 'none' };
  };

  // The merge-beads, keyed by pull request number, for first pass and for naming the bead.
  const mergeRows = beads.filter(isMergeBead);
  const mergeByPr = new Map();
  for (const row of mergeRows) {
    const subj = mergeBeadSubject(row.title);
    if (subj) mergeByPr.set(subj.pr, { ...subj, row });
  }

  // Every event, as { kind, week, bead, model, tier, ...values }.
  const events = [];
  const push = (kind, at, bead, extra = {}, who = null) => {
    const week = weekOf(at);
    if (!week) return;
    events.push({ kind, week, bead, ...(who || attribution(bead)), ...extra });
  };

  for (const r of runs) push('session', r.at, r.bead, { outcome: r.outcome }, { model: r.model, tier: r.tier });

  // Retired at the cap: the session that reached the cap, when none up to it delivered.
  for (const [bead, list] of byBead) {
    if (list.length < attemptCap) continue;
    const upTo = list.slice(0, attemptCap);
    if (upTo.some((r) => r.outcome === 'delivered' || r.outcome === 'done')) continue;
    const last = upTo[upTo.length - 1];
    push('retired', last.at, bead, {}, { model: last.model, tier: last.tier });
  }

  for (const pr of prs) {
    const bead = mergeByPr.get(pr.number)?.bead || beadOfBranch(pr.headRefName, prefixes);
    push('prOpened', pr.createdAt, bead);
    if (pr.mergedAt) {
      const hours = (Date.parse(pr.mergedAt) - Date.parse(pr.createdAt)) / 3_600_000;
      let attempts = null;
      let tokens = null;
      const list = bead ? (byBead.get(bead) || []).filter((r) => String(r.startedAt || r.at) <= pr.mergedAt) : [];
      if (list.length) {
        attempts = list.length;
        tokens = list.reduce((n, r) => n + tokensOf(r.tokens), 0);
      }
      push('merged', pr.mergedAt, bead, { hours: Number.isFinite(hours) ? hours : null, attempts, tokens });
    } else if (String(pr.state).toUpperCase() === 'CLOSED' && pr.closedAt) {
      push('declined', pr.closedAt, bead);
    }
  }

  for (const { bead, row } of mergeByPr.values()) {
    if (row.status !== 'closed' || !/^Merged #/.test(String(row.close_reason || ''))) continue;
    push('queueMerge', row.closed_at, bead, { clean: queueState(row).attempts === 0 });
  }

  // Questions: blocks on a work bead are not recorded on the question's row in every
  // tracker, so a question is attributed to the bead it blocks when the edge is there.
  const blocks = new Map();
  for (const b of beads) for (const d of b.dependencies || []) if (d.type === 'blocks') blocks.set(d.depends_on_id, b.id);
  for (const b of beads) {
    if (isMergeBead(b) || b.issue_type === 'epic') continue;
    if (!(b.labels || []).includes('human')) continue;
    push('question', b.created_at, blocks.get(b.id) || b.id);
  }

  // What each source covers, so a week before a source's first record is a gap in it.
  const sources = {
    sessions: have.sessions ? span(runs.map((r) => r.startedAt || r.at)) : null,
    prs: have.prs ? span(prs.map((p) => p.createdAt)) : null,
    beads: have.beads ? span(beads.map((b) => b.created_at)) : null,
  };
  const covered = (name, week) => {
    const s = sources[name];
    if (!s || !s.from) return false;
    return week >= weekOf(s.from) && week <= weekOf(now);
  };

  const starts = Object.values(sources).filter((s) => s?.from).map((s) => weekOf(s.from));
  const first = starts.sort()[0] || weekOf(now);
  const weeks = weeksBetween(first, weekOf(now));

  const cell = (list, week) => {
    const has = { sessions: covered('sessions', week), prs: covered('prs', week), beads: covered('beads', week) };
    const of = (k) => list.filter((e) => e.kind === k);
    const ses = of('session');
    const merged = of('merged');
    const qm = of('queueMerge');
    const withRuns = merged.filter((e) => e.attempts != null);
    const hours = merged.map((e) => e.hours).filter(Number.isFinite);
    const worked = new Set(ses.map((e) => e.bead)).size;
    const resolved = merged.length + of('declined').length;
    return {
      sessions: has.sessions ? ses.length : null,
      deliveries: has.sessions ? ses.filter((e) => e.outcome === 'delivered').length : null,
      handbacks: has.sessions ? ses.filter((e) => e.outcome === 'handback').length : null,
      handbackRate: has.sessions ? round(ratio(ses.filter((e) => e.outcome === 'handback').length, ses.length)) : null,
      prsOpened: has.prs ? of('prOpened').length : null,
      merged: has.prs ? merged.length : null,
      declined: has.prs ? of('declined').length : null,
      declineRate: has.prs ? round(ratio(of('declined').length, resolved)) : null,
      attemptsPerMergedBead: has.prs && has.sessions ? round(ratio(withRuns.reduce((n, e) => n + e.attempts, 0), withRuns.length), 2) : null,
      mergedWithRuns: has.prs && has.sessions ? withRuns.length : null,
      queueMerges: has.beads ? qm.length : null,
      firstPassRate: has.beads ? round(ratio(qm.filter((e) => e.clean).length, qm.length)) : null,
      readyToMerge: has.prs ? { n: hours.length, medianHours: round(percentile(hours, 50), 1), p90Hours: round(percentile(hours, 90), 1) } : null,
      questions: has.beads ? of('question').length : null,
      beadsWorked: has.sessions ? worked : null,
      questionsPerBead: has.beads && has.sessions ? round(ratio(of('question').length, worked), 2) : null,
      retiredAtCap: has.sessions ? of('retired').length : null,
      tokensPerMergedBead: has.prs && has.sessions ? round(ratio(withRuns.reduce((n, e) => n + e.tokens, 0), withRuns.length), 0) : null,
    };
  };

  const split = (list, week, key) => {
    const out = {};
    for (const name of [...new Set(list.map((e) => e[key]))].sort()) out[name] = cell(list.filter((e) => e[key] === name), week);
    return out;
  };

  const records = weeks.map((week) => {
    const list = events.filter((e) => e.week === week);
    const missing = ['sessions', 'prs', 'beads'].filter((s) => !covered(s, week));
    return {
      week,
      gap: missing.length === 3 || (!list.length && missing.length > 0),
      missing,
      total: cell(list, week),
      byModel: split(list, week, 'model'),
      byTier: split(list, week, 'tier'),
    };
  });

  return {
    version: ROLLUP_VERSION,
    computedAt: new Date(now).toISOString(),
    attemptCap,
    definitions: DEFINITIONS,
    sources,
    weeks: records,
  };
}

// ── Reading the sources ─────────────────────────────────────────────────────

/** Every `meta.json` on every session chain in a checkout — one rev-list, one cat-file. */
export async function readSessions(dir) {
  const main = await ok(mainCheckout(dir));
  if (!main) return null;
  const list = await ok(git(main, ['rev-list', '--glob=refs/beadcause/sessions/*']));
  if (list == null) return null;
  const shas = list.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!shas.length) return [];
  const out = await ok(gitInput(main, ['cat-file', '--batch'], shas.map((s) => `${s}:meta.json`).join('\n') + '\n'));
  if (out == null) return null;
  return parseBatch(out);
}

/** `git cat-file --batch` output → the JSON objects in it, skipping `missing` entries. */
export function parseBatch(text) {
  const out = [];
  const buf = Buffer.from(String(text), 'utf8');
  let i = 0;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) break;
    const header = buf.slice(i, nl).toString('utf8');
    i = nl + 1;
    const m = /^[0-9a-f]+ blob (\d+)$/.exec(header);
    if (!m) continue; // `<name> missing`
    const size = Number(m[1]);
    const body = buf.slice(i, i + size).toString('utf8');
    i += size + 1;
    try {
      out.push(JSON.parse(body));
    } catch {
      // A corrupt meta.json is one run missing from the series, not a failed rollup.
    }
  }
  return out;
}

const PR_JSON = 'number,state,createdAt,mergedAt,closedAt,headRefName';

/** Every pull request of a checkout's GitHub repo, or null when `gh` cannot answer. */
export function readPrs(dir, { gh = defaultGh } = {}) {
  return gh(dir, ['pr', 'list', '--state', 'all', '--limit', '5000', '--json', PR_JSON]).then(
    (out) => {
      try {
        const rows = JSON.parse(out);
        return Array.isArray(rows) ? rows : null;
      } catch {
        return null;
      }
    },
    () => null
  );
}

function defaultGh(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('gh', args, { cwd, timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

// ── Keeping it ──────────────────────────────────────────────────────────────

/** The stored rollup for a workspace, or null if none has been computed in this checkout. */
export async function readRollup(dir, workspace) {
  const main = await ok(mainCheckout(dir));
  if (!main) return null;
  const text = await readRefFile(main, outcomesRef(workspace), ROLLUP_FILE);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Write a rollup as the next commit on the workspace's ref. */
export async function storeRollup(dir, workspace, data) {
  const main = await mainCheckout(dir);
  const ref = outcomesRef(workspace);
  const expect = (await refTip(main, ref)) || '';
  const tree = await writeTree(main, [[ROLLUP_FILE, Buffer.from(JSON.stringify(data, null, 1) + '\n')]]);
  const last = data.weeks[data.weeks.length - 1];
  const msg = `outcomes ${workspace} · ${data.weeks.length} week(s) · ${last ? `${last.week}: ${last.total.deliveries ?? '—'} delivered, ${last.total.merged ?? '—'} merged` : 'empty'}`;
  return commitToRef(main, ref, tree, msg, { expect });
}

/**
 * Compute and store one workspace's rollup from every checkout it has.
 *
 * `checkouts` is lib/skills.js's `checkoutsOf` shape. Sessions and pull requests are
 * gathered from every checkout and de-duplicated (a session by its id, a pull request by
 * number within a repo); the rollup is stored in the first checkout that has a directory.
 */
export async function computeWorkspace({ bd, ws, checkouts, attemptCap = DEFAULT_ATTEMPT_CAP, gh, now = Date.now(), store = true, skillCalls = null, cfg = null, config = cfg, retire = retireSweep }) {
  const dirs = checkouts.map((c) => c.dir).filter(Boolean);
  if (!dirs.length) return { workspace: ws.name, problem: 'no checkout to read or store in' };
  const available = { sessions: false, prs: false, beads: false };
  const sessions = new Map();
  const prs = new Map();
  for (const dir of [...new Set(dirs)]) {
    const s = await readSessions(dir);
    if (s) {
      available.sessions = true;
      for (const m of s) sessions.set(m.sessionId || `${m.bead}@${m.startedAt}`, m);
    }
    const p = await readPrs(dir, gh ? { gh } : {});
    if (p) {
      available.prs = true;
      for (const r of p) prs.set(`${dir}#${r.number}`, r);
    }
  }
  let beads = [];
  try {
    beads = (await bd.listAll(ws)) || [];
    available.beads = true;
  } catch {
    // Missing for every week, which the rollup draws as a gap.
  }
  const prefix = ws.prefix || (beads[0]?.id || '').split('-')[0] || null;
  const mine = [...sessions.values()].filter((m) => !m.workspace || m.workspace === ws.name);
  const data = rollup({
    sessions: mine,
    prs: [...prs.values()],
    beads,
    available,
    now,
    attemptCap,
    prefixes: prefix ? [prefix] : null,
  });
  data.workspace = ws.name;
  // bc-ip8t0.16 — whether each shipped skill-candidate command stopped the work it was
  // built for. Its own ref holds the checks (lib/skilleffect.js); the rollup carries them
  // so the page that draws outcomes draws these beside them. A failure here is a rollup
  // without the section, never a rollup that was not stored.
  try {
    data.skills = await skillEffect({ dirs, workspace: ws.name, beads, sessions: mine, calls: skillCalls, now, store });
  } catch (err) {
    data.skills = { problem: String(err?.message || err).split('\n')[0] };
  }
  // bc-ip8t0.21 — the flake sweep: each suite's failure and false-red rate from the gate
  // records and CI's logs, one bead per suite over the line, and the false-red rate per
  // week beside the other outcomes. The last rollup carries its CI-log cache and which
  // bead each flaky suite is on, so nothing is fetched or filed twice. A failure here is
  // a rollup without the section, never a rollup that was not stored.
  try {
    const prior = (await readRollup(dirs[0], ws.name).catch(() => null))?.flakes || null;
    data.flakes = await flakeReport({
      dirs,
      bd,
      ws,
      beads,
      prior: prior?.problem ? null : prior,
      gh: gh || defaultGh,
      now,
      store,
      weekOf,
      endorsed: cfg ? autoEndorseAllowed(cfg, ws.name) : false,
      config: cfg?.flakes || {},
    });
    addFalseReds(data, data.flakes);
  } catch (err) {
    data.flakes = { problem: String(err?.message || err).split('\n')[0] };
  }
  // bc-ip8t0.42 — a retirement bead for each `b7e-*` command no host has called in a
  // covered month. Only the daemon's own pass (`cfg` given) files; the rollup carries
  // what the pass decided, including why it is not ready, so the page can say so.
  if (cfg && retire) {
    try {
      const out = await retire({ bd, ws, dirs, beads, cfg, now, store });
      if (out) data.retirement = out;
    } catch (err) {
      data.retirement = { problem: String(err?.message || err).split('\n')[0] };
    }
  }
  // bc-ip8t0.18 — of the incidents in this tracker, how many have a post-incident review, a
  // corrective action and an effectiveness check (lib/incidentsweep.js). From the same
  // `bd list --all` the rollup already read; a failure is a rollup without the section.
  if (available.beads) {
    try {
      data.incidents = { ...incidentCoverage(beads, { config, now }), definitions: COVERAGE_DEFINITIONS };
    } catch (err) {
      data.incidents = { problem: String(err?.message || err).split('\n')[0] };
    }
  }
  if (store) await storeRollup(dirs[0], ws.name, data);
  return { workspace: ws.name, data, dir: dirs[0] };
}

/**
 * Put the flake sweep's weekly counts on the rollup's weeks: `falseRedRate`, `redRuns` and
 * `falseReds` on each week's `total`. A week before the first gate or CI record is not
 * covered and stays `null`, like any other source's gap; a covered week with no red run
 * has a rate of `null` too, because there was nothing to be false about.
 */
export function addFalseReds(data, flakes) {
  const from = flakes?.sources?.from ? weekOf(flakes.sources.from) : null;
  for (const w of data.weeks || []) {
    const covered = from && w.week >= from;
    const c = covered ? flakes.weekly?.[w.week] || { runs: 0, reds: 0, falseReds: 0 } : null;
    w.total = {
      ...w.total,
      gateRuns: c ? c.runs : null,
      redRuns: c ? c.reds : null,
      falseReds: c ? c.falseReds : null,
      falseRedRate: c ? round(ratio(c.falseReds, c.reds)) : null,
    };
  }
}

/**
 * The daemon's half: recompute each workspace whose stored rollup is older than
 * `RECOMPUTE_MS`, one at a time, with a latch so a slow pass is never doubled.
 * Never rejects — a failure is logged and left for the next sweep.
 */
export function createOutcomes({ cfg, bd, checkoutsOf, log = console, observing = false }) {
  let running = null;
  const cap = () => Number(cfg?.advocate?.maxAttemptsPerBead) || DEFAULT_ATTEMPT_CAP;
  async function pass(now) {
    for (const ws of cfg.workspaces || []) {
      try {
        const checkouts = checkoutsOf(cfg, ws);
        const dir = checkouts.find((c) => c.dir)?.dir;
        if (!dir) continue;
        const stored = await readRollup(dir, ws.name);
        if (stored && stored.version === ROLLUP_VERSION && now - Date.parse(stored.computedAt) < RECOMPUTE_MS) continue;
        const out = await computeWorkspace({ bd, ws, checkouts, attemptCap: cap(), now, cfg });
        if (out.problem) log.error(`[outcomes] ${ws.name}: ${out.problem}`);
      } catch (err) {
        log.error(`[outcomes] ${ws.name}: ${String(err?.message || err).split('\n')[0]}`);
      }
    }
  }
  return {
    sweep(now = Date.now()) {
      if (observing || running) return running;
      running = pass(now).finally(() => {
        running = null;
      });
      return running;
    },
  };
}
