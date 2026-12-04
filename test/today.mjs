#!/usr/bin/env node
/**
 * The Today band, and the one way a P0 may break the quiet — bc-ip8t0.6.
 *
 *     npm test
 *     node test/today.mjs
 *
 * Four properties:
 *
 * 1. **The band is consequence, not the priority number.** A P0, a merge card, or a
 *    question live work is parked behind — and nothing else, however high its priority.
 *    A P1 with nothing waiting on it is ambient.
 * 2. **"Blocking" is read off the agent sweep's `blocks` edges.** `bd human list --json`
 *    carries no `dependent_count`, which is why that field read 0 on every inbox row; the
 *    agent rows carry `dependencies`, and inverting them is the only source the inbox has.
 *    A closed dependent, or a `parent-child` / `discovered-from` edge, is not a wait.
 * 3. **A P0 breaks quiet hours only when its space opted in.** Default off, quiet days
 *    count as quiet hours, and a mute is never broken.
 * 4. **The setting is a real space setting.** `readSettings` reports it as `null` until
 *    set, `applySettings` writes and clears it and refuses a non-boolean, and the space
 *    card draws a row for it (test/spacecard.mjs holds the row-for-every-setting rule).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { blockedByOf, waitersIndex, todayReason, markToday, TODAY_REASONS } = await import(
  path.join(ROOT, 'lib', 'today.js')
);
const { quietReasonFor, p0BreaksQuiet, readSettings, applySettings, spaceDetail, SETTINGS } = await import(
  path.join(ROOT, 'lib', 'spaces.js')
);

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n    ${err.stack || err.message}`);
  }
}

const q = (over = {}) => ({ workspace: 'bc', id: 'bc-1', key: 'bc/bc-1', priority: 2, ...over });

console.log('today — which rows are today’s');

check('the three reasons, in order', () => {
  assert.deepEqual(TODAY_REASONS, ['p0', 'merge', 'blocking']);
});

check('a P0 question is today’s; a P1 with nothing waiting on it is not', () => {
  assert.equal(todayReason(q({ priority: 0 })), 'p0');
  assert.equal(todayReason(q({ priority: '0' })), 'p0', 'a stringly priority still counts');
  assert.equal(todayReason(q({ priority: 1 })), null);
  assert.equal(todayReason(q({ priority: null })), null, 'no priority is not P0');
});

check('a delivery card is a merge card; a proposal carrying one is not', () => {
  assert.equal(todayReason(q({ delivery: { pr: 1 } })), 'merge');
  assert.equal(todayReason(q({ delivery: { pr: 1 }, proposal: { beads: [] } })), null);
});

check('a question with live work waiting on it is blocking', () => {
  assert.equal(todayReason(q(), [{ id: 'bc-2', status: 'in_progress' }]), 'blocking');
  assert.equal(todayReason(q(), []), null);
});

check('P0 outranks the other two reasons', () => {
  assert.equal(todayReason(q({ priority: 0, delivery: { pr: 1 } }), [{ id: 'x' }]), 'p0');
});

check('never an agent row, a replied question, a chat or a ticket', () => {
  assert.equal(todayReason(q({ priority: 0, agent: true })), null);
  assert.equal(todayReason(q({ priority: 0, awaitingAgent: true })), null);
  assert.equal(todayReason(q({ priority: 0, session: {} })), null);
  assert.equal(todayReason(q({ priority: 0, jira: {} })), null);
});

console.log('today — reading blocks edges off the agent sweep');

check('blockedByOf keeps `blocks` edges only, deduped', () => {
  const row = {
    dependencies: [
      { depends_on_id: 'bc-q', type: 'blocks' },
      { depends_on_id: 'bc-q', type: 'blocks' },
      { depends_on_id: 'bc-p', type: 'parent-child' },
      { depends_on_id: 'bc-d', type: 'discovered-from' },
    ],
  };
  assert.deepEqual(blockedByOf(row), ['bc-q']);
  assert.deepEqual(blockedByOf({}), []);
  assert.deepEqual(blockedByOf(null), []);
});

check('waitersIndex keys by workspace and skips closed dependents', () => {
  const idx = waitersIndex([
    { workspace: 'bc', id: 'bc-5', status: 'in_progress', title: 'five', blockedBy: ['bc-1'] },
    { workspace: 'bc', id: 'bc-6', status: 'closed', blockedBy: ['bc-1'] },
    { workspace: 'cl', id: 'cl-7', status: 'open', blockedBy: ['bc-1'] },
    { workspace: 'bc', id: 'bc-8', status: 'open' },
  ]);
  assert.deepEqual(idx.get('bc/bc-1'), [{ id: 'bc-5', status: 'in_progress', title: 'five' }]);
  assert.equal(idx.get('cl/bc-1').length, 1, 'a different workspace is a different bead');
});

check('markToday fills waiting, today and a zero dependentCount — and never lowers one', () => {
  const rows = [
    q({ dependentCount: 0 }),
    q({ id: 'bc-2', key: 'bc/bc-2', dependentCount: 4 }),
    q({ id: 'bc-3', key: 'bc/bc-3' }),
  ];
  markToday(rows, [
    { workspace: 'bc', id: 'bc-9', status: 'in_progress', blockedBy: ['bc-1', 'bc-2'] },
  ]);
  assert.equal(rows[0].today, 'blocking');
  assert.equal(rows[0].dependentCount, 1);
  assert.equal(rows[0].waiting[0].id, 'bc-9');
  assert.equal(rows[1].dependentCount, 4, 'a count bd reported is kept');
  assert.equal(rows[2].today, null);
  assert.ok(!('waiting' in rows[2]), 'no field on a row nothing waits on');
});

check('markToday with no agent sweep leaves every row ambient but a P0', () => {
  const rows = [q(), q({ id: 'bc-2', key: 'bc/bc-2', priority: 0 })];
  markToday(rows, undefined);
  assert.deepEqual(rows.map((r) => r.today), [null, 'p0']);
});

console.log('today — a P0 through quiet hours');

// 23:30 on a Wednesday, inside 18:00 → 09:00.
const NIGHT = new Date(2026, 10, 25, 23, 30);
const cfgWith = (space) => ({ workspaces: [{ name: 'bc' }], spaces: [{ name: 'Work', workspaces: ['bc'], ...space }] });
const P0 = { workspace: 'bc', key: 'bc/bc-1', priority: 0 };
const P1 = { workspace: 'bc', key: 'bc/bc-2', priority: 1 };

check('off by default: quiet hours silence a P0', () => {
  assert.equal(quietReasonFor(cfgWith({ quietHours: { from: '18:00', to: '09:00' } }), null, P0, NIGHT), 'muted');
});

check('opted in: a P0 rings through quiet hours, a P1 does not', () => {
  const cfg = cfgWith({ quietHours: { from: '18:00', to: '09:00' }, p0BreaksQuiet: true });
  assert.equal(quietReasonFor(cfg, null, P0, NIGHT), null);
  assert.equal(quietReasonFor(cfg, null, P1, NIGHT), 'muted');
});

check('opted in: a P0 rings through a quiet day too', () => {
  const cfg = cfgWith({ quietDays: ['wed'], p0BreaksQuiet: true });
  assert.equal(quietReasonFor(cfg, null, P0, NIGHT), null);
});

check('a mute is never broken', () => {
  const cfg = cfgWith({ muted: true, p0BreaksQuiet: true });
  assert.equal(quietReasonFor(cfg, null, P0, NIGHT), 'muted');
  assert.equal(p0BreaksQuiet(cfg.spaces[0], P0), false);
});

check('the filter still outranks it — opting in does not reach a filtered-out row', () => {
  const cfg = cfgWith({ quietHours: { from: '18:00', to: '09:00' }, p0BreaksQuiet: true });
  assert.equal(quietReasonFor(cfg, { workspace: 'other' }, P0, NIGHT), 'filtered');
});

console.log('today — the setting itself');

check('p0BreaksQuiet is a space setting, null until set, false by default', () => {
  assert.ok(SETTINGS.includes('p0BreaksQuiet'));
  const space = { name: 'Work', workspaces: ['bc'] };
  assert.equal(readSettings(space).p0BreaksQuiet, null);
  assert.deepEqual(applySettings(space, { p0BreaksQuiet: true }), ['p0BreaksQuiet']);
  assert.equal(space.p0BreaksQuiet, true);
  assert.deepEqual(applySettings(space, { p0BreaksQuiet: null }), ['p0BreaksQuiet']);
  assert.ok(!('p0BreaksQuiet' in space));
  assert.throws(() => applySettings(space, { p0BreaksQuiet: 'yes' }), /true, false or null/);
  const d = spaceDetail({ workspaces: [{ name: 'bc' }], spaces: [space] }, 'Work');
  assert.equal(d.defaults.p0BreaksQuiet, false);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
