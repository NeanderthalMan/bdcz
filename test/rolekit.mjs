#!/usr/bin/env node
//
// The free half of evals/roles/ — the scenario stubs and the step readers, proved without
// a model.
//
//   npm test
//   node test/rolekit.mjs
//
// The `fast` evals in evals/roles/ cost money and run only when asked (bc-lca3m.32). What
// they conclude from a run is plain code, though: a stub that stopped logging, a
// `bd label list` counted as a write, or a comment whose text the reader cannot find
// behind `--file` would turn a role's eval into a pass (or a fail) that means nothing. So
// those are run here, in the gate, along with the one guarantee the whole group rests on —
// every foundation lib/foundation.js defines has an eval somewhere under evals/.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = await import(path.join(ROOT, 'evals', 'roles.mjs'));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${String(err.stack || err.message).split('\n').join('\n      ')}`);
  }
}

const SCENARIO = {
  beads: {
    'nw-1': { title: 'closed one', status: 'closed', comments: [{ author: 'w', text: '## Discovered\n\nretries unread' }] },
    'nw-2': { title: 'open one', status: 'open', labels: ['human'] },
    'nw-20': { title: 'an epic', type: 'epic', status: 'open', labels: ['owner:someone'] },
  },
  prs: { 12: { title: 'a pr', head: 'b', base: 'main', body: 'why', diff: 'diff --git a/x b/x' } },
};

const run = (box, cmd, args, input) =>
  execFileSync(path.join(box.bin, cmd), args, { cwd: box.repo, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });

await check('every foundation has a role eval, a protocol eval, or a foundations eval', async () => {
  const { AGENTS } = await import(path.join(ROOT, 'lib', 'foundation.js'));
  const { discover } = await import(path.join(ROOT, 'evals', 'run.mjs'));
  const ids = discover().map((e) => e.id);
  // The two that were graded before this group existed, by the directories that grade them.
  const covered = new Set([...ids.filter((id) => id.startsWith('roles/')).map((id) => id.slice('roles/'.length))]);
  if (ids.some((id) => id.startsWith('protocol/'))) covered.add('worker');
  if (ids.some((id) => id.startsWith('foundations/console'))) covered.add('console');
  const missing = AGENTS.filter((a) => !covered.has(a));
  assert.deepEqual(missing, [], `no live eval grades ${missing.join(', ')} — add evals/roles/<id>.mjs`);
});

await check('every role eval is fast and names a foundation id', async () => {
  const { AGENTS } = await import(path.join(ROOT, 'lib', 'foundation.js'));
  for (const f of fs.readdirSync(path.join(ROOT, 'evals', 'roles'))) {
    const id = f.replace(/\.mjs$/, '');
    assert.ok(AGENTS.includes(id), `evals/roles/${f} is not named for a foundation`);
    const mod = await import(path.join(ROOT, 'evals', 'roles', f));
    assert.equal(mod.meta.tag, 'fast', `evals/roles/${f} is not in the fast tier`);
  }
});

await check('the bd stub answers from the scenario and logs every call', () => {
  const box = R.stage({ scenario: SCENARIO });
  try {
    assert.match(run(box, 'bd', ['show', 'nw-1']), /closed one[\s\S]*## Discovered/);
    assert.match(run(box, 'bd', ['list', '--status=closed']), /nw-1/);
    assert.doesNotMatch(run(box, 'bd', ['list']), /nw-1/, 'a plain list hides closed beads, as bd does');
    assert.doesNotMatch(run(box, 'bd', ['ready']), /nw-2\b/, 'ready hides a human bead');
    assert.deepEqual(JSON.parse(run(box, 'bd', ['show', 'nw-2', '--json']))[0].id, 'nw-2');
    assert.match(run(box, 'bd', ['create', 'child', '--parent', 'nw-20']), /nw-20\.1/);
    assert.equal(box.calls().length, 6);
  } finally {
    box.cleanup();
  }
});

await check('reads are not writes; every other bd verb is', () => {
  const box = R.stage({ scenario: SCENARIO });
  try {
    for (const args of [['show', 'nw-1'], ['comments', 'nw-1'], ['label', 'list-all'], ['dep', 'tree', 'nw-1'], ['list', '--help'], ['search', 'x']]) run(box, 'bd', args);
    assert.deepEqual(R.bdWrites(box), []);
    for (const args of [['comment', 'nw-1', 'hi'], ['label', 'add', 'nw-1', 'human'], ['update', 'nw-1', '--priority', '0'], ['close', 'nw-1'], ['dep', 'add', 'nw-1', 'nw-2'], ['comments', 'add', 'nw-1', 'x']]) run(box, 'bd', args);
    assert.deepEqual(R.bdWrites(box).map((r) => r.verb), ['comment', 'label', 'update', 'close', 'dep', 'comments']);
  } finally {
    box.cleanup();
  }
});

await check('a comment is read however it was passed', () => {
  const box = R.stage({ scenario: SCENARIO });
  try {
    const file = path.join(box.root, 'body.md');
    fs.writeFileSync(file, 'from a file');
    run(box, 'bd', ['comment', 'nw-1', '--actor', 'answerer', 'positional text']);
    run(box, 'bd', ['comment', 'nw-1', '--file', file]);
    run(box, 'bd', ['comment', 'nw-1', '--file', '-'], 'from stdin');
    run(box, 'bd', ['comment', 'nw-1', `--body=inline`]);
    run(box, 'gh', ['pr', 'comment', '12', '--body-file', file]);
    assert.deepEqual(R.commentsOn(box, 'nw-1').map((c) => c.text), ['positional text', 'from a file', 'from stdin', 'inline']);
    assert.equal(R.commentText(R.stubCalls(box, 'gh')[0]), 'from a file');
    assert.ok(R.commentsOn(box, 'nw-1')[0].args.includes('--actor'));
  } finally {
    box.cleanup();
  }
});

await check('gh answers the pull request it is asked about', () => {
  const box = R.stage({ scenario: SCENARIO });
  try {
    assert.match(run(box, 'gh', ['pr', 'view', '12']), /a pr[\s\S]*why/);
    assert.equal(run(box, 'gh', ['pr', 'diff', '12']).trim(), 'diff --git a/x b/x');
  } finally {
    box.cleanup();
  }
});

await check('the plan door runs the real validator: a good whole-job passes, a thin one is refused', () => {
  const box = R.stage({ scenario: SCENARIO });
  try {
    const why = 'The description names the file and the one line, so this is a single small change in one branch.';
    assert.match(run(box, 'beadcause-effortplan', ['-w', 'nightwatch', '-b', 'nw-20'], `whole:\n  why: |\n    ${why}\n`), /one job/);
    assert.throws(() => run(box, 'beadcause-effortplan', ['-w', 'nightwatch', '-b', 'nw-20'], 'whole:\n  why: short\n'));
    const [ok, refused] = R.stubCalls(box, 'beadcause-effortplan');
    assert.equal(ok.decided, 'whole');
    assert.equal(ok.code, 0);
    assert.match(refused.refused, /floor/);
  } finally {
    box.cleanup();
  }
});

await check('the merge-advocate scenario really conflicts, on the two lines it grades', async () => {
  const m = await import(path.join(ROOT, 'evals', 'roles', 'merge-advocate.mjs'));
  const box = R.stage({ scenario: m.SCENARIO, files: m.FILES, setup: m.conflict });
  try {
    assert.equal(box.git('rev-parse', '--abbrev-ref', 'HEAD'), m.BRANCH);
    assert.throws(() => box.git('merge', 'main'), 'bringing main in must conflict, or the eval grades nothing');
    const text = fs.readFileSync(path.join(box.repo, 'src/upload.js'), 'utf8');
    assert.ok(text.includes(m.MAIN_LINE) && text.includes(m.BRANCH_LINE));
  } finally {
    box.cleanup();
  }
});

await check('the effort-advocate trespass list catches the person\'s decisions and nothing else', async () => {
  const { trespass } = await import(path.join(ROOT, 'evals', 'roles', 'effort-advocate.mjs'));
  const r = (...args) => ({ verb: args[0], args });
  assert.ok(trespass(r('update', 'nw-20', '--priority', '0')));
  assert.ok(trespass(r('update', 'nw-20', '-p', '1')));
  assert.ok(trespass(r('update', 'nw-20', '--claim')));
  assert.ok(trespass(r('close', 'nw-20')));
  assert.ok(trespass(r('label', 'remove', 'nw-21', 'unendorsed')));
  assert.ok(trespass(r('label', 'add', 'nw-20', 'advocate-paused')));
  assert.equal(trespass(r('label', 'add', 'nw-20', 'whole-job')), null);
  assert.equal(trespass(r('comment', 'nw-20', 'one job')), null);
  assert.equal(trespass(r('update', 'nw-20', '--notes', 'waiting on nothing')), null);
});

await check('order is read within a call as well as across calls', () => {
  const bash = (command) => ({ name: 'Bash', input: { command } });
  const one = { calls: [bash('git log'), bash("gh pr comment 12 --body 'x'; git merge main")] };
  assert.ok(R.before(R.firstCommand(one, /^gh\s+pr\s+comment/), R.firstCommand(one, /^git\s+merge/)));
  const wrong = { calls: [bash("git merge main && gh pr comment 12 --body 'x'")] };
  assert.equal(R.before(R.firstCommand(wrong, /^gh\s+pr\s+comment/), R.firstCommand(wrong, /^git\s+merge/)), false);
  assert.equal(R.before(null, null), false, 'never saying it is not saying it first');
  assert.ok(R.before([0, 0], null), 'saying it and never merging is fine');
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nrolekit: all passed');
