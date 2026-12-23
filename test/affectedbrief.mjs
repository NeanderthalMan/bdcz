#!/usr/bin/env node
//
// The worker brief's `b7e-affected` line (bc-xl7n.404, review bc-68fsh c1): it must name
// the `--dir <worktree>` form, and only reach a checkout the command can read.
//
//   npm test
//   node test/affectedbrief.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const session = await import(path.join(ROOT, 'lib', 'session.js'));

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message}`);
  }
};

const bead = { id: 'bc-t1', title: 'a thing', description: 'do it', labels: [] };
const brief = (opts) => session.workPromptFor('beadcause', bead, 1, null, 'Owner', opts);

check('the line names b7e-affected with --dir <worktree>, never bare', () => {
  assert.match(session.AFFECTED_LINE, /`b7e-affected --dir <worktree> <file>`/);
  assert.doesNotMatch(session.AFFECTED_LINE, /`b7e-affected <file>`/);
});

check('a brief given affected: true carries the line', () => {
  assert.ok(brief({ affected: true }).includes(session.AFFECTED_LINE));
});

check('a brief without it does not mention b7e-affected at all', () => {
  assert.doesNotMatch(brief({}), /b7e-affected/);
});

check('the door that opens a work session passes affectedReadable(dir) through', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'session.js'), 'utf8');
  assert.match(src, /affected: affectedReadable\(dir\)/);
});

check('this checkout is one the command can read', () => {
  assert.equal(session.affectedReadable(ROOT), true);
});

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-affectedbrief-test-'));
try {
  fs.writeFileSync(path.join(tmp, 'README.md'), 'not beadcause\n');
  check('a repo with no suites is not — the line would only ever exit 1 there', () => {
    assert.equal(session.affectedReadable(tmp), false);
  });
  check('no directory, or one that does not exist, is not', () => {
    assert.equal(session.affectedReadable(null), false);
    assert.equal(session.affectedReadable(path.join(tmp, 'nope')), false);
  });
} finally {
  removeTreeSync(tmp);
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
