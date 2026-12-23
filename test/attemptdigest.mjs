#!/usr/bin/env node
/**
 * bc-jdmuj — a re-dispatched worker is told about every earlier attempt, not only the last.
 *
 *     node test/attemptdigest.mjs
 *
 * Built from fixtures, the way the bead's acceptance asks: an outcome file written through
 * `recordOutcome`, gate-run records written as the JSONL `b7e-gate` writes, a throwaway git
 * repo holding each attempt's branch, and a debrief archived on the bead's session ref. Then
 * `gatherAttempts` reads all of it, `attemptDigest` draws it, and `workPromptFor` carries it.
 *
 *   1. a third dispatch of a bead with two recorded outcomes shows both, in order;
 *   2. each block names its failing suites from the attempt's gate run, or "no gate run";
 *   3. a verdict shows once the outcome carries one, and `approach-wrong` says do not repeat;
 *   4. five attempts, the most kept, stay within the budget — the oldest cut first;
 *   5. `b7e-context` prints the same digest (asserted in test/b7econtext.mjs, which owns
 *      the stub `bd` that command needs).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-attemptdigest-'));
// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const O = await import(LIB('attemptoutcome.js'));
const D = await import(LIB('attemptdigest.js'));
const { workPromptFor } = await import(LIB('session.js'));

let ran = 0;
let failures = 0;
async function check(name, fn) {
  ran++;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n       ${String(err?.stack || err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}

const words = (s) => (String(s).match(/\S+/g) || []).length;

/* ------------------------------------------------------------------- fixtures */

const WS = 'demo';
const BEAD = 'cx-ab12';
const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (hours) => new Date(T0 + hours * 3600_000).toISOString();

const REPO = path.join(tmp, 'repo');
fs.mkdirSync(REPO, { recursive: true });
const git = (args, env = {}) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
git(['init', '-q', '-b', 'main']);
git(['config', 'user.email', 'test@localhost']);
git(['config', 'user.name', 'test']);
fs.writeFileSync(path.join(REPO, 'base.txt'), 'base\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'root'], { GIT_AUTHOR_DATE: iso(-10), GIT_COMMITTER_DATE: iso(-10) });
const BASE = git(['rev-parse', 'HEAD']);

/** A branch off main with one commit touching `files`, committed at `hours`. */
function branch(name, files, hours) {
  git(['checkout', '-q', '-b', name, 'main']);
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(REPO, f)), { recursive: true });
    fs.writeFileSync(path.join(REPO, f), body);
  }
  git(['add', '.']);
  git(['commit', '-q', '-m', `${BEAD}: work`], { GIT_AUTHOR_DATE: iso(hours), GIT_COMMITTER_DATE: iso(hours) });
  const sha = git(['rev-parse', 'HEAD']);
  git(['checkout', '-q', 'main']);
  return sha;
}

// Attempt 1 rewrote the widget and its test; attempt 2 went another way, in one file.
const SHA1 = branch('worktree-first-ab12', { 'lib/widget.js': 'a\nb\nc\n', 'test/widget.mjs': 'x\n' }, 0.5);
branch('worktree-second-ab12', { 'lib/other.js': 'one\ntwo\n' }, 2.5);
// Somebody else's branch, which must never be read as this bead's.
branch('worktree-unrelated-zz9', { 'lib/nope.js': 'no\n' }, 2.6);

/** A gate-run record in the shape `startRun`/`appendResult`/`endRun` write. */
function gateRun(slug, hours, { branch: br, sha, results, end = true }) {
  const dir = path.join(REPO, '.claude', 'gate-runs');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = iso(hours).replace(/[-:]/g, '').replace('.', '');
  const runId = `${slug}-${stamp}-abcd`;
  const lines = [
    { type: 'start', runId, at: iso(hours), total: results.length, suites: results.map((r) => r[0]), worktree: slug, branch: br, sha, mergeBase: BASE },
    ...results.map(([suite, status]) => ({ type: 'result', suite, status, elapsed: 1, at: iso(hours) })),
  ];
  if (end) lines.push({ type: 'end', at: iso(hours), status: results.some((r) => r[1] === 'fail') ? 'fail' : 'ok', elapsed: 2 });
  fs.writeFileSync(path.join(dir, `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
gateRun('first-ab12', 0.75, {
  branch: 'worktree-first-ab12',
  sha: SHA1,
  results: [['test/widget.mjs', 'fail'], ['test/imports.mjs', 'fail'], ['test/grants.mjs', 'ok']],
});
// An unrelated worktree's red run, at the same moment, must not be pinned on this bead.
gateRun('unrelated-zz9', 0.8, { branch: 'worktree-unrelated-zz9', sha: SHA1, results: [['test/nope.mjs', 'fail']] });

// Attempt 2 left a debrief on the bead's session ref.
{
  const text = 'worker · 2026-12-01T12:30:00Z\n\nTried lib/other.js instead; ran out of time before the gate.';
  const blob = execFileSync('git', ['-C', REPO, 'hash-object', '-w', '--stdin'], { input: text, encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['-C', REPO, 'mktree'], { input: `100644 blob ${blob}\tmemory.md\n`, encoding: 'utf8' }).trim();
  const commit = git(['commit-tree', tree, '-m', 'archive'], { GIT_AUTHOR_DATE: iso(3.05), GIT_COMMITTER_DATE: iso(3.05) });
  git(['update-ref', `refs/beadcause/sessions/${BEAD}`, commit]);
}

const OUT1 = { ...O.attemptOutcome({ kind: 'unfinished', why: 'exited with a red gate', model: 'sonnet[1m]', attempt: 1, at: iso(1) }), detail: 'Error: widget test failed' };
const OUT2 = O.attemptOutcome({ kind: 'timeout', why: 'still open after 2h', model: 'opus', effort: 'high', attempt: 2, at: iso(3) });
O.recordOutcome(WS, BEAD, OUT1);
O.recordOutcome(WS, BEAD, OUT2);

const PROMPT_BEAD = { id: BEAD, title: 'Make the widget work', labels: [] };

/* --------------------------------------------------------------------- claims */

const attempts = await D.gatherAttempts({ workspace: WS, bead: BEAD, dir: REPO });

await check('both recorded outcomes are read, oldest first', () => {
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts.map((a) => a.n), [1, 2]);
  assert.deepEqual(attempts.map((a) => a.reason), ['exited', 'timed-out']);
  assert.equal(attempts[0].model, 'sonnet[1m]');
  assert.equal(attempts[1].effort, 'high');
});

await check('each attempt names its own branch and the files its diff touched', () => {
  assert.equal(attempts[0].branch, 'worktree-first-ab12');
  assert.deepEqual(attempts[0].files.map((f) => f.path).sort(), ['lib/widget.js', 'test/widget.mjs']);
  assert.equal(attempts[1].branch, 'worktree-second-ab12');
  assert.deepEqual(attempts[1].files.map((f) => f.path), ['lib/other.js']);
  assert.deepEqual(attempts[1].files[0], { path: 'lib/other.js', added: 2, removed: 0 });
});

await check('the failing suites come from that attempt\'s gate run, and none from another bead\'s', () => {
  assert.deepEqual(attempts[0].gate.failed, ['test/widget.mjs', 'test/imports.mjs']);
  assert.equal(attempts[1].gate, null);
});

await check('the first line of a debrief is quoted, and the last error where there is none', () => {
  assert.equal(attempts[1].saidFrom, 'debrief');
  assert.match(attempts[1].said, /^Tried lib\/other\.js instead/);
  assert.equal(attempts[0].saidFrom, 'last error');
  assert.match(attempts[0].said, /widget test failed/);
});

const digest = D.attemptDigest(attempts);

await check('a third dispatch\'s brief shows both attempts, in order, after why the last one ended', () => {
  const brief = workPromptFor(WS, PROMPT_BEAD, 3, null, 'Adam', { lastOutcome: OUT2, attempts: digest });
  assert.match(brief, /This is attempt 3\./);
  const why = brief.indexOf('Why the last attempt ended');
  const first = brief.indexOf('**Attempt 1**');
  const second = brief.indexOf('**Attempt 2**');
  assert.ok(why > -1 && first > why && second > first, 'why-ended, then attempt 1, then attempt 2');
  assert.match(brief, /Every earlier attempt at this bead, oldest first/);
});

await check('each block names the failing suites, or says no gate run', () => {
  const [one, two] = digest.split('**Attempt ').slice(1);
  assert.match(one, /gate: failed `test\/widget\.mjs`, `test\/imports\.mjs`/);
  assert.match(one, /branch `worktree-first-ab12`; 2 files \(\+4 −0\)/);
  assert.match(two, /gate: no gate run/);
  assert.doesNotMatch(digest, /test\/nope\.mjs|unrelated-zz9/);
});

await check('without a verdict the block shows the reason only', () => {
  assert.match(digest, /\*\*Attempt 1\*\* — sonnet\[1m\] · ended `exited`\n/);
  assert.doesNotMatch(digest, /verdict/);
});

await check('a verdict shows once the outcome carries one, and approach-wrong says do not repeat', () => {
  const judged = D.attemptsFrom([
    { ...OUT1, verdict: { kind: 'approach-wrong', why: 'patched the test, not the widget' } },
    { ...OUT2, verdict: 'execution-broken' },
  ]);
  const text = D.attemptDigest(judged);
  assert.match(text, /\*\*Attempt 1\*\*.*verdict `approach-wrong` — \*\*do not repeat this approach\*\*/);
  assert.match(text, /patched the test, not the widget/);
  assert.match(text, /\*\*Attempt 2\*\*.*verdict `execution-broken`/);
  assert.equal((text.match(/do not repeat this approach/g) || []).length, 1);
  // An unknown verdict is no verdict.
  assert.equal(D.attemptsFrom([{ ...OUT1, verdict: 'meh' }])[0].verdict, null);
});

await check('a first attempt\'s brief carries no digest', () => {
  const brief = workPromptFor(WS, PROMPT_BEAD, 1, null, 'Adam', { lastOutcome: OUT2, attempts: digest });
  assert.doesNotMatch(brief, /Every earlier attempt/);
});

await check('five attempts, the most kept, stay within the budget, and the oldest are cut first', () => {
  const long = 'x'.repeat(400);
  const five = Array.from({ length: O.KEEP }, (_, i) => ({
    ...O.attemptOutcome({ kind: 'unfinished', why: `${long} ${i}`, model: 'opus', effort: 'max', at: iso(i * 3) }),
    detail: `${'a long last error '.repeat(30)}`,
    verdict: i === 0 ? 'approach-wrong' : undefined,
  }));
  const files = Array.from({ length: 12 }, (_, k) => ({ path: `lib/file${k}.js`, added: 10, removed: 2 }));
  const runs = five.map((o, i) => ({
    runId: `r${i}`,
    startedAt: iso(i * 3 - 0.5),
    branch: `worktree-try${i}-ab12`,
    status: 'fail',
    failed: Array.from({ length: 9 }, (_, k) => `test/suite${k}.mjs`),
    files,
  }));
  const all = D.attemptsFrom(five, { runs });
  assert.equal(all.length, O.KEEP);
  const text = D.attemptDigest(all);
  assert.ok(words(text) <= D.DIGEST_WORDS, `${words(text)} words is over ${D.DIGEST_WORDS}`);
  for (let i = 1; i <= O.KEEP; i++) assert.match(text, new RegExp(`\\*\\*Attempt ${i}\\*\\*`));
  // The oldest is a single line; the newest is still whole.
  const blocks = text.trim().split('\n\n').slice(1);
  assert.equal(blocks[0].split('\n').length, 1, 'attempt 1 cut to one line');
  assert.ok(blocks.at(-1).split('\n').length > 1, 'the last attempt stays whole');
  assert.match(blocks[0], /do not repeat this approach/, 'the mark survives the cut');
  assert.match(text, /and 5 more/, 'a long suite list is capped');
});

await check('without a start time attempt 1 is open on the left; evidence after the last window, or with no time, is not assigned', () => {
  const [a, b] = D.assignByTime([{ at: iso(1) }, { at: iso(3) }], [{ t: iso(0) }, { t: iso(2) }, { t: iso(9) }, { t: 'never' }], (x) => x.t);
  assert.deepEqual(a.map((x) => x.t), [iso(0)]);
  assert.deepEqual(b.map((x) => x.t), [iso(2)]);
});

await check('bc-xl7n.386.1: a fast retry\'s evidence inside the grace is the retry\'s once it postdates the retry\'s start', () => {
  const q = (h) => iso(h);
  // Attempt 1 ended at 1h; the retry opened 6 minutes later, inside the 15-minute grace.
  const outs = [{ at: q(1) }, { at: q(3), startedAt: q(1.1) }];
  const items = [{ t: q(1.05) }, { t: q(1.2) }, { t: q(2) }];
  const [a, b] = D.assignByTime(outs, items, (x) => x.t);
  assert.deepEqual(a.map((x) => x.t), [q(1.05)], 'before the retry opened: still attempt 1 (late archive)');
  assert.deepEqual(b.map((x) => x.t), [q(1.2), q(2)], 'after the retry opened: the retry\'s');
  // Every item is claimed once.
  assert.equal(a.length + b.length, items.length);
  // Without a start time the grace stands, as before.
  const [a2, b2] = D.assignByTime([{ at: q(1) }, { at: q(3) }], items, (x) => x.t);
  assert.deepEqual(a2.map((x) => x.t), [q(1.05), q(1.2)]);
  assert.deepEqual(b2.map((x) => x.t), [q(2)]);
  // A start outside the grace changes nothing: the grace was already the cut.
  const [a3] = D.assignByTime([{ at: q(1) }, { at: q(3), startedAt: q(2) }], items, (x) => x.t);
  assert.deepEqual(a3.map((x) => x.t), [q(1.05), q(1.2)]);
});

await check('bc-xl7n.386.1: the outcome records when its window opened, and a retry\'s gate run lands on it', () => {
  const o = O.attemptOutcome({ kind: 'unfinished', at: iso(3), startedAt: iso(1.1) });
  assert.equal(o.startedAt, iso(1.1));
  assert.equal(O.attemptOutcome({ kind: 'unfinished' }).startedAt, null);
  const runs = [{ runId: 'retry', startedAt: iso(1.15), branch: 'worktree-second-ab12', status: 'fail', failed: ['test/retry.mjs'] }];
  const [one, two] = D.attemptsFrom([OUT1, { ...OUT2, startedAt: iso(1.1) }], { runs });
  assert.equal(one.gate, null, 'the retry\'s red gate is not reported as attempt 1\'s');
  assert.deepEqual(two.gate.failed, ['test/retry.mjs']);
});

await check('bc-xl7n.386.2: attempt 1 with a start time does not take evidence from before it opened', () => {
  const [a] = D.assignByTime([{ at: iso(3), startedAt: iso(1) }], [{ t: iso(0) }, { t: iso(1) }, { t: iso(2) }], (x) => x.t);
  assert.deepEqual(a.map((x) => x.t), [iso(1), iso(2)]);
});

await check('bc-xl7n.386.3: a gate run is the bead\'s by its start.branch even when the worktree slug lacks the tag', () => {
  const dir = path.join(tmp, 'runs-by-branch');
  fs.mkdirSync(dir, { recursive: true });
  const run = (slug, br) => {
    const runId = `${slug}-20261201T103000000Z-wxyz`;
    const lines = [
      { type: 'start', runId, at: iso(0.5), total: 1, suites: ['test/a.mjs'], worktree: slug, branch: br },
      { type: 'result', suite: 'test/a.mjs', status: 'fail', elapsed: 1, at: iso(0.5) },
      { type: 'end', at: iso(0.5), status: 'fail', elapsed: 1 },
    ];
    fs.writeFileSync(path.join(dir, `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    return runId;
  };
  const byBranch = run('renamed-later', 'worktree-first-ab12');
  const bySlug = run('first-ab12', 'whatever');
  run('somebody-else', 'worktree-unrelated-zz9');
  run('no-branch', null);
  const got = D.gateRunsFor(dir, BEAD).map((r) => r.runId).sort();
  assert.deepEqual(got, [byBranch, bySlug].sort());
});

await check('bc-xl7n.402.2: runStart reads only up to the first newline and remembers a run by its filename', () => {
  const dir = path.join(tmp, 'run-start');
  fs.mkdirSync(dir, { recursive: true });
  const start = { type: 'start', runId: 'r1', branch: 'worktree-first-ab12', suites: ['test/a.mjs'] };
  const file = path.join(dir, 'r1.jsonl');
  // A body far past the old 256 KB head: only the first line may be read.
  fs.writeFileSync(file, `${JSON.stringify(start)}\n${'x'.repeat(300 * 1024)}\n`);
  assert.deepEqual(D.runStart(file), start);
  // A start line is never rewritten, so the second call does not read the file again.
  fs.writeFileSync(file, `${JSON.stringify({ ...start, branch: 'changed' })}\n`);
  assert.equal(D.runStart(file).branch, 'worktree-first-ab12');
  // A head still being written — no newline yet — is read but not remembered.
  const open = path.join(dir, 'r2.jsonl');
  fs.writeFileSync(open, '{"type":"start","bra');
  assert.equal(D.runStart(open), null);
  fs.writeFileSync(open, `${JSON.stringify({ ...start, runId: 'r2' })}\n`);
  assert.equal(D.runStart(open).runId, 'r2');
  // A first line longer than one chunk still parses.
  const long = path.join(dir, 'r3.jsonl');
  const big = { ...start, runId: 'r3', suites: Array.from({ length: 2000 }, (_, i) => `test/s${i}.mjs`) };
  fs.writeFileSync(long, `${JSON.stringify(big)}\n{"type":"end"}\n`);
  assert.equal(D.runStart(long).suites.length, 2000);
  // Not a start line, and no file at all.
  const other = path.join(dir, 'r4.jsonl');
  fs.writeFileSync(other, '{"type":"result"}\n');
  assert.equal(D.runStart(other), null);
  assert.equal(D.runStart(path.join(dir, 'missing.jsonl')), null);
});

await check('bc-xl7n.402.1: a finished window\'s outcome carries when the window opened', () => {
  const worker = { id: 'bc-x', at: iso(1.1), sessionId: 's-1', model: 'opus', effort: 'high', attempt: 2 };
  const o = O.finishedOutcome({ outcome: 'unfinished', why: 'red gate', worker }, '');
  assert.equal(o.startedAt, iso(1.1));
  assert.equal(o.ending, 'unfinished');
  assert.equal(o.why, 'red gate');
  assert.deepEqual([o.sessionId, o.model, o.effort, o.attempt], ['s-1', 'opus', 'high', 2]);
  assert.equal(O.finishedOutcome({ outcome: 'timeout', worker: {} }).startedAt, null);
  // The advocate's finish loop must build its outcome through this helper, not by hand:
  // a hand-built call is how `startedAt` would quietly go missing again.
  const src = fs.readFileSync(LIB('advocate.js'), 'utf8');
  assert.match(src, /f\.attemptOutcome = finishedOutcome\(f, /);
  assert.doesNotMatch(src, /\battemptOutcome\(\{/);
});

await check('bc-xl7n.386.4: a debrief is dated by when its window wrote it, not when it was archived', () => {
  const text = 'worker · 2026-12-01T12:30:00Z\n\nfirst\n\nworker · 2026-12-01T12:40:00Z\n\nsecond';
  assert.equal(D.debriefWrittenAt(text), '2026-12-01T12:40:00.000Z');
  assert.equal(D.debriefWrittenAt('no heading here'), null);
  // Written during attempt 2 (ended 3h), archived 30 minutes later — past the grace.
  const late = { at: iso(3.5), text: 'worker · 2026-12-01T12:30:00Z\n\nTried the late path.' };
  const [one, two] = D.attemptsFrom([OUT1, OUT2], { debriefs: [late] });
  assert.equal(two.saidFrom, 'debrief');
  assert.match(two.said, /Tried the late path/);
  assert.notEqual(one.saidFrom, 'debrief');
  // Without a dated heading the archive's date is all there is, and it misses the window.
  const [, bare] = D.attemptsFrom([OUT1, OUT2], { debriefs: [{ at: iso(3.5), text: 'Tried the late path.' }] });
  assert.notEqual(bare.saidFrom, 'debrief');
});

await check('no outcome, no digest — and gathering never throws', async () => {
  assert.equal(D.attemptDigest([]), '');
  assert.deepEqual(await D.gatherAttempts({ workspace: WS, bead: 'cx-none', dir: REPO }), []);
  const bare = await D.gatherAttempts({ workspace: WS, bead: BEAD, dir: path.join(tmp, 'not-a-repo') });
  assert.equal(bare.length, 2, 'outside a repo the outcomes alone are still drawn');
  assert.equal(bare[0].gate, null);
});

await cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
