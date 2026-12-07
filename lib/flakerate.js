/**
 * Which suites are flaky, measured by a job rather than noticed by whoever trips on one
 * (bc-ip8t0.21).
 *
 * `b7e-flake` (lib/flake.js) and `b7e-stillred` answer "is this suite flaky?" for the one
 * session that thought to ask. Nothing aggregated what every gate already wrote down:
 * `.claude/gate-runs/*.jsonl` held ~1000 run records on the laptop and nobody read them
 * on a schedule. This file reads them, and CI's own runs, and turns them into a failure
 * rate per suite, a weekly false-red rate, and one bead per suite that crosses the line.
 *
 * It runs inside the outcome rollup's sweep (lib/outcomes.js, every six hours per
 * workspace), and what it computes is stored on that rollup — so the false-red rate is
 * drawn beside every other outcome on the Skills page, and the CI-log cache and the
 * bead bookkeeping ride the same ref instead of needing a store of their own.
 *
 * ## What "false red" means here
 *
 * `runGate` (lib/gate.js, bc-iaju1.2) already re-runs every failed suite once, alone,
 * after the parallel pass, and the record keeps both lines: the first `result` for a
 * suite is its verdict under load, a second line marked `retry: true` is its verdict
 * solo. **A suite that failed and then passed its solo retry is a false red** — nothing
 * in the tree changed between the two, so the first verdict was the suite, not the code.
 * CI's shards run under `b7e-gate` too, so the same two lines (`[n/m] FAIL suite`, then
 * `[retry] ok suite`) are in every CI job's log.
 *
 * - A suite's **failure rate** is its first-attempt failures over the runs that ran it.
 *   That includes real failures on a branch somebody is still fixing, which is why it is
 *   reported and not acted on.
 * - A suite's **false-red rate** is its false reds over the runs that ran it, and it is
 *   the one the threshold is on: a branch with a real bug fails its retry too.
 * - A run is **red** when any suite failed its first attempt, and a **false red** when
 *   every one of those passed its retry. A run whose failures were never retried (a
 *   `--no-retry` gate, or one killed before its retries) cannot be judged either way and
 *   is left out of both, rather than counted as a true red it may not have been.
 *
 * ## Counting a CI run
 *
 * A CI run is one workflow run of `test.yml`, which runs every suite across its shards;
 * its log is fetched once (`gh run view --log`), boiled down to the failures and their
 * retries, and cached on the rollup by run id, so each run costs one fetch in its life.
 * A run whose log names no suite at all (refused unstarted, cancelled before the gate)
 * is cached as empty and counts for nothing. Every parsed CI run counts as having run
 * every suite — true of the full suite, slightly generous to a suite added mid-window.
 *
 * ## One bead per suite, updated rather than re-filed
 *
 * A suite over the threshold is filed once, labelled `flaky-suite`, titled
 * `Flaky suite: <suite>`. While that bead is open, a later pass that finds more false
 * reds than it last reported comments the new numbers on it instead of filing again.
 * Once it is closed, only false reds *after* the close count toward a new bead — a fix
 * that held files nothing, and one that did not is filed again, linked by its title.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runsDir } from './gaterun.js';
import { fileBeads } from './filing.js';

export const FLAKY_LABEL = 'flaky-suite';
export const FLAKY_TITLE = 'Flaky suite: ';
export const CI_WORKFLOW = 'test.yml';

/** The window a suite's rate is measured over, and the line it is judged against. */
export const DEFAULTS = {
  windowDays: 14,
  /** False reds over runs that ran it, at or above which a suite is filed... */
  threshold: 0.03,
  /** ...provided it has at least this many — one bad afternoon is not a pattern. */
  minFalseReds: 3,
  /** New CI logs fetched per pass; the rest wait for the next one. */
  maxFetch: 25,
  /** How long a cached CI run is kept, which is how far back CI's weekly series reaches. */
  keepDays: 90,
  /** New beads filed per pass, worst first; the rest are still over the line next pass. */
  maxFile: 3,
};

export const DEFINITIONS = {
  falseRedRate:
    'Gate and CI runs where every suite that failed its first attempt passed its solo retry, over runs that went red and were retried.',
  suiteFailRate: 'First-attempt failures over runs that ran the suite — real failures on a branch included.',
  suiteFalseRedRate: 'Failures that passed their solo retry, over runs that ran the suite. The threshold is on this one.',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

/** The one line out of a failure's output worth showing — an Error or FAIL line, else the last line. */
export function signatureOf(tail) {
  const lines = String(tail || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const hit =
    lines.find((l) => /\bE(?:NO|ADDR|CONN|TIMEDOUT|PIPE|ACCES|PERM|EXIST|NOTEMPTY|BUSY)[A-Z]*\b/.test(l)) ||
    lines.find((l) => /^AssertionError\b/.test(l)) ||
    lines.find((l) => /^[A-Za-z][\w.]*Error:/.test(l)) ||
    lines.find((l) => /^(FAIL|✗|not ok)\b/.test(l)) ||
    lines.filter((l) => !/^Node\.js v/.test(l)).pop() ||
    '';
  return hit.slice(0, 140);
}

// ── Reading gate-run records ────────────────────────────────────────────────

/**
 * One `.jsonl` gate record → `{ id, source, at, branch, sha, suites, failed, finished }`,
 * or null when it has no `start` line. `failed` maps each suite whose first attempt failed
 * to `{ retry: 'ok' | 'fail' | null, signature }`.
 */
export function parseGateRun(text) {
  let start = null;
  let finished = false;
  const first = new Map();
  const retry = new Map();
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type === 'start') start = r;
    else if (r.type === 'end') finished = true;
    else if (r.type === 'result' && r.suite) {
      const status = r.status === 'ok' ? 'ok' : 'fail';
      if (r.retry) retry.set(r.suite, status);
      else if (!first.has(r.suite)) first.set(r.suite, { status, tail: r.tail });
    }
  }
  if (!start) return null;
  const failed = {};
  for (const [suite, f] of first) {
    if (f.status === 'ok') continue;
    failed[suite] = { retry: retry.get(suite) || null, signature: signatureOf(f.tail) };
  }
  const suites = Array.isArray(start.suites) && start.suites.length ? start.suites : [...first.keys()];
  return {
    id: String(start.runId || ''),
    source: 'gate',
    at: start.at,
    branch: start.branch || '',
    sha: start.sha || '',
    suites,
    failed,
    finished,
  };
}

/** Every gate record under each checkout's `.claude/gate-runs` started since `since` (ms), de-duplicated by directory. */
export async function readGateRuns(dirs, { since = 0 } = {}) {
  const seen = new Set();
  const out = [];
  let available = false;
  for (const dir of dirs) {
    let root;
    try {
      root = await runsDir(dir);
    } catch {
      continue;
    }
    if (seen.has(root)) continue;
    seen.add(root);
    let names;
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    available = true;
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(root, name);
      try {
        if (fs.statSync(file).mtimeMs < since) continue;
        const run = parseGateRun(fs.readFileSync(file, 'utf8'));
        if (run && Date.parse(run.at) >= since) out.push(run);
      } catch {
        // One unreadable record is one run missing, not a failed pass.
      }
    }
  }
  return { runs: out, available };
}

// ── Reading CI ──────────────────────────────────────────────────────────────

const GATE_LINE_RE = /\[(\d+\/\d+|retry)\]\s+(ok|FAIL|TIMEOUT)\s+(\S+)/;
/** `job\tstep\t2026-11-29T20:23:51.4046970Z ` — the prefix `gh run view --log` puts on every line. */
const LOG_PREFIX_RE = /^[^\t]*\t[^\t]*\t\S+\s?/;

/**
 * A CI run's log → `{ suites, failed }` in the shape `parseGateRun` gives — the count of
 * suites it reported on, and each first-attempt failure with its retry's verdict and the
 * indented lines `b7e-gate` printed under it.
 */
export function parseCiLog(text) {
  const first = new Map();
  const retry = new Map();
  const tails = new Map();
  let open = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(ANSI_RE, '').replace(LOG_PREFIX_RE, '');
    const m = GATE_LINE_RE.exec(line);
    if (m) {
      const [, at, mark, suite] = m;
      const status = mark === 'ok' ? 'ok' : 'fail';
      open = null;
      if (at === 'retry') retry.set(suite, status);
      else if (!first.has(suite)) {
        first.set(suite, status);
        if (status === 'fail') {
          open = suite;
          tails.set(suite, []);
        }
      }
      continue;
    }
    if (open && /^\s{4,}\S/.test(line)) {
      const t = tails.get(open);
      if (t.length < 15) t.push(line.trim());
    } else open = null;
  }
  const failed = {};
  for (const [suite, status] of first) {
    if (status === 'ok') continue;
    failed[suite] = { retry: retry.get(suite) || null, signature: signatureOf((tails.get(suite) || []).join('\n')) };
  }
  return { suites: first.size, failed };
}

/**
 * CI's completed runs of `test.yml`, each parsed once: `cache` is the previous pass's
 * `{ <runId>: run }` and comes back with every newly fetched run added and anything
 * older than `keepDays` dropped. `available` is false when `gh` could not list at all.
 */
export async function readCiRuns(dir, { gh, cache = {}, now = Date.now(), maxFetch = DEFAULTS.maxFetch, keepDays = DEFAULTS.keepDays } = {}) {
  const kept = {};
  for (const [id, run] of Object.entries(cache || {})) {
    if (now - Date.parse(run?.at || '') < keepDays * DAY_MS) kept[id] = run;
  }
  let listed = null;
  try {
    const rows = JSON.parse(
      await gh(dir, [
        'run', 'list', '--workflow', CI_WORKFLOW, '--limit', '200',
        '--json', 'databaseId,headSha,headBranch,conclusion,createdAt,status,event',
      ])
    );
    listed = Array.isArray(rows) ? rows : null;
  } catch {
    listed = null;
  }
  let fetched = 0;
  for (const row of listed || []) {
    const id = Number(row?.databaseId);
    if (!Number.isFinite(id) || row.status !== 'completed') continue;
    if (kept[id] || !['success', 'failure'].includes(row.conclusion)) continue;
    if (fetched >= maxFetch) break;
    fetched++;
    let parsed = { suites: 0, failed: {} };
    try {
      parsed = parseCiLog(await gh(dir, ['run', 'view', String(id), '--log']));
    } catch {
      // Logs expire, and a run whose log cannot be read is cached as empty: it counts for
      // nothing, and it is not fetched again every six hours for ever.
    }
    kept[id] = {
      id: String(id),
      source: 'ci',
      at: row.createdAt,
      branch: row.headBranch || '',
      sha: row.headSha || '',
      conclusion: row.conclusion,
      suites: parsed.suites,
      failed: parsed.failed,
    };
  }
  return { cache: kept, available: listed != null, fetched };
}

// ── Rates ───────────────────────────────────────────────────────────────────

/** Did this run's red get judged, and was it false? `null` when it never went red. */
export function runVerdict(run) {
  const f = Object.values(run?.failed || {});
  if (!f.length) return null;
  if (f.some((x) => x.retry === null || x.retry === undefined)) return 'unjudged';
  return f.every((x) => x.retry === 'ok') ? 'false-red' : 'red';
}

/**
 * Per-suite counts over `runs` (gate and CI, already windowed by the caller):
 * `{ suite, runs, fails, falseReds, failRate, falseRedRate, falseRedAts, recent }`,
 * worst false-red rate first. A CI run counts toward every suite it is known to run —
 * see the header.
 */
export function suiteRates(runs) {
  const by = new Map();
  const get = (suite) => {
    if (!by.has(suite)) by.set(suite, { suite, runs: 0, gateRuns: 0, fails: 0, falseReds: 0, falseRedAts: [], recent: [] });
    return by.get(suite);
  };
  const ciRuns = runs.filter((r) => r.source === 'ci' && r.suites > 0);
  for (const r of runs) {
    if (r.source === 'gate') for (const s of r.suites || []) get(s).gateRuns++;
    for (const [suite, f] of Object.entries(r.failed || {})) {
      const row = get(suite);
      row.fails++;
      if (f.retry === 'ok') {
        row.falseReds++;
        row.falseRedAts.push(r.at);
      }
      row.recent.push({ at: r.at, source: r.source, id: r.id, branch: r.branch, retry: f.retry, signature: f.signature || '' });
    }
  }
  const out = [];
  for (const row of by.values()) {
    row.runs = row.gateRuns + ciRuns.length;
    delete row.gateRuns;
    row.failRate = row.runs ? Math.round((row.fails / row.runs) * 1000) / 1000 : null;
    row.falseRedRate = row.runs ? Math.round((row.falseReds / row.runs) * 1000) / 1000 : null;
    row.falseRedAts.sort();
    row.recent = row.recent.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6);
    if (row.fails) out.push(row);
  }
  return out.sort((a, b) => b.falseRedRate - a.falseRedRate || b.falseReds - a.falseReds || a.suite.localeCompare(b.suite));
}

/** The suites over the line. */
export function overThreshold(rates, { threshold = DEFAULTS.threshold, minFalseReds = DEFAULTS.minFalseReds } = {}) {
  return rates.filter((r) => r.falseReds >= minFalseReds && r.falseRedRate >= threshold);
}

/** `{ <week>: { runs, reds, falseReds } }` over every run, with `weekOf` supplied by the rollup. */
export function weeklyReds(runs, weekOf) {
  const out = {};
  for (const r of runs) {
    const week = weekOf(r.at);
    if (!week) continue;
    if (r.source === 'ci' && !(r.suites > 0)) continue;
    const w = (out[week] ||= { runs: 0, reds: 0, falseReds: 0 });
    w.runs++;
    const v = runVerdict(r);
    if (v === 'red' || v === 'false-red') w.reds++;
    if (v === 'false-red') w.falseReds++;
  }
  return out;
}

// ── The beads ───────────────────────────────────────────────────────────────

export const suiteOfTitle = (title) => (String(title || '').startsWith(FLAKY_TITLE) ? String(title).slice(FLAKY_TITLE.length).trim() : '');

const pctOf = (v) => `${Math.round((v || 0) * 1000) / 10}%`;

function evidenceLines(row) {
  return row.recent.map(
    (e) =>
      `- ${String(e.at).slice(0, 16).replace('T', ' ')} · ${e.source === 'ci' ? `CI run ${e.id}` : `gate ${e.id}`}` +
      `${e.branch ? ` on \`${e.branch}\`` : ''} · ${e.retry === 'ok' ? 'passed its retry' : e.retry === 'fail' ? 'failed its retry too' : 'not retried'}` +
      `${e.signature ? ` — \`${e.signature.replace(/`/g, "'")}\`` : ''}`
  );
}

/** The bead a suite over the line is filed as. */
export function flakyBead(row, { windowDays = DEFAULTS.windowDays, threshold = DEFAULTS.threshold } = {}) {
  return {
    title: `${FLAKY_TITLE}${row.suite}`,
    type: 'bug',
    priority: 2,
    labels: [FLAKY_LABEL],
    files: [row.suite],
    complexity: 'medium',
    description: [
      `\`${row.suite}\` failed and then passed its solo retry ${row.falseReds} times in the last ${windowDays} days — ` +
        `${pctOf(row.falseRedRate)} of the ${row.runs} gate and CI runs that ran it, over the ${pctOf(threshold)} line. ` +
        `Counting real failures as well, it failed its first attempt ${row.fails} times (${pctOf(row.failRate)}).`,
      'A suite that fails under load and passes alone is red for no reason in the tree: every one of those reds cost a session a triage, or the merge queue an attempt.',
      `Most recent failures:\n${evidenceLines(row).join('\n')}`,
      `Measure it yourself: \`b7e-flake ${row.suite} --runs 20\`. Filed by the flake sweep (lib/flakerate.js), which comments here instead of filing again while this is open.`,
    ].join('\n\n'),
    acceptance: `\`b7e-flake ${row.suite} --runs 20\` passes 20 of 20, and the flake sweep records no new false red for it in the ${windowDays} days after the fix merges.`,
    rationale: `Measured by the scheduled flake sweep over .claude/gate-runs and CI's ${CI_WORKFLOW} logs.`,
  };
}

/**
 * File or update one bead per suite over the line. `beads` is the workspace's every bead
 * (the rollup already read them); `prior` is the last pass's `{ <suite>: { bead, falseReds } }`.
 * Returns the new bookkeeping and what was done. With `store` false nothing is written.
 */
export async function reconcileBeads({ bd, ws, beads = [], flagged = [], prior = {}, store = true, endorsed = false, opts = {}, file = fileBeads, log = console }) {
  const o = { ...DEFAULTS, ...opts };
  const mine = beads.filter((b) => (b.labels || []).includes(FLAKY_LABEL) && suiteOfTitle(b.title));
  const tracked = {};
  const actions = [];
  const toFile = [];
  for (const row of flagged) {
    const ofSuite = mine.filter((b) => suiteOfTitle(b.title) === row.suite);
    const open = ofSuite.find((b) => b.status !== 'closed');
    const closedAt = ofSuite
      .filter((b) => b.status === 'closed')
      .map((b) => b.closed_at || b.updated_at || '')
      .sort()
      .pop();
    const since = open ? open.created_at || '' : closedAt || '';
    const count = since ? row.falseRedAts.filter((t) => String(t) > String(since)).length : row.falseReds;
    if (open) {
      const last = Number(prior?.[row.suite]?.falseReds) || 0;
      tracked[row.suite] = { bead: open.id, falseReds: Math.max(last, count) };
      if (count > last && store) {
        const text =
          `Flake sweep: ${count} false red(s) since this was filed — ${row.falseReds} in the last ${o.windowDays} days, ` +
          `${pctOf(row.falseRedRate)} of ${row.runs} runs.\n\n${evidenceLines(row).slice(0, 3).join('\n')}`;
        try {
          await bd.comment(ws, open.id, text);
          actions.push({ suite: row.suite, action: 'commented', bead: open.id });
        } catch (err) {
          tracked[row.suite].falseReds = last;
          log.error?.(`[flakes] ${ws.name}: could not comment on ${open.id} — ${String(err?.message || err).split('\n')[0]}`);
        }
      }
      continue;
    }
    if (closedAt && count < o.minFalseReds) continue; // the fix held so far
    toFile.push(row);
  }
  const batch = toFile.slice(0, o.maxFile);
  if (batch.length && store && typeof bd?.create === 'function') {
    const specs = batch.map((row) => flakyBead(row, o));
    try {
      const res = await file(bd, ws, specs, { homeLabel: FLAKY_LABEL, endorsed, onWarn: (m) => log.error?.(`[flakes] ${ws.name}: ${m}`) });
      for (const f of res.filed || []) {
        const suite = suiteOfTitle(f.title);
        const row = batch.find((r) => r.suite === suite);
        tracked[suite] = { bead: f.id, falseReds: row?.falseReds || 0 };
        actions.push({ suite, action: 'filed', bead: f.id });
      }
      for (const f of res.failed || []) log.error?.(`[flakes] ${ws.name}: could not file "${f.title}" — ${f.error}`);
    } catch (err) {
      log.error?.(`[flakes] ${ws.name}: could not file — ${String(err?.message || err).split('\n')[0]}`);
    }
  }
  return { tracked, actions };
}

// ── The pass ────────────────────────────────────────────────────────────────

/**
 * Everything above, once, for one workspace. `prior` is the previous rollup's `flakes`.
 * Returns the section the rollup stores: the rates, the suites over the line and their
 * beads, the weekly red counts, and the CI cache for the next pass.
 */
export async function flakeReport({ dirs = [], bd, ws, weekOf = null, beads = [], prior = null, gh, now = Date.now(), store = true, endorsed = false, config = {}, log = console, file } = {}) {
  const o = { ...DEFAULTS, ...(config || {}) };
  const keepFrom = now - o.keepDays * DAY_MS;
  const gate = await readGateRuns(dirs, { since: keepFrom });
  const ci = gh && dirs[0] ? await readCiRuns(dirs[0], { gh, cache: prior?.ci, now, maxFetch: o.maxFetch, keepDays: o.keepDays }) : { cache: prior?.ci || {}, available: false, fetched: 0 };
  const all = [...gate.runs, ...Object.values(ci.cache)].filter((r) => Number.isFinite(Date.parse(r.at || '')));
  const windowFrom = now - o.windowDays * DAY_MS;
  const rates = suiteRates(all.filter((r) => Date.parse(r.at) >= windowFrom));
  const flagged = overThreshold(rates, o);
  const { tracked, actions } = bd
    ? await reconcileBeads({ bd, ws, beads, flagged, prior: prior?.tracked || {}, store, endorsed, opts: o, log, ...(file ? { file } : {}) })
    : { tracked: prior?.tracked || {}, actions: [] };
  const at = all.map((r) => r.at).sort();
  return {
    windowDays: o.windowDays,
    threshold: o.threshold,
    minFalseReds: o.minFalseReds,
    definitions: DEFINITIONS,
    sources: {
      gate: gate.available ? { runs: gate.runs.length } : null,
      ci: ci.available ? { runs: Object.values(ci.cache).filter((r) => r.suites > 0).length, fetched: ci.fetched } : null,
      from: at[0] || null,
    },
    suites: rates.slice(0, 40).map(({ falseRedAts, ...r }) => r),
    flagged: flagged.map((r) => ({ suite: r.suite, falseReds: r.falseReds, falseRedRate: r.falseRedRate, runs: r.runs, bead: tracked[r.suite]?.bead || null })),
    tracked,
    actions,
    weekly: weekOf ? weeklyReds(all, weekOf) : {},
    ci: ci.cache,
  };
}
