#!/usr/bin/env node
/**
 * A PR act refused because the PR has left the board must not file a P0 (bc-xl7n.300).
 *
 * actOnPr's gone-card toast used to pass `true` for every failure, which files a P0 via
 * public/report.js. A 404/409 from the PR act routes is the board declining, not a bug:
 * it must toast 'refused' (red, files nothing). 400s, 5xx and network failures stay `true`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

const at = APP.indexOf('function prSaidToastKind(');
assert.ok(at > 0, 'prSaidToastKind exists');
let depth = 0, i = APP.indexOf('{', at);
for (; i < APP.length; i++) {
  if (APP[i] === '{') depth++;
  else if (APP[i] === '}' && --depth === 0) break;
}
const kind = vm.runInNewContext(`(${APP.slice(at, i + 1)})`);

let failures = 0;
function check(name, fn) {
  try { fn(); console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  catch (e) { failures++; console.log(`  \x1b[31m✗\x1b[0m ${name}\n    ${e.message}`); }
}
const bad = (status) => ({ kind: 'bad', text: 'x', status });

check('404 is refused, files nothing', () => assert.equal(kind(bad(404)), 'refused'));
check('409 is refused, files nothing', () => assert.equal(kind(bad(409)), 'refused'));
check('500 stays a filed failure', () => assert.equal(kind(bad(500)), true));
check('502 stays a filed failure', () => assert.equal(kind(bad(502)), true));
check('400 stays a filed failure', () => assert.equal(kind(bad(400)), true));
check('network failure (no status) stays a filed failure', () => assert.equal(kind(bad(undefined)), true));
check('an ok note is not bad', () => assert.equal(kind({ kind: 'ok', text: 'x' }), false));
check('actOnPr keeps the status and uses the classifier', () => {
  assert.match(APP, /status: err\.status/);
  assert.match(APP, /toast\(note\.text, prSaidToastKind\(note\)\)/);
});

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
