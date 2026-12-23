#!/usr/bin/env node
/**
 * lib/efforts.js — the home page's read model (bc-kaxkj).
 *
 * Driven off a string of JSONL through lib/docket.js's `chronicleFrom`, exactly as the
 * route drives it, so what is asserted here is what the page is handed.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const { chronicleFrom } = await import(LIB('docket.js'));
const { effortsFrom, effortProgress, ownedBy, peopleFrom, takeAsFor, isPerson, PACE_DAYS, UNOWNED } = await import(LIB('efforts.js'));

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

const NOW = Date.parse('2026-11-04T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const child = (id, parent, extra = {}) => ({
  id,
  title: `child ${id}`,
  status: 'open',
  issue_type: 'task',
  created_at: daysAgo(30),
  dependencies: [{ issue_id: id, depends_on_id: parent, type: 'parent-child' }],
  ...extra,
});
const rows = [
  { id: 'x-1', title: 'Mine', status: 'open', issue_type: 'epic', priority: 1, labels: ['owner:me@home.dev'], created_at: daysAgo(40) },
  child('x-1.1', 'x-1', { status: 'closed', closed_at: daysAgo(2) }),
  child('x-1.2', 'x-1', { status: 'closed', closed_at: daysAgo(5) }),
  child('x-1.3', 'x-1', { status: 'closed', closed_at: daysAgo(30) }),
  child('x-1.4', 'x-1', { status: 'in_progress' }),
  child('x-1.5', 'x-1', { labels: ['human'] }),
  child('x-1.6', 'x-1', { labels: ['unendorsed'] }),
  child('x-1.6.1', 'x-1.6'),
  { id: 'x-2', title: 'Theirs', status: 'open', issue_type: 'feature', labels: ['owner:bob@team.dev'], created_at: daysAgo(10) },
  child('x-2.1', 'x-2'),
  { id: 'x-3', title: 'Nobody', status: 'open', issue_type: 'epic', created_at: daysAgo(1) },
  { id: 'x-4', title: 'A lone task', status: 'open', issue_type: 'task', priority: 0, labels: ['owner:me@home.dev'] },
  { id: 'x-6', title: 'A lone P2 task', status: 'open', issue_type: 'task', priority: 2, labels: ['owner:me@home.dev'] },
  { id: 'x-7', title: 'A crash', status: 'open', issue_type: 'task', priority: 0, labels: ['app-error'] },
  { id: 'x-8', title: 'A shelf', status: 'open', issue_type: 'epic', priority: 0, labels: ['container'] },
  child('x-8.1', 'x-8'),
  { id: 'x-5', title: 'Done', status: 'closed', issue_type: 'epic', labels: ['owner:me@work.dev'], closed_at: daysAgo(3) },
  child('x-5.1', 'x-5', { status: 'closed', closed_at: daysAgo(4) }),
];
const chron = chronicleFrom(rows.map((r) => JSON.stringify(r)).join('\n'));
const cfg = { me: ['me@home.dev', 'me@work.dev'] };
const efforts = effortsFrom(chron, { workspace: 'ws', cfg, now: NOW });
const byId = (id) => efforts.find((e) => e.id === id);

console.log('what an effort is');

check('an epic, a root with children or a P0 is an effort; a lone task, a crash or a shelf is not', () => {
  // bc-gjuje.1 changed this expectation, on purpose: x-4 is a lone P0 task, and the one
  // rule (lib/effort.js) counts a P0 — it already had an Effort Advocate and had no card.
  // The crash reports this page used to keep off by refusing every lone task are kept off
  // by their `app-error` label now (x-7), and a container shelf is never an effort (x-8).
  assert.deepEqual(efforts.map((e) => e.id).sort(), ['x-1', 'x-2', 'x-3', 'x-4', 'x-5']);
});

check('a lone task labelled effort is an effort card — how /bdcz files a root', () => {
  const lone = chronicleFrom(
    JSON.stringify({ id: 'y-1', title: 'Asked for', status: 'open', issue_type: 'task', priority: 2, labels: ['owner:me@home.dev', 'effort'] })
  );
  const rows = effortsFrom(lone, { workspace: 'ws', cfg, now: NOW });
  assert.deepEqual(rows.map((e) => e.id), ['y-1']);
  assert.equal(rows[0].mine, true);
  const child = chronicleFrom(
    [
      { id: 'y-2', title: 'Parent', status: 'open', issue_type: 'epic' },
      { id: 'y-2.1', title: 'Under it', status: 'open', issue_type: 'task', labels: ['effort'], dependencies: [{ issue_id: 'y-2.1', depends_on_id: 'y-2', type: 'parent-child' }] },
    ].map((r) => JSON.stringify(r)).join('\n')
  );
  assert.deepEqual(effortsFrom(child, { workspace: 'ws', cfg, now: NOW }).map((e) => e.id), ['y-2'], 'a child is never its own card');
});

check('the closed record leaves out a closed lone P0, and keeps every other finished effort (bc-gjuje.8)', () => {
  // Adam answered bc-gjuje.8 "drop": a closed top-level P0 with no children, no epic type
  // and no effort label is not a row on the closed toggle. An open one is still a card.
  const rec = chronicleFrom(
    [
    { id: 'r-1', title: 'A closed lone P0', status: 'closed', issue_type: 'task', priority: 0, closed_at: '2026-12-01T00:00:00Z' },
    { id: 'r-2', title: 'An open lone P0', status: 'open', issue_type: 'task', priority: 0 },
    { id: 'r-3', title: 'A closed epic', status: 'closed', issue_type: 'epic', priority: 2, closed_at: '2026-12-01T00:00:00Z' },
    { id: 'r-4', title: 'A closed P0 with a child', status: 'closed', issue_type: 'task', priority: 0, closed_at: '2026-12-01T00:00:00Z' },
    { id: 'r-4.1', title: 'Its child', status: 'closed', issue_type: 'task', priority: 2, closed_at: '2026-12-01T00:00:00Z', dependencies: [{ issue_id: 'r-4.1', depends_on_id: 'r-4', type: 'parent-child' }] },
    { id: 'r-5', title: 'A closed /bdcz root', status: 'closed', issue_type: 'task', priority: 0, labels: ['effort'], closed_at: '2026-12-01T00:00:00Z' },
  ].map((r) => JSON.stringify(r)).join('\n')
  );
  const ids = effortsFrom(rec, { workspace: 'ws', cfg, now: NOW }).map((e) => e.id).sort();
  assert.deepEqual(ids, ['r-2', 'r-3', 'r-4', 'r-5']);
});

check('a childless epic is still an effort — just filed, nothing under it yet', () => {
  assert.equal(byId('x-3').counts.total, 0);
  assert.equal(byId('x-3').remaining, 0);
});

check('rows carry their workspace key, so a merged list can open the right docket', () => {
  assert.equal(byId('x-1').key, 'ws/x-1');
});

console.log('\nprogress');

check('counts are the descendants, at any depth, and never the root itself', () => {
  const c = byId('x-1').counts;
  assert.equal(c.total, 7);
  assert.equal(c.closed, 3);
  assert.equal(c.in_progress, 1);
  assert.equal(c.open, 3);
  assert.equal(byId('x-1').remaining, 4);
});

check('a question and an unendorsed bead are counted as waiting on a person', () => {
  const c = byId('x-1').counts;
  assert.equal(c.asking, 1);
  assert.equal(c.held, 1);
  assert.equal(c.human, 1);
});

check(`the pace is the last ${PACE_DAYS} days' closes, and the remainder at that rate`, () => {
  const { pace } = byId('x-1');
  assert.equal(pace.closed, 2, 'the close thirty days ago is outside the window');
  assert.equal(pace.perWeek, 1);
  assert.equal(pace.etaDays, 28, '4 left at 1 a week');
});

check('no closes in the window is no rate, not an infinite estimate', () => {
  const { pace } = byId('x-2');
  assert.equal(pace.closed, 0);
  assert.equal(pace.etaDays, null);
});

check('the last bead done is named, newest close first', () => {
  assert.equal(byId('x-1').lastClosed.id, 'x-1.1');
});

check('effortProgress on a family of one is all zeros, not NaN', () => {
  const p = effortProgress([{ id: 'r', createdAt: daysAgo(1) }], { now: NOW });
  assert.equal(p.counts.total, 0);
  assert.equal(p.pace.perWeek, 0);
  assert.equal(p.pace.etaDays, 0);
});

console.log('\nwho owns it');

check('ownership is the owner: label — no label is unowned, whoever filed it', () => {
  assert.deepEqual(byId('x-3').owners, []);
  assert.ok(ownedBy(byId('x-3'), UNOWNED, cfg));
  assert.ok(!ownedBy(byId('x-3'), 'me', cfg));
});

check('"me" is every handle this Mac answers to', () => {
  assert.ok(ownedBy(byId('x-1'), 'me', cfg), 'the home address');
  assert.ok(ownedBy(byId('x-5'), 'me', cfg), 'the work address');
  assert.ok(!ownedBy(byId('x-2'), 'me', cfg));
});

check('a handle picks that person, case-insensitively; all is everything', () => {
  assert.ok(ownedBy(byId('x-2'), 'Bob@Team.dev', cfg));
  assert.ok(efforts.every((e) => ownedBy(e, 'all', cfg)));
});

check('a Mac that has not said who it is owns nothing, and offers nothing to take', () => {
  const blind = effortsFrom(chron, { workspace: 'ws', cfg: {}, now: NOW });
  assert.ok(!blind.some((e) => ownedBy(e, 'me', {})));
  assert.equal(blind.find((e) => e.id === 'x-3').takeAs, null);
});

check('take-as is the handle this workspace already uses, on unowned rows only', () => {
  assert.equal(byId('x-3').takeAs, 'me@home.dev', 'two home labels beat one work label');
  assert.equal(byId('x-1').takeAs, null, 'an owned effort has nothing to take');
  assert.equal(takeAsFor(chron, ['me@work.dev', 'me@home.dev']), 'me@home.dev', 'the count decides, not the order');
  assert.equal(takeAsFor({ beads: new Map() }, ['a@x', 'b@x']), 'a@x', 'no labels: the first configured');
});

console.log('\nthe people list');

const people = peopleFrom(efforts, {
  cfg,
  authors: [
    { email: 'me@work.dev', name: 'Me' },
    { email: 'carol@team.dev', name: 'Carol' },
    { email: 'bob@team.dev', name: 'Bob B' },
  ],
});

check('you first, folded across both handles; unowned last', () => {
  assert.equal(people[0].handle, 'me');
  assert.equal(people[0].open, 2, 'x-1 and x-4 — a P0 is an effort since bc-gjuje.1');
  assert.equal(people[0].closed, 1);
  assert.equal(people[0].committer, true);
  assert.equal(people.at(-1).handle, UNOWNED);
  assert.equal(people.at(-1).open, 1);
});

check('owners and recent git authors are both people — an author who owns nothing has zero', () => {
  const bob = people.find((p) => p.handle === 'bob@team.dev');
  const carol = people.find((p) => p.handle === 'carol@team.dev');
  assert.equal(bob.open, 1);
  assert.equal(bob.name, 'Bob B');
  assert.equal(carol.open, 0);
  assert.equal(carol.committer, true);
});

check('bots, no-reply co-authors and unconfigured laptops are not people', () => {
  for (const bot of ['ci@northwind.example', 'noreply@anthropic.com', '1234+x@users.noreply.github.com', 'dependabot[bot]@github.com', 'lionel@lionels-macbook-pro.local', 'root@localhost']) {
    assert.ok(!isPerson(bot), `${bot} was taken for a person`);
  }
  for (const person of ['daniel.fitzgerald@northwind.example', 'Peter.Adamson@Northwind.example', 'ci.lover@example.com']) {
    assert.ok(isPerson(person), `${person} was dropped`);
  }
});

check('your own handles never appear as somebody else', () => {
  assert.ok(!people.some((p) => p.handle === 'me@work.dev' || p.handle === 'me@home.dev'));
});

/* ---------------------------------------------------------------- the graph's three shapes
   public/effortshapes.js is a browser script with no exports; it is run in a vm with a
   bare `window`, which is all it touches (bc-kaxkj.1). */
const { default: vm } = await import('node:vm');
const { readFileSync } = await import('node:fs');
const shapesCtx = vm.createContext({ window: {} });
vm.runInContext(readFileSync(path.join(HERE, '..', 'public', 'effortshapes.js'), 'utf8'), shapesCtx, { filename: 'effortshapes.js' });
const S = shapesCtx.window.beadcause.effortShapes;

check('the toggle offers exactly burn-up, lanes and strip, burn-up the default', () => {
  assert.deepEqual([...S.SHAPES].map((s) => s.key), ['burnup', 'lanes', 'strip']);
  assert.equal(S.DEFAULT_SHAPE, 'burnup');
  assert.ok(S.isShape('lanes') && !S.isShape('pie') && !S.isShape(''));
});

check('the app draws every shape the toggle offers, and loads its layout first', () => {
  const ROOT = path.join(HERE, '..');
  const src = readFileSync(path.join(ROOT, 'public', 'efforts.js'), 'utf8');
  const draw = src.match(/const DRAW = \{([^}]*)\}/);
  assert.ok(draw, 'efforts.js has no DRAW table');
  for (const s of S.SHAPES) assert.match(draw[1], new RegExp(`\\b${s.key}:`), `${s.key} is offered but not drawn`);
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(html.indexOf('/effortshapes.js') > 0 && html.indexOf('/effortshapes.js') < html.indexOf('/efforts.js"'), 'effortshapes.js must load before efforts.js');
  assert.match(readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'), /'\/effortshapes\.js'/, 'not in the service worker shell');
});

// A 161-bead effort's worth: ~1,000 events over 60 days on a 600px plot.
const T0 = Date.parse('2026-09-01T00:00:00Z');
const SPAN = 60 * 86400000;
const KINDS_ = ['ask', 'session', 'bead', 'pr', 'note'];
const many = Array.from({ length: 1000 }, (_, i) => ({ t: T0 + Math.floor((i * 7919) % SPAN), k: KINDS_[i % 5], i }));
const geom = { padL: 74, bin: 10, plotW: 600, x: (t) => 74 + ((t - T0) / SPAN) * 600 };

check('lanes: 1,000 events bin into at most a column per 10px per lane, each event once', () => {
  const bins = S.binEvents(many, { ...geom, lineOf: (e) => e.k });
  const seen = [...bins.values()].flatMap((b) => b.evs.map((e) => e.i));
  assert.equal(seen.length, 1000);
  assert.equal(new Set(seen).size, 1000);
  assert.ok(bins.size <= 5 * 61, `${bins.size} nodes`);
  for (const b of bins.values()) {
    assert.ok(b.col >= 0 && b.col <= 60, `column ${b.col} is off the plot`);
    assert.ok(b.evs.every((e) => e.k === b.line), 'an event landed in another kind’s lane');
  }
});

check('strip: everything on one line, still bounded by the plot width', () => {
  const bins = S.binEvents(many, { ...geom, lineOf: () => 's' });
  assert.ok(bins.size <= 61);
  assert.equal([...bins.values()].reduce((n, b) => n + b.evs.length, 0), 1000);
  assert.ok([...bins.values()].every((b) => b.line === 's'));
});

check('an event at or past the right edge stays in the last column', () => {
  const bins = S.binEvents([{ t: T0 + SPAN, k: 'pr' }, { t: T0 - 1000, k: 'pr' }], { ...geom, lineOf: () => 's' });
  assert.deepEqual([...bins.values()].map((b) => b.col).sort((a, b) => a - b), [0, 60]);
});

check('bead bars: no two in one sub-row overlap, rows are capped, open beads run to the end', () => {
  const beads = Array.from({ length: 161 }, (_, i) => ({
    id: `x-${i}`,
    createdAt: new Date(T0 + (i % 40) * 86400000).toISOString(),
    closedAt: i % 7 === 0 ? null : new Date(T0 + ((i % 40) + 1 + (i % 9)) * 86400000).toISOString(),
  }));
  const { bars, rows } = S.packBars(beads, T0, T0 + SPAN, 6);
  assert.equal(bars.length, 161, 'every bead keeps its bar');
  assert.ok(rows <= 6);
  assert.ok(bars.filter((b) => b.open).every((b) => b.to === T0 + SPAN));
  // Without the cap, the greedy packing never overlaps within a row.
  const free = S.packBars(beads, T0, T0 + SPAN, 1000);
  for (let r = 0; r < free.rows; r += 1) {
    const row = free.bars.filter((b) => b.row === r).sort((a, b) => a.from - b.from);
    for (let i = 1; i < row.length; i += 1) assert.ok(row[i].from > row[i - 1].to, `row ${r} overlaps`);
  }
});

check('lanes appear only for kinds present, questions first, and the bead lane grows with its bars', () => {
  const { lanes, bottom } = S.laneLayout(new Set(['note', 'bead', 'ask']), { top: 4, laneH: 24, barRows: 3, barRow: 4 });
  assert.deepEqual([...lanes.map((l) => l.key)], ['ask', 'bead', 'note']);
  assert.equal(lanes[1].h, 24 + 12);
  assert.equal(bottom, 4 + 24 + 36 + 24);
  assert.ok(lanes.every((l, i) => !i || l.y === lanes[i - 1].y + lanes[i - 1].h));
});

console.log('\nin progress and assigned to you: the card is the family it sits in (bc-wdize)');

{
  const arows = [
    { id: 'a-1', title: 'Their epic', status: 'open', issue_type: 'epic', labels: ['owner:bob@team.dev'], created_at: daysAgo(20) },
    child('a-1.1', 'a-1', { status: 'in_progress', assignee: 'Me@Work.dev', title: 'Assigned child' }),
    child('a-1.2', 'a-1', { status: 'in_progress', assignee: 'bob@team.dev' }),
    child('a-1.3', 'a-1', { status: 'in_progress' }),
    child('a-1.4', 'a-1', { status: 'closed', assignee: 'me@work.dev', closed_at: daysAgo(1) }),
    child('a-1.5', 'a-1', { status: 'open', assignee: 'me@work.dev' }),
    child('a-1.5.1', 'a-1.5', { status: 'in_progress', assignee: 'me@home.dev', title: 'Grandchild' }),
    { id: 'a-2', title: 'Lone assigned task', status: 'in_progress', issue_type: 'task', assignee: 'me@home.dev', created_at: daysAgo(3) },
    { id: 'a-3', title: 'Lone unassigned task', status: 'in_progress', issue_type: 'task', created_at: daysAgo(3) },
    { id: 'a-4', title: 'Assigned root epic', status: 'in_progress', issue_type: 'epic', assignee: 'me@home.dev', created_at: daysAgo(3) },
    child('a-4.1', 'a-4'),
    { id: 'a-5', title: 'Unowned, nobody working it', status: 'open', issue_type: 'epic', created_at: daysAgo(3) },
    child('a-5.1', 'a-5', { status: 'closed', assignee: 'me@home.dev', closed_at: daysAgo(1) }),
  ];
  const ach = chronicleFrom(arows.map((r) => JSON.stringify(r)).join('\n'));
  const aeff = effortsFrom(ach, { workspace: 'ws', cfg, now: NOW });
  const aid = (id) => aeff.filter((e) => e.id === id);

  check('your in-progress child puts its root effort on your board, and gets no card of its own', () => {
    const [root] = aid('a-1');
    assert.deepEqual(root.inProgressMine, ['a-1.1', 'a-1.5.1'], 'child and grandchild both roll up to the root');
    assert.deepEqual(root.inProgressAs.sort(), ['me@home.dev', 'me@work.dev']);
    assert.equal(root.mine, true);
    assert.ok(ownedBy(root, 'me', cfg));
    assert.ok(ownedBy(root, 'bob@team.dev', cfg), 'still on the owner\'s board too');
    assert.deepEqual(root.owners, ['bob@team.dev'], 'the owner: label is not rewritten');
    assert.equal(root.takeAs, null);
    for (const id of ['a-1.1', 'a-1.5', 'a-1.5.1']) assert.equal(aid(id).length, 0, `${id} has no card`);
  });

  check('several in-progress beads in one effort are still one card', () => {
    assert.equal(aid('a-1').length, 1);
    assert.equal(new Set(aeff.map((e) => e.id)).size, aeff.length, 'no id twice');
  });

  check('a parentless, childless in-progress task assigned to you is its own card', () => {
    const [row] = aid('a-2');
    assert.ok(row, 'a-2 is listed');
    assert.deepEqual(row.inProgressMine, ['a-2']);
    assert.equal(row.mine, true);
    assert.equal(row.takeAs, null, 'no Take it on work you are already doing');
    assert.ok(ownedBy(row, 'me', cfg));
    assert.ok(!ownedBy(row, UNOWNED, cfg), 'being worked by you is not unowned');
  });

  check('a root that is itself your in-progress bead is one card', () => {
    const got = aid('a-4');
    assert.equal(got.length, 1);
    assert.deepEqual(got[0].inProgressMine, ['a-4']);
  });

  check('unassigned, someone else\'s, closed or merely open: adds nothing', () => {
    assert.equal(aid('a-3').length, 0, 'a lone unassigned in-progress task is still no card');
    const [unowned] = aid('a-5');
    assert.deepEqual(unowned.inProgressMine, [], 'a closed assigned child does not count');
    assert.equal(unowned.mine, false);
    assert.ok(ownedBy(unowned, UNOWNED, cfg));
    assert.ok(!ownedBy(unowned, 'me', cfg));
  });

  check('the people list counts the efforts you are working in under you', () => {
    const ppl = peopleFrom(aeff, { cfg });
    assert.equal(ppl[0].open, 3, 'a-1, a-2, a-4');
    assert.equal(ppl.find((p) => p.handle === 'bob@team.dev').open, 1, 'a-1 stays bob\'s as well');
    assert.equal(ppl.at(-1).open, 1, 'a-5');
  });

  check('nobody configured as you: in-progress work admits nothing', () => {
    const blind = effortsFrom(ach, { workspace: 'ws', cfg: {}, now: NOW });
    assert.deepEqual(blind.map((e) => e.id).sort(), ['a-1', 'a-4', 'a-5']);
    assert.ok(blind.every((e) => !e.inProgressMine.length));
  });
}

console.log(`\n${ran - failures}/${ran} checks passed`);
process.exit(failures ? 1 : 0);
