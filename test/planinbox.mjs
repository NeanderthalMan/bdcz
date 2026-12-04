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

function room({ plans = [PLAN], answered = [], armed = [] } = {}) {
  const ctx = vm.createContext({ String, Number, Array, Set, Map, Boolean, encodeURIComponent });
  Object.assign(ctx, {
    state: { plans, spaces: [] },
    answeredPlans: new Set(answered),
    planBusy: new Set(),
    planSaid: new Map(),
    planArmed: new Set(armed),
    planReason: new Map(),
  });
  vm.runInContext(
    [
      lift(APP, 'const esc = ('),
      lift(APP, 'const cardId = ('),
      lift(APP, 'const spaceForWorkspace = ('),
      lift(APP, 'const planAnswerKey = ('),
      lift(APP, 'const planRows = ('),
      lift(APP, 'function planSummaryLine(p)'),
      lift(APP, 'function planCardHtml(q)'),
      'globalThis.api = { planRows, planCardHtml, planSummaryLine };',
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
  assert.doesNotMatch(idle.planCardHtml(idle.planRows()[0]), /data-role="plan-reason"/);
  const { planRows, planCardHtml } = room({ armed: ['plan:beadcause/bc-ar647'] });
  const html = planCardHtml(planRows()[0]);
  assert.match(html, /data-role="plan-reason"/);
  assert.match(html, /data-act="plan-decline"[^>]*disabled/, 'empty reason: the send is disabled');
  assert.match(APP, /body: JSON\.stringify\(decline \? \{ workspace: ws, epic, revision, reason \}/, 'the reason is sent');
});

await check('the summary reads well at the edges', () => {
  const { planSummaryLine } = room();
  assert.equal(planSummaryLine({ groups: 1, prs: 1, repos: ['a'] }), '1 group · 1 PR · a');
  assert.equal(planSummaryLine({ groups: 2, prs: 3, repos: ['a', 'b', 'c'] }), '2 groups · 3 PRs · 3 repos');
  assert.equal(planSummaryLine({ groups: 2, prs: null, repos: [] }), '2 groups', 'an older daemon without counts');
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
