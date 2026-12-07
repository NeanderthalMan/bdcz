#!/usr/bin/env node
/**
 * The inbox sweep, and the Inbox badge counting what the list shows — bc-ip8t0.8.
 *
 *     npm test
 *     node test/inboxsweep.mjs
 *
 * 1. **The server's half** (lib/inboxsweep.js): what a deferral date may be, when a dated
 *    deferral is due back, and the two sentences the sweep writes on a thread.
 * 2. **The page's half** (public/inboxsweep.js), run in a vm over question rows shaped like
 *    `/api/questions`: which rows are stale, how they group, the group that needs shaping,
 *    what a tap's `data-target` resolves to, and what the chunks draw.
 * 3. **The badge.** `assignedToMe` is lifted out of public/app.js and run over a board
 *    payload: a question under a root nobody owns stays (it was on no screen, and in no
 *    count), one under a colleague's root does not. The badge and the list both read
 *    `forPills`, so keeping a row in one keeps it in the other.
 * 4. **The wiring a refactor would drop silently**: the route, the `until` on a dismissal,
 *    the script tag, the service worker's shell list and the rail section.
 *
 * No `bd`, no network, no browser.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { closeNote, dayOf, deferDate, dueBack, shapeNote, SWEEP_ACTIONS } from '../lib/inboxsweep.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
/** A value out of the vm, as this realm's arrays — `deepStrictEqual` compares prototypes. */
const plain = (x) => JSON.parse(JSON.stringify(x));

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${String(err.message).split('\n').slice(0, 4).join('\n      ')}`);
  }
}

const APP = read('public/app.js');
const SERVER = read('lib/server.js');

/** One declaration out of public/app.js, by balanced braces. */
function lift(src, opener) {
  const at = src.indexOf(opener);
  assert.notEqual(at, -1, `public/app.js no longer declares \`${opener}\``);
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (!depth) return src.slice(at, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${opener}`);
}

const NOW = new Date(2026, 11, 4, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(NOW.getTime() - days * DAY).toISOString();

const CLOSE_OPTS = [
  { id: 'close', label: 'Close it', response: 'Confirmed — closing.', recommended: true },
  { id: 'reopen', label: 'Not finished — send it back', response: 'Not finished.', closes: false },
];
const q = (id, days, options = null, extra = {}) => ({
  key: `beadcause/${id}`,
  workspace: 'beadcause',
  id,
  title: `Title of ${id}`,
  createdAt: ago(days),
  decision: options ? { question: `Close ${id}?`, options } : null,
  ...extra,
});

console.log('lib/inboxsweep.js');

await check('deferDate takes a real calendar day after today, and nothing else', () => {
  assert.equal(deferDate('2026-12-11', NOW), '2026-12-11');
  assert.equal(deferDate(' 2027-03-01 ', NOW), '2027-03-01');
  assert.equal(deferDate(dayOf(NOW), NOW), null, 'today is not a deferral');
  assert.equal(deferDate('2026-12-01', NOW), null, 'the past is not a deferral');
  assert.equal(deferDate('2027-02-31', NOW), null, 'a day that does not exist');
  assert.equal(deferDate('next week', NOW), null);
  assert.equal(deferDate('', NOW), null);
  assert.equal(deferDate(undefined, NOW), null);
});

await check('dueBack is true on and after the date, and never for a record without one', () => {
  assert.equal(dueBack({ until: '2026-12-04' }, NOW), true);
  assert.equal(dueBack({ until: '2026-12-01' }, NOW), true);
  assert.equal(dueBack({ until: '2026-12-05' }, NOW), false);
  assert.equal(dueBack({ gate: null, comments: 3 }, NOW), false);
  assert.equal(dueBack(null, NOW), false);
});

await check('closing needs a reason, and says where it came from', () => {
  assert.equal(closeNote(''), '');
  assert.equal(closeNote('   '), '');
  assert.equal(closeNote('No longer needed'), 'Closed from the inbox sweep: No longer needed');
});

await check('the shaping brief tells the agent not to do the work, how to re-ask, and to put the label back', () => {
  const text = shapeNote('beadcause', 'bc-x1');
  assert.match(text, /Do not start the work/);
  assert.match(text, /b7e-recard -w beadcause -b bc-x1/);
  assert.match(text, /```decision/);
  assert.match(text, /recommended: true/);
  assert.match(text, /bd label add bc-x1 human/);
  assert.match(shapeNote('beadcause', 'bc-x1', 'Ask which month.'), /Ask which month\.$/);
  assert.deepEqual([...SWEEP_ACTIONS].sort(), ['close', 'shape']);
});

console.log('public/inboxsweep.js');

function sweepRoom(store = {}) {
  const window = {};
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
  };
  const ctx = vm.createContext({ window, localStorage, Date, Math, Number, String, Array, Set, Map, Boolean, Object });
  vm.runInContext(read('public/inboxsweep.js'), ctx, { filename: 'inboxsweep.js' });
  return { sweep: window.beadcause.inboxSweep, store };
}

const ROWS = [
  q('bc-a', 40, CLOSE_OPTS),
  q('bc-b', 95, CLOSE_OPTS),
  q('bc-c', 10, [{ id: 'yes', label: 'Yes', response: 'Yes.', recommended: true }, { id: 'no', label: 'No', response: 'No.' }]),
  q('bc-d', 60, null),
  q('bc-e', 3, CLOSE_OPTS),
  q('bc-f', 50, []),
  q('bc-pr', 80, CLOSE_OPTS, { pr: { stage: 'review' } }),
  q('bc-chat', 80, null, { session: { id: 's' } }),
  q('bc-plan', 80, null, { planWaiting: true }),
  q('bc-held', 80, null, { held: true, agent: true }),
  q('bc-jira', 80, null, { jira: { key: 'X-1' } }),
];

await check('stale is the human questions older than the age, oldest first — never a PR, chat, plan, ticket or held bead', () => {
  const { sweep } = sweepRoom();
  const ids = sweep.stale(ROWS, 7, NOW.getTime()).map((r) => r.id);
  assert.deepEqual(ids, ['bc-b', 'bc-d', 'bc-f', 'bc-a', 'bc-c']);
  assert.deepEqual(sweep.stale(ROWS, 30, NOW.getTime()).map((r) => r.id), ['bc-b', 'bc-d', 'bc-f', 'bc-a']);
  assert.deepEqual(sweep.stale(ROWS, 2, NOW.getTime()).map((r) => r.id).at(-1), 'bc-e');
});

await check('the age is configurable, remembered, and only ever one the picker offers', () => {
  const { sweep, store } = sweepRoom();
  assert.equal(sweep.age(), 7);
  assert.equal(sweep.setAge('30'), 30);
  assert.equal(store['beadcause.sweepAge'], '30');
  assert.equal(sweep.age(), 30);
  assert.equal(sweep.setAge(13), 30, 'an age the picker does not offer changes nothing');
  assert.equal(sweepRoom({ 'beadcause.sweepAge': '5' }).sweep.age(), 7, 'a stored age the picker no longer offers reads as the default');
});

await check('cards that offer the same answers are one group; cards with nothing to tap are flagged and last', () => {
  const { sweep } = sweepRoom();
  const gs = sweep.groups(sweep.stale(ROWS, 7, NOW.getTime()));
  assert.deepEqual(
    plain(gs.map((g) => [g.shape, g.rows.map((r) => r.id)])),
    [
      [false, ['bc-b', 'bc-a']],
      [false, ['bc-c']],
      [true, ['bc-d', 'bc-f']],
    ]
  );
  assert.equal(gs[2].id, 'shape');
  assert.ok(sweep.needsShaping(q('x', 1, [])), 'an empty options list is nothing to tap');
  assert.ok(!sweep.needsShaping(q('x', 1, CLOSE_OPTS)));
  // A group's id is stable across renders — it is what a tap carries.
  assert.equal(sweep.groups(sweep.stale(ROWS, 7, NOW.getTime()))[0].id, gs[0].id);
});

await check('a target is one row, or the ticked rows of one group and no others', () => {
  const { sweep } = sweepRoom();
  const rows = sweep.stale(ROWS, 7, NOW.getTime());
  const g = sweep.groups(rows)[0];
  const ids = (x) => plain(x.map((r) => r.id));
  assert.deepEqual(ids(sweep.resolve('k:beadcause/bc-c', rows, new Set())), ['bc-c']);
  const ticked = new Set(['beadcause/bc-a', 'beadcause/bc-c', 'beadcause/bc-d']);
  assert.deepEqual(ids(sweep.resolve(`g:${g.id}`, rows, ticked)), ['bc-a']);
  assert.deepEqual(ids(sweep.resolve('g:shape', rows, ticked)), ['bc-d']);
  assert.deepEqual(ids(sweep.resolve('g:nope', rows, ticked)), []);
  assert.deepEqual(ids(sweep.resolve('', rows, ticked)), []);
});

await check('what it draws: the age chips, a group bar with the shared options once ticked, Send back for the unshaped', () => {
  const { sweep } = sweepRoom();
  const rows = sweep.stale(ROWS, 7, NOW.getTime());
  const g = sweep.groups(rows)[0];
  const cold = sweep.chunks(rows, { days: 7, now: NOW.getTime() });
  assert.equal(cold[0].key, '@sweep-head');
  assert.match(cold[0].html, /5 cards older than/);
  assert.match(cold[0].html, /data-days="7" aria-pressed="true"/);
  const keys = cold.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, 'every chunk key is unique');
  const head = cold.find((c) => c.key === `@sweep-${g.id}`).html;
  assert.match(head, /Close it · Not finished — send it back/);
  assert.doesNotMatch(head, /sweep-group-bulk/, 'no bulk bar until something is ticked');
  const row = cold.find((c) => c.key === '@sweep-row-beadcause/bc-a').html;
  assert.match(row, /data-act="sw-answer" data-target="k:beadcause\/bc-a" data-option="close"/);
  assert.match(row, /★ Close it/);
  assert.match(row, /data-act="sw-defer"/);
  assert.match(row, /data-act="sw-close"/);
  const shaped = cold.find((c) => c.key === '@sweep-row-beadcause/bc-d').html;
  assert.match(shaped, /needs shaping/);
  assert.match(shaped, /data-act="sw-shape"/);
  assert.doesNotMatch(shaped, /sw-answer/);

  const ticked = new Set(['beadcause/bc-a', 'beadcause/bc-b']);
  const hot = sweep.chunks(rows, { days: 7, ticked, now: NOW.getTime(), panel: { kind: 'defer', target: `g:${g.id}` } });
  const bar = hot.find((c) => c.key === `@sweep-${g.id}`).html;
  assert.match(bar, /2 selected/);
  assert.match(bar, new RegExp(`data-act="sw-answer" data-target="g:${g.id}" data-option="close"[^>]*>★ Close it 2<`));
  assert.match(bar, /data-act="sw-defer-to"/, 'the open Defer panel is under the group it was opened on');
  assert.match(bar, /type="date"/);

  const closing = sweep.chunks(rows, { days: 7, now: NOW.getTime(), panel: { kind: 'close', target: 'k:beadcause/bc-c' } });
  const c = closing.find((x) => x.key === '@sweep-row-beadcause/bc-c').html;
  assert.match(c, /data-act="sw-close-why"[^>]*data-reason="No longer needed"/);
  assert.match(c, /data-role="sw-why"/);
});

await check('titles are escaped', () => {
  const { sweep } = sweepRoom();
  const rows = [q('bc-x', 40, null, { title: '<img src=x onerror=alert(1)>' })];
  const html = sweep.chunks(rows, { days: 7, now: NOW.getTime() }).map((c) => c.html).join('');
  assert.doesNotMatch(html, /<img/);
});

console.log('the badge');

function assignedRoom(rootboard) {
  const ctx = vm.createContext({ state: { rootboard, open: new Set() }, Boolean, Object });
  vm.runInContext(`${lift(APP, 'function assignedToMe(rows)')}; this.assignedToMe = assignedToMe;`, ctx);
  return ctx.assignedToMe;
}

await check('a question under a root nobody owns is kept; one under a colleague’s root is not', () => {
  const assignedToMe = assignedRoom({
    owned: true,
    assigned: { 'beadcause/bc-mine': true },
    unhomed: { 'beadcause/bc-orphan': true },
    ownerless: { 'novel/nv-9d1': true },
  });
  const rows = ['beadcause/bc-mine', 'beadcause/bc-orphan', 'novel/nv-9d1', 'beadcause/bc-theirs'].map((key) => ({
    key,
    workspace: key.split('/')[0],
    id: key.split('/')[1],
  }));
  assert.deepEqual(
    assignedToMe(rows).map((r) => r.key),
    ['beadcause/bc-mine', 'beadcause/bc-orphan', 'novel/nv-9d1']
  );
});

await check('the server fills `ownerless` for rows under roots with no owner label on the way up', () => {
  assert.match(SERVER, /const ownerless = \{\};/);
  assert.match(SERVER, /ownerless\[r\.key\] = true/);
  assert.match(SERVER, /!line\.some\(\(id\) => ownersOf\(beads\.get\(id\)\?\.labels\)\.length\)/);
  assert.match(SERVER, /return \{ roots: cards, startable, under, unhomed, assigned, ownerless,/);
});

await check('the badge and the list read the same narrowed rows', () => {
  // `surveyKinds(forPills, …)` is the badge; `visible` is built from `inBoard`, which is
  // `forPills` on every view but Work's board. If either stops reading `forPills`, the
  // two numbers can disagree again.
  assert.match(APP, /const surveyed = surveyKinds\(forPills, cards\);/);
  assert.match(APP, /const inBoard = beadPicked\(\) \|\| !boardHere \? forPills : underOwnedRoots\(inRepo\);/);
});

console.log('wiring');

await check('the routes: /api/sweep closes or hands back, /api/dismiss takes until', () => {
  assert.match(SERVER, /p === '\/api\/sweep' && req\.method === 'POST'/);
  assert.match(SERVER, /until = deferDate\(body\.until\)/);
  assert.match(SERVER, /setAside\(ws, body\.id, \{ note, until \}\)/);
  assert.match(SERVER, /if \(dueBack\(rec\)\) \{/);
  assert.match(SERVER, /bd\.commission\(ws, body\.id, shapeNote\(/);
  const ops = read('docs/operations.md');
  assert.match(ops, /\| POST \| `\/api\/sweep` \|/);
  assert.match(ops, /`\{workspace, id, reason\?, until\?\}`/);
});

await check('the page loads it, the shell caches it, and the rail draws it', () => {
  const html = read('public/index.html');
  const at = html.indexOf('<script src="/inboxsweep.js"></script>');
  assert.ok(at > 0, 'index.html loads inboxsweep.js');
  assert.ok(at < html.indexOf('<script src="/app.js"></script>'), 'before app.js');
  assert.match(read('public/sw.js'), /'\/inboxsweep\.js',/);
  assert.match(APP, /\.\.\.sweepSection\(beads\),/);
  assert.match(APP, /if \(act\?\.startsWith\('sw-'\)\) \{/);
  assert.match(APP, /route: '\/api\/sweep'/);
  assert.match(APP, /route: '\/api\/dismiss'/);
});

console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
