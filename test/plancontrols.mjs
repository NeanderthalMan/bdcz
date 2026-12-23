#!/usr/bin/env node
/**
 * The plan view can decline, restructure, re-prompt or hold one group of a plan — bc-ar647.4.
 *
 *     npm test
 *     node test/plancontrols.mjs
 *
 * Beside test/plangate.mjs, which owns the gate, the endorsement and the bare decline. This
 * file owns what the plan view adds on top of them:
 *
 *   - **the records** — a revise request and a hold/release are comments naming what they
 *     are about, read out of the same thread by `planStateFrom`, and never out of a plan.
 *   - **structural edits** — `adjustPlan` moves, drops and merges, and the result goes
 *     through `validatePlan`'s own refusals; the act writes it as a new plan, endorsed.
 *   - **the advocate** — a held group opens no window and the rest go; a decline with a
 *     reason, or a revise request, re-opens the planner in revising mode with the ask in
 *     hand, and only while that revision is the plan; a bead left out is not "loose".
 *   - **the brief** — the re-opened planner is told what was asked, quoted.
 *
 * No iTerm, no `bd`, no agent, and nothing written outside a temp config dir.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quiesce, removeTree } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-plancontrols-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const SESSIONS = path.join(tmp, 'claude-sessions');
const REPO = path.join(tmp, 'projects', 'alpha');
fs.mkdirSync(SESSIONS, { recursive: true });
fs.mkdirSync(REPO, { recursive: true });

const { createAdvocates } = await import(LIB('advocate.js'));
const {
  adjustPlan,
  asksFor,
  formatDecline,
  formatEndorsement,
  formatHold,
  formatPlan,
  formatRevise,
  groupKey,
  HOLD_OPEN,
  parseHold,
  parsePlan,
  parseRevise,
  pendingGroups,
  planRevision,
  planStateFrom,
  PLANNED_LABEL,
  REVISE_OPEN,
  unplanned,
  validatePlan,
} = await import(LIB('plan.js'));
const verdict = await import(LIB('verdict.js'));
const { planPromptFor } = await import(LIB('session.js'));
const { planView } = await import(LIB('planview.js'));

/* ------------------------------------------------------------------ fixtures */

const OLD = '2020-01-01T00:00:00Z';
const bead = (id, over = {}) => ({ id, title: id, priority: 2, issue_type: 'task', created_at: OLD, labels: [], ...over });
const epic = (id, over = {}) => bead(id, { issue_type: 'epic', ...over });

const group = (name, beads, prompt = `Do ${beads.join(' and ')} as one change.`) => ({
  name,
  beads,
  prs: [{ repo: 'alpha', title: `${name} pr` }],
  prompt,
});
const plan = (groups) =>
  validatePlan({ groups }, { epic: 'x-1', children: ['x-1.1', 'x-1.2', 'x-1.3', 'x-1.4'].map((id) => bead(id)) });

const TWO_GROUPS = plan([group('the brief and the mark', ['x-1.1', 'x-1.2']), group('log timestamps', ['x-1.3'])]);
const READY = [epic('x-1', { priority: 1, labels: [PLANNED_LABEL] }), bead('x-1.1'), bead('x-1.2'), bead('x-1.3')];

/** One tick — test/plandispatch.mjs's harness, plus the card the survey left behind. */
async function tick({ ready = READY, comments = {}, workers = [], overrides = {}, spaces = [], rows = [] } = {}) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  await quiesce();
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
  if (workers.length) fs.writeFileSync(path.join(dir, 'advocates.json'), JSON.stringify({ alpha: { workers, attempts: {} } }));

  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: SESSIONS,
    spaces,
    workspaces: [{ name: 'alpha', dir: path.join(os.homedir(), 'beads', 'alpha', '.beads') }],
    advocates: {
      enabled: true,
      workspaces: '*',
      maxWorkers: 5,
      maxWorkersLimit: 5,
      settleSeconds: 0,
      launchCooldownSeconds: 0,
      propose: false,
      sessionLog: false,
      tidyWorktrees: false,
      respectQuietHours: false,
      reconcileLanded: false,
      askSuperseded: false,
      flagInMain: false,
      flagFinishedEfforts: false,
      ...overrides,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));

  const opened = [];
  const planned = [];
  const bd = {
    ready: async () => ready,
    listLabel: async () => [],
    listStatus: async () => [],
    show: async (_ws, id) => ({ id, title: id, status: 'open' }),
    children: async () => [],
    comments: async (_ws, id) => comments[id] || [],
    create: async () => 'new-1',
    addLabel: async () => {},
    graph: async () => ({ parents: new Map(), beads: new Map(rows.map((b) => [b.id, b])), adopts: new Map(), edges: new Map() }),
  };
  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit() {} },
    open: async (_cfg, _ws, b) => {
      opened.push({ id: b.id, group: b.group ? b.group.name : null });
      return { dir: REPO, mode: 'test', term: null };
    },
    openPlan: async (_cfg, _ws, b, opts = {}) => {
      planned.push({ id: b.id, revising: opts.revising, asked: opts.asked || [], kids: (opts.kids || []).map((k) => k.id) });
      return { dir: REPO, mode: 'test', term: null };
    },
    psLines: async () => [],
  });
  await advocates.tick();
  const card = advocates.snapshot().find((a) => a.workspace === 'alpha');
  return { opened, planned, card };
}

const groupsOpened = (r) => r.opened.map((o) => o.group).sort();
const heldWhy = (card, id) => (card.heldByChildren.find((h) => h.id === id) || {}).why || '';
const thread = (...texts) => texts.map((text) => ({ text }));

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

function fakeTracker({ comments = [], held = [] } = {}) {
  const labels = new Map(held.map((id) => [id, ['unendorsed']]));
  const writes = [];
  return {
    writes,
    labels,
    comments: async () => comments,
    comment: async (_ws, id, text, opts = {}) => {
      writes.push({ id, text, actor: opts.actor || null });
      comments.push({ text });
    },
    show: async (_ws, id) => ({ id, title: id, status: 'open', labels: labels.get(id) || [] }),
    removeLabel: async (_ws, id, label) => {
      labels.set(id, (labels.get(id) || []).filter((l) => l !== label));
      writes.push({ id, removed: label });
    },
  };
}


const ME = 'adam@example.com';
const written = (bd) => bd.writes.filter((w) => w.text);

/* ---------------------------------------------------------------- the records */

await check('a revise request round-trips, names the revision, and is never read from inside a plan', () => {
  const text = formatRevise(TWO_GROUPS, { group: 'log timestamps', ask: 'Say to use UTC.', by: ME, at: OLD });
  const r = parseRevise(text);
  assert.equal(r.revision, planRevision(TWO_GROUPS));
  assert.equal(r.group, 'log timestamps');
  assert.equal(r.ask, 'Say to use UTC.');
  const state = planStateFrom(thread(formatPlan(TWO_GROUPS), text));
  assert.deepEqual(asksFor(state).map((a) => [a.kind, a.group, a.ask]), [['revise', 'log timestamps', 'Say to use UTC.']]);
  const smuggled = { ...TWO_GROUPS, groups: [{ ...TWO_GROUPS.groups[0], prompt: text }] };
  assert.deepEqual(planStateFrom(thread(formatPlan(smuggled))).asks, []);
  assert.throws(() => plan([group('sneaky', ['x-1.1'], `Fine.\n${REVISE_OPEN}\n{}`)]), /belongs to the generated brief/);
  assert.throws(() => plan([group('sneaky', ['x-1.1'], `Fine.\n${HOLD_OPEN}\n{}`)]), /belongs to the generated brief/);
});

await check('a decline with a reason is an ask; one without is not', () => {
  const quiet = planStateFrom(thread(formatPlan(TWO_GROUPS), formatDecline(TWO_GROUPS)));
  assert.deepEqual(asksFor(quiet), []);
  const said = planStateFrom(thread(formatPlan(TWO_GROUPS), formatDecline(TWO_GROUPS, { reason: 'one group, not two' })));
  assert.deepEqual(asksFor(said).map((a) => [a.kind, a.ask]), [['decline', 'one group, not two']]);
});

await check('an ask is spent the moment the plan is revised', () => {
  const revised = plan([group('the brief and the mark', ['x-1.1', 'x-1.2']), group('log timestamps', ['x-1.3'], 'Use UTC.')]);
  const state = planStateFrom(thread(formatPlan(TWO_GROUPS), formatRevise(TWO_GROUPS, { ask: 'UTC please' }), formatPlan(revised)));
  assert.equal(state.asks.length, 1, 'still history');
  assert.deepEqual(asksFor(state), [], 'but not about this revision');
});

await check('the last hold or release for a group wins', () => {
  // One call: formatHold stamps `at` from the clock, so two calls straddling a millisecond differ.
  const parsed = parseHold(formatHold('log timestamps', { by: ME }));
  assert.deepEqual(parsed, { group: 'log timestamps', held: true, by: ME, at: parsed.at });
  const on = planStateFrom(thread(formatPlan(TWO_GROUPS), formatHold('log timestamps')));
  assert.deepEqual([...on.held], ['log timestamps']);
  const off = planStateFrom(thread(formatPlan(TWO_GROUPS), formatHold('log timestamps'), formatHold('log timestamps', { held: false })));
  assert.deepEqual([...off.held], []);
});

/* ------------------------------------------------------------ structural edits */

await check('move, drop and merge come out as a plan validatePlan accepts', () => {
  const moved = validatePlan(adjustPlan(TWO_GROUPS, [{ op: 'move', bead: 'x-1.2', to: 'log timestamps' }]), { epic: 'x-1', children: ['x-1.1', 'x-1.2', 'x-1.3'] });
  assert.deepEqual(moved.groups.map((g) => g.beads), [['x-1.1'], ['x-1.3', 'x-1.2']]);
  assert.equal(groupKey(moved.groups[0]) === groupKey(TWO_GROUPS.groups[0]), false, 'both groups changed');

  const dropped = validatePlan(adjustPlan(TWO_GROUPS, [{ op: 'drop', bead: 'x-1.3' }]), { epic: 'x-1', children: ['x-1.1', 'x-1.2', 'x-1.3'] });
  assert.deepEqual(dropped.groups.map((g) => g.name), ['the brief and the mark'], 'a group emptied is gone');
  assert.deepEqual(dropped.left, ['x-1.3']);
  assert.notEqual(planRevision(dropped), planRevision({ ...dropped, left: undefined }), 'what is left out is part of the revision');
  assert.deepEqual(parsePlan(formatPlan(dropped)).left, ['x-1.3'], 'and survives the round trip');

  const merged = validatePlan(adjustPlan(TWO_GROUPS, [{ op: 'merge', groups: ['the brief and the mark', 'log timestamps'] }]), { epic: 'x-1', children: ['x-1.1', 'x-1.2', 'x-1.3'] });
  assert.equal(merged.groups.length, 1);
  assert.deepEqual(merged.groups[0].beads, ['x-1.1', 'x-1.2', 'x-1.3']);
  assert.equal(merged.groups[0].prs.length, 1, 'one PR per repo out of two groups');
  assert.match(merged.groups[0].prompt, /Merged in from "log timestamps"/);
});

await check('an edit naming something not in the plan is refused, and validatePlan refuses the rest', () => {
  assert.throws(() => adjustPlan(TWO_GROUPS, [{ op: 'move', bead: 'x-1.9', to: 'log timestamps' }]), /not in any group/);
  assert.throws(() => adjustPlan(TWO_GROUPS, [{ op: 'move', bead: 'x-1.1', to: 'nope' }]), /no group called "nope"/);
  assert.throws(() => adjustPlan(TWO_GROUPS, [{ op: 'rename' }]), /move, drop or merge/);
  const twoRepos = plan([group('a', ['x-1.1']), { ...group('b', ['x-1.2']), prs: [{ repo: 'beta', title: 'b' }] }]);
  assert.throws(
    () => validatePlan(adjustPlan(twoRepos, [{ op: 'merge', groups: ['a', 'b'] }]), { epic: 'x-1', children: ['x-1.1', 'x-1.2'] }),
    /opens pull requests in alpha and beta/
  );
  assert.throws(() => validatePlan({ groups: [group('a', ['x-1.1'])], left: ['x-1.1'] }, { epic: 'x-1' }), /both in "a" and left out/);
});

await check('the adjust act writes a new plan as the person and endorses it in the same breath', async () => {
  const bd = fakeTracker({ comments: thread(formatPlan(TWO_GROUPS)), held: ['x-1.3'] });
  const out = await verdict.adjustPlan(bd, 'alpha', 'x-1', { revision: planRevision(TWO_GROUPS), ops: [{ op: 'move', bead: 'x-1.2', to: 'log timestamps' }], by: ME });
  const texts = written(bd);
  assert.equal(texts.length, 2, 'a plan, then its endorsement');
  assert.ok(parsePlan(texts[0].text), 'the first is a plan');
  assert.match(texts[0].text, /adjusted by adam@example.com/);
  assert.ok(texts.every((t) => t.actor === ME));
  const state = planStateFrom(bd.writes.filter((w) => w.text).map((w) => ({ text: w.text })).reduce((a, x) => a.concat(x), thread(formatPlan(TWO_GROUPS))));
  assert.equal(planRevision(state.plan), out.revision);
  assert.deepEqual(pendingGroups(state.plan, state.endorsed), [], 'nothing waits after a person edited it');
  assert.deepEqual(bd.labels.get('x-1.3'), [], 'its beads are endorsed too');
});

await check('the adjust act refuses a stale revision, a no-op and a bad plan, and writes nothing', async () => {
  const bd = fakeTracker({ comments: thread(formatPlan(TWO_GROUPS)) });
  await assert.rejects(verdict.adjustPlan(bd, 'alpha', 'x-1', { revision: 'aaaaaaaaaaaa', ops: [{ op: 'drop', bead: 'x-1.1' }] }), (e) => e.status === 409);
  await assert.rejects(verdict.adjustPlan(bd, 'alpha', 'x-1', { ops: [{ op: 'move', bead: 'x-1.1', to: 'the brief and the mark' }] }), (e) => e.status === 400 && /exactly as it is/.test(e.message));
  await assert.rejects(verdict.adjustPlan(bd, 'alpha', 'x-1', { ops: [{ op: 'move', bead: 'x-1.7', to: 'log timestamps' }] }), (e) => e.status === 400);
  assert.deepEqual(bd.writes, []);
});

await check('asking the planner writes one revise record and nothing else', async () => {
  const bd = fakeTracker({ comments: thread(formatPlan(TWO_GROUPS)), held: ['x-1.3'] });
  const out = await verdict.askPlanner(bd, 'alpha', 'x-1', { group: 'log timestamps', ask: 'Say to use UTC.', by: ME });
  assert.equal(out.group, 'log timestamps');
  assert.equal(bd.writes.length, 1);
  assert.equal(parseRevise(bd.writes[0].text).ask, 'Say to use UTC.');
  assert.deepEqual(bd.labels.get('x-1.3'), ['unendorsed'], 'an ask endorses nothing');
  await assert.rejects(verdict.askPlanner(bd, 'alpha', 'x-1', { ask: '' }), (e) => e.status === 400);
  await assert.rejects(verdict.askPlanner(bd, 'alpha', 'x-1', { group: 'nope', ask: 'x' }), (e) => e.status === 400);
});

await check('holding a group endorses the rest; releasing it endorses it', async () => {
  const bd = fakeTracker({ comments: thread(formatPlan(TWO_GROUPS)), held: ['x-1.1', 'x-1.3'] });
  const out = await verdict.holdGroup(bd, 'alpha', 'x-1', { group: 'log timestamps', by: ME });
  assert.equal(out.held, true);
  assert.deepEqual(out.groups.map((g) => g.name), ['the brief and the mark']);
  assert.deepEqual(bd.labels.get('x-1.1'), [], 'the rest is endorsed, beads and all');
  assert.deepEqual(bd.labels.get('x-1.3'), ['unendorsed'], 'the held group is not');
  let state = planStateFrom(bd.writes.filter((w) => w.text).map((w) => ({ text: w.text })).reduce((a, x) => a.concat(x), thread(formatPlan(TWO_GROUPS))));
  assert.deepEqual([...state.held], ['log timestamps']);

  const back = await verdict.holdGroup(bd, 'alpha', 'x-1', { group: 'log timestamps', release: true, by: ME });
  assert.equal(back.held, false);
  assert.deepEqual(back.groups.map((g) => g.name), ['log timestamps']);
  assert.deepEqual(bd.labels.get('x-1.3'), []);
  state = planStateFrom(thread(formatPlan(TWO_GROUPS)).concat(bd.writes.filter((w) => w.text).map((w) => ({ text: w.text }))));
  assert.deepEqual([...state.held], []);
  assert.deepEqual(pendingGroups(state.plan, state.endorsed), []);
});

/* ---------------------------------------------------------------- the advocate */

await check('a held group opens no window and the rest dispatch', async () => {
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatEndorsement(TWO_GROUPS), formatHold('log timestamps')) } });
  assert.deepEqual(groupsOpened(r), ['the brief and the mark']);
  assert.match(heldWhy(r.card, 'x-1.3'), /^held by you — its group "log timestamps"/);
  assert.deepEqual(r.planned, [], 'a hold is not something to re-plan');
});

await check('a released group dispatches again', async () => {
  const r = await tick({
    comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatEndorsement(TWO_GROUPS), formatHold('log timestamps'), formatHold('log timestamps', { held: false })) },
  });
  assert.deepEqual(groupsOpened(r), ['log timestamps', 'the brief and the mark']);
});

await check('a hold even holds a group in a space that does not gate plans', async () => {
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatHold('log timestamps')) }, overrides: { planGate: false } });
  assert.deepEqual(groupsOpened(r), ['the brief and the mark']);
});

await check('a decline with a reason re-opens the planner in revising mode, with the reason', async () => {
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatDecline(TWO_GROUPS, { by: ME, reason: 'one group, not two' })) } });
  assert.deepEqual(r.opened, [], 'no group goes out while it is re-planned');
  assert.equal(r.planned.length, 1);
  assert.equal(r.planned[0].id, 'x-1');
  assert.equal(r.planned[0].revising, true, 'revising, not a fresh plan');
  assert.deepEqual(r.planned[0].asked.map((a) => a.ask), ['one group, not two']);
  assert.deepEqual(r.planned[0].kids.sort(), ['x-1.1', 'x-1.2', 'x-1.3'], 'handed what is ready, since nothing is loose');
});

await check('a decline without a reason leaves the planner closed, as before', async () => {
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatDecline(TWO_GROUPS)) } });
  assert.deepEqual(r.planned, []);
});

await check('a revise request re-opens the planner; a revision after it does not', async () => {
  const ask = formatRevise(TWO_GROUPS, { group: 'log timestamps', ask: 'Say to use UTC.', by: ME });
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatEndorsement(TWO_GROUPS), ask) } });
  assert.equal(r.planned.length, 1);
  assert.deepEqual(r.planned[0].asked.map((a) => a.group), ['log timestamps']);
  const revised = plan([group('the brief and the mark', ['x-1.1', 'x-1.2']), group('log timestamps', ['x-1.3'], 'Use UTC.')]);
  const after = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatEndorsement(TWO_GROUPS), ask, formatPlan(revised)) } });
  assert.deepEqual(after.planned, [], 'the ask was about the old revision');
  assert.deepEqual(groupsOpened(after), ['the brief and the mark'], 'and the changed group waits for its endorsement');
});

await check('a bead a person left out is not loose — no planner, and it goes on its own', async () => {
  const left = validatePlan(adjustPlan(TWO_GROUPS, [{ op: 'drop', bead: 'x-1.3' }]), { epic: 'x-1', children: ['x-1.1', 'x-1.2', 'x-1.3'] });
  assert.deepEqual(unplanned(left, READY.slice(1)).map((b) => b.id), []);
  const r = await tick({ comments: { 'x-1': thread(formatPlan(TWO_GROUPS), formatPlan(left), formatEndorsement(left)) } });
  assert.deepEqual(r.planned, []);
  assert.ok(r.opened.some((o) => o.id === 'x-1.3' && !o.group), 'x-1.3 took a window of its own');
  assert.ok(r.opened.some((o) => o.group === 'the brief and the mark'));
});

/* ------------------------------------------------------------- brief and view */

await check('the re-opened planner is told, quoted, what was asked', () => {
  const asked = [
    { kind: 'decline', ask: 'one group, not two', by: ME },
    { kind: 'revise', group: 'log timestamps', ask: 'Say to use UTC.\nAnd ISO dates.', by: ME },
  ];
  const brief = planPromptFor('alpha', { id: 'x-1', title: 'An epic' }, [bead('x-1.1')], 'Adam', { revising: true, asked });
  assert.match(brief, /revising it because Adam asked you to/);
  assert.match(brief, /adam@example.com declined the plan:\n\n> one group, not two/);
  assert.match(brief, /asked about "log timestamps":\n\n> Say to use UTC\.\n> And ISO dates\./);
  assert.match(brief, /do not fall back to grouping the beads from scratch/);
  assert.ok(!brief.includes('/api/plan'), 'no brief names an endpoint');
  const plain = planPromptFor('alpha', { id: 'x-1', title: 'An epic' }, [bead('x-1.1')], 'Adam', { revising: true });
  assert.match(plain, /Something is ready under this epic\s+that no group names/, 'a re-entry for a loose bead reads as it did');
});

await check('the plan view carries holds, asks, left-out beads and the declined state', () => {
  const comments = thread(formatPlan(TWO_GROUPS), formatHold('log timestamps'), formatDecline(TWO_GROUPS, { reason: 'too big' }));
  const v = planView({ epic: 'x-1', comments, gated: true });
  assert.equal(v.endorsement, 'declined');
  assert.deepEqual(v.groups.map((g) => g.held), [false, true]);
  assert.deepEqual(v.asks.map((a) => a.ask), ['too big']);
  assert.deepEqual(v.left, []);
});

/* --------------------------------------------------------------------- done */

await quiesce();
await removeTree(tmp);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
