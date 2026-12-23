#!/usr/bin/env node
/**
 * A plan waiting for endorsement shows in the Inbox with Endorse and Decline — bc-ar647.3.
 *
 *     npm test
 *     node test/planinbox.mjs
 *
 * test/plangate.mjs owns the record, the gate and the two acts (`endorsePlan`,
 * `declinePlan`). This is the page's half:
 *
 * 1. **The card draws the plan and its three buttons.** `planCardHtml` and the helpers it
 *    borrows are lifted out of public/app.js and run over a row, the way test/jirarow.mjs
 *    runs the ticket row — the epic's title, the one-line summary, and Endorse / Decline /
 *    Open plan carrying the workspace, epic and revision the acts need.
 * 2. **It counts.** A plan row is a Questions row, and `inHome` — the test the Inbox pill
 *    sums by and the space picker's `(N)` counts by — says yes to it.
 * 3. **It goes, and comes back for a new revision.** `planRows` drops a plan answered from
 *    this page by its revision, so a revised plan is a row again.
 * 4. **The wiring a refactor would drop silently**: the payload field is adopted, the rows
 *    join the list, and the server builds the field off the advocates' survey.
 *
 * No `bd`, no network, no browser.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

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
const FILTER = read('public/inboxfilter.js');
const SERVER = read('lib/server.js');

/** test/jirarow.mjs's `lift`: one declaration out of the IIFE, by balanced brackets. */
function lift(src, opener) {
  const at = src.indexOf(opener);
  assert.notEqual(at, -1, `public/app.js no longer declares \`${opener}\``);
  if (opener.startsWith('function')) {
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
  let depth = 0;
  for (let i = at; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{' || c === '(' || c === '[') depth += 1;
    else if (c === '}' || c === ')' || c === ']') depth -= 1;
    else if (c === ';' && depth === 0) return src.slice(at, i + 1);
  }
  throw new Error(`no statement end after ${opener}`);
}

/** One plan as `plansWaitingRows` in lib/server.js hands it to the page. */
const PLAN = {
  workspace: 'beadcause',
  space: 'Personal',
  epic: 'bc-ar647',
  title: 'An effort’s plan can be seen & endorsed',
  revision: 'abcdef012345',
  groups: 3,
  prs: 4,
  repos: ['beadcause'],
  beads: ['bc-ar647.2', 'bc-ar647.3'],
  pending: ['one', 'two', 'three'],
};

/** One held bead as `/api/unendorsed` hands it to the page (lib/endorsequeue.js `toRow`). */
const HELD = {
  key: 'beadcause/bc-x1',
  workspace: 'beadcause',
  id: 'bc-x1',
  title: 'Fix the <thing> & more',
  type: 'task',
  priority: 2,
  held: true,
  description: '## Why\nBecause **it** is broken.\n```beadfiles\npublic/app.js\n```',
  from: { id: 'bc-ip8t0.7' },
  questions: [],
};

function room({ plans = [PLAN], answered = [], armed = [], beads = [HELD], reasons, typed = {}, picked = {}, space = 'all' } = {}) {
  const window = reasons === undefined ? {} : { beadcause: { reasons } };
  const ctx = vm.createContext({ String, Number, Array, Set, Map, Boolean, encodeURIComponent, window });
  Object.assign(ctx, {
    state: { plans, spaces: [{ name: 'Personal', workspaces: ['beadcause'] }], space, workspace: 'all' },
    held: { beads },
    answeredPlans: new Set(answered),
    answeredHeld: new Set(),
    verdictBusy: new Set(),
    verdictSaid: new Map(),
    verdictArmed: new Set(armed),
    verdictReason: new Map(Object.entries(typed)),
    verdictPicked: new Map(Object.entries(picked)),
  });
  vm.runInContext(
    [
      lift(APP, 'const esc = ('),
      lift(APP, 'const cardId = ('),
      lift(APP, 'const spaceForWorkspace = ('),
      lift(APP, 'function sharedReasons()'),
      lift(APP, 'function declineReason(key)'),
      lift(APP, 'function verdictOptionsHtml(o)'),
      lift(APP, 'const planAnswerKey = ('),
      lift(APP, 'const planRows = ('),
      lift(APP, 'function planSummaryLine(p)'),
      lift(APP, 'function menuHtml(key)'),
      lift(APP, 'function kebabHtml(key'),
      lift(APP, 'function planCardHtml(q)'),
      lift(APP, 'const heldHere = ('),
      lift(APP, 'const heldRows = ('),
      lift(APP, 'const heldExcerpt = ('),
      lift(APP, 'function heldCardHtml(q)'),
      'globalThis.api = { planRows, planCardHtml, planSummaryLine, heldRows, heldCardHtml, declineReason };',
    ].join('\n'),
    ctx
  );
  return ctx.api;
}

console.log('\nthe card');

await check('it draws the epic, the summary, and Endorse / Decline / Open plan', () => {
  const { planRows, planCardHtml } = room();
  const rows = planRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'plan:beadcause/bc-ar647', 'namespaced, so it cannot collide with the epic’s own key');
  assert.equal(rows[0].space, 'Personal', 'and it carries its space, or a picked space would hide it');
  const html = planCardHtml(rows[0]);
  assert.match(html, /An effort’s plan can be seen &amp; endorsed/, 'the title, escaped');
  assert.match(html, /3 groups · 4 PRs · beadcause/);
  for (const act of ['plan-endorse', 'plan-decline', 'plan-open']) {
    assert.match(html, new RegExp(`data-act="${act}"[^>]*data-ws="beadcause" data-epic="bc-ar647" data-rev="abcdef012345"`), act);
  }
  assert.doesNotMatch(html, /data-act="toggle"/, 'no bead question behind it to expand');
});

await check('a revision that changed some groups says how many', () => {
  const { planRows, planCardHtml } = room({ plans: [{ ...PLAN, pending: ['two'] }] });
  assert.match(planCardHtml(planRows()[0]), /1 of its groups changed since you endorsed it/);
});

await check('Decline asks for a reason, and cannot send without one', () => {
  const idle = room();
  assert.doesNotMatch(idle.planCardHtml(idle.planRows()[0]), /data-role="verdict-reason"/);
  const { planRows, planCardHtml } = room({ armed: ['plan:beadcause/bc-ar647'] });
  const html = planCardHtml(planRows()[0]);
  assert.match(html, /data-role="verdict-reason"/);
  assert.match(html, /data-act="plan-decline"[^>]*disabled/, 'empty reason: the send is disabled');
  assert.match(APP, /body: JSON\.stringify\(decline \? \{ workspace: ws, epic, revision, reason, reasonCode: why\.code \}/, 'the reason is sent');
});

await check('the summary reads well at the edges', () => {
  const { planSummaryLine } = room();
  assert.equal(planSummaryLine({ groups: 1, prs: 1, repos: ['a'] }), '1 group · 1 PR · a');
  assert.equal(planSummaryLine({ groups: 2, prs: 3, repos: ['a', 'b', 'c'] }), '2 groups · 3 PRs · 3 repos');
  assert.equal(planSummaryLine({ groups: 2, prs: null, repos: [] }), '2 groups', 'an older daemon without counts');
});

console.log('\nheld beads, the same decision (bc-ip8t0.7)');

await check('a held bead is a card with Endorse, Decline and a way to read it in full', () => {
  const { heldRows, heldCardHtml } = room();
  const rows = heldRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'held:beadcause/bc-x1', 'namespaced, so it cannot collide with the bead’s own key');
  const html = heldCardHtml(rows[0]);
  assert.match(html, /Fix the &lt;thing&gt; &amp; more/, 'the title, escaped');
  assert.match(html, /task · P2 · from bc-ip8t0\.7/);
  assert.match(html, /Because it is broken\./, 'the description, as plain text');
  assert.doesNotMatch(html, /beadfiles/, 'without the fenced blocks');
  for (const act of ['held-endorse', 'held-decline']) {
    assert.match(html, new RegExp(`data-act="${act}"[^>]*data-ws="beadcause" data-id="bc-x1"`), act);
  }
  assert.match(html, /href="\/endorse\?bead=beadcause%2Fbc-x1"/, '/endorse stays the way to the rest');
});

await check('it looks and behaves like the plan card: same classes, same option order, same arming', () => {
  const shape = (html) => [...html.matchAll(/class="(option[^"]*)"/g)].map((m) => m[1]);
  const plan = room().planCardHtml(room().planRows()[0]);
  const bead = room().heldCardHtml(room().heldRows()[0]);
  assert.deepEqual(shape(bead), shape(plan));
  assert.match(bead, /class="card plan-card verdict-card held-card"/);
  assert.match(plan, /class="card plan-card verdict-card"/);
  const armedPlan = room({ armed: ['plan:beadcause/bc-ar647'] }).planCardHtml(room().planRows()[0]);
  const armedBead = room({ armed: ['held:beadcause/bc-x1'] }).heldCardHtml(room().heldRows()[0]);
  assert.deepEqual(shape(armedBead), shape(armedPlan));
  assert.match(armedBead, /data-act="held-decline"[^>]*disabled/, 'empty reason: the send is disabled');
  assert.match(armedBead, /data-act="verdict-decline-cancel"/);
});

await check('an open question naming the bead is on the card', () => {
  const { heldRows, heldCardHtml } = room({ beads: [{ ...HELD, questions: [{ id: 'bc-q' }] }] });
  assert.match(heldCardHtml(heldRows()[0]), /⚑ 1 open question names this bead/);
});

await check('the held rows follow the picked space, and drop what was answered or released', () => {
  assert.equal(room({ space: 'Work' }).heldRows().length, 0);
  assert.equal(room({ space: 'Personal' }).heldRows().length, 1);
  assert.equal(room({ beads: [{ ...HELD, held: false }] }).heldRows().length, 0);
});

await check('without a shared reason list, Decline takes the typed reason and needs one', () => {
  const key = 'held:beadcause/bc-x1';
  assert.equal(room().declineReason(key), null);
  assert.equal(room({ typed: { [key]: '   ' } }).declineReason(key), null);
  assert.equal(room({ typed: { [key]: 'dupe of bc-y' } }).declineReason(key).text, 'dupe of bc-y');
  assert.doesNotMatch(room({ armed: [key] }).heldCardHtml(room().heldRows()[0]), /verdict-reason-pick/, 'no chips');
});

await check('with the shared reason list, Decline asks for one of its reasons', () => {
  const key = 'held:beadcause/bc-x1';
  const reasons = [{ id: 'scope', label: 'Scope' }, 'Duplicate'];
  const armed = room({ armed: [key], reasons });
  const html = armed.heldCardHtml(armed.heldRows()[0]);
  assert.match(html, /data-act="verdict-reason-pick"[^>]*data-reason="scope"[^>]*>Scope</);
  assert.match(html, /data-reason="Duplicate"/, 'a plain string is its own id and label');
  assert.match(html, /data-act="held-decline"[^>]*disabled/, 'typing alone is not a reason from the list');
  assert.equal(room({ reasons, typed: { [key]: 'words' } }).declineReason(key), null);
  assert.deepEqual({ ...room({ reasons, picked: { [key]: 'scope' } }).declineReason(key) }, { text: 'Scope', code: 'scope' });
  assert.deepEqual(
    { ...room({ reasons, picked: { [key]: 'scope' }, typed: { [key]: 'too wide' } }).declineReason(key) },
    { text: 'Scope — too wide', code: 'scope' }
  );
  assert.deepEqual({ ...room({ reasons: { list: () => ['Stale'] }, picked: { [key]: 'Stale' } }).declineReason(key) }, { text: 'Stale', code: 'Stale' });
  assert.equal(room({ reasons: 'nonsense', typed: { [key]: 'x' } }).declineReason(key).text, 'x', 'a malformed list is no list');
});

await check('the held verdicts post to the endorsement queue’s routes, and the section is on the rail', () => {
  assert.match(APP, /api\(decline \? '\/api\/bead\/revoke' : '\/api\/bead\/endorse'/);
  assert.match(APP, /\{ workspace: ws, ids: \[id\], reason: why\.text, reasonCode: why\.code \}/);
  assert.match(APP, /\{ id: '@held', label: 'Held for you', rows: view === 'home' \? heldRows\(\) : \[\], draw: heldCardHtml \}/);
});

console.log('\ngoing and coming back');

await check('a plan answered here leaves the list — for that revision only', () => {
  const key = 'beadcause/bc-ar647@abcdef012345';
  assert.deepEqual(room({ answered: [key] }).planRows(), []);
  const revised = room({ plans: [{ ...PLAN, revision: '999999999999' }], answered: [key] }).planRows();
  assert.equal(revised.length, 1, 'a new revision is a new card');
});

console.log('\nit counts');

await check('a plan row is a Questions row, and the Inbox pill counts it', () => {
  const window = { location: { search: '' } };
  const ctx = vm.createContext({ window });
  vm.runInContext(FILTER, ctx, { filename: 'inboxfilter.js' });
  const f = ctx.window.beadcause.inboxFilter;
  const row = room().planRows()[0];
  const kinds = Array.from(f.KINDS).filter((k) => typeof k.test === 'function' && k.test(row));
  assert.deepEqual(kinds.map((k) => k.id), ['question']);
  assert.equal(f.inHome(row), true, 'inHome is what the pill and the space picker’s (N) sum by');
});

console.log('\nthe wiring');

await check('the payload field is adopted, the rows join the list, and the board does not filter them out', () => {
  assert.match(APP, /if \(Array\.isArray\(data\.plans\)\) \{\s*state\.plans = data\.plans;/);
  assert.match(APP, /\.\.\.jiraRows\(\),\s*\.\.\.planRows\(\),\s*\]/);
  assert.match(APP, /if \(q\.planWaiting\) return true;/, 'assignedToMe keeps it');
  assert.match(APP, /\{ id: '@plans', label: 'Plans waiting for you', rows: plans, draw: planCardHtml \}/);
});

await check('the server builds `plans` off the advocates’ survey, account-scoped, minus declined', () => {
  assert.match(SERVER, /plans: plansWaitingRows\(\)\.filter\(mine\),/);
  const fn = lift(SERVER, 'function plansWaitingRows()');
  assert.match(fn, /advocates\?\.snapshot\?\.\(\)/);
  assert.match(fn, /if \(w\.declined\) continue;/);
});

await check('the home card’s “plan waiting for you” tag skips a declined revision too', () => {
  assert.match(SERVER, /if \(w\?\.epic && !w\.declined\) waitingPlans\.set\(/);
});

console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
