#!/usr/bin/env node
/**
 * A worker window stuck on a Claude usage limit is dead, not live work — bc-xl7n.251.
 *
 *     node test/usagelimitwindow.mjs
 *
 * The brief's first call came back "You've hit your weekly limit · resets 9am", and the
 * window sat idle for 15 hours holding the claim. The fixture transcript below ends on
 * exactly that. What is claimed: the sweep finishes the window as `usage-limit` (no attempt
 * charged), puts the claim back, comments on the bead, and **opens nothing in this
 * workspace** until the stated reset; a window whose transcript went on after the limit is
 * left alone. Pure parsing is in test/usagelimit.mjs; this is the seam in `reconcile`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp, quiesce, removeTree } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load, and
// the daemon's own advocates.json is not this suite's to read or to write.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-usagelimit-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const SESSIONS = path.join(tmp, 'claude-sessions');
const PROJECTS = path.join(tmp, 'claude-projects');
const REPO = path.join(tmp, 'projects', 'alpha');
for (const d of [SESSIONS, PROJECTS, REPO]) fs.mkdirSync(d, { recursive: true });

const { createAdvocates } = await import(LIB('advocate.js'));
const { slugFor } = await import(LIB('transcript.js'));
const { beadKey } = await import(LIB('parked.js'));

/* ------------------------------------------------------------------ fixtures */

const OLD = '2020-01-01T00:00:00Z';
/** Uuid-shaped, because both `parkable` and `transcriptFile` refuse anything else. */
const GONE_ID = 'aaaaaaaa-1111-2222-3333-444444444444';
const NEXT_ID = 'bbbbbbbb-1111-2222-3333-444444444444';
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();

const bead = (id, over = {}) => ({
  id,
  title: id,
  priority: 2,
  issue_type: 'task',
  status: 'open',
  labels: [],
  created_at: OLD,
  ...over,
});

/**
 * A Claude Code session record, as `~/.claude/sessions/<pid>.json`.
 *
 * This process's pid is the only number a test can be sure is alive — `liveSessions`
 * filters on a signal-0 check, so a made-up one never reaches the code under test, which
 * would make every case here pass for the wrong reason.
 */
function plant({ sessionId = GONE_ID, status = 'busy', name = '' } = {}) {
  fs.writeFileSync(
    path.join(SESSIONS, `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId, name, cwd: REPO, status, startedAt: Date.now() })
  );
}

/** The transcript `prepareResume` looks for. Without one it refuses, and rightly: a
 * cleared transcript resumes into an empty conversation that reports success. */
function transcript(sessionId, dir = REPO) {
  const at = path.join(PROJECTS, slugFor(dir));
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, `${sessionId}.jsonl`), '{"type":"user"}\n');
}

/**
 * A worker record as advocates.json holds one, carrying the session id and directory a
 * park needs.
 *
 * **`at` is deliberately recent.** Every case here is about the ending that fires *before*
 * `workerTimeoutMinutes`, so a fixture old enough to have timed out would be answered by
 * the two-hour branch in every case where the new one correctly declines — and the suite
 * would then be asserting the old behaviour while appearing to assert the new.
 */
const worker = (id, over = {}) => ({
  id,
  title: id,
  at: minutesAgo(5),
  attempt: 1,
  sessionId: GONE_ID,
  dir: REPO,
  claimed: true,
  ...over,
});

/** An advocate over a tracker that can be written to and read back within the same tick. */
async function arena({
  beads = [],
  workers = [],
  attempts = {},
  session = null,
  parked = {},
  overrides = {},
  dispatch = true,
  psLines = async () => [],
} = {}) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  await quiesce();
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
  for (const f of fs.readdirSync(SESSIONS)) fs.rmSync(path.join(SESSIONS, f), { force: true });
  if (session) plant(session);
  if (workers.length || Object.keys(attempts).length) {
    fs.writeFileSync(path.join(dir, 'advocates.json'), JSON.stringify({ alpha: { workers, attempts } }));
  }
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ opened: {}, parked }, null, 2));

  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: SESSIONS,
    claudeProjectsDir: PROJECTS,
    spaces: [],
    workspaces: [{ name: 'alpha', dir: path.join(os.homedir(), 'beads', 'alpha', '.beads') }],
    sessionDirs: { alpha: REPO },
    advocates: {
      enabled: true,
      workspaces: '*',
      maxWorkers: 5,
      maxWorkersLimit: 5,
      settleSeconds: 0,
      launchCooldownSeconds: 0,
      // The clock under test. Three minutes is the default; the cases that want the
      // ending to fire hand `goneSince` a stamp older than that rather than sleeping.
      goneMinutes: 3,
      workerTimeoutMinutes: 120,
      parkIdleWindows: true,
      // Off, or the park sweep would try to signal this process's own pid.
      closeFinishedSessions: false,
      // Features with their own suites, each of which would otherwise run real git, a real
      // `gh` or a real agent against a temp directory on every case here. `sessionLog`
      // being off is also what keeps `archiveFinished` from reaching for git.
      propose: false,
      sessionLog: false,
      tidyWorktrees: false,
      respectQuietHours: false,
      reconcileLanded: false,
      askSuperseded: false,
      flagInMain: false,
      ...overrides,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));

  const world = new Map(beads.map((b) => [b.id, { ...b }]));
  const opened = [];
  const reopened = [];
  const commented = [];
  const events = [];
  const bd = {
    // What `bd ready` is: open, unclaimed, not closed. The claim is exactly what takes a
    // bead out of it — so a hand-back inside this tick is visible to the survey after it.
    // `dispatch: false` is how a case looks at the park record itself. The resume happens
    // at the dispatch seam and *drops* the record as it goes — correctly, since a record
    // left behind is a conversation two dispatches would both try to resume — so a tick
    // that reopens the window leaves nothing on disk to assert about.
    ready: async () => (dispatch ? [...world.values()].filter((b) => b.status === 'open') : []),
    listLabel: async () => [],
    listStatus: async () => [],
    show: async (_ws, id) => world.get(id) || null,
    children: async (_ws, id) => [...world.values()].filter((b) => b.id.startsWith(`${id}.`)),
    comments: async () => [],
    create: async () => 'new-1',
    addLabel: async () => {},
    heartbeat: async () => {},
    comment: async (_ws, id, text) => {
      commented.push({ id, text });
    },
    reopenAbandoned: async (_ws, id) => {
      reopened.push(id);
      const row = world.get(id);
      if (row) row.status = 'open';
    },
  };

  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit: (e) => events.push(e) },
    open: async (_cfg, _ws, b, opts = {}) => {
      opened.push({ id: b.id, resume: opts.resume || null });
      return { dir: REPO, mode: 'test', term: null, sessionId: NEXT_ID };
    },
    openPlan: async () => {
      throw new Error('nothing in this suite should open a planner');
    },
    openAdvocate: async () => {
      throw new Error('nothing in this suite should open a P0 advocate');
    },
    prs: async () => ({ ok: true, reason: '', checked: 0, beads: new Map() }),
    terminals: () => [],
    psLines,
  });

  const readState = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    } catch {
      return { opened: {}, parked: {} };
    }
  };
  const readSlots = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'advocates.json'), 'utf8')).alpha || {};
    } catch {
      return {};
    }
  };

  return {
    opened,
    reopened,
    commented,
    events,
    world,
    readState,
    readSlots,
    tick: () => advocates.tick(),
    outcomes: (id) => events.filter((e) => e.id === id).map((e) => e.action),
    detail: (id, action) => (events.find((e) => e.id === id && e.action === action) || {}).detail || '',
  };
}

/** One tick, for the cases that only need one. */
async function tick(spec) {
  const a = await arena(spec);
  await a.tick();
  return a;
}

/* ------------------------------------------------------------------- harness */

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}`);
    console.error(`       ${(err && err.message ? err.message : String(err)).split('\n').join('\n       ')}`);
  }
}

/* ------------------------------------------------------------------- the ending */

const LIMIT = "You've hit your weekly limit · resets 9am (America/Halifax)";
const line = (o) => JSON.stringify(o) + '\n';
function stuckTranscript(sessionId, { after = '', stamp = new Date().toISOString() } = {}) {
  const at = path.join(PROJECTS, slugFor(REPO));
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(
    path.join(at, `${sessionId}.jsonl`),
    line({ type: 'user', timestamp: stamp, message: { role: 'user', content: 'brief' } }) +
      line({ type: 'assistant', timestamp: stamp, message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: LIMIT }] } }) +
      line({ type: 'system', subtype: 'informational', timestamp: stamp, content: 'Automatic continue stopped · your login changed or ended · send a prompt to continue' }) +
      after
  );
}
const idle = { sessionId: GONE_ID, status: 'idle' };

await check('a window whose transcript ends on the limit is finished, its claim released, the bead commented on, and nothing opened', async () => {
  stuckTranscript(GONE_ID);
  const a = await tick({
    beads: [bead('x-1', { status: 'in_progress' }), bead('x-2')],
    workers: [worker('x-1')],
    session: idle,
  });
  assert.ok(a.outcomes('x-1').includes('usage-limit'), `expected usage-limit — got ${a.outcomes('x-1').join(', ')}`);
  assert.ok(!a.outcomes('x-1').includes('timeout'));
  assert.deepEqual(a.reopened, ['x-1'], 'the claim went back to the queue');
  assert.equal(a.commented.filter((c) => c.id === 'x-1').length, 1, 'and the bead says why');
  assert.match(a.commented[0].text, /usage limit/);
  assert.equal((a.readSlots().attempts || {})['x-1'], undefined, 'no attempt charged');
  assert.deepEqual(a.opened, [], 'x-2 is ready and the slot is free, yet nothing opens before the reset');
});

await check('a transcript that went on after the limit is live work and is left alone', async () => {
  stuckTranscript(GONE_ID, { after: line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }) });
  const a = await tick({ beads: [bead('x-1', { status: 'in_progress' })], workers: [worker('x-1')], session: idle });
  assert.ok(!a.outcomes('x-1').includes('usage-limit'));
  assert.deepEqual(a.commented, []);
});

await check('a busy window is never judged on its tail', async () => {
  stuckTranscript(GONE_ID);
  const a = await tick({ beads: [bead('x-1', { status: 'in_progress' })], workers: [worker('x-1')], session: { sessionId: GONE_ID, status: 'busy' } });
  assert.ok(!a.outcomes('x-1').includes('usage-limit'));
});

await check('once the stated reset has passed, nothing is held and the next bead opens', async () => {
  // A reset time in the past: the message names 9am Halden and was written days ago.
  stuckTranscript(GONE_ID, { stamp: '2020-01-01T00:00:00.000Z' });
  const a = await tick({ beads: [bead('x-1', { status: 'in_progress' }), bead('x-2')], workers: [worker('x-1')], session: idle });
  assert.ok(a.outcomes('x-1').includes('usage-limit'), 'the window is still dead');
  assert.ok(a.opened.some((o) => o.id === 'x-2'), 'but the workspace is free to launch again');
});

/* ------------------------------------------------------------------------- end */

await cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} checks passed`);
process.exit(failures ? 1 : 0);
