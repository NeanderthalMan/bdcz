#!/usr/bin/env node
/**
 * lib/skilleffect.js — did a shipped command stop the work it was built for? (bc-ip8t0.16)
 *
 *     node test/skilleffect.mjs
 *
 * The ways this lies, each asserted below:
 *
 * 1. **The ship date is the branch commit, not the merge.** A command written over a week on
 *    a branch would be "adopted" before it was on anybody's PATH. The fixture merges with
 *    `--no-ff` and dates the two commits days apart, so the wrong one is visibly wrong.
 * 2. **A window the call log never saw reads as "unused".** The log began long after most
 *    commands shipped; a window counted from the merge would call every one of them dead.
 * 3. **A check drifts.** It is a claim about a fixed window and is stored once; the second
 *    pass must not add, rewrite or re-date it.
 * 4. **It never reaches the rollup.** The acceptance is that results appear there, so the
 *    last check runs lib/outcomes.js `computeWorkspace` and reads `skills` off what it stored.
 */
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-skilleffect-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const E = await import(LIB('skilleffect.js'));
const { computeWorkspace } = await import(LIB('outcomes.js'));
const { promptBytesInTranscript } = await import(LIB('sessionlog.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
};

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const SHIP = Date.parse('2026-12-01T12:00:00Z');

/* ------------------------------------------------------------------ the repo */

const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo, { recursive: true });
const git = (args, date = null) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  }).trim();
git(['init', '-q', '--initial-branch=main']);
git(['config', 'user.email', 'beadcause@localhost']);
git(['config', 'user.name', 'beadcause']);
fs.writeFileSync(path.join(repo, 'README.md'), '# fixture\n');
fs.mkdirSync(path.join(repo, 'bin'));
fs.writeFileSync(path.join(repo, 'bin', 'b7e-old'), '#!/usr/bin/env node\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'fixture'], '2026-08-01T00:00:00Z');
git(['checkout', '-q', '-b', 'feature']);
fs.writeFileSync(path.join(repo, 'bin', 'b7e-new.js'), '#!/usr/bin/env node\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'write b7e-new'], '2026-11-20T00:00:00Z');
git(['checkout', '-q', 'main']);
git(['merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature'], iso(SHIP));
fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ bin: { 'b7e-new': 'bin/b7e-new.js', 'b7e-old': 'bin/b7e-old' } }));
git(['add', '.']);
git(['commit', '-q', '-m', 'bin map'], iso(SHIP + DAY));

console.log('\nwhen a command shipped');

await check('the merge that brought it to main, not the branch commit that wrote it', async () => {
  const ships = await E.shipDates(repo);
  assert.equal(ships['b7e-new'], iso(SHIP), JSON.stringify(ships));
  assert.equal(ships['b7e-old'], '2026-08-01T00:00:00.000Z', 'an extensionless bin file counts too');
});

await check('read off main even when the checkout is on somebody else’s branch', async () => {
  git(['checkout', '-q', '-b', 'elsewhere', 'main~2']);
  try {
    const ships = await E.shipDates(repo);
    assert.equal(ships['b7e-new'], iso(SHIP), 'a branch from before the merge would not have it at all');
  } finally {
    git(['checkout', '-q', 'main']);
  }
});

/* ------------------------------------------------------------------ the check */

console.log('\nthe check');

const row = { command: 'b7e-new', candidate: 'bc-cand1', shippedAt: iso(SHIP) };
const call = (at, session, bead = 'bc-other') => ({ skill: 'b7e-new', at: iso(at), session, bead });
const miss = (at, sessions) => ({ slug: 'b7e-new', existing: 'b7e-new', sessions, at: iso(at) });

await check('calls against misses in the same 30 days decide the verdict', () => {
  const calls = [call(SHIP - 10 * DAY, 's0'), call(SHIP + DAY, 's1'), call(SHIP + 2 * DAY, 's2'), call(SHIP + 40 * DAY, 's9')];
  const c = E.checkOne(row, { calls, since: iso(SHIP - 10 * DAY), misses: [miss(SHIP + 3 * DAY, ['bc-x'])], now: SHIP + 31 * DAY });
  assert.equal(c.calls, 2, 'only calls inside the window');
  assert.equal(c.callSessions, 2);
  assert.equal(c.byHand, 1);
  assert.equal(c.verdict, 'adopted');
  assert.equal(c.late, false);
  const worse = E.checkOne(row, { calls, since: iso(SHIP - 10 * DAY), misses: [miss(SHIP + 3 * DAY, ['bc-x', 'bc-y', 'bc-z'])] });
  assert.equal(worse.verdict, 'still-by-hand', 'three sessions by hand against two calling');
  const none = E.checkOne(row, { calls: [], since: iso(SHIP - DAY), misses: [] });
  assert.equal(none.verdict, 'unused');
});

await check('a command older than the call log is measured from the log’s first day, and says so', () => {
  const since = SHIP + 50 * DAY;
  assert.deepEqual(E.dueChecks([row], [], since + 29 * DAY, { since: iso(since) }), [], 'not due until the log has covered 30 days');
  assert.equal(E.dueChecks([row], [], since + 30 * DAY, { since: iso(since) }).length, 1);
  assert.deepEqual(E.dueChecks([row], [], SHIP + 400 * DAY, { since: null }), [], 'no call log, nothing to check');
  const c = E.checkOne(row, { calls: [call(since + DAY, 's1')], since: iso(since), misses: [miss(SHIP + 2 * DAY, ['bc-x'])] });
  assert.equal(c.late, true);
  assert.equal(c.windowStart, iso(since));
  assert.equal(c.byHand, 0, 'a miss before the window opened is not counted against it');
  assert.equal(c.verdict, 'adopted');
  assert.equal(c.adoptDays, null, 'a first call seen in a log that began later is not a first call');
});

await check('time to adopt skips the builder’s own calls', () => {
  const calls = [call(SHIP + DAY, 's1', 'bc-cand1'), call(SHIP + 3 * DAY, 's2', 'bc-elsewhere')];
  const a = E.adoptionOf(row, calls, iso(SHIP - DAY));
  assert.equal(a.firstCallAt, iso(SHIP + 3 * DAY));
  assert.equal(a.adoptDays, 3);
});

await check('cost is the median session either side of the merge', () => {
  const s = (at, tokens, promptBytes) => ({ startedAt: iso(at), tokens: { input: tokens }, promptBytes });
  const sessions = [s(SHIP - 5 * DAY, 100, 3000), s(SHIP - 4 * DAY, 300, 5000), s(SHIP + DAY, 50, 1000), s(SHIP + 2 * DAY, 70, null)];
  const c = E.checkOne(row, { calls: [], since: iso(SHIP - DAY), sessions });
  assert.deepEqual(c.cost.before, { sessions: 2, medianTokens: 200, medianPromptBytes: 4000, withPromptBytes: 2 });
  assert.deepEqual(c.cost.after, { sessions: 2, medianTokens: 60, medianPromptBytes: 1000, withPromptBytes: 1 });
  const sum = E.summarise([c]);
  assert.deepEqual(sum.tokens, { n: 1, before: 200, after: 60 });
});

await check('a declined or superseded candidate is not the author of the command', () => {
  const ships = { 'b7e-new': iso(SHIP) };
  const got = E.shippedCandidates({
    candidates: [
      { id: 'bc-no', title: 'b7e-new — x', state: 'declined', at: '2026-01-01' },
      { id: 'bc-yes', title: 'b7e-new — y', state: 'other', at: '2026-02-01' },
    ],
    ships,
  });
  assert.deepEqual(got.map((r) => r.candidate), ['bc-yes']);
});

/* ------------------------------------------------------------------ stored once */

console.log('\nrecorded once, and carried on the rollup');

const candidates = [{ id: 'bc-cand1', title: 'b7e-new — one command for it', labels: ['skill-candidate'], created_at: '2026-11-01T00:00:00Z' }];
const calls = [call(SHIP - DAY, 's0', 'bc-cand1'), call(SHIP + DAY, 's1')];

await check('a due check is stored once and never re-dated', async () => {
  const first = await E.skillEffect({ dirs: [repo], workspace: 'beadcause', beads: candidates, calls, now: SHIP + 31 * DAY });
  assert.equal(first.checks.length, 1, JSON.stringify(first));
  assert.equal(first.checks[0].verdict, 'adopted');
  const tip = git(['rev-parse', E.checksRef('beadcause')]);
  const again = await E.skillEffect({ dirs: [repo], workspace: 'beadcause', beads: candidates, calls: [], now: SHIP + 90 * DAY });
  assert.equal(again.checks.length, 1);
  assert.equal(again.checks[0].checkedAt, first.checks[0].checkedAt, 'the stored check, not a recomputed one');
  assert.equal(git(['rev-parse', E.checksRef('beadcause')]), tip, 'nothing new to store, nothing committed');
});

await check('computeWorkspace puts the checks on the stored rollup', async () => {
  const bd = { listAll: async () => candidates };
  const out = await computeWorkspace({
    bd,
    ws: { name: 'beadcause', prefix: 'bc' },
    checkouts: [{ dir: repo }],
    gh: async () => '[]',
    now: SHIP + 91 * DAY,
    skillCalls: calls,
  });
  assert.equal(out.data.skills?.checks?.length, 1, JSON.stringify(out.data.skills));
  const stored = JSON.parse(git(['cat-file', '-p', 'refs/beadcause/outcomes/beadcause:rollup.json']));
  assert.equal(stored.skills.summary.verdicts.adopted, 1);
  assert.ok(stored.skills.verdicts.adopted, 'the verdict definitions travel with the numbers');
});

/* ------------------------------------------------------------------ the brief's size */

console.log('\nthe brief’s size, from the transcript');

await check('the first real user turn, skipping harness metadata and subagents', () => {
  const lines = [
    { type: 'user', isMeta: true, message: { content: 'caveat' } },
    { type: 'user', isSidechain: true, message: { content: 'a subagent brief' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
    { type: 'user', message: { content: [{ type: 'text', text: 'héllo' }] } },
    { type: 'user', message: { content: 'later' } },
  ].map((e) => JSON.stringify(e));
  assert.equal(promptBytesInTranscript(lines.join('\n')), 6, 'bytes, not characters');
  assert.equal(promptBytesInTranscript(''), null);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
