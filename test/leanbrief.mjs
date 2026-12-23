#!/usr/bin/env node
/**
 * The worker brief carries the bead and not a manual — bc-ip8t0.13.
 *
 *     node test/leanbrief.mjs
 *
 * Measured before the change, the brief `workPromptFor` writes for a minimal bead in a
 * queue-and-ship repo was 528 lines and 5,504 words, about ten of them on doing the work
 * well, and it did not contain the bead's own description. This pins the other side:
 *
 * - the description and the acceptance criteria are in the brief, quoted, so a heading in
 *   them cannot restructure the page, and a bead with no acceptance says so;
 * - the brief stays under half its old size (a ratchet, not a target — raise it only with
 *   a reason that would survive being read in the diff);
 * - the CLAUDE.md pointer is conditional, because beadcause has none and a brief that
 *   sends a worker to read a file that does not exist sends it to a global one written
 *   for interactive sessions instead;
 * - a bead whose text names `public/` is pointed at the `ui-check` skill, and only that.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { workPromptFor, beadText, uiBrief } = await import(path.join(HERE, '..', 'lib', 'session.js'));

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

const PR = { repo: 'o/r', base: 'main', method: 'merge', autoMerge: true, autoShip: true, deliver: 'node /x/bin/deliver.js' };
const BEAD = {
  id: 'zz-1',
  title: 'Fix the default bucket',
  status: 'open',
  description: '## Why\nThe nightly export lands in staging.\n\nChange `src/nightly.js`.',
  acceptance_criteria: 'The default bucket is nightwatch-production and the test says so.',
};
const words = (s) => s.split(/\s+/).filter(Boolean).length;

console.log('\nthe brief carries the bead\n');

const brief = workPromptFor('demo', BEAD, 1, PR, 'Adam', { autoEndorse: true });

check('the description is in the brief, quoted line by line', () => {
  assert.match(brief, /^> ## Why$/m);
  assert.match(brief, /^> Change `src\/nightly\.js`\.$/m);
  assert.ok(!/^## Why$/m.test(brief), 'a heading in the description is never a heading of the brief');
});
check('and so is the acceptance, named as what done means', () => {
  assert.match(brief, /Done means — its acceptance criteria/);
  assert.match(brief, /^> The default bucket is nightwatch-production/m);
});
check('both come before Start:, so they are read before anything is done', () => {
  assert.ok(brief.indexOf('> The nightly export') < brief.indexOf('Start:'));
});
check('a bead with no acceptance is told to say what it took done to mean', () => {
  const t = beadText({ description: 'Do it.' });
  assert.match(t, /states no acceptance criteria/);
});
check('a bead with neither adds nothing at all', () => {
  assert.equal(beadText({ id: 'x' }), '');
});
check('a very long description is cut, and says where the rest is', () => {
  const t = beadText({ description: 'x'.repeat(10000), acceptance_criteria: 'ok' });
  assert.ok(t.length < 4000, `got ${t.length}`);
  assert.match(t, /b7e-context` prints the rest/);
});

console.log('\nit is under half its old size\n');

check('a minimal landing brief is at most 2,750 words (it was 5,504)', () => {
  const n = words(workPromptFor('demo', { id: 'zz-1', title: 'Fix the thing', status: 'open' }, 1, PR, 'Adam', { autoEndorse: true }));
  assert.ok(n <= 2750, `${n} words`);
});

// bc-xl7n.404 / review bc-68fsh c3: the b7e-affected line is in the budget it has to fit,
// so a trim that drops it to make room fails here rather than silently undoing that fix.
check('a minimal landing brief for a repo b7e-affected can read names it, with --dir, and stays in budget', () => {
  const t = workPromptFor('demo', { id: 'zz-1', title: 'Fix the thing', status: 'open' }, 1, PR, 'Adam', { autoEndorse: true, affected: true });
  assert.match(t, /`b7e-affected --dir <worktree> <file>`/);
  assert.ok(words(t) <= 2750, `${words(t)} words`);
});

// bc-xl7n.434.1: the held-filing variant is the longest of the four (its discovery
// paragraph runs longer than the auto-endorsed one), and nothing measured it.
check('so does the same brief where filed beads arrive unendorsed', () => {
  const t = workPromptFor('demo', { id: 'zz-1', title: 'Fix the thing', status: 'open' }, 1, PR, 'Adam', { autoEndorse: false, affected: true });
  assert.match(t, /arrives marked `unendorsed`/);
  assert.ok(words(t) <= 2750, `${words(t)} words`);
});

console.log('\nno pointer at a file that may not exist\n');

check('the CLAUDE.md line is conditional, and names b7e-context as what says whether there is one', () => {
  assert.ok(brief.includes("**If it has one, read this repo" + String.fromCharCode(39) + "s own CLAUDE.md before the first edit"));
  assert.match(brief, /`b7e-context` says whether it does/);
  assert.ok(!/the worktree your CLAUDE\.md asks for/.test(brief));
  assert.ok(!/^\*\*Then read this repo/m.test(brief), 'the unconditional pointer is gone');
});

console.log('\nui-check, where the bead touches public/\n');

check('a bead naming public/ is pointed at the ui-check skill', () => {
  const t = workPromptFor('demo', { ...BEAD, description: 'Change public/app.js so the pill wraps.' }, 1, PR, 'Adam');
  assert.match(t, /`ui-check`\s+skill/);
});
check('a bead that does not is not', () => {
  assert.ok(!/ui-check/.test(brief));
  assert.equal(uiBrief({ description: 'lib/public.js and republic/ are not it' }), '');
});
check('a claimed file under public/ counts too', () => {
  assert.notEqual(uiBrief({ title: 'x', filesBusy: { files: ['public/config.js'] } }), '');
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
