#!/usr/bin/env node
/**
 * The work brief's commit step and its retry section — bc-xl7n.395.1, .395.2, .386.5.
 *
 *     node test/workbriefcommit.mjs
 *
 * 1. Both delivery endings (the merge queue's `landSection` and the ask-first
 *    `deliverSection`) name `b7e-commit` with this bead's workspace and id, and show the
 *    message going in as a quoted heredoc. A worker told only "message on stdin" pipes in
 *    an `echo "…"`, which brings back the quoting hazard the command exists to remove.
 *    The message's placeholder says to leave the bead id out: b7e-commit adds it
 *    (lib/commit.js), and a worker who types it too gets a doubled prefix.
 * 2. A retry brief quotes the last attempt's error once: `outcomeBrief` tells it in full,
 *    and the digest of earlier attempts (`retryDigest`) cuts its final block to one line,
 *    which keeps its "do not repeat" mark, failed suites and debrief (bc-xl7n.395.3).
 *
 * Pure: briefs are built from arguments, under a temp BEADCAUSE_CONFIG_DIR.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-workbriefcommit-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { workPromptFor, retryDigest } = await import(LIB('session.js'));
const O = await import(LIB('attemptoutcome.js'));
const D = await import(LIB('attemptdigest.js'));

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.stack || err).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

const row = { id: 'zz-7', title: 'work', labels: [] };
const queue = { base: 'main', autoMerge: true, deliver: 'node /x/bin/deliver.js' };
const ask = { base: 'main', autoMerge: false, deliver: 'node /x/bin/deliver.js' };

/** The heredoc block the brief shows: the command line, a body, and the closing EOF. */
const HEREDOC = /\n {4}b7e-commit -w demo -b zz-7 <<'EOF'\n(?: {4}.*\n|\n)+? {4}EOF\n/;

console.log('\nthe work brief commits the house way\n');

for (const [name, pr] of [
  ['merge-queue ending', queue],
  ['ask-first ending', ask],
]) {
  await check(`${name}: names b7e-commit with this bead, and shows the quoted heredoc`, () => {
    const brief = workPromptFor('demo', row, 1, pr, 'Adam');
    assert.match(brief, /b7e-commit/);
    assert.match(brief, HEREDOC);
    // The heredoc comes before the delivery command it feeds.
    assert.ok(brief.search(HEREDOC) < brief.indexOf('node /x/bin/deliver.js -w demo -b zz-7'));
  });
  await check(`${name}: never leaves the message to an echo or -m`, () => {
    const brief = workPromptFor('demo', row, 1, pr, 'Adam');
    assert.doesNotMatch(brief, /\(message on stdin\)/);
    assert.doesNotMatch(brief, /echo [^\n]*\|\s*b7e-commit/);
    // A command line, not the prose that says "never `-m`".
    assert.doesNotMatch(brief, /^ {4}b7e-commit[^\n]*\s-m\b/m);
  });
  await check(`${name}: the placeholder says to leave the bead id out, since b7e-commit adds it`, () => {
    const brief = workPromptFor('demo', row, 1, pr, 'Adam');
    const body = brief.match(HEREDOC)[0];
    assert.match(body, /no bead id \(b7e-commit adds it\)/);
  });
}

await check('the held ending (--review) shows it too', () => {
  const brief = workPromptFor('demo', { ...row, labels: [] }, 1, ask, 'Adam', { edit: 'in-app edit' });
  assert.match(brief, HEREDOC);
  // It is the held ending: the delivery it feeds carries --review.
  assert.match(brief, /node \/x\/bin\/deliver\.js -w demo -b zz-7[^]*?--review/);
  assert.ok(brief.search(HEREDOC) < brief.indexOf('--review <<'));
  assert.doesNotMatch(brief, /^ {4}b7e-commit[^\n]*\s-m\b/m);
});

console.log('\na retry tells the last attempt once\n');

const OUT1 = { ...O.attemptOutcome({ kind: 'unfinished', why: 'exited with a red gate', model: 'sonnet', attempt: 1, at: '2026-12-01T10:00:00Z' }), detail: 'Error: first' };
const OUT2 = { ...O.attemptOutcome({ kind: 'timeout', why: 'still open after 2h', model: 'opus', attempt: 2, at: '2026-12-01T13:00:00Z' }), detail: 'Error: second' };
const attempts = D.attemptsFrom([OUT1, OUT2]);

await check('the digest cuts the attempt outcomeBrief already tells to one line', () => {
  const text = retryDigest(attempts, OUT2);
  assert.match(text, /\*\*Attempt 1\*\*[^\n]*\n- /, 'attempt 1 is a whole block');
  const last = text.match(/^\*\*Attempt 2\*\*.*$/gm) || [];
  assert.equal(last.length, 1);
  assert.doesNotMatch(text, /\*\*Attempt 2\*\*[^\n]*\n- /, 'attempt 2 is one line, not a block');
  // The intro no longer claims every earlier attempt is listed whole.
  assert.match(text, /Every attempt before the last at this bead/);
  assert.doesNotMatch(text, /Every earlier attempt/);
});

await check('a third dispatch\'s brief quotes attempt 2\'s error once, and keeps its line', () => {
  const brief = workPromptFor('demo', row, 3, queue, 'Adam', { lastOutcome: OUT2, attempts: retryDigest(attempts, OUT2) });
  assert.equal((brief.match(/Why the last attempt ended/g) || []).length, 1);
  assert.equal((brief.match(/Error: second/g) || []).length, 1, 'the last error is quoted once');
  assert.equal((brief.match(/\*\*Attempt 2\*\*/g) || []).length, 1);
  assert.match(brief, /\*\*Attempt 1\*\*/);
});

// bc-xl7n.395.3: a replan judged the last attempt's approach wrong. The brief must still
// say not to repeat it, name the suites its gate failed, and carry its debrief.
const WRONG = { ...OUT2, verdict: { kind: 'approach-wrong', why: 'patched the symptom' } };
const wrongAttempts = D.attemptsFrom([OUT1, WRONG]).map((a, i) =>
  i === 1
    ? { ...a, branch: 'worktree-x', gate: { runId: 'r1', status: 'failed', sha: 'abc', failed: ['test/land.mjs', 'test/leanbrief.mjs'], done: 9, total: 9 }, said: 'tried caching the brief', saidFrom: 'debrief' }
    : a
);

await check('the last attempt judged approach-wrong keeps its mark, failed suites and debrief', () => {
  const brief = workPromptFor('demo', row, 3, queue, 'Adam', { lastOutcome: WRONG, attempts: retryDigest(wrongAttempts, WRONG) });
  assert.match(brief, /\*\*Attempt 2\*\*[^\n]*verdict `approach-wrong` — \*\*do not repeat this approach\*\*/);
  assert.match(brief, /\*\*Attempt 2\*\*[^\n]*failed `test\/land\.mjs`, `test\/leanbrief\.mjs`/);
  assert.match(brief, /\*\*Attempt 2\*\*[^\n]*debrief: "tried caching the brief"/);
  assert.match(brief, /Its approach was judged wrong — patched the symptom/);
});

await check('one attempt judged approach-wrong: outcomeBrief alone still marks it', () => {
  assert.equal(retryDigest(D.attemptsFrom([WRONG]), WRONG), '');
  assert.match(O.outcomeBrief(WRONG), /Its approach was judged wrong — patched the symptom\.\*\* Do not repeat this approach/);
});

await check('one earlier attempt: outcomeBrief alone, no digest', () => {
  assert.equal(retryDigest(D.attemptsFrom([OUT1]), OUT1), '');
});

await check('a last outcome outcomeBrief cannot draw keeps the whole digest', () => {
  assert.match(retryDigest(attempts, null), /\*\*Attempt 2\*\*/);
  assert.match(retryDigest(attempts, { reason: 'no-such-reason' }), /\*\*Attempt 2\*\*/);
});

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
process.exit(failures ? 1 : 0);
