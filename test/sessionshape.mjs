/**
 * lib/session.js keeps its two append-magnets sorted — bc-xl7n.427.
 *
 *     node test/sessionshape.mjs
 *
 * The file conflicted in four merges in a month, and every one of them was two branches
 * appending to the end of the same list: the import block (a1fad442e, a4e5ecc35) or the
 * options of `launch()` (eb5363725, 2b773f0ec). Sorted, independent additions land in
 * different places and merge cleanly. This reads the file as text and fails when an
 * addition went on the end instead of in its place, so the shape is not quietly undone.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(HERE, '..', 'lib', 'session.js'), 'utf8');
const lower = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());
const isSorted = (xs) => xs.every((x, i) => i === 0 || lower(xs[i - 1], x) <= 0);

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
};

// Every top-level import statement, with its specifier and the raw text between braces.
const imports = [...src.matchAll(/^import ([^;]*?) from '([^']+)';$/gms)].map((m) => ({
  clause: m[1],
  from: m[2],
}));

check('the import block is found', () => {
  assert.ok(imports.length > 40, `only ${imports.length} imports parsed`);
});

check('imports: node: modules first, then sorted by path, one statement per module', () => {
  const froms = imports.map((i) => i.from);
  const firstLocal = froms.findIndex((f) => !f.startsWith('node:'));
  assert.ok(froms.slice(firstLocal).every((f) => !f.startsWith('node:')), 'a node: import comes after a local one');
  assert.deepEqual(froms.slice(0, firstLocal), [...froms.slice(0, firstLocal)].sort(lower), 'node: imports out of order');
  const locals = froms.slice(firstLocal);
  const misplaced = locals.filter((f, i) => i > 0 && lower(locals[i - 1], f) > 0);
  assert.deepEqual(misplaced, [], 'local imports out of path order — add a module at its sorted place, not at the end');
  assert.equal(new Set(froms).size, froms.length, 'a module is imported twice — add the binding to its existing statement');
});

check('imports: named bindings sorted, one per line when there are several', () => {
  for (const { clause, from } of imports) {
    const m = clause.match(/^\{([^}]*)\}$/s);
    if (!m) continue;
    const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    assert.ok(isSorted(names), `bindings from ${from} are not sorted: ${names.join(', ')}`);
    if (names.length > 1) {
      assert.ok(clause.startsWith('{\n'), `bindings from ${from} share a line — put each on its own`);
      assert.equal(m[1].split('\n').filter((l) => l.trim()).length, names.length, `bindings from ${from} share a line`);
    }
  }
});

check("launch(): options sorted by name, one per line", () => {
  const m = src.match(/^async function launch\(\n {2}cfg,\n {2}dir,\n {2}prompt,\n {2}tabTitle,\n {2}\{\n([\s\S]*?)\n {2}\} = \{\}\n\) \{/m);
  assert.ok(m, 'launch() signature not found — if it was reshaped on purpose, update this test with it');
  const lines = m[1].split('\n').filter((l) => !l.trim().startsWith('//'));
  const names = lines.map((l) => {
    const n = l.match(/^ {4}(\w+) = .*,$/);
    assert.ok(n, `not one option per line: ${JSON.stringify(l)}`);
    return n[1];
  });
  assert.ok(names.length >= 10, `only ${names.length} options parsed`);
  assert.ok(isSorted(names), `launch() options out of order — add a new one at its sorted place: ${names.join(', ')}`);
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
