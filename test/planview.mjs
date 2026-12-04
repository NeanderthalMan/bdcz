#!/usr/bin/env node
/**
 * The plan view's read model — bc-ar647.2.
 *
 * lib/planview.js over hand-built threads and rows, no tracker: stages from `blocks` edges,
 * the four progress steps, the merge-bead a delivered bead is parked behind, endorsement
 * through bc-ar647.1's comments, the revision diff, the optional `why:` lib/plan.js now
 * keeps, and `readPlanView` asking bd for exactly the three things it needs. Then the two
 * client files are loaded far enough to see that they define what their callers reach for.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (f) => path.join(ROOT, 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-planview-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { planView, planDiff, stagesOf, plansFrom, readPlanView, PROGRESS } = await import(LIB('planview.js'));
const { formatPlan, validatePlan, formatEndorsement, MAX_WHY_CHARS } = await import(LIB('plan.js'));
const { dispatchLabel } = await import(LIB('advocate.js'));
const { MERGE_LABEL } = await import(LIB('mergebead.js'));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n    ${String(err?.stack || err).split('\n').slice(0, 6).join('\n    ')}`);
  }
}

const EPIC = 'zz-e1';
const group = (name, beads, extra = {}) => ({ name, beads, prs: [{ repo: 'beadcause', title: `${name} PR` }], prompt: `Do ${name}.`, ...extra });
const PLAN = {
  epic: EPIC,
  why: 'The read side first, because the write side draws on it.',
  groups: [group('read', ['zz-e1.1']), group('write', ['zz-e1.2', 'zz-e1.3'], { files: ['lib/x.js'] }), group('docs', ['zz-e1.4'])],
};
const comment = (text, at = '2026-11-28T10:00:00Z') => ({ text, created_at: at, author: 'planner' });
const row = (id, extra = {}) => ({ id, title: `title ${id}`, status: 'open', labels: [], dependencies: [], ...extra });
const blocks = (id, on) => ({ issue_id: id, depends_on_id: on, type: 'blocks' });
const mergeRow = (id, bead, number, status = 'open') => ({
  id,
  status,
  labels: [MERGE_LABEL],
  description: `\`\`\`beadpr\nbead: ${bead}\nrepo: NeanderthalMan/beadcause\nnumber: ${number}\nurl: https://github.com/NeanderthalMan/beadcause/pull/${number}\nbranch: b\n\`\`\``,
});

console.log('planview');

await check('stages come from blocks edges between groups; unordered groups share a stage', () => {
  const deps = new Map([['zz-e1.2', ['zz-e1.1']], ['zz-e1.4', ['zz-e1.3']]]);
  const { stage, after } = stagesOf(PLAN.groups, deps);
  assert.deepEqual(stage, [0, 1, 2]);
  assert.deepEqual(after, [[], [0], [1]]);
  assert.deepEqual(stagesOf(PLAN.groups, new Map()).stage, [0, 0, 0]);
});

await check('a cycle does not hang and still places every group', () => {
  const deps = new Map([['zz-e1.1', ['zz-e1.2']], ['zz-e1.2', ['zz-e1.1']]]);
  const { stage } = stagesOf(PLAN.groups, deps);
  assert.equal(stage.length, 3);
  assert.ok(stage.every((s) => Number.isInteger(s)));
});

await check('progress: planned, dispatched by label or in_progress, pr off an open merge-bead, merged when all closed', () => {
  const v = planView({
    epic: EPIC,
    comments: [comment(formatPlan(PLAN))],
    rows: [
      row('zz-e1.1', { status: 'closed' }),
      row('zz-e1.2', { labels: [dispatchLabel('write')], dependencies: [blocks('zz-e1.2', 'zz-m9')] }),
      row('zz-e1.3'),
      row('zz-e1.4', { status: 'in_progress' }),
    ],
    deps: [mergeRow('zz-m9', 'zz-e1.2', 481)],
  });
  assert.deepEqual(
    v.groups.map((g) => g.progress),
    ['merged', 'pr', 'dispatched']
  );
  assert.deepEqual(PROGRESS, ['planned', 'dispatched', 'pr', 'merged']);
  const w = v.groups[1];
  assert.equal(w.pulls.length, 1);
  assert.equal(w.pulls[0].number, 481);
  assert.equal(w.pulls[0].state, 'open');
  assert.match(w.pulls[0].url, /pull\/481$/);
  assert.equal(w.done, 0);
  assert.deepEqual(w.files, ['lib/x.js']);
  assert.equal(v.groups[0].done, 1);
});

await check('a group nothing has touched is planned; a bead the tracker lost is unknown, not open', () => {
  const v = planView({ epic: EPIC, comments: [comment(formatPlan(PLAN))], rows: [row('zz-e1.1')] });
  assert.equal(v.groups[0].progress, 'planned');
  assert.equal(v.groups[1].beads[0].status, null);
  assert.equal(v.groups[1].progress, 'planned');
});

await check('header: totals, why, and endorsement waiting → partly → endorsed through the comments', () => {
  const base = [comment(formatPlan(PLAN))];
  let v = planView({ epic: EPIC, comments: base, gated: true });
  assert.deepEqual({ ...v.totals, repoNames: undefined }, { groups: 3, prs: 3, repos: 1, repoNames: undefined, beads: 4 });
  assert.equal(v.why, PLAN.why);
  assert.equal(v.endorsement, 'waiting');
  assert.equal(v.waiting, 3);
  assert.ok(v.revision && typeof v.revision === 'string');

  const one = formatEndorsement(PLAN, { by: 'me', groups: [PLAN.groups[0]] });
  v = planView({ epic: EPIC, comments: [...base, comment(one)], gated: true });
  assert.equal(v.endorsement, 'partly');
  assert.deepEqual(v.groups.map((g) => g.endorsed), [true, false, false]);

  const all = formatEndorsement(PLAN, { by: 'me' });
  v = planView({ epic: EPIC, comments: [...base, comment(all)], gated: true });
  assert.equal(v.endorsement, 'endorsed');

  v = planView({ epic: EPIC, comments: base, gated: false });
  assert.equal(v.endorsement, 'ungated');
});

await check('a revision is diffed against the plan comment before it, by group name', () => {
  const next = {
    epic: EPIC,
    groups: [PLAN.groups[0], { ...PLAN.groups[1], beads: ['zz-e1.2', 'zz-e1.5'], prompt: 'Changed.' }, group('tests', ['zz-e1.6'])],
  };
  const v = planView({ epic: EPIC, comments: [comment(formatPlan(PLAN)), comment('chatter'), comment(formatPlan(next), '2026-11-28T11:00:00Z')] });
  assert.equal(v.revisions, 2);
  assert.deepEqual(v.diff.added, ['tests']);
  assert.deepEqual(v.diff.removed, ['docs']);
  assert.equal(v.diff.changed.length, 1);
  assert.equal(v.diff.changed[0].name, 'write');
  assert.deepEqual(v.diff.changed[0].fields, ['beads', 'prompt']);
  assert.deepEqual(v.diff.changed[0].beadsIn, ['zz-e1.5']);
  assert.deepEqual(v.diff.changed[0].beadsOut, ['zz-e1.3']);
  assert.equal(v.diff.at, '2026-11-28T10:00:00Z');
  assert.equal(planDiff(PLAN, PLAN).same, true);
  assert.equal(planView({ epic: EPIC, comments: [comment(formatPlan(PLAN))] }).diff, null);
});

await check('no plan is no plan; a marker with junk behind it is unreadable, not absent', () => {
  assert.deepEqual(planView({ epic: EPIC, comments: [comment('hello')] }), { epic: EPIC, plan: null, unreadable: false });
  const junk = planView({ epic: EPIC, comments: [comment('<!-- beadcause:plan -->\n{nope')] });
  assert.equal(junk.plan, null);
  assert.equal(junk.unreadable, true);
  assert.equal(plansFrom([comment(formatPlan(PLAN))]).length, 1);
});

await check('validatePlan keeps an optional why:, caps it, and leaves it out of the plan when absent', () => {
  const kids = ['zz-e1.1'];
  const raw = { why: '  Because.  ', groups: [{ name: 'a', beads: ['zz-e1.1'], prs: ['beadcause'], prompt: 'p' }] };
  assert.equal(validatePlan(raw, { epic: EPIC, children: kids }).why, 'Because.');
  assert.equal('why' in validatePlan({ groups: raw.groups }, { epic: EPIC, children: kids }), false);
  assert.throws(() => validatePlan({ ...raw, why: 'x'.repeat(MAX_WHY_CHARS + 1) }, { epic: EPIC, children: kids }), /why/);
});

await check('readPlanView asks bd for the thread, the plan beads, then only what they depend on', async () => {
  const asked = [];
  const bd = {
    comments: async () => [comment(formatPlan(PLAN))],
    listIds: async (ws, ids) => {
      asked.push(ids);
      if (ids.includes('zz-e1.1')) return [row('zz-e1.1'), row('zz-e1.2', { dependencies: [blocks('zz-e1.2', 'zz-m9'), blocks('zz-e1.2', 'zz-e1.1')] })];
      return [mergeRow('zz-m9', 'zz-e1.2', 7, 'closed')];
    },
  };
  const v = await readPlanView(bd, { name: 'zz' }, EPIC, { gated: true });
  assert.deepEqual(asked, [['zz-e1.1', 'zz-e1.2', 'zz-e1.3', 'zz-e1.4'], ['zz-m9']]);
  assert.equal(v.groups[1].pulls[0].state, 'closed');
  assert.deepEqual(v.groups[1].after, ['read']);
  assert.deepEqual(v.stages, [[0, 2], [1]]);
});

await check('server: the route exists and the efforts route reads plansWaiting', () => {
  const src = fs.readFileSync(LIB('server.js'), 'utf8');
  assert.match(src, /p === '\/api\/plan\/view' && req\.method === 'GET'/);
  assert.match(src, /readPlanView\(bd, ws, epic, \{ gated \}\)/);
  assert.match(src, /a\?\.plansWaiting/);
});

await check('client: planview.js defines planView.open, and both callers reach for it optional-chained', () => {
  const win = { beadcause: {} };
  const ctx = { window: win, document: { createElement() {}, addEventListener() {}, body: {} }, localStorage: { getItem: () => '' }, fetch: async () => ({}), console };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'planview.js'), 'utf8'), ctx);
  assert.equal(typeof win.beadcause.planView?.open, 'function');
  const html = win.beadcause.planView.bodyHtml(
    planView({ epic: EPIC, comments: [comment(formatPlan(PLAN))], rows: [row('zz-e1.1', { title: '<b>x</b>' })], gated: true })
  );
  assert.match(html, /3 groups · 3 pull requests · 1 repo/);
  assert.match(html, /Waiting for you to endorse it/);
  assert.match(html, /<details class="pv-prompt">/);
  assert.ok(!html.includes('<b>x</b>'), 'bead titles are escaped');
  for (const f of ['efforts.js', 'app.js']) {
    assert.match(fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'), /window\.beadcause\?\.planView\?\.open\(/, f);
  }
  const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(index, /<script src="\/planview\.js"><\/script>/);
  assert.match(fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8'), /'\/planview\.js'/);
});

await cleanupTmp(tmp);
if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\nall good');
