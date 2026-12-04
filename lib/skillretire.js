/**
 * Retirement beads for `b7e-*` commands nothing calls, on any host (bc-ip8t0.42).
 *
 * bc-ip8t0.17 made the call log (lib/skillcall.js) complete enough to retire a command on:
 * worktree calls and calls made by another command are recorded. Two things were left,
 * and this module is both.
 *
 * ## 1. Every host's log, in one place
 *
 * Each Mac keeps its own `skill-calls.jsonl`. The daemon that serves the beadcause tracker
 * (studio, since bc-obucr.21) cannot read the laptop's: its config names no remote
 * daemon, and ssh studio→laptop fails host-key verification (the bc-ip8t0.1 debrief). The
 * laptop's daemon, though, already knows studio's URL and token — `remoteWorkspaces`,
 * lib/remotews.js. So the road runs that way: **a daemon with remote daemons pushes its
 * own calls to each of them** (`pushCalls`), and a daemon receiving them keeps one file
 * per sending host under `<config dir>/skill-calls-peers/` (`acceptPeerCalls`).
 *
 * The protocol is a cursor and nothing else. `GET /api/skill-calls/peer?host=<me>` says
 * the newest call the receiver holds from me; the push sends everything at or after it,
 * and the receiver drops what it already has at that same instant. With the calls comes
 * `through` — "my log is complete up to here" — which is the half that matters most:
 * a laptop that has been shut for a week has sent nothing, and nothing is not zero calls.
 *
 * ## 2. The retirement pass
 *
 * Run from the outcome rollup (lib/outcomes.js, every six hours per workspace), beside the
 * effectiveness checks of lib/skilleffect.js. A command gets one bead when:
 *
 * - **every host's log covers the window.** The window is the `WINDOW_DAYS` ending at the
 *   *oldest* `through` among the hosts — so a host that is behind shortens nothing, it
 *   moves the window back to days it did report. A host's log counts as complete from its
 *   first record carrying `where` (the field bc-ip8t0.17 added — before it, worktree calls
 *   were dropped), so nothing is eligible until a month after each host ran that code. A
 *   host that has reported nothing for `MAX_STALE_DAYS` holds the whole pass.
 * - **the hosts are known.** `skillCalls.hosts` in the config names them; without it they
 *   are this host plus every host that has ever pushed — and if none ever has, nothing is
 *   filed. That is the guard the acceptance is about: studio alone, before the laptop has
 *   pushed once, must not read "never called here" as "never called".
 * - **it shipped before the window began** (`shipDates`, the merge that added `bin/<it>`).
 * - **no call of it on any host since the window began** — a worktree call, a call made by
 *   another command (`via`) and a call after the window's end all count against retiring.
 * - **it was never filed before** — the ledger `refs/beadcause/retirements/<workspace>`
 *   remembers every command filed, for good, and a tracker row carrying `RETIRE_LABEL`
 *   for the command is checked as well, so a lost ref does not mean a second bead.
 *
 * **Held, not endorsed.** These beads are filed with the `unendorsed` marker whatever the
 * space's auto-endorsement says: the work they propose is deleting a tool on the absence
 * of evidence, and that deserves the one tap. At most `MAX_PER_PASS` are filed a pass,
 * oldest-shipped first, so the first eligible day (over a hundred commands) is a trickle
 * into the inbox rather than a flood; the rest wait, counted, for the next pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SKILL_RE, callsDir, readCalls } from './skillcall.js';
import { remoteWorkspaces } from './remotews.js';
import { ok, mainCheckout, writeTree, commitToRef, readRefFile, refTip } from './gitref.js';
import { skillLibrary, SKILL_LABEL } from './sessionaudit.js';
import { shipDates } from './skilleffect.js';
import { fileBeads } from './filing.js';

export const WINDOW_DAYS = 30;
export const MAX_STALE_DAYS = 7;
export const MAX_PER_PASS = 5;
export const RETIRE_LABEL = 'retire-candidate';
/** How often a daemon pushes its calls to each remote daemon. */
export const PUSH_EVERY_MS = 30 * 60 * 1000;
/** Calls per push — about 300 bytes each, well inside `PEER_BODY_LIMIT`. */
export const PUSH_BATCH = 2000;
export const PEER_BODY_LIMIT = 2 * 1024 * 1024;
export const PEER_ROUTE = '/api/skill-calls/peer';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const t = (iso) => Date.parse(iso || '');
const iso = (ms) => new Date(ms).toISOString();

/** The short hostname, the same one lib/skillcall.js stamps on every record. */
export const localHost = () => {
  try {
    return os.hostname().split('.')[0];
  } catch {
    return '';
  }
};

// ─── the peer store ──────────────────────────────────────────────────────────────────

export const peerDir = (env = process.env) => path.join(callsDir(env), 'skill-calls-peers');
const peerLog = (host, env) => path.join(peerDir(env), `${host}.jsonl`);
const peerStateFile = (host, env) => path.join(peerDir(env), `${host}.json`);

/** One host's cursor: `{ host, lastAt, through, receivedAt }`, or `null` if it never pushed. */
export function peerState(host, env = process.env) {
  if (!HOST_RE.test(String(host || ''))) return null;
  try {
    const s = JSON.parse(fs.readFileSync(peerStateFile(host, env), 'utf8'));
    return s && typeof s === 'object' ? { host, lastAt: s.lastAt || null, through: s.through || null, receivedAt: s.receivedAt || null } : null;
  } catch {
    return null;
  }
}

/** Every host that has ever pushed. */
export function peerStates(env = process.env) {
  let names = [];
  try {
    names = fs.readdirSync(peerDir(env));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => peerState(n.slice(0, -5), env))
    .filter(Boolean)
    .sort((a, b) => a.host.localeCompare(b.host));
}

/** Every call other hosts have pushed here, each stamped with the host whose file it is in. */
export function readPeerCalls(env = process.env) {
  const out = [];
  for (const { host } of peerStates(env)) {
    let text = '';
    try {
      text = fs.readFileSync(peerLog(host, env), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (r && typeof r.skill === 'string' && r.at) out.push({ ...r, host });
      } catch {
        /* a torn line */
      }
    }
  }
  return out;
}

/** This host's calls and every peer's, each with a `host`. */
export function readAllCalls(env = process.env, self = localHost()) {
  return [...readCalls(env).map((c) => ({ ...c, host: c.host || self })), ...readPeerCalls(env)];
}

const FIELDS = ['at', 'skill', 'session', 'bead', 'agent', 'cwd', 'where', 'via'];
const clean = (r) => {
  const o = {};
  for (const k of FIELDS) if (typeof r?.[k] === 'string' && r[k]) o[k] = r[k].slice(0, 400);
  return o;
};
const keyOf = (r) => JSON.stringify(FIELDS.map((k) => r[k] || ''));

class PeerError extends Error {
  constructor(msg) {
    super(msg);
    this.status = 400;
  }
}

/**
 * The receiving half of `POST /api/skill-calls/peer`: `{ host, through, calls[] }`.
 * Appends the calls newer than this host's cursor (dropping exact repeats at the cursor's
 * own instant), moves the cursor, and returns it. Throws a 400-shaped error on a body it
 * will not take — and a host naming *this* machine is one, because its calls are already
 * in the local log and would be counted twice.
 */
export function acceptPeerCalls(body, { env = process.env, now = Date.now(), self = localHost() } = {}) {
  const host = String(body?.host || '');
  if (!HOST_RE.test(host)) throw new PeerError('host must be a short hostname');
  if (host === self) throw new PeerError(`host ${host} is this machine — its calls are already in the local log`);
  const calls = Array.isArray(body?.calls) ? body.calls : [];
  if (calls.length > PUSH_BATCH) throw new PeerError(`at most ${PUSH_BATCH} calls a push`);
  const prev = peerState(host, env) || { lastAt: null, through: null };
  const limit = now + 5 * 60 * 1000;
  const fresh = calls
    .map(clean)
    .filter((r) => SKILL_RE.test(r.skill || '') && Number.isFinite(t(r.at)) && t(r.at) <= limit)
    .filter((r) => !prev.lastAt || r.at >= prev.lastAt)
    .sort((a, b) => a.at.localeCompare(b.at));
  let atCursor = new Set();
  if (prev.lastAt && fresh.some((r) => r.at === prev.lastAt)) {
    atCursor = new Set(readPeerCalls(env).filter((r) => r.host === host && r.at === prev.lastAt).map(keyOf));
  }
  const seen = new Set();
  const added = fresh.filter((r) => {
    const k = keyOf(r);
    if (atCursor.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  fs.mkdirSync(peerDir(env), { recursive: true });
  if (added.length) fs.appendFileSync(peerLog(host, env), added.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const lastAt = added.length ? added[added.length - 1].at : prev.lastAt;
  const said = t(body?.through);
  const through = Number.isFinite(said) ? iso(Math.min(said, now)) : null;
  const next = {
    host,
    lastAt,
    through: [prev.through, through].filter(Boolean).sort().pop() || null,
    receivedAt: iso(now),
  };
  fs.writeFileSync(peerStateFile(host, env), JSON.stringify(next) + '\n');
  return { ...next, added: added.length };
}

// ─── the sending half ────────────────────────────────────────────────────────────────

/** The distinct remote daemons this config names: `[{ url, token }]`. */
export function peerDaemons(cfg) {
  const by = new Map();
  for (const r of Object.values(remoteWorkspaces(cfg).remote)) {
    if (!by.has(r.url)) by.set(r.url, { url: r.url, token: r.token || cfg?.token || '' });
  }
  return [...by.values()];
}

/**
 * Push this host's calls to every remote daemon. Never throws: each daemon's outcome is
 * `{ url, sent, through }` or `{ url, error }`.
 */
export async function pushCalls({ cfg, env = process.env, now = Date.now(), self = localHost(), fetchImpl = globalThis.fetch } = {}) {
  const out = [];
  const daemons = peerDaemons(cfg);
  if (!daemons.length || !HOST_RE.test(self)) return out;
  const mine = readCalls(env)
    .filter((c) => !c.host || c.host === self)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const d of daemons) {
    try {
      const headers = { 'x-beadcause-token': d.token, 'content-type': 'application/json' };
      const signal = AbortSignal.timeout(15_000);
      const got = await fetchImpl(`${d.url}${PEER_ROUTE}?host=${encodeURIComponent(self)}`, { headers, signal });
      if (!got.ok) throw new Error(`cursor read answered ${got.status}`);
      const { lastAt = null } = (await got.json()) || {};
      const pending = lastAt ? mine.filter((c) => c.at >= lastAt) : mine;
      const batch = pending.slice(0, PUSH_BATCH);
      // A partial batch is complete only up to its last call; the rest goes next push.
      const through = batch.length < pending.length ? batch[batch.length - 1].at : iso(now);
      const res = await fetchImpl(`${d.url}${PEER_ROUTE}`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ host: self, through, calls: batch.map(clean) }),
      });
      if (!res.ok) throw new Error(`push answered ${res.status}`);
      out.push({ url: d.url, sent: batch.length, through });
    } catch (err) {
      out.push({ url: d.url, error: String(err?.message || err).split('\n')[0] });
    }
  }
  return out;
}

/** The daemon's half: push every `PUSH_EVERY_MS`, with a latch. A daemon with no remote daemons does nothing. */
export function createCallPush({ cfg, log = console, push = pushCalls } = {}) {
  let running = null;
  let lastAt = 0;
  return {
    sweep(now = Date.now()) {
      if (running || now - lastAt < PUSH_EVERY_MS || !peerDaemons(cfg).length) return running;
      lastAt = now;
      running = push({ cfg, now })
        .then((outcomes) => {
          for (const o of outcomes) if (o.error) log.error(`[skill-calls] push to ${o.url}: ${o.error}`);
          return outcomes;
        })
        .catch((err) => log.error(`[skill-calls] push: ${String(err?.message || err).split('\n')[0]}`))
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}

// ─── coverage and eligibility ────────────────────────────────────────────────────────

/**
 * Whether every host's log covers a whole window, and which window. Pure.
 *
 * `peers` is `peerStates()`; `hosts` the configured list, or null for "this one and every
 * peer". Returns `{ ready, reason, windowStart, windowEnd, hosts: [{host, completeFrom, through}] }`.
 */
export function coverage({ calls = [], peers = [], self = localHost(), hosts = null, now = Date.now(), days = WINDOW_DAYS } = {}) {
  const wanted = Array.isArray(hosts) && hosts.length ? [...new Set(hosts.map(String))] : [self, ...peers.map((p) => p.host).filter((h) => h !== self)];
  const not = (reason, rows = []) => ({ ready: false, reason, windowStart: null, windowEnd: null, hosts: rows });
  if (!(Array.isArray(hosts) && hosts.length) && wanted.length < 2) {
    return not('no other host has pushed its call log here yet, and skillCalls.hosts does not say this is the only one');
  }
  const completeFrom = new Map();
  for (const c of calls) {
    if (!c.where) continue;
    const h = c.host || self;
    if (!completeFrom.has(h) || c.at < completeFrom.get(h)) completeFrom.set(h, c.at);
  }
  const rows = wanted.map((host) => ({
    host,
    completeFrom: completeFrom.get(host) || null,
    through: host === self ? iso(now) : peers.find((p) => p.host === host)?.through || null,
  }));
  const missing = rows.filter((r) => !r.completeFrom || !r.through);
  if (missing.length) return not(`no complete log from ${missing.map((r) => r.host).join(', ')} yet`, rows);
  const stale = rows.filter((r) => now - t(r.through) > MAX_STALE_DAYS * DAY_MS);
  if (stale.length) return not(`${stale.map((r) => `${r.host} (through ${r.through.slice(0, 10)})`).join(', ')} has not reported in over ${MAX_STALE_DAYS} days`, rows);
  const end = Math.min(...rows.map((r) => t(r.through)));
  const start = end - days * DAY_MS;
  const short = rows.filter((r) => t(r.completeFrom) > start);
  if (short.length) {
    return not(`the window would start ${iso(start).slice(0, 10)}, before ${short.map((r) => `${r.host}'s complete log (${r.completeFrom.slice(0, 10)})`).join(', ')}`, rows);
  }
  return { ready: true, reason: '', windowStart: iso(start), windowEnd: iso(end), hosts: rows };
}

/** One command's usage, per host and in total, over every record there is. */
export function usageOf(command, calls = []) {
  const per = new Map();
  let total = 0;
  for (const c of calls) {
    if (c.skill !== command) continue;
    total += 1;
    const h = c.host || '?';
    const u = per.get(h) || { host: h, calls: 0, firstAt: null, lastAt: null };
    u.calls += 1;
    if (!u.firstAt || c.at < u.firstAt) u.firstAt = c.at;
    if (!u.lastAt || c.at > u.lastAt) u.lastAt = c.at;
    per.set(h, u);
  }
  return { total, hosts: [...per.values()].sort((a, b) => a.host.localeCompare(b.host)) };
}

/**
 * The commands to retire — pure. `filed` is the commands already filed (ledger and
 * tracker together); `cov` is `coverage()`'s answer and must be ready.
 */
export function retirable({ library = [], ships = {}, calls = [], cov, filed = [] } = {}) {
  if (!cov?.ready) return [];
  const start = cov.windowStart;
  const done = new Set(filed);
  const recent = new Set(calls.filter((c) => c.at >= start).map((c) => c.skill));
  return library
    .filter((command) => ships[command] && ships[command] < start && !done.has(command) && !recent.has(command))
    .map((command) => ({ command, shippedAt: ships[command], ...usageOf(command, calls) }))
    .sort((a, b) => a.shippedAt.localeCompare(b.shippedAt) || a.command.localeCompare(b.command));
}

const day = (s) => (s ? String(s).slice(0, 10) : '—');

/** One retirement, as the bead lib/filing.js files. */
export function retireBead(row, cov) {
  const hostRows = cov.hosts.map((h) => {
    const u = row.hosts.find((x) => x.host === h.host);
    return `| ${h.host} | ${u ? u.calls : 0} | ${day(u?.firstAt)} | ${day(u?.lastAt)} | ${day(h.completeFrom)} → ${day(h.through)} |`;
  });
  const elsewhere = row.hosts.filter((u) => !cov.hosts.some((h) => h.host === u.host));
  for (const u of elsewhere) hostRows.push(`| ${u.host} (not a required host) | ${u.calls} | ${day(u.firstAt)} | ${day(u.lastAt)} | — |`);
  const description = [
    `\`${row.command}\` has not been called on any host since ${day(cov.windowStart)} — ${WINDOW_DAYS} days in which`,
    `every host's call log was complete (${day(cov.windowStart)} → ${day(cov.windowEnd)}). It shipped ${day(row.shippedAt)}.`,
    '',
    `**Usage history** — ${row.total} call(s) in every log there is:`,
    '',
    '| Host | Calls | First call | Last call | Complete log |',
    '|---|---|---|---|---|',
    ...hostRows,
    '',
    'A call counts from any checkout, a worktree included, and when another `b7e-*` command made it',
    '(lib/skillcall.js, bc-ip8t0.17). Suites are not counted.',
    '',
    '**Before deleting it**, check what the log cannot see:',
    '',
    `- \`git grep -n ${row.command}\` — a hook, a skill under \`.claude/skills/\`, the worker brief or a doc that`,
    '  names it is a reader it would break, even if nothing ran it this month.',
    '- Is it a command for a rare event (a migration, a recovery) whose month simply did not come? Then',
    '  say so here and close this bead rather than deleting it.',
    '- Removing it means `bin/`, both bin maps (package.json and `DEFAULT_TOOL_LIST` in lib/toolbelt.js),',
    '  its test, and every doc that lists it.',
    '',
    `Filed by the retirement pass (lib/skillretire.js, bc-ip8t0.42) from the call logs of ${cov.hosts.map((h) => h.host).join(', ')}.`,
  ].join('\n');
  return {
    title: `${row.command} — retire it: no calls on any host for ${WINDOW_DAYS} days`.slice(0, 200),
    type: 'task',
    priority: 2,
    description,
    acceptance: `\`${row.command}\` is removed from bin/, the bin maps, its tests and the docs — or this bead says why it stays (a rare-event command, a reader the log cannot see) and is closed.`,
    labels: [SKILL_LABEL, RETIRE_LABEL],
    complexity: 'low',
  };
}

// ─── the ledger ──────────────────────────────────────────────────────────────────────

export const RETIRE_PREFIX = 'refs/beadcause/retirements';
export const RETIRE_FILE = 'retirements.json';
export const retireRef = (workspace) => `${RETIRE_PREFIX}/${String(workspace).replace(/[^A-Za-z0-9._-]/g, '_')}`;

export async function readRetirements(dir, workspace) {
  const main = await ok(mainCheckout(dir));
  if (!main) return [];
  const raw = await readRefFile(main, retireRef(workspace), RETIRE_FILE);
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function storeRetirements(dir, workspace, list, added) {
  const main = await mainCheckout(dir);
  const ref = retireRef(workspace);
  const expect = (await refTip(main, ref)) || '';
  const tree = await writeTree(main, [[RETIRE_FILE, Buffer.from(JSON.stringify(list, null, 1) + '\n')]]);
  const msg = [`retirements ${workspace} · ${added.length} filed`, '', ...added.map((r) => `${r.command} → ${r.bead}`)].join('\n');
  return commitToRef(main, ref, tree, msg, { expect });
}

/** The commands a tracker row already proposes retiring — any state, closed included. */
const COMMAND_RE = /^(b7e-[a-z][a-z0-9-]*)\b/;
export const filedInTracker = (beads = []) =>
  beads.filter((b) => (b.labels || []).includes(RETIRE_LABEL)).map((b) => String(b.title || '').match(COMMAND_RE)?.[1]).filter(Boolean);

/**
 * The pass for one workspace. Files nothing unless `store`; never throws past a read.
 * Returns `{ ready, reason, windowStart, windowEnd, hosts, eligible, filed[], waiting, problem }`.
 */
export async function retireSweep({
  bd,
  ws,
  dirs = [],
  beads = [],
  cfg = {},
  env = process.env,
  now = Date.now(),
  store = true,
  self = localHost(),
  library = null,
  ships = null,
  calls = null,
  peers = null,
  file = fileBeads,
  log = console,
} = {}) {
  const dir = dirs[0];
  if (!dir) return null;
  const lib = library || (await skillLibrary(dir));
  if (!lib.length) return null;
  const all = calls || readAllCalls(env, self);
  const cov = coverage({ calls: all, peers: peers || peerStates(env), self, hosts: cfg?.skillCalls?.hosts || null, now });
  const base = { ready: cov.ready, reason: cov.reason, windowStart: cov.windowStart, windowEnd: cov.windowEnd, hosts: cov.hosts, eligible: 0, filed: [], waiting: 0, problem: '' };
  if (!cov.ready) return base;
  const ledger = await readRetirements(dir, ws.name);
  const rows = retirable({ library: lib, ships: ships || (await shipDates(dir)), calls: all, cov, filed: [...ledger.map((r) => r.command), ...filedInTracker(beads)] });
  base.eligible = rows.length;
  const now_ = rows.slice(0, MAX_PER_PASS);
  base.waiting = rows.length - now_.length;
  if (!store || !now_.length || !bd) return base;
  const specs = now_.map((row) => ({ row, bead: retireBead(row, cov) }));
  let res;
  try {
    res = await file(bd, ws, specs.map((s) => s.bead), {
      homeLabel: SKILL_LABEL,
      endorsed: false,
      onWarn: (msg) => log.warn?.(`[retire] ${ws.name}: ${msg}`),
    });
  } catch (err) {
    return { ...base, problem: `filing failed — ${String(err?.message || err).split('\n')[0]}` };
  }
  const byTitle = new Map(specs.map((s) => [s.bead.title, s.row.command]));
  const added = (res?.filed || []).map((f) => ({ command: byTitle.get(f.title) || '', bead: f.id, at: iso(now) })).filter((r) => r.command);
  base.filed = added;
  if (added.length) {
    try {
      await storeRetirements(dir, ws.name, [...ledger, ...added], added);
    } catch (err) {
      // The tracker's RETIRE_LABEL rows still stop a second bead; say the ledger missed it.
      base.problem = `filed, but the ledger could not be stored — ${String(err?.message || err).split('\n')[0]}`;
    }
  }
  return base;
}
