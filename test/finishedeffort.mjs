#!/usr/bin/env node
/**
 * An epic whose children have all closed, at the moment the last one does.
 *
 *     npm test
 *     node test/finishedeffort.mjs
 *
 * bc-xl7n.74. `batchesFor` (lib/advocate.js) skips an epic with fewer ready children than
 * `minBatchBeads`, and zero is always fewer — so an epic whose children have all closed
 * falls through to ordinary dispatch, and a worker window opens on a bead with no diff
 * left to deliver. bc-xl7n.8 is the worked example: 3/3 children closed, and the advocate
 * opened a worker on it anyway.
 *
 * The interesting assertion here, as in test/superseded.mjs, is across the *event*: the
 * tests below close an epic's last child with the same `bd close` that would land it, and
 * only then ask what the sweep, the queue and a live advocate tick think.
 *
 * No iTerm and no real tracker. `bd` is a stub binary that logs its argv and implements
 * `ready`, `list --parent`, `list --label` and `close` the way bd does. The advocate's
 * launcher is a stub that records rather than launches, and one test runs the advocate
 * with the sweep turned off to show the failure this fixes really would fire without it.
 *
 * ## And the second question — bc-jvt0.5
 *
 * The half below `the epic that was worked as one job` is about the other way an epic
 * finishes: bc-jvt0.4 let an advocate decide a childless epic does not want splitting and
 * dispatch it as itself, and nothing then closed it. `epicStaysOpen` leaves it open *and
 * claimed* over its own merge, so it is not in `bd ready` and the sweep above never sees
 * it; it has no children, so "every child closed" is not a fact anything could establish
 * about it. That half is keyed on the `whole-job` label and on git, and there is a **real
 * git repository** under `tmp/repo` for it — merged, unmerged, and an unstarted worktree
 * branch, which is the case that makes `landingMerge`'s second-parent rule necessary
 * rather than decorative.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundPort } from './helpers/net.mjs';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-finishedepic-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { Bd } = await import(LIB('bd.js'));
const {
  alreadyAsked,
  finishedEffortComment,
  finishedEffortAsk,
  sweepFinishedEfforts,
  describeFinishedEfforts,
  sweepWholeEfforts,
  describeWholeEfforts,
  wholeEffortAsk,
  wholeEffortComment,
} = await import(LIB('finishedeffort.js'));
const { toQuestion } = await import(LIB('decision.js'));
const { createAdvocates } = await import(LIB('advocate.js'));
const { ANSWERED_CLOSE_LABEL } = await import(LIB('answeredclose.js'));

/* ------------------------------------------------------------------- the stub bd */

const WORLD = path.join(tmp, 'world.json');
const BD_LOG = path.join(tmp, 'bd-calls.log');
const FAKE_BD = path.join(tmp, 'bd');

fs.writeFileSync(
  FAKE_BD,
  `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(BD_LOG)}, JSON.stringify(args) + '\\n');
const w = JSON.parse(fs.readFileSync(${JSON.stringify(WORLD)}, 'utf8'));
const save = () => fs.writeFileSync(${JSON.stringify(WORLD)}, JSON.stringify(w, null, 2));
const die = (m) => { process.stderr.write(m + '\\n'); process.exit(1); };
const flag = (n) => { const i = args.indexOf(n); return i === -1 ? undefined : args[i + 1]; };
const many = (n) => { const out = []; for (let i = 0; i < args.length; i++) if (args[i] === n) out.push(...String(args[i + 1] || '').split(',')); return out.filter(Boolean); };
const all = () => Object.values(w.issues);

if (args[0] === 'ready') {
  const off = many('--exclude-label');
  const rows = all()
    .filter((i) => i.status === 'open' && !i.assignee)
    .filter((i) => !(i.labels || []).some((l) => off.includes(l)));
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}
if (args[0] === 'show') {
  const issue = w.issues[args[1]];
  if (!issue) die('Error fetching ' + args[1] + ': no issue found');
  process.stdout.write(JSON.stringify([issue]));
  process.exit(0);
}
if (args[0] === 'list' && flag('--parent')) {
  const parent = flag('--parent');
  const rows = all().filter((i) => i.id.startsWith(parent + '.') && i.id.slice(parent.length + 1).indexOf('.') === -1);
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}
if (args[0] === 'list') {
  const off = many('--exclude-label');
  const on = many('--label');
  let rows = all().filter((i) => i.status !== 'closed');
  rows = rows.filter((i) => !(i.labels || []).some((l) => off.includes(l)));
  if (on.length) rows = rows.filter((i) => on.every((l) => (i.labels || []).includes(l)));
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}
if (args[0] === 'human' && args[1] === 'list') {
  process.stdout.write(JSON.stringify(all().filter((i) => i.status !== 'closed' && (i.labels || []).includes('human'))));
  process.exit(0);
}
if (args[0] === 'status') {
  const open = all().filter((i) => i.status === 'open');
  process.stdout.write(JSON.stringify({ summary: { open_issues: open.length, ready_issues: open.filter((i) => !i.assignee).length, blocked_issues: 0, in_progress_issues: 0 } }));
  process.exit(0);
}
if (args[0] === 'comments') { process.stdout.write(JSON.stringify(w.comments[args[1]] || [])); process.exit(0); }
if (args[0] === 'comment') {
  const issue = w.issues[args[1]];
  if (!issue) die('Error: no issue found matching "' + args[1] + '"');
  (w.comments[args[1]] = w.comments[args[1]] || []).push({ text: args[2] });
  issue.comment_count = w.comments[args[1]].length;
  save();
  process.exit(0);
}
if (args[0] === 'close') {
  const issue = w.issues[args[1]];
  if (!issue) die('Error: no issue found matching "' + args[1] + '"');
  const open = all().filter((i) => i.id.startsWith(args[1] + '.') && i.status !== 'closed');
  if (open.length) die('Error: cannot close ' + args[1] + ': blocked by open issues');
  issue.status = 'closed';
  issue.close_reason = flag('--reason') || '';
  save();
  process.exit(0);
}
if (args[0] === 'update') {
  const issue = w.issues[args[1]];
  if (!issue) die('Error: no issue found matching "' + args[1] + '"');
  if (args.includes('--append-notes')) issue.notes = [issue.notes, flag('--append-notes')].filter(Boolean).join('\\n');
  if (args.includes('--status')) issue.status = flag('--status');
  if (args.includes('--assignee')) issue.assignee = flag('--assignee') || '';
  save();
  process.exit(0);
}
if (args[0] === 'label' && (args[1] === 'add' || args[1] === 'remove')) {
  const issue = w.issues[args[2]];
  if (!issue) die('Error: no issue found matching "' + args[2] + '"');
  issue.labels = issue.labels || [];
  if (args[1] === 'add') { if (!issue.labels.includes(args[3])) issue.labels.push(args[3]); }
  else {
    if (!issue.labels.includes(args[3])) die('no label ' + args[3] + ' on ' + args[2]);
    issue.labels = issue.labels.filter((l) => l !== args[3]);
  }
  save();
  process.exit(0);
}
process.stdout.write('[]');
`,
  { mode: 0o755 }
);

const bdCalls = () =>
  fs.existsSync(BD_LOG) ? fs.readFileSync(BD_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const clearCalls = () => fs.rmSync(BD_LOG, { force: true });

const issue = (id, extra = {}) => ({
  id,
  title: `bead ${id}`,
  description: `what ${id} is for`,
  notes: '',
  status: 'open',
  issue_type: 'task',
  priority: 2,
  labels: [],
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2020-01-01T00:00:00Z',
  ...extra,
});

/**
 * - `zz-done` — an epic, 2/2 children closed. The bc-xl7n.8 case.
 * - `zz-live` — an epic with one child still open. Must never be flagged.
 * - `zz-empty` — an epic with no children at all. A standing root, not a finished theme.
 * - `zz-asked` — already carries the fingerprint. Must not be asked twice.
 * - `zz-work` — ordinary work, the control.
 *
 * And the review follow-up parents — bc-xl7n.137, the second population this asks about.
 * A parent carries the *keyed* `review-followup:…` label and a finding child carries only
 * the plain one, which is the whole of how they are told apart.
 *
 * - `zz-fup` — a follow-up parent, 2/2 findings closed. The case, and the exact shape
 *   bc-xl7n.131 was in when a worker window was opened on it with nothing to do.
 * - `zz-flive` — a follow-up parent whose one finding is still open. Never flagged.
 * - `zz-fkid` — a finding *child*: the plain label, no children of its own.
 * - `zz-task` — an ordinary task whose only subtask is closed. Its children closing says
 *   nothing about whether *it* is done, and it must never acquire the card.
 *
 * The last three are claimed, so they are out of `bd ready` and cost the tick below no
 * worker slot — the cases that need them pass them in as `rows` instead.
 *
 * And the whole-job half — every one of these is an epic with no children, so the sweep
 * above skips the lot of them as "no children at all" and only the second question has
 * anything to say. Each id's *tag* is what names its branch in the git fixture below
 * (`ownsBranch`: `zz-one` owns `worktree-…-one`), which is how the second question finds
 * a branch a delivering worker only ever wrote into a comment.
 *
 * - `zz-one` — the case. Worked as one job, merged, still `in_progress` and assigned
 *   exactly as `epicStaysOpen` leaves it, which is why `bd ready` cannot see it.
 * - `zz-mid` — the same, with a branch that has real commits and has not merged. Being
 *   worked right now, and must never be flagged.
 * - `zz-cut` — a branch cut from `main` with nothing committed on it. An *ancestor* of the
 *   base and not a landing, which is the whole of `landingMerge`'s second-parent rule.
 * - `zz-two` — merged, and a child was filed under it afterwards and is open.
 * - `zz-plain` — merged, and no `whole-job` label: nobody ever decided this was one job.
 * - `zz-hold` — merged, labelled `whole-job` *and* `container`. A standing root.
 * - `zz-ask` — merged, and already carrying the other question's fingerprint.
 */
const reset = () => {
  fs.writeFileSync(
    WORLD,
    JSON.stringify(
      {
        comments: {},
        issues: {
          'zz-work': issue('zz-work'),
          'zz-done': issue('zz-done', { issue_type: 'epic', title: 'the finished theme' }),
          'zz-done.1': issue('zz-done.1', { status: 'closed' }),
          'zz-done.2': issue('zz-done.2', { status: 'closed' }),
          // bc-eqn1.5.2. Same shape as `zz-done` — 2/2 children closed — but Adam already
          // answered close on its commission, so this is the one the sweep must not ask
          // about a third time. lib/mergequeue.js's epic branch is the door meant to act
          // on the marker once the commissioned work lands; this fixture has no such
          // door running, which is the whole point — the sweep is the fallback, and the
          // fallback here is "do not ask", not "ask again".
          'zz-marked': issue('zz-marked', { issue_type: 'epic', title: 'already answered close', labels: [ANSWERED_CLOSE_LABEL] }),
          'zz-marked.1': issue('zz-marked.1', { status: 'closed' }),
          'zz-marked.2': issue('zz-marked.2', { status: 'closed' }),
          'zz-live': issue('zz-live', { issue_type: 'epic', title: 'the live theme' }),
          'zz-live.1': issue('zz-live.1', { status: 'closed' }),
          'zz-live.2': issue('zz-live.2'),
          'zz-empty': issue('zz-empty', { issue_type: 'epic', title: 'a standing root, nothing filed yet' }),
          // bc-rcrt.7. A parent typed feature, every child closed: the card, as an epic.
          'zz-feat': issue('zz-feat', { issue_type: 'feature', title: 'a feature that works as an epic' }),
          'zz-feat.1': issue('zz-feat.1', { status: 'closed' }),
          'zz-feat.2': issue('zz-feat.2', { status: 'closed' }),
          'zz-featlive': issue('zz-featlive', { issue_type: 'feature', title: 'a feature with an open child', assignee: 'adam' }),
          'zz-featlive.1': issue('zz-featlive.1', { assignee: 'adam' }),
          'zz-featalone': issue('zz-featalone', { issue_type: 'feature', title: 'a feature that is the work', assignee: 'adam' }),
          'zz-fup': issue('zz-fup', {
            title: 'Review follow-up #12 — 2 findings the merge did not wait for (round 1)',
            labels: ['review-followup', 'review-followup:owner/repo#12:r1'],
          }),
          'zz-fup.1': issue('zz-fup.1', { status: 'closed', labels: ['review-followup'] }),
          'zz-fup.2': issue('zz-fup.2', { status: 'closed', labels: ['review-followup'] }),
          'zz-flive': issue('zz-flive', {
            title: 'Review follow-up #13 — 1 finding the merge did not wait for (round 1)',
            labels: ['review-followup', 'review-followup:owner/repo#13:r1'],
          }),
          'zz-flive.1': issue('zz-flive.1', { labels: ['review-followup'], assignee: 'adam' }),
          'zz-fkid': issue('zz-fkid', { title: 'one finding from #12', labels: ['review-followup'], assignee: 'adam' }),
          'zz-task': issue('zz-task', { title: 'an ordinary task whose subtask is done', assignee: 'adam' }),
          'zz-task.1': issue('zz-task.1', { status: 'closed' }),
          // bc-gjuje.5 — efforts not typed epic. Claimed, like the cases above, so the
          // advocate tick below never sees them; the sweep cases hand them in as `rows`.
          'zz-bdcz': issue('zz-bdcz', { title: 'a /bdcz root', labels: ['effort'], assignee: 'adam' }),
          'zz-bdcz.1': issue('zz-bdcz.1', { status: 'closed' }),
          'zz-bdcz.2': issue('zz-bdcz.2', { status: 'closed' }),
          'zz-p0': issue('zz-p0', { title: 'a P0 root that is a task', priority: 0, assignee: 'adam' }),
          'zz-p0.1': issue('zz-p0.1', { status: 'closed' }),
          'zz-bdcwip': issue('zz-bdcwip', { title: 'a /bdcz root still being worked', labels: ['effort'], assignee: 'adam' }),
          'zz-bdcwip.1': issue('zz-bdcwip.1', { status: 'closed' }),
          'zz-bdcwip.2': issue('zz-bdcwip.2', { assignee: 'adam' }),
          'zz-nestroot': issue('zz-nestroot', { issue_type: 'epic', title: 'holds a task that has subtasks', assignee: 'adam' }),
          'zz-nest': issue('zz-nest', { title: 'a nested task with a closed subtask', assignee: 'adam' }),
          'zz-nest.1': issue('zz-nest.1', { status: 'closed' }),
          'zz-one': issue('zz-one', {
            issue_type: 'epic',
            title: 'the epic that was its own job',
            labels: ['whole-job'],
            status: 'in_progress',
            assignee: 'adam',
          }),
          'zz-mid': issue('zz-mid', {
            issue_type: 'epic',
            title: 'one job, still being done',
            labels: ['whole-job'],
            status: 'in_progress',
            assignee: 'adam',
          }),
          'zz-cut': issue('zz-cut', { issue_type: 'epic', title: 'one job, worktree cut and nothing written', labels: ['whole-job'] }),
          'zz-two': issue('zz-two', { issue_type: 'epic', title: 'one job that grew a child', labels: ['whole-job'] }),
          'zz-two.1': issue('zz-two.1', { title: 'filed under it afterwards' }),
          'zz-plain': issue('zz-plain', { issue_type: 'epic', title: 'nobody decided this was one job' }),
          'zz-hold': issue('zz-hold', { issue_type: 'epic', title: 'a standing root', labels: ['whole-job', 'container'] }),
          'zz-ask': issue('zz-ask', {
            issue_type: 'epic',
            title: 'already carrying the other card',
            labels: ['whole-job'],
            notes: '<!-- beadcause:finishedepic -->\n## asked already',
          }),
        },
      },
      null,
      2
    )
  );
};
reset();

const wsDir = path.join(tmp, 'ws', '.beads');
fs.mkdirSync(wsDir, { recursive: true });
const ws = { name: 'demo', dir: wsDir };
const bd = new Bd({ bin: FAKE_BD, actor: 'beadcause-test' });

const world = () => JSON.parse(fs.readFileSync(WORLD, 'utf8'));
const beadOf = (id) => world().issues[id];
const labelsOf = (id) => beadOf(id).labels;

/* --------------------------------------------------------------------- harness */

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
}

console.log('\nan epic does not become a worker window when its last child closes\n');

/* --------------------------------------------------------------- the fingerprint */

await check('alreadyAsked reads the marker off notes, description or design, and nothing else', () => {
  assert.equal(alreadyAsked({ notes: '<!-- beadcause:finishedepic -->\nmore' }), true);
  assert.equal(alreadyAsked({ description: '<!-- beadcause:finishedepic -->' }), true);
  assert.equal(alreadyAsked({ design: '<!-- beadcause:finishedepic -->' }), true);
  assert.equal(alreadyAsked({ notes: 'nothing here' }), false);
  assert.equal(alreadyAsked({}), false);
  assert.equal(alreadyAsked(null), false);
});

/* --------------------------------------------------------------------- the sweep */

await check('the sweep flags the finished epic and the finished follow-up parent, and nothing else', async () => {
  reset();
  const result = await sweepFinishedEfforts(bd, ws);
  assert.equal(result.ok, true);
  assert.deepEqual(result.flagged.map((f) => f.id).sort(), ['zz-done', 'zz-feat', 'zz-fup']);
  assert.deepEqual(
    result.flagged.map((f) => `${f.id}:${f.total}:${f.followUp ? 'followup' : 'epic'}`).sort(),
    ['zz-done:2:epic', 'zz-feat:2:epic', 'zz-fup:2:followup'],
    'and it knows which of the two questions each one is'
  );
  assert.match(describeFinishedEfforts(result), /zz-done \(2\/2 closed\)/);
  assert.match(
    describeFinishedEfforts(result),
    /finished parents/,
    'the console line does not call a task an epic — see `describeFinishedEfforts`'
  );
});

await check('an epic Adam already answered close on is not asked a third time (bc-eqn1.5.2)', async () => {
  // Same shape as `zz-done` above — 2/2 children closed — but carrying the marker
  // `commission()` writes when the picked option said `closesOnLanding: true`. The sweep
  // above already proved `zz-marked` is absent from `result.flagged`; this pins *why*,
  // and that nothing else about it moved.
  reset();
  const result = await sweepFinishedEfforts(bd, ws);
  assert.ok(!result.flagged.some((f) => f.id === 'zz-marked'), JSON.stringify(result.flagged));
  assert.equal(beadOf('zz-marked').labels.includes('human'), false, 'never put in the inbox');
  assert.equal(beadOf('zz-marked').notes || '', '', 'and no card written to its notes');
  assert.equal(world().comments['zz-marked'], undefined, 'nor a comment on the thread');
});

await check('a live epic, a live follow-up and an empty epic are left alone, quietly', async () => {
  const live = world().issues['zz-live'];
  assert.equal(live.labels.includes('human'), false);
  assert.equal(world().issues['zz-empty'].labels.includes('human'), false);
  assert.equal(world().issues['zz-featlive'].labels.includes('human'), false, 'a feature with an open child');
  assert.equal(world().issues['zz-featalone'].labels.includes('human'), false, 'a childless feature is the work');
  assert.equal(world().issues['zz-flive'].labels.includes('human'), false, 'its one finding is still open');
});

/**
 * The population, which is deliberately not "every parent" — see `isCandidate`.
 *
 * A task's body is usually the work, so its children closing says nothing about whether it
 * is finished, and a card would take a legitimately ready bead out of the queue to ask a
 * question with no answer. Both of these are passed in as `rows` because both are claimed
 * in the fixture and so never reach `bd ready` on their own.
 */
await check('a finding child, and a task the tracker cannot place, are not asked about', async () => {
  reset();
  // The stub's `bd export` is empty, so nothing says `zz-task` has a child: with no graph
  // it is a task like any other. The next case gives it the graph.
  const result = await sweepFinishedEfforts(bd, ws, { rows: [beadOf('zz-task'), beadOf('zz-fkid')] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.flagged, [], 'neither is a bead whose children are its content');
  assert.equal(result.checked, 0, 'and neither cost a `bd children` call to find that out');
  assert.equal(beadOf('zz-task').labels.includes('human'), false);
  assert.equal(beadOf('zz-fkid').labels.includes('human'), false);
});

/*
 * bc-gjuje.5 — the population is every effort (lib/effort.js `isEffort`), whatever its
 * root is typed. `zz-bdcz` is what `/bdcz` files: a task with the `effort` label. `zz-p0`
 * is a P0 task at the top. Both have every child closed, and neither is typed epic or
 * feature, so before this neither was ever asked about and a worker window was the only
 * thing that could reach them.
 *
 * A top-level task with children is an effort by the same rule (Adam's decision on
 * bc-gjuje), so `zz-task` is asked once the graph says it has a child. A task with children
 * *under* something is not an effort and is still left alone — `zz-nest`.
 */
const graphOf = (ids, edges) => ({
  beads: new Map(ids.map((id) => [id, beadOf(id)])),
  parents: new Map(edges),
});
const withGraph = (index) => Object.assign(Object.create(bd), { graph: async () => index });

await check('a /bdcz task root and a P0 root whose children are all closed are asked, as an epic is (bc-gjuje.5)', async () => {
  reset();
  const result = await sweepFinishedEfforts(bd, ws, { rows: [beadOf('zz-bdcz'), beadOf('zz-p0')] });
  assert.deepEqual(result.flagged.map((f) => f.id).sort(), ['zz-bdcz', 'zz-p0']);
  for (const f of result.flagged) assert.equal(f.followUp, false, `${f.id} is worded as an epic, not a review follow-up`);
  assert.ok(labelsOf('zz-bdcz').includes('human'), 'the /bdcz root is in the inbox');
  assert.ok(labelsOf('zz-p0').includes('human'), 'so is the P0 root');
  const q = toQuestion('demo', beadOf('zz-bdcz'));
  assert.ok(q.decision, 'and its card parses');
  assert.ok(q.decision.options.some((o) => o.id === 'close' && o.recommended), 'close is the recommended answer');
});

await check('an effort with a child still open is not asked, whatever its type', async () => {
  reset();
  const result = await sweepFinishedEfforts(bd, ws, { rows: [beadOf('zz-bdcwip')] });
  assert.deepEqual(result.flagged, []);
  assert.equal(result.checked, 1, 'it is an effort, so its children were read');
});

await check('a top-level task with children is an effort; the same task nested under one is not', async () => {
  reset();
  const index = graphOf(['zz-task', 'zz-task.1', 'zz-nestroot', 'zz-nest', 'zz-nest.1'], [
    ['zz-task.1', 'zz-task'],
    ['zz-nest', 'zz-nestroot'],
    ['zz-nest.1', 'zz-nest'],
  ]);
  const result = await sweepFinishedEfforts(withGraph(index), ws, { rows: [beadOf('zz-task'), beadOf('zz-nest')] });
  assert.deepEqual(result.flagged.map((f) => f.id), ['zz-task'], 'the top-level one only');
  assert.equal(labelsOf('zz-nest').includes('human'), false, 'the nested task is work, not an effort');
});

await check("a ready row's own parent-child edge keeps a nested P0 from passing as a root", async () => {
  reset();
  // The export knows nothing (the stub's is empty); the row's own dependency is the edge.
  const row = { ...beadOf('zz-nest'), priority: 0, dependencies: [{ issue_id: 'zz-nest', depends_on_id: 'zz-nestroot', type: 'parent-child' }] };
  const result = await sweepFinishedEfforts(bd, ws, { rows: [row] });
  assert.equal(result.checked, 0, 'a P0 under something is not an effort, so it costs no children read');
  assert.deepEqual(result.flagged, []);
});

await check('a parent typed feature is asked about, and a childless one is not (bc-rcrt.7)', async () => {
  reset();
  const alone = await sweepFinishedEfforts(bd, ws, { rows: [beadOf('zz-featalone')] });
  assert.deepEqual(alone.flagged, [], 'a feature with no children is the work itself');
  assert.equal(alone.checked, 1);
  const feat = await sweepFinishedEfforts(bd, ws, { rows: [beadOf('zz-feat')] });
  assert.deepEqual(feat.flagged.map((f) => f.id), ['zz-feat']);
  assert.equal(feat.flagged[0].followUp, false, 'it is worded as an epic, not a follow-up');
  assert.match(beadOf('zz-feat').notes, /is the epic finished\?/);
});

await check('the follow-up parent gets the card in its own words, and it parses on a phone', async () => {
  reset();
  await sweepFinishedEfforts(bd, ws);
  const fup = beadOf('zz-fup');
  assert.ok(fup.labels.includes('human'), 'it is in the inbox');
  assert.match(fup.notes, /is the review follow-up finished\?/, 'it is not called an epic');
  assert.equal(/is the epic finished\?/.test(fup.notes), false);
  assert.match(world().comments['zz-fup'][0].text, /Asking whether the follow-up is finished/);

  const q = toQuestion('demo', fup);
  assert.deepEqual(q.errors, [], `the decision block must parse — ${q.errors.join('; ')}`);
  assert.deepEqual(q.decision.options.map((o) => o.id), ['close', 'keep']);
  assert.equal(q.decision.options[0].closes, true);
  assert.equal(q.decision.options[0].recommended, true);
  assert.equal(q.decision.options[1].closes, false);
});

await check('what it writes: the record on the thread, the ask in the notes, the inbox last', async () => {
  const done = beadOf('zz-done');
  assert.ok(done.labels.includes('human'), 'it is in the inbox');
  assert.match(done.notes, /Every child of zz-done is closed — is the epic finished\?/);
  assert.match(done.description, /what zz-done is for/, 'and the description it arrived with is untouched');
  assert.equal(world().comments['zz-done'].length, 1);
  assert.match(world().comments['zz-done'][0].text, /Every one of its 2 children is closed/);

  const order = bdCalls().filter((c) => c[1] === 'zz-done' || c[2] === 'zz-done').map((c) => `${c[0]} ${c[1]}`);
  assert.equal(
    order.indexOf('update zz-done') < order.indexOf('label add'),
    true,
    `the options are written before the card exists, got ${order.join(' | ')}`
  );
});

await check('and the card parses on a phone: two options, the close recommended', async () => {
  const q = toQuestion('demo', beadOf('zz-done'));
  assert.deepEqual(q.errors, [], `the decision block must parse — ${q.errors.join('; ')}`);
  assert.deepEqual(q.decision.options.map((o) => o.id), ['close', 'keep']);
  assert.equal(q.decision.options[0].closes, true);
  assert.equal(q.decision.options[0].recommended, true);
  assert.equal(q.decision.options[1].closes, false, 'keeping it open must not file the work as finished');
  assert.match(q.question, /Every child of zz-done is closed/);
});

await check('it does not ask twice — a bead in the inbox is out of bd ready and out of the sweep', async () => {
  clearCalls();
  const again = await sweepFinishedEfforts(bd, ws);
  assert.deepEqual(again.flagged, []);
  assert.equal(world().comments['zz-done'].length, 1, 'no second comment on the thread');
});

await check('nor after a write that half-failed', async () => {
  reset();
  const halfway = new Bd({ bin: FAKE_BD, actor: 'beadcause-test' });
  halfway.addLabel = async () => {
    throw new Error('bd: database is locked');
  };
  const first = await sweepFinishedEfforts(halfway, ws);
  assert.deepEqual(first.flagged, []);
  assert.match(first.skipped.find((s) => s.id === 'zz-done').why, /could not put it in the inbox/);
  assert.match(beadOf('zz-done').notes, /Every child of zz-done is closed/, 'but the notes carry it');
  assert.equal(beadOf('zz-done').labels.includes('human'), false);

  const second = await sweepFinishedEfforts(bd, ws);
  assert.deepEqual(second.flagged, []);
  assert.equal(world().comments['zz-done'].length, 1, 'one comment across both attempts');
});

await check('a tracker that will not answer is a returned sentence, not a thrown tick', async () => {
  const broken = new Bd({ bin: FAKE_BD, actor: 'beadcause-test' });
  broken.ready = async () => {
    throw new Error('bd: database is locked\nand more');
  };
  const result = await sweepFinishedEfforts(broken, ws);
  assert.equal(result.ok, false);
  assert.match(describeFinishedEfforts(result), /finished-epic sweep skipped — could not read the ready queue/);
});

/* --------------------------------- the whole of it: one advocate tick across the close */

// A second name over the same fake tracker, so the second tick test starts with no
// worker state carried over from the first — `createAdvocates` persists what it opened
// under `advocates.json`, keyed by workspace name, and both tick tests otherwise share
// one `BEADCAUSE_CONFIG_DIR`.
const ws2 = { name: 'demo2', dir: wsDir };

const advocateCfg = (workspace, extra = {}) => ({
  workspaces: [workspace],
  spaces: [],
  claudeSessions: false,
  pr: { enabled: false },
  advocates: {
    enabled: true,
    workspaces: ['*'],
    propose: false,
    tidyWorktrees: false,
    settleSeconds: 0,
    launchCooldownSeconds: 0,
    askSuperseded: false,
    flagInMain: false,
    flagNotInMain: false,
    // High enough that every ready bead in the small worlds below gets a slot — the
    // point under test is *which* beads are ready, not the rationing.
    //
    // Both numbers, and that is the whole of bc-beleq. `maxWorkers` alone is only a
    // *request*: `workerLimit` clamps it to `maxWorkersLimit`, which defaults to 3, so
    // asking for ten quietly rationed every tick here to three sessions and left the
    // comment above describing something the fixture was not doing. `MAX_WORKERS_CEILING`
    // is 9, which is why 9 rather than 10 — a bigger number only earns a warning.
    //
    // What that cost, because it is the interesting half. Three slots made this fixture
    // sensitive to the *order* `byPickOrder` picks work up in, and two pull requests that
    // were each green alone turned main red together on 2026-08-24. bc-jvt0.5 (#673) added
    // the whole-job beads — zz-ask, zz-cut, zz-plain, zz-two.1 — and bc-ibt8g.1 (#672)
    // gave `byPickOrder` an id tie-break for beads sharing a `createdAt`, which every bead
    // in this world does. Before the tie-break the three slots went in insertion order and
    // `zz-work` was first; after it they go alphabetically and `zz-work` is last of seven,
    // so the control assertion below stopped firing. Neither PR could see it: the semantic
    // conflict only exists on the merge, which is bc-rcrt exactly. Enough slots for every
    // ready bead is what makes this suite say what it means and stops it being a race.
    maxWorkers: 9,
    maxWorkersLimit: 9,
    ...extra,
  },
});

await check('without the sweep, the bug: a worker window opens on the finished epic', async () => {
  reset();
  const opened = [];
  const advocates = createAdvocates(advocateCfg(ws, { flagFinishedEfforts: false }), {
    bd,
    bus: { emit() {} },
    open: async (_cfg, _ws, bead) => {
      opened.push(bead.id);
      return { dir: tmp, mode: 'test', term: null };
    },
    psLines: async () => [],
  });
  await advocates.control('demo', 'resume');
  await advocates.tick();
  assert.ok(opened.includes('zz-done'), `the sweep is off, so this is bc-xl7n.8's incident: ${opened.join(', ')}`);
  assert.ok(opened.includes('zz-fup'), `and bc-xl7n.137's, which is the same incident on a task: ${opened.join(', ')}`);
});

await check('with the sweep on (the default), the advocate asks instead of opening a session', async () => {
  reset();
  const opened = [];
  const advocates = createAdvocates(advocateCfg(ws2), {
    bd,
    bus: { emit() {} },
    open: async (_cfg, _ws, bead) => {
      opened.push(bead.id);
      return { dir: tmp, mode: 'test', term: null };
    },
    psLines: async () => [],
  });
  await advocates.control('demo2', 'resume');
  await advocates.tick();

  assert.equal(opened.includes('zz-done'), false, `no session on the finished epic, got ${opened.join(', ')}`);
  assert.equal(
    opened.includes('zz-fup'),
    false,
    `nor on the finished follow-up parent — bc-xl7n.137, got ${opened.join(', ')}`
  );
  assert.ok(opened.includes('zz-work'), 'and the launcher was live — an ordinary bead was opened in the same tick');
  assert.ok(beadOf('zz-done').labels.includes('human'), 'the epic went to the inbox in the same tick');
  assert.ok(beadOf('zz-fup').labels.includes('human'), 'and so did the follow-up parent');
  const card = advocates.snapshot().find((a) => a.workspace === 'demo2');
  assert.equal(card.finishedEffort.flagged, 3, 'and the sweep is on the advocate card, not only in the log');
});

/* ----------------------------------------------------- the real endpoint, one tap */

const { createApp, listen } = await import(LIB('server.js'));

const cfg = {
  host: '127.0.0.1',
  port: 0,
  baseUrl: '',
  token: 'finishedepic-token',
  actor: 'beadcause-test',
  bdBin: FAKE_BD,
  workspaces: [ws],
  sessionDirs: { demo: path.join(tmp, 'no-such-checkout') },
  openSessions: false,
  autoDispatch: false,
  claudeSessions: false,
  pollSeconds: 3600,
  terminal: false,
  ntfy: { enabled: false },
  advocates: { enabled: false, workspaces: [] },
};

const app = createApp(cfg);
const servers = listen(cfg, app.handler);
const port = await boundPort(servers);
cfg.port = port;
cfg.baseUrl = `http://127.0.0.1:${port}`;

const post = (pathname, body) =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          'x-beadcause-token': cfg.token,
        },
      },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(out || '{}') }));
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

const asked = async () => {
  reset();
  await sweepFinishedEfforts(bd, ws);
};

await check('tapping "close it" closes the epic — the tap is the close', async () => {
  await asked();
  const res = await post('/api/respond', {
    workspace: 'demo',
    id: 'zz-done',
    option: 'close',
    response: 'All 2 children are closed.',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.closed, true);
  assert.equal(beadOf('zz-done').status, 'closed', 'no session, no worker deriving this again');
});

await check('tapping "keep it open" hands it back, out of the inbox, still unclosed', async () => {
  await asked();
  const res = await post('/api/respond', {
    workspace: 'demo',
    id: 'zz-done',
    option: 'keep',
    response: 'More belongs here.',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.handedBack, true);
  const done = beadOf('zz-done');
  assert.equal(done.status, 'open', 'a commission does not close');
  assert.equal(done.labels.includes('human'), false, 'and it is out of the inbox');
});

/* ============================================ the epic that was worked as one job */

/**
 * A real git repository, because the second question's evidence is a real merge.
 *
 * The shape, and every branch here is named for the *tag* of the bead that owns it:
 *
 *   c1 ── c2 ──────────── m1 ── m2 ── m3 ── m4 (main, origin/main)
 *          │  ╲          ╱     ╱     ╱     ╱
 *          │   c3 ──────╱     ╱     ╱     ╱     worktree-onejob-one   (zz-one, landed)
 *          │   c4 ───────────╱     ╱     ╱      worktree-both-two     (zz-two, landed)
 *          │   c5 ─────────────────╱     ╱      worktree-plain-plain  (zz-plain, landed)
 *          │   c6 ───────────────────────╱      worktree-held-hold    (zz-hold, landed)
 *          │   c7                               worktree-inflight-mid (zz-mid, unmerged)
 *          └── worktree-fresh-cut               (zz-cut, no commits of its own)
 *
 * `worktree-fresh-cut` is the case worth naming twice: its tip is c2, which *is* an
 * ancestor of main, so a sweep that asked `merge-base --is-ancestor` and stopped there
 * would report a fresh worktree as finished work before a line had been written in it.
 * `landingMerge` asks the second question — is this tip a *later* parent of some merge —
 * and that is why this file borrows it rather than re-deriving it.
 */
const REPO = path.join(tmp, 'repo');
fs.mkdirSync(REPO, { recursive: true });

const git = (...args) =>
  execFileSync(
    'git',
    ['-C', REPO, '-c', 'user.name=test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8' }
  ).trim();

const commitIn = (name, message) => {
  fs.writeFileSync(path.join(REPO, name), message);
  git('add', name);
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};

execFileSync('git', ['-C', REPO, '-c', 'init.defaultBranch=main', 'init', '-q'], { encoding: 'utf8' });
commitIn('one', 'c1');
const c2 = commitIn('two', 'c2');

// The unstarted worktree: a branch and nothing else.
git('branch', 'worktree-fresh-cut', c2);

// Being worked right now: real commits, nothing merged.
git('checkout', '-q', '-b', 'worktree-inflight-mid', c2);
commitIn('mid', 'c7 — still going');

for (const [branch, file] of [
  ['worktree-onejob-one', 'landed-one'],
  ['worktree-both-two', 'landed-two'],
  ['worktree-plain-plain', 'landed-plain'],
  ['worktree-held-hold', 'landed-hold'],
  ['worktree-asked-ask', 'landed-ask'],
]) {
  git('checkout', '-q', 'main');
  git('checkout', '-q', '-b', branch);
  commitIn(file, `work on ${branch}`);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge branch '${branch}'`, branch);
}
git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'main'));

const landingOf = (branch) => {
  const tip = git('rev-parse', branch);
  const merges = git('rev-list', '--merges', '--parents', '--ancestry-path', `${tip}..refs/remotes/origin/main`);
  const line = merges.split('\n').filter(Boolean).find((l) => l.split(/\s+/).slice(2).includes(tip));
  return line ? line.split(/\s+/)[0] : '';
};

const whole = (rows = null) => sweepWholeEfforts(bd, ws, REPO, { rows });

await check('the second question flags the epic worked as one job, and only that one', async () => {
  reset();
  const result = await whole();
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.flagged.map((f) => f.id),
    ['zz-one'],
    'a claimed epic whose one job is in main — and nothing else'
  );
  assert.equal(result.flagged[0].branch, 'worktree-onejob-one');
  assert.equal(result.flagged[0].base, 'origin/main');
  assert.equal(result.flagged[0].commit, landingOf('worktree-onejob-one'), 'the merge that took it in, not the tip');
  assert.match(describeWholeEfforts(result), /zz-one \(worktree-onejob-one in origin\/main\)/);
});

await check('and every near miss is left alone, with a reason', async () => {
  const pass = await whole();
  const why = (id) => (pass.skipped.find((s) => s.id === id) || {}).why || '';
  assert.equal(pass.flagged.length, 0, 'the one real case is already in the inbox from the check above');
  assert.match(why('zz-mid'), /nothing of its own has landed/, 'a branch being worked on right now');
  assert.match(why('zz-cut'), /nothing of its own has landed/, 'an ancestor of main is not a landing');
  assert.match(why('zz-two'), /1 bead filed under it since is still open/);
  assert.equal(why('zz-plain'), '', 'no whole-job label — never a candidate, not even a skip');
  assert.equal(why('zz-hold'), '', 'a container is never a candidate');
  assert.equal(why('zz-ask'), '', 'already carrying the other question — never a candidate');
  for (const id of ['zz-mid', 'zz-cut', 'zz-two', 'zz-plain', 'zz-hold', 'zz-ask']) {
    assert.equal(labelsOf(id).includes('human'), false, `${id} must not be in the inbox`);
  }
});

await check('what the second question writes, and what it leaves alone: the claim', async () => {
  const one = beadOf('zz-one');
  assert.ok(one.labels.includes('human'), 'it is in the inbox');
  assert.match(one.notes, /zz-one was worked as one job and .worktree-onejob-one. is in origin\/main/);
  assert.equal(world().comments['zz-one'].length, 1);
  assert.match(world().comments['zz-one'][0].text, /worked as one job, and `worktree-onejob-one` is already in `origin\/main`/);
  assert.equal(one.status, 'in_progress', 'the claim is untouched — the card is what moves this bead, not the sweep');

  const order = bdCalls()
    .filter((c) => c[1] === 'zz-one' || c[2] === 'zz-one')
    .map((c) => `${c[0]} ${c[1]}`);
  assert.equal(
    order.indexOf('update zz-one') < order.indexOf('label add'),
    true,
    `the options are written before the card exists, got ${order.join(' | ')}`
  );
});

await check('and its card parses on a phone: two options, the close recommended', async () => {
  const q = toQuestion('demo', beadOf('zz-one'));
  assert.deepEqual(q.errors, [], `the decision block must parse — ${q.errors.join('; ')}`);
  assert.deepEqual(
    q.decision.options.map((o) => o.id),
    ['close', 'keep']
  );
  assert.equal(q.decision.options[0].closes, true);
  assert.equal(q.decision.options[0].recommended, true, 'unlike lib/inmain.js, this one recommends — see the header');
  assert.equal(q.decision.options[1].closes, false, 'and "not finished" must not file the work as done');
  assert.match(q.question, /is the epic finished\?/);
});

await check('a branch name in a YAML scalar is quoted — the failure it prevents is silent', () => {
  const block = wholeEffortAsk('zz-one', 'worktree-onejob-one', { commit: 'abc12345', subject: 'a `subject` with *markup*' }, 'origin/main');
  assert.match(block, /^question: "/m, 'a plain scalar opening on a backtick is a parse error, not a string');
  assert.equal(block.includes('*markup*'), false, 'and the commit subject is stripped of what would reopen a fence');
  const q = toQuestion('demo', { id: 'zz-one', title: 't', notes: block });
  assert.deepEqual(q.errors, []);
});

await check('it does not ask twice, and the two questions never both land on one bead', async () => {
  clearCalls();
  const again = await whole();
  assert.deepEqual(again.flagged, []);
  assert.equal(world().comments['zz-one'].length, 1, 'no second comment on the thread');
  assert.equal(alreadyAsked(beadOf('zz-one')), true, 'and the P0 board reads it as asked, whichever question asked');
  assert.equal(alreadyAsked({ notes: wholeEffortComment('worktree-x-one', 'main', {}) }), false, 'the comment is not a fingerprint');
});

await check('nor after a whole-job write that half-failed', async () => {
  reset();
  const halfway = new Bd({ bin: FAKE_BD, actor: 'beadcause-test' });
  halfway.addLabel = async () => {
    throw new Error('bd: database is locked');
  };
  const first = await sweepWholeEfforts(halfway, ws, REPO);
  assert.deepEqual(first.flagged, []);
  assert.match(first.skipped.find((s) => s.id === 'zz-one').why, /could not put it in the inbox/);
  assert.match(beadOf('zz-one').notes, /was worked as one job/, 'but the notes carry it');
  assert.equal(beadOf('zz-one').labels.includes('human'), false);

  const second = await whole();
  assert.deepEqual(second.flagged, []);
  assert.equal(world().comments['zz-one'].length, 1, 'one comment across both attempts');
});

await check('a tracker that will not answer the label query is a sentence, not a thrown tick', async () => {
  const broken = new Bd({ bin: FAKE_BD, actor: 'beadcause-test' });
  broken.listLabel = async () => {
    throw new Error('bd: database is locked\nand more');
  };
  const result = await sweepWholeEfforts(broken, ws, REPO);
  assert.equal(result.ok, false);
  assert.match(describeWholeEfforts(result), /whole-job epic sweep skipped — could not read the whole-job epics/);
});

await check('a checkout that is not a repository is the same — a sentence, and git is never asked twice', async () => {
  reset();
  const result = await sweepWholeEfforts(bd, ws, path.join(tmp, 'no-such-checkout'));
  assert.equal(result.ok, false);
  assert.match(result.reason, /neither origin\/main nor main is a ref/);
  assert.equal(beadOf('zz-one').labels.includes('human'), false);
});

await check('and a workspace where nothing was ever judged one job never opens the checkout at all', async () => {
  const result = await sweepWholeEfforts(bd, ws, path.join(tmp, 'no-such-checkout'), { rows: [] });
  assert.equal(result.ok, true, 'no candidates is a clean sweep, not an unreadable checkout');
  assert.equal(result.reason, '');
  assert.deepEqual(result.flagged, []);
});

/* -------------------------- the whole of it: one advocate tick over a real checkout */

const ws3 = { name: 'demo3', dir: wsDir };

await check('the advocate asks in its ordinary tick, over the checkout mapped to the workspace', async () => {
  reset();
  const opened = [];
  const advocates = createAdvocates(
    { ...advocateCfg(ws3), sessionDirs: { demo3: REPO } },
    {
      bd,
      bus: { emit() {} },
      open: async (_cfg, _ws, bead) => {
        opened.push(bead.id);
        return { dir: tmp, mode: 'test', term: null };
      },
      psLines: async () => [],
    }
  );
  await advocates.control('demo3', 'resume');
  await advocates.tick();

  assert.ok(beadOf('zz-one').labels.includes('human'), 'the finished whole-job epic went to the inbox in the same tick');
  assert.equal(opened.includes('zz-one'), false, `and no session on it, got ${opened.join(', ')}`);
  assert.equal(beadOf('zz-mid').labels.includes('human'), false, 'the one still being worked is untouched');
  const card = advocates.snapshot().find((a) => a.workspace === 'demo3');
  assert.equal(card.finishedEffort.flagged, 4, 'both questions count onto the one card — zz-done, zz-feat, zz-fup and zz-one');
  assert.match(card.finishedEffort.summary, /finished whole-job epic/);
});

/* ------------------------------- and the tap, on the endpoint that actually answers */

const askedWhole = async () => {
  reset();
  await whole();
};

await check('tapping "close it" closes the epic its own merge deliberately left open', async () => {
  await askedWhole();
  const res = await post('/api/respond', {
    workspace: 'demo',
    id: 'zz-one',
    option: 'close',
    response: 'Closed: zz-one was worked as one job.',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.closed, true);
  assert.equal(beadOf('zz-one').status, 'closed');
});

await check('tapping "keep it open" hands it back unclaimed — which the delivery would not do', async () => {
  await askedWhole();
  const res = await post('/api/respond', {
    workspace: 'demo',
    id: 'zz-one',
    option: 'keep',
    response: 'The one job was a first step.',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.handedBack, true);
  const one = beadOf('zz-one');
  assert.equal(one.status, 'open', 'a commission does not close');
  assert.equal(one.assignee || '', '', 'and the claim comes off, so bd ready can see it again');
  assert.equal(one.labels.includes('human'), false, 'and it is out of the inbox');
});

/* -------------------------------------------------------------------- the result */

console.log(`\n${ran - failures}/${ran} passed\n`);
for (const s of servers || []) s.close?.();
await cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
