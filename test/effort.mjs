#!/usr/bin/env node
/**
 * lib/effort.js — the one rule for what an effort is (bc-gjuje.1), and the proof that the
 * home page, the docket index and the Inbox all answer it the same way.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const { isEffort, isRecordedEffort, effortOf, topOf, isP0, isEpic, EFFORT_LABEL, CRASH_LABEL } = await import(LIB('effort.js'));
const { chronicleFrom, epicsFrom } = await import(LIB('docket.js'));
const { effortsFrom } = await import(LIB('efforts.js'));
const { effortOver, effortFor } = await import(LIB('homing.js'));
const { ERROR_LABEL } = await import(LIB('errors.js'));
const { CONTAINER } = await import(LIB('container.js'));
const { RED_BASE_LABEL } = await import(LIB('redbase.js'));
const ownership = await import(LIB('ownership.js'));

let failures = 0;
let ran = 0;
const check = (name, fn) => {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').join('\n       ')}`);
  }
};

const bead = (id, extra = {}) => ({ id, title: id, status: 'open', issue_type: 'task', priority: 2, ...extra });
const under = (id, parent, extra = {}) =>
  bead(id, { ...extra, dependencies: [{ issue_id: id, depends_on_id: parent, type: 'parent-child' }] });

const rows = [
  bead('e-epic', { issue_type: 'epic' }),
  bead('e-kids'),
  under('e-kids.1', 'e-kids'),
  bead('e-bdcz', { labels: [EFFORT_LABEL] }),
  bead('e-p0', { priority: 0 }),
  bead('e-lone'),
  bead('e-nopri', { priority: undefined }),
  bead('e-closed', { issue_type: 'epic', status: 'closed' }),
  bead('e-crash', { priority: 0, labels: [CRASH_LABEL] }),
  bead('e-hold', { priority: 0, labels: [RED_BASE_LABEL] }),
  bead('e-shelf', { issue_type: 'epic', priority: 0, labels: [CONTAINER] }),
  under('e-shelf.1', 'e-shelf', { issue_type: 'epic' }),
  under('e-epic.1', 'e-epic', { issue_type: 'epic', priority: 0, labels: [EFFORT_LABEL] }),
  under('e-epic.1.1', 'e-epic.1'),
];
const index = chronicleFrom(rows.map((r) => JSON.stringify(r)).join('\n'));

console.log('the rule');

check('typed epic, has children, the effort label or a P0 — any one makes a top-level bead an effort', () => {
  for (const id of ['e-epic', 'e-kids', 'e-bdcz', 'e-p0']) assert.equal(isEffort(index, id), true, id);
});

check('a lone task is not, and a missing priority is not a P0', () => {
  assert.equal(isEffort(index, 'e-lone'), false);
  assert.equal(isEffort(index, 'e-nopri'), false);
  assert.equal(isP0({ priority: null }), false);
  assert.equal(isP0({}), false);
  assert.equal(isP0({ priority: 0 }), true);
  assert.equal(isP0({ priority: '0' }), true);
});

check('furniture is never an effort: a crash, a hold, a container — whatever else is true', () => {
  for (const id of ['e-crash', 'e-hold', 'e-shelf']) assert.equal(isEffort(index, id), false, id);
  assert.equal(CRASH_LABEL, ERROR_LABEL, 'lib/effort.js carries the literal; a rename must fail here');
});

check('closed is not an effort, unless the caller keeps a record', () => {
  assert.equal(isEffort(index, 'e-closed'), false);
  assert.equal(isEffort(index, 'e-closed', { includeClosed: true }), true);
  assert.equal(isEffort(index, 'e-crash', { includeClosed: true }), false, 'the rest of the rule still holds');
});

check('only a top-level bead: a nested epic labelled effort at P0 is still not one', () => {
  assert.equal(isEffort(index, 'e-epic.1'), false);
  assert.equal(isEffort(index, 'e-shelf.1'), false);
});

check('effortOf walks up to the top, and answers it only when the top is an effort', () => {
  assert.equal(effortOf(index, 'e-epic.1.1'), 'e-epic');
  assert.equal(effortOf(index, 'e-epic'), 'e-epic');
  assert.equal(effortOf(index, 'e-epic', { includeSelf: false }), null);
  assert.equal(effortOf(index, 'e-shelf.1'), null, 'a shelf is no effort, and nor is what sits on it');
  assert.equal(effortOf(index, 'e-lone'), null);
  assert.equal(effortOf(index, 'nope'), null);
  assert.equal(topOf(index, 'e-epic.1.1'), 'e-epic');
});

check('a parent the index has no row for still rules a bead out — bc-gjuje.7 c2, declined', () => {
  // topOf stops at such a parent, isEffort does not, on purpose: partial indexes (a `bd
  // show` row and its parent, an export that failed) name a parent without holding it, and
  // reading that as top-level would put an Effort Advocate on a nested bead.
  const orphan = chronicleFrom(
    [under('o-epic', 'o-deleted', { issue_type: 'epic' }), under('o-epic.1', 'o-epic')]
      .map((r) => JSON.stringify(r))
      .join('\n'),
  );
  assert.equal(topOf(orphan, 'o-epic.1'), 'o-epic', 'the walk stops at the last bead it knows');
  assert.equal(isEffort(orphan, 'o-epic'), false, 'but a recorded parent is still a parent');
  assert.equal(effortOf(orphan, 'o-epic.1'), null);
});

check('a parent cycle ends the walk rather than hanging it', () => {
  const loop = chronicleFrom(
    [under('c-a', 'c-b'), under('c-b', 'c-a')].map((r) => JSON.stringify(r)).join('\n'),
  );
  assert.ok(['c-a', 'c-b'].includes(topOf(loop, 'c-a')));
  assert.equal(effortOf(loop, 'c-a'), null);
});

console.log('every reader agrees');

check('the home page, the docket index and the Inbox count the same efforts', () => {
  const tops = [...index.beads.keys()].filter((id) => isEffort(index, id, { includeClosed: true })).sort();
  assert.deepEqual(effortsFrom(index, { workspace: 'ws' }).map((r) => r.id).sort(), tops);
  assert.deepEqual(epicsFrom(index).map((r) => r.id).sort(), tops);
  for (const id of index.beads.keys()) assert.equal(effortOver(index, id), effortOf(index, id), id);
});

check('the Inbox (effortFor) answers effortOf wherever a bead has an effort above it — bc-gjuje.7 c5', () => {
  // effortOver is a pass-through to effortOf, so the check above cannot fail. effortFor is
  // the Inbox's real reader (lib/server.js rowEpics), and it differs from the rule only
  // where the rule says no: a family whose top is no effort still groups under that top.
  const index2 = { ...index, edges: new Map() };
  let agreed = 0;
  for (const id of index.beads.keys()) {
    const effort = effortOf(index, id);
    if (effort) {
      assert.equal(effortFor(index2, id), effort, id);
      agreed += 1;
    }
  }
  assert.ok(agreed >= 7, `only ${agreed} beads had an effort to agree on`);
  assert.equal(effortFor(index2, 'e-shelf.1'), 'e-shelf', 'not an effort, but the Inbox groups it with its shelf');
  assert.equal(effortFor(index2, 'e-lone'), null, 'a lone task has no group');
});

check('lib/ownership.js reads its type predicates from here', () => {
  assert.equal(ownership.isEpic, isEpic);
  assert.equal(ownership.isP0, isP0);
  assert.equal(ownership.isRoot({ priority: 0 }), true);
  assert.equal(ownership.isRoot({ issue_type: 'epic', priority: 3 }), true);
  assert.equal(ownership.isRoot({ issue_type: 'task', priority: 2 }), false);
});

check('the record drops a closed lone P0 only; isEffort with includeClosed still counts it (bc-gjuje.8)', () => {
  const rec = chronicleFrom(
    [
      bead('c-p0', { priority: 0, status: 'closed' }),
      bead('c-p0-open', { priority: 0 }),
      bead('c-epic', { issue_type: 'epic', status: 'closed' }),
      bead('c-kids', { priority: 0, status: 'closed' }),
      under('c-kids.1', 'c-kids', { status: 'closed' }),
      bead('c-bdcz', { priority: 0, status: 'closed', labels: [EFFORT_LABEL] }),
      bead('c-crash', { priority: 0, status: 'closed', labels: [CRASH_LABEL] }),
    ].map((r) => JSON.stringify(r)).join('\n')
  );
  assert.equal(isRecordedEffort(rec, 'c-p0'), false, 'a closed lone P0 is not in the record');
  assert.equal(isEffort(rec, 'c-p0', { includeClosed: true }), true, 'lib/effortdone.js still hears it finish');
  assert.equal(isRecordedEffort(rec, 'c-p0-open'), true, 'an open lone P0 is still an effort');
  assert.equal(isRecordedEffort(rec, 'c-epic'), true);
  assert.equal(isRecordedEffort(rec, 'c-kids'), true);
  assert.equal(isRecordedEffort(rec, 'c-bdcz'), true);
  assert.equal(isRecordedEffort(rec, 'c-crash'), false);
  assert.equal(isRecordedEffort(rec, 'c-kids.1'), false);
  assert.equal(isRecordedEffort(rec, 'nope'), false);
});

console.log(`\n${failures ? `${failures} of ${ran} failed` : `${ran} passed`}\n`);
process.exit(failures ? 1 : 0);
