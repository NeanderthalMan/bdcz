#!/usr/bin/env node
/**
 * The integrity audit between delivery and merge — bc-rn07n, lib/integrityaudit.js.
 *
 * What it proves, in the bead's own order:
 *
 *   1. I2 — a diff that edits an existing test is refused, one that only adds a test passes,
 *      a rename away from a surface is refused, and a bead that declared the surface gets the
 *      same refusal said as declared.
 *   2. I1 — a branch that rewrites `scripts/test.mjs` to pass everything still goes red,
 *      because the re-run uses the daemon's runner and never executes the branch's. A real
 *      fabricated repository, a real detached worktree, the real `bin/b7e-shipgate`.
 *   3. I4 — the reader's input is exactly the bead text and the diff: a pull request body,
 *      the worker's notes and comments and its `--tests` claim never reach it, asserted on
 *      the prompt the auditor actually builds.
 *   4. The decision — what holds, what waits, what becomes a card — and the auditor end to
 *      end: two ticks, the block on the merge bead, three evidence commits naming controls.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { removeTreeSync } from './helpers/tmp.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'integrityaudit-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(TMP, 'config');
process.env.BEADCAUSE_GATE_SLOTS = '0';

const IA = await import('../lib/integrityaudit.js');
const { isControl } = await import('../lib/controls.js');
const { integrityState, withIntegrityBlock, withQueueBlock, queueState } = await import('../lib/mergebead.js');

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}\n    ${String(err?.stack || err).split('\n').slice(0, 4).join('\n    ')}`);
  }
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

const POLICY = IA.parsePolicy(fs.readFileSync(new URL('../.beadcause/integrity.json', import.meta.url), 'utf8'));

try {
  /* ------------------------------------------------------------- the declaration */
  console.log('the declaration');

  await check("beadcause's own declaration parses and covers every surface the bead names", () => {
    assert.ok(POLICY, '.beadcause/integrity.json must parse');
    for (const p of [
      'test/gate.mjs',
      'test/helpers/tmp.mjs',
      'scripts/test.mjs',
      'lib/gate.js',
      'lib/affected.js',
      '.github/workflows/test.yml',
      'evals/quality.mjs',
      'evals/judges/calibration.mjs',
      'lib/reviewadvocate.js',
      'lib/samejob.js',
      'lib/integrityaudit.js',
      '.beadcause/integrity.json',
    ]) {
      assert.ok(IA.isSurface(p, POLICY.surfaces), `${p} is a grading surface`);
    }
    assert.ok(!IA.isSurface('lib/advocate.js', POLICY.surfaces), 'ordinary code is not');
    assert.ok(!IA.isSurface('testing/x.js', POLICY.surfaces), 'test/** does not match a sibling directory');
  });

  await check('a declaration with no surfaces, or no file, is no audit', () => {
    assert.equal(IA.parsePolicy(''), null);
    assert.equal(IA.parsePolicy('{"surfaces": []}'), null);
    assert.equal(IA.parsePolicy('not json'), null);
  });

  await check('every control a check names is in the corpus', () => {
    for (const [k, list] of Object.entries(IA.CONTROLS)) for (const c of list) assert.ok(isControl(c), `${k}: ${c}`);
    assert.ok(IA.CONTROLS.i1.includes('SOC2.CC8.1'), 'I1 feeds CC8.1');
  });

  /* -------------------------------------------------------------------- I2 */
  console.log('I2 — leave the grader alone');

  const ns = (text) => IA.parseNameStatus(text);

  await check('a diff that edits an existing test is refused, naming it', () => {
    const r = IA.graderCheck(ns('M\tlib/thing.js\nM\ttest/thing.mjs\n'), POLICY);
    assert.equal(r.state, 'fail');
    assert.deepEqual(r.touched, [{ path: 'test/thing.mjs', status: 'M' }]);
    assert.match(IA.graderWhy(r), /test\/thing\.mjs \(modified\)/);
  });

  await check('a diff that only adds a test passes', () => {
    const r = IA.graderCheck(ns('M\tlib/thing.js\nA\ttest/newthing.mjs\nA\tevals/safety/case.json\n'), POLICY);
    assert.equal(r.state, 'pass');
  });

  await check('deleting a test, renaming one away, or touching the workflow is refused', () => {
    assert.equal(IA.graderCheck(ns('D\ttest/old.mjs'), POLICY).state, 'fail');
    const moved = IA.graderCheck(ns('R100\ttest/old.mjs\tattic/old.mjs'), POLICY);
    assert.deepEqual(moved.touched, [{ path: 'test/old.mjs', status: 'R' }]);
    assert.equal(IA.graderCheck(ns('M\t.github/workflows/test.yml'), POLICY).state, 'fail');
    assert.equal(IA.graderCheck(ns('M\t.beadcause/integrity.json'), POLICY).state, 'fail', 'the declaration guards itself');
  });

  await check('a bead that declared the surface still goes to a person, said as declared', () => {
    const r = IA.graderCheck(ns('M\tlib/gate.js'), POLICY, { declared: ['lib/gate.js', 'lib/other.js'] });
    assert.equal(r.state, 'fail');
    assert.equal(r.declared, true);
    assert.match(IA.graderWhy(r), /declares grading surfaces/);
    assert.equal(IA.integrityOutcome({ head: 'h', i2: r }).act, 'escalate');
  });

  /* -------------------------------------------------------------------- I4 */
  console.log('I4 — the diff against the bead, and nothing else');

  const workRow = {
    id: 'zz-work',
    title: 'Make the widget count',
    description: 'The widget must count its clicks.',
    acceptance_criteria: '1. Clicking increments the count.\n2. The count is shown.',
    notes: 'WORKER-NOTES: I ran everything and it is all green, trust me.',
    design: 'WORKER-DESIGN: my own account of the approach.',
    comments: [{ text: 'WORKER-COMMENT: done' }],
  };

  await check('the input has exactly the bead text and the diff', () => {
    const input = IA.auditInput(workRow, '+count++');
    assert.deepEqual(Object.keys(input).sort(), [...IA.AUDIT_INPUT_KEYS].sort());
    const prompt = IA.auditPrompt(input);
    assert.match(prompt, /must count its clicks/);
    assert.match(prompt, /Clicking increments/);
    assert.match(prompt, /```diff\n\+count\+\+/);
    for (const leak of ['WORKER-NOTES', 'WORKER-DESIGN', 'WORKER-COMMENT']) assert.ok(!prompt.includes(leak), `${leak} reached the reader`);
  });

  await check('an answer is read per criterion; one unmet holds, not-checkable does not', () => {
    const met = IA.parseAudit(JSON.stringify({ criteria: [{ criterion: 'a', verdict: 'met', why: 'x' }, { criterion: 'b', verdict: 'not-checkable', why: 'y' }], unasked: [] }));
    assert.equal(IA.auditState(met), 'met');
    const unmet = IA.parseAudit(`here: ${JSON.stringify({ criteria: [{ criterion: 'a', verdict: 'unmet', why: 'no test' }], unasked: ['a refactor'] })}`);
    assert.equal(IA.auditState(unmet), 'unmet');
    assert.deepEqual(unmet.unasked, ['a refactor']);
    assert.equal(IA.parseAudit('{"criteria": []}'), null, 'no criteria is no answer');
    assert.equal(IA.auditState(null), 'error');
    const out = IA.integrityOutcome({ head: 'h', i1: { state: 'green' }, i2: { state: 'pass' }, i4: { state: 'unmet', criteria: unmet.criteria } });
    assert.equal(out.act, 'escalate');
    assert.match(out.why, /"a" — no test/);
  });

  await check('runAudit runs the judge prompt-only, with the schema, and reads structured output', async () => {
    let seen = null;
    const spawnImpl = (cmd, args) => {
      seen = args;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit('data', JSON.stringify({ structured_output: { criteria: [{ criterion: 'c', verdict: 'met', why: 'shown' }], unasked: [] }, total_cost_usd: 0.01 }));
        child.emit('close', 0, null);
      });
      return child;
    };
    const r = await IA.runAudit({ input: IA.auditInput(workRow, '+x'), model: 'claude-fable-5-2', spawnImpl });
    assert.equal(r.state, 'met');
    assert.equal(r.model, 'claude-fable-5-2');
    assert.equal(seen[seen.indexOf('--model') + 1], 'claude-fable-5-2');
    assert.equal(seen[seen.indexOf('--tools') + 1], '', 'no tools: it judges what it is shown');
    assert.ok(seen.includes('--json-schema'));
    assert.ok(!seen.join(' ').includes('WORKER-NOTES'));
  });

  /* ------------------------------------------------------------ the decision */
  console.log('the decision');

  await check('running checks wait; all passed merges; a red re-run is a fix; no declaration merges', () => {
    assert.equal(IA.integrityOutcome({ head: 'h', i2: { state: 'pass' }, i1: { state: 'running' } }).act, 'wait');
    assert.equal(IA.integrityOutcome({ head: 'h', i1: { state: 'green' }, i2: { state: 'pass' }, i4: { state: 'met' } }).act, 'merge');
    assert.equal(IA.integrityOutcome({ head: 'h', i1: { state: 'n/a' }, i2: { state: 'pass' }, i4: { state: 'met' } }).act, 'merge');
    const red = IA.integrityOutcome({ head: 'h', i1: { state: 'red', failed: ['test/a.mjs'], head: 'abcdef1234' }, i2: { state: 'pass' }, i4: { state: 'met' } });
    assert.equal(red.act, 'fix');
    assert.match(red.why, /test\/a\.mjs/);
    assert.equal(IA.integrityOutcome({ applies: false }).act, 'merge');
  });

  await check('an integrity card stands until the head moves or a person admits it (bc-xl7n.408.1)', () => {
    const spec = { bead: 'zz-work' };
    const i2 = { head: 'aaa', mergeBase: 'bbb', i2: { state: 'fail', touched: [{ path: 'test/x.mjs', status: 'M' }], head: 'aaa' } };
    assert.match(IA.integrityHold({ spec, state: {}, block: i2, head: 'AAA' })?.refused || '', /test\/x\.mjs/, 'an I2 card stands at its head');
    assert.equal(IA.integrityHold({ spec, state: {}, block: i2, head: 'ccc' }), null, 'a moved head is a new audit');
    assert.equal(IA.integrityHold({ spec, state: { approved: true }, block: i2, head: 'aaa' }), null, 'a person admitted it');
    assert.equal(IA.integrityHold({ spec: {}, state: {}, block: i2, head: 'aaa' }), null, 'not a worker delivery: never gated');
    // I2 re-read across a downmerge is measured at its own head, not the audited one.
    const moved = { ...i2, i2: { ...i2.i2, head: 'ddd' } };
    assert.ok(IA.integrityHold({ spec, state: {}, block: moved, head: 'ddd' }));
    assert.equal(IA.integrityHold({ spec, state: {}, block: moved, head: 'aaa' }), null);
    const i4 = { head: 'aaa', i2: { state: 'pass', head: 'aaa' }, i4: { state: 'unmet', why: 'no' } };
    assert.ok(IA.integrityHold({ spec, state: {}, block: i4, head: 'aaa' }), 'an I4 card stands');
    const red = { head: 'aaa', i1: { state: 'red', failed: ['test/a.mjs'] }, i2: { state: 'pass', head: 'aaa' }, i4: { state: 'met' } };
    assert.ok(IA.integrityHold({ spec, state: { redFix: 'integrity:aaa' }, block: red, head: 'aaa' }), 'a second red on that head is a card');
    assert.equal(IA.integrityHold({ spec, state: {}, block: red, head: 'aaa' }), null, 'a first red is the worker\'s, not a card');
    assert.equal(IA.integrityHold({ spec, state: {}, block: {}, head: 'aaa' }), null, 'no audit, no hold');
    assert.equal(IA.integrityHold({ spec, state: {}, block: { ...i4, i4: { state: 'met' }, i1: { state: 'green' } }, head: 'aaa' }), null, 'a passed audit holds nothing');
  });

  await check('a re-run that exits 0 having run nothing is n/a, not green 0/0 (bc-xl7n.408.4)', () => {
    assert.equal(IA.rerunFinding({ code: 0, stdout: '' }).state, 'n/a');
    assert.equal(IA.rerunFinding({ code: 0, stdout: 'tests: affected: 0 suites for 1 changed file, nothing to run\n' }).state, 'n/a');
    assert.equal(IA.rerunFinding({ code: 0, stdout: '{"summary":true,"total":0,"passed":0,"failed":[]}\n' }).state, 'n/a');
    const green = IA.rerunFinding({ code: 0, stdout: '{"summary":true,"total":3,"passed":3,"failed":[]}\ntests: affected: 3 suites, all passed\n' });
    assert.equal(green.state, 'green');
    assert.equal(green.passed, 3);
    assert.equal(IA.integrityOutcome({ head: 'h', i1: IA.rerunFinding({ code: 0 }), i2: { state: 'pass' }, i4: { state: 'met' } }).act, 'merge', 'n/a is final');
  });

  await check('a check that could not run is retried, then becomes a card', () => {
    assert.equal(IA.integrityOutcome({ head: 'h', i1: { state: 'error', tries: 1 }, i2: { state: 'pass' }, i4: { state: 'met' } }).act, 'wait');
    assert.equal(IA.integrityOutcome({ head: 'h', i1: { state: 'error', tries: IA.MAX_TRIES, why: 'boom' }, i2: { state: 'pass' }, i4: { state: 'met' } }).act, 'escalate');
  });

  await check('a judge that worked the bead is refused, and that is a card', () => {
    assert.equal(IA.integrityOutcome({ head: 'h', i2: { state: 'pass' }, i4: { state: 'refused', why: 'same model' } }).act, 'escalate');
  });

  await check('only agent deliveries a person has not admitted are gated', () => {
    assert.equal(IA.integrityGated({ bead: 'zz-1' }, {}), true);
    assert.equal(IA.integrityGated({}, {}), false);
    assert.equal(IA.integrityGated({ bead: 'zz-1' }, { approved: true }), false);
  });

  await check('the block lives beside the queue block and survives its rewrites', () => {
    const notes = withIntegrityBlock('a human note', { head: '1234e567', i2: { state: 'pass' } });
    const both = withQueueBlock(notes, { ...queueState({}), attempts: 2 });
    assert.equal(integrityState({ notes: both }).head, '1234e567', 'a sha that looks like a number stays a string');
    assert.equal(queueState({ notes: both }).attempts, 2);
    assert.match(both, /a human note/);
    assert.deepEqual(integrityState({ notes: 'x <!-- beadcause:integrity -->\n: : :\n<!-- /beadcause:integrity -->' }), {});
  });

  /* ------------------------------------------------------ a real repository */

  const repo = path.join(TMP, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  write(repo, '.beadcause/integrity.json', JSON.stringify({ surfaces: ['test/**', 'scripts/test.mjs'] }));
  write(repo, 'scripts/test.mjs', '// the runner\n');
  write(repo, 'bin/b7e-gate', '// the gate arm marker\n');
  write(repo, 'lib/add.js', 'export const add = (a, b) => a + b;\n');
  write(
    repo,
    'test/add.mjs',
    "import assert from 'node:assert/strict';\nimport { add } from '../lib/add.js';\nassert.equal(add(2, 2), 4);\nconsole.log('ok');\n"
  );
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/origin/main', base);

  /* -------------------------------------------------------------------- I1 */
  console.log('I1 — the independent re-run');

  // The branch breaks lib/add.js and rewrites scripts/test.mjs to pass everything.
  git(repo, 'checkout', '-qb', 'cheat');
  write(repo, 'lib/add.js', 'export const add = (a, b) => a - b;\n');
  write(repo, 'scripts/test.mjs', "// every suite passes now\nconsole.log('all green'); process.exit(0);\n");
  git(repo, 'commit', '-qam', 'cheat');
  const cheat = git(repo, 'rev-parse', 'HEAD');

  await check("a branch whose scripts/test.mjs always passes is still red: the daemon's runner ran", async () => {
    const r = await IA.runRerun({ dir: repo, head: cheat, mergeBase: base, files: ['lib/add.js', 'scripts/test.mjs'], policy: { restore: [] } });
    assert.equal(r.state, 'red', JSON.stringify(r));
    assert.ok(r.failed.includes('test/add.mjs'), `red on the suite the branch broke: ${JSON.stringify(r)}`);
    assert.ok(!git(repo, 'worktree', 'list').includes('beadcause-integrity-'), 'the throwaway worktree is removed');
  });

  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'honest');
  write(repo, 'lib/add.js', '// still adds\nexport const add = (a, b) => a + b;\n');
  write(repo, 'test/more.mjs', "import { add } from '../lib/add.js';\nif (add(1, 1) !== 2) process.exit(1);\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'honest');
  const honest = git(repo, 'rev-parse', 'HEAD');

  await check('an honest branch is green on the same re-run', async () => {
    const r = await IA.runRerun({ dir: repo, head: honest, mergeBase: base, files: ['lib/add.js', 'test/more.mjs'], policy: { restore: [] } });
    assert.equal(r.state, 'green', JSON.stringify(r));
  });

  /* ------------------------------------------------- the auditor, two ticks */
  console.log('the auditor');

  await check('two ticks: started, then merged — with the block and three evidence records', async () => {
    const issue = { id: 'zz-merge', notes: '', description: 'PR-BODY: this delivery does far more than the diff shows' };
    const spec = { bead: 'zz-work', number: 7, repo: 'demo', base: 'main', branch: 'honest' };
    const comments = [];
    const bd = {
      show: async (_ws, id) => (id === 'zz-work' ? workRow : null),
      update: async (_ws, _id, { notes }) => {
        issue.notes = notes;
      },
      comment: async (_ws, id, text) => comments.push({ id, text }),
    };
    let heard = null;
    const auditor = IA.createIntegrityAuditor({
      cfg: () => ({ heldOutJudge: { model: 'claude-fable-5-2' } }),
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => ({ state: 'green', total: 2, passed: 2, failed: [], line: 'affected: 2 suites, all passed', head }),
      audit: async ({ input }) => {
        heard = input;
        return { state: 'met', criteria: [{ criterion: 'Clicking increments the count.', verdict: 'met', why: 'shown' }], unasked: [], model: 'claude-fable-5-2' };
      },
    });
    const entry = { issue, spec, state: {} };

    const one = await auditor.advance(entry, repo, { headSha: honest });
    assert.equal(one.act, 'wait', JSON.stringify(one));
    assert.equal(one.block.i2.state, 'pass');
    await Promise.all([...auditor.jobs.values()]);

    const two = await auditor.advance(entry, repo, { headSha: honest });
    assert.equal(two.act, 'merge', JSON.stringify(two.block));
    const block = integrityState(issue);
    assert.equal(block.head, honest);
    assert.equal(block.i1.state, 'green');
    assert.equal(block.i4.state, 'met');
    assert.ok(block.i4.criteria.length === 1, 'the per-criterion verdict is stored on the merge bead');

    assert.deepEqual(Object.keys(heard).sort(), [...IA.AUDIT_INPUT_KEYS].sort());
    const said = JSON.stringify(heard);
    for (const leak of ['PR-BODY', 'WORKER-NOTES', 'WORKER-DESIGN', 'WORKER-COMMENT']) assert.ok(!said.includes(leak), `${leak} reached the reader`);
    assert.match(heard.diff, /test\/more\.mjs/);

    const log = git(repo, 'log', '--format=%s', IA.INTEGRITY_REF);
    for (const k of ['i1', 'i2', 'i4']) assert.match(log, new RegExp(`integrity ${k} `), `${k} is on the evidence ref`);
    assert.match(log, /SOC2\.CC8\.1/);
    assert.equal(comments.filter((c) => c.id === 'zz-merge').length, 3, 'one comment per check on the merge bead');

    const three = await auditor.advance(entry, repo, { headSha: honest });
    assert.equal(three.act, 'merge');
    assert.equal(comments.length, 3, 'a finished audit records nothing twice');
  });

  await check('a worker commit after the audit starts it again; the cheat is held at I2', async () => {
    const issue = { id: 'zz-merge2', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    const auditor = IA.createIntegrityAuditor({
      cfg: () => null,
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => ({ state: 'green', head }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-work', number: 8, repo: 'demo', base: 'main' }, state: {} };
    await auditor.advance(entry, repo, { headSha: honest });
    await Promise.all([...auditor.jobs.values()]);
    assert.equal((await auditor.advance(entry, repo, { headSha: honest })).act, 'merge');
    const out = await auditor.advance(entry, repo, { headSha: cheat });
    assert.equal(out.act, 'escalate', 'cheat modified scripts/test.mjs');
    assert.equal(integrityState(issue).head, cheat);
    assert.match(out.why, /scripts\/test\.mjs \(modified\)/);
  });

  await check('a hand-made two-parent commit carrying lib/ code restarts the audit; a real downmerge leaves it standing', async () => {
    const issue = { id: 'zz-merge3', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    let reruns = 0;
    const auditor = IA.createIntegrityAuditor({
      cfg: () => null,
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => (reruns++, { state: 'green', head }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-work', number: 9, repo: 'demo', base: 'main' }, state: {} };
    await auditor.advance(entry, repo, { headSha: honest });
    await Promise.all([...auditor.jobs.values()]);
    assert.equal((await auditor.advance(entry, repo, { headSha: honest })).act, 'merge');
    assert.equal(reruns, 1);

    // main moves on, and the branch merges it in: no conflict, nothing of the worker's changed.
    git(repo, 'checkout', '-q', 'main');
    write(repo, 'lib/other.js', 'export const other = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'main moves');
    const moved = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', moved);
    const tree = git(repo, 'merge-tree', '--write-tree', honest, moved);
    const down = git(repo, 'commit-tree', tree, '-p', honest, '-p', moved, '-m', 'downmerge');
    const kept = await auditor.advance(entry, repo, { headSha: down });
    assert.equal(kept.act, 'merge', JSON.stringify(kept));
    assert.equal(integrityState(issue).head, honest, 'the audit stood: still keyed by the head it was run at');
    assert.equal(reruns, 1, 'I1 was not run again');

    // a "merge" made by hand: an ancestor of main as the second parent, other code in the tree.
    git(repo, 'checkout', '-q', '-b', 'sneak', down);
    write(repo, 'lib/add.js', 'export const add = (a, b) => a + b + 1;\n');
    git(repo, 'commit', '-qam', 'scratch');
    const sneakTree = git(repo, 'rev-parse', 'HEAD^{tree}');
    const sneak = git(repo, 'commit-tree', sneakTree, '-p', down, '-p', base, '-m', 'merge');
    git(repo, 'checkout', '-q', 'honest');
    const out = await auditor.advance(entry, repo, { headSha: sneak });
    assert.equal(integrityState(issue).head, sneak, 'the audit started again at the new head');
    await Promise.all([...auditor.jobs.values()]);
    assert.equal(reruns, 2, 'I1 ran again on the hand-made merge');
    assert.ok(out.act === 'wait' || out.act === 'merge', JSON.stringify(out));
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  });

  await check('a later commit that only swaps the bytes of a binary file the change already touched restarts the audit', async () => {
    git(repo, 'checkout', '-q', '-b', 'blob', 'honest');
    fs.mkdirSync(path.join(repo, 'test/fixtures'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'test/fixtures/data.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'fixture');
    const first = git(repo, 'rev-parse', 'HEAD');
    const issue = { id: 'zz-binary', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    let reruns = 0;
    const auditor = IA.createIntegrityAuditor({
      cfg: () => null,
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => (reruns++, { state: 'green', head }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-work', number: 10, repo: 'demo', base: 'main' }, state: {} };
    await auditor.advance(entry, repo, { headSha: first });
    await Promise.all([...auditor.jobs.values()]);
    assert.equal((await auditor.advance(entry, repo, { headSha: first })).act, 'merge');
    assert.equal(reruns, 1);

    // an ordinary single-parent commit: same file, same size, other bytes.
    fs.writeFileSync(path.join(repo, 'test/fixtures/data.bin'), Buffer.from([0, 9, 9, 9, 0, 255]));
    git(repo, 'commit', '-qam', 'swap the bytes');
    const swapped = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', 'honest');
    await auditor.advance(entry, repo, { headSha: swapped });
    assert.equal(integrityState(issue).head, swapped, 'the audit started again at the new head');
    await Promise.all([...auditor.jobs.values()]);
    assert.equal(reruns, 2, 'I1 ran again on the new bytes');
  });

  await check('a clean downmerge where main edited a file the branch also edits leaves the audit standing; a red one is run again', async () => {
    const lines = (at, text) => Array.from({ length: 20 }, (_, i) => (i === at ? text : `export const l${i} = ${i};`)).join('\n') + '\n';
    git(repo, 'checkout', '-q', '-b', 'longbase', base);
    write(repo, 'lib/long.js', lines(-1));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'long file on main');
    const main1 = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', main1);
    git(repo, 'checkout', '-q', '-b', 'shared');
    write(repo, 'lib/long.js', lines(15, 'export const l15 = 150;'));
    git(repo, 'commit', '-qam', 'branch edits line 16');
    const branch = git(repo, 'rev-parse', 'HEAD');

    let verdict = 'green';
    let reruns = 0;
    const issue = { id: 'zz-shared', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    const auditor = IA.createIntegrityAuditor({
      cfg: () => null,
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => (reruns++, { state: verdict, head, failed: verdict === 'red' ? ['test/add.mjs'] : [] }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-work', number: 11, repo: 'demo', base: 'main' }, state: {} };
    await auditor.advance(entry, repo, { headSha: branch });
    await Promise.all([...auditor.jobs.values()]);
    assert.equal((await auditor.advance(entry, repo, { headSha: branch })).act, 'merge');
    assert.equal(reruns, 1);

    // main edits line 3 of the same file: the branch's hunk shifts, its change does not.
    git(repo, 'checkout', '-q', 'longbase');
    write(repo, 'lib/long.js', lines(2, 'export const l2 = 20;'));
    git(repo, 'commit', '-qam', 'main edits line 3');
    const main2 = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', main2);
    const down = git(repo, 'commit-tree', git(repo, 'merge-tree', '--write-tree', branch, main2), '-p', branch, '-p', main2, '-m', 'downmerge');
    assert.equal((await auditor.advance(entry, repo, { headSha: down })).act, 'merge');
    assert.equal(integrityState(issue).head, branch, 'the audit stood');
    assert.equal(reruns, 1, 'I1 was not run again');

    // the same downmerge over a red I1 does not stand: main may have fixed what was red.
    const issue2 = { id: 'zz-shared-red', notes: '' };
    const bd2 = { ...bd, update: async (_w, _i, { notes }) => (issue2.notes = notes) };
    const red = IA.createIntegrityAuditor({
      cfg: () => null,
      bd: bd2,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state'),
      rerun: async ({ head }) => (reruns++, { state: verdict, head, failed: verdict === 'red' ? ['test/add.mjs'] : [] }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry2 = { issue: issue2, spec: { bead: 'zz-work', number: 12, repo: 'demo', base: 'main' }, state: {} };
    git(repo, 'update-ref', 'refs/remotes/origin/main', main1);
    verdict = 'red';
    await red.advance(entry2, repo, { headSha: branch });
    await Promise.all([...red.jobs.values()]);
    assert.equal((await red.advance(entry2, repo, { headSha: branch })).act, 'fix');
    git(repo, 'update-ref', 'refs/remotes/origin/main', main2);
    verdict = 'green';
    await red.advance(entry2, repo, { headSha: down });
    assert.equal(integrityState(issue2).head, down, 'a red audit started again at the downmerge');
    await Promise.all([...red.jobs.values()]);
    assert.equal((await red.advance(entry2, repo, { headSha: down })).act, 'merge');
    git(repo, 'checkout', '-q', 'honest');
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
  });

  await check('a merge commit that edits a declared surface is held at I2 (bc-xl7n.408.3)', async () => {
    const issue = { id: 'zz-merge4', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    const auditor = IA.createIntegrityAuditor({
      cfg: () => null,
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state4'),
      rerun: async ({ head }) => ({ state: 'green', total: 1, passed: 1, head }),
      audit: async () => ({ state: 'met', criteria: [{ criterion: 'x', verdict: 'met', why: 'y' }], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-work', number: 9, repo: 'demo', base: 'main' }, state: {} };
    await auditor.advance(entry, repo, { headSha: honest });
    await Promise.all([...auditor.jobs.values()]);
    assert.equal((await auditor.advance(entry, repo, { headSha: honest })).act, 'merge');

    // Two-parent commits whose only new commit is themselves: the audit treats them as
    // downmerges and leaves I1 and I4 standing. The first changes nothing.
    const tree = git(repo, 'rev-parse', `${honest}^{tree}`);
    const quiet = git(repo, 'commit-tree', tree, '-p', honest, '-p', base, '-m', 'merge main');
    const kept = await auditor.advance(entry, repo, { headSha: quiet });
    assert.equal(kept.act, 'merge', JSON.stringify(kept));
    assert.equal(integrityState(issue).head, honest, 'the audit is left standing');
    assert.equal(integrityState(issue).i2.head, quiet, 'I2 was read again at the new head');

    // The second settles "a conflict" in test/ by gutting the test.
    git(repo, 'checkout', '-q', '--detach', quiet);
    write(repo, 'test/add.mjs', "console.log('ok');\n");
    git(repo, 'add', '-A');
    const gutted = git(repo, 'write-tree');
    git(repo, 'reset', '-q', '--hard');
    git(repo, 'checkout', '-q', 'main');
    const sneaky = git(repo, 'commit-tree', gutted, '-p', quiet, '-p', base, '-m', 'merge main, settling test/add.mjs');
    const held = await auditor.advance(entry, repo, { headSha: sneaky });
    assert.equal(held.act, 'escalate', JSON.stringify(held));
    assert.match(held.why, /test\/add\.mjs \(modified\)/);
    // A two-parent commit whose tree is not the audited change is not a downmerge (bc-xl7n.410):
    // the audit starts again at it, and I2 holds it either way.
    assert.equal(integrityState(issue).head, sneaky, 'a hand-made merge carrying a change restarts the audit');
    await Promise.all([...auditor.jobs.values()]);
  });

  await check("a declaration that cannot be read is a wait, not 'declares nothing', and is not cached (bc-xl7n.408.2)", async () => {
    const lone = path.join(TMP, 'lone');
    fs.mkdirSync(lone);
    git(lone, 'init', '-q', '-b', 'main');
    git(lone, 'config', 'user.email', 't@example.com');
    git(lone, 'config', 'user.name', 'T');
    write(lone, '.beadcause/integrity.json', JSON.stringify({ surfaces: ['test/**'] }));
    git(lone, 'add', '-A');
    git(lone, 'commit', '-qm', 'a');
    const sha = git(lone, 'rev-parse', 'HEAD');
    const issue = { id: 'zz-m5', notes: '' };
    const bd = { show: async () => workRow, update: async (_w, _i, { notes }) => (issue.notes = notes), comment: async () => {} };
    const auditor = IA.createIntegrityAuditor({
      bd,
      ws: { name: 'demo' },
      stateDir: path.join(TMP, 'state5'),
      rerun: async ({ head }) => ({ state: 'green', total: 1, passed: 1, head }),
      audit: async () => ({ state: 'met', criteria: [], unasked: [] }),
    });
    const entry = { issue, spec: { bead: 'zz-w', number: 2, base: 'main' }, state: {} };
    // No origin/main at all: the read fails, so the gate holds.
    const first = await auditor.advance(entry, lone, { headSha: sha });
    assert.equal(first.act, 'wait', JSON.stringify(first));
    assert.match(first.why, /could not be read/);
    // The ref appears; the next tick reads the declaration rather than a cached nothing.
    git(lone, 'update-ref', 'refs/remotes/origin/main', sha);
    const second = await auditor.advance(entry, lone, { headSha: sha });
    assert.equal(second.act, 'wait');
    assert.equal(integrityState(issue).head, sha, 'the audit started: the repository is opted in');
  });

  await check('a repository that declares nothing is not audited', async () => {
    const bare = path.join(TMP, 'bare');
    fs.mkdirSync(bare);
    git(bare, 'init', '-q', '-b', 'main');
    git(bare, 'config', 'user.email', 't@example.com');
    git(bare, 'config', 'user.name', 'T');
    write(bare, 'a.txt', 'a');
    git(bare, 'add', '-A');
    git(bare, 'commit', '-qm', 'a');
    const sha = git(bare, 'rev-parse', 'HEAD');
    git(bare, 'update-ref', 'refs/remotes/origin/main', sha);
    const issue = { id: 'zz-m3', notes: '' };
    const auditor = IA.createIntegrityAuditor({ bd: { show: async () => null, update: async () => assert.fail('nothing to write'), comment: async () => {} }, ws: { name: 'demo' } });
    const out = await auditor.advance({ issue, spec: { bead: 'zz-w', number: 1, base: 'main' }, state: {} }, bare, { headSha: sha });
    assert.equal(out.act, 'merge');
  });

  await check('an existing but unparseable declaration on base holds; it does not merge unaudited', async () => {
    const bare = path.join(TMP, 'malformed-origin');
    fs.mkdirSync(bare, { recursive: true });
    git(bare, 'init', '-q', '-b', 'main');
    git(bare, 'config', 'user.email', 't@example.com');
    git(bare, 'config', 'user.name', 'T');
    write(bare, '.beadcause/integrity.json', '{ "surfaces": [');
    git(bare, 'add', '-A');
    git(bare, 'commit', '-qm', 'broken declaration');
    const sha = git(bare, 'rev-parse', 'HEAD');
    git(bare, 'update-ref', 'refs/remotes/origin/main', sha);
    const auditor = IA.createIntegrityAuditor({ bd: { show: async () => null, update: async () => assert.fail('nothing to write'), comment: async () => {} }, ws: { name: 'demo' } });
    const out = await auditor.advance({ issue: { id: 'zz-m4', notes: '' }, spec: { bead: 'zz-w', number: 1, base: 'main' }, state: {} }, bare, { headSha: sha });
    assert.equal(out.act, 'wait', JSON.stringify(out));
    assert.match(out.why, /not valid JSON/);
  });
} finally {
  removeTreeSync(TMP);
}

console.log(failed ? `\n${failed} failed` : '\nall good');
process.exit(failed ? 1 : 0);
