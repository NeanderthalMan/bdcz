#!/usr/bin/env node
/**
 * The editing convention that keeps lib/server.js from conflicting — bc-xl7n.268.
 *
 *     npm test
 *     node test/serverimports.mjs
 *
 * Nearly every merge conflict lib/server.js has had was two branches each appending a
 * line at the same tail: the end of the import block, the end of the self-clocked sweeps
 * built in createApp, the end of the object it returns, the end of the poll cycle. The
 * cure is lists with no tail to append to — sorted — and that only lasts while every
 * branch keeps them sorted. This is the check that says so when one does not, naming the
 * line, rather than leaving the next conflict to say it.
 *
 * Read as source: the property is the order lines are written in.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAEMON_FILES, daemonSource } from './helpers/daemonsource.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (name) => path.join(ROOT, 'lib', name);

let ran = 0;
let failures = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${err.message.split('\n').join('\n       ')}`);
  }
}

/** The module specifier of every top-level import statement, in file order. */
function importSpecifiers(src) {
  return [...src.matchAll(/^import\b[\s\S]*?'([^']+)';$/gm)].map((m) => m[1]);
}

const builtinsFirst = (spec) => `${spec.startsWith('node:') ? 0 : 1}${spec}`;

function assertSorted(specs, file) {
  for (let i = 1; i < specs.length; i += 1) {
    if (builtinsFirst(specs[i - 1]) > builtinsFirst(specs[i])) {
      assert.fail(
        `${file}: import of '${specs[i]}' comes after '${specs[i - 1]}'. Import statements are ` +
          `sorted by path (node: built-ins first) so that two branches adding one each land in ` +
          `different places — move it up to its sorted place. See the header of ${file}.`
      );
    }
  }
}

// lib/server.js and every module split out of it (bc-xhswd) keep the same convention.
for (const file of DAEMON_FILES) {
  await check(`${file} import statements are sorted by path`, () => {
    const specs = importSpecifiers(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    assert.ok(specs.length > 10, `read ${specs.length} imports — the pattern stopped matching`);
    assertSorted(specs, file);
  });

  await check(`${file} multi-name imports stay one name per line`, () => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const folded = src
      .split('\n')
      .filter((l) => /^import \{[^}]*,[^}]*\} from /.test(l));
    assert.deepEqual(folded, [], 'an import naming several bindings on one line — unfold it, one name per line');
  });
}

await check('lib/detachedsweeps.js imports and SWEEPS are sorted', async () => {
  const src = fs.readFileSync(LIB('detachedsweeps.js'), 'utf8');
  assertSorted(importSpecifiers(src), 'lib/detachedsweeps.js');
  const { SWEEPS, DEPS } = await import(LIB('detachedsweeps.js'));
  const keys = SWEEPS.map((s) => s.key);
  assert.deepEqual(keys, [...keys].sort(), 'SWEEPS is sorted by key');
  assert.deepEqual([...DEPS], [...DEPS].sort(), 'DEPS is sorted');
  assert.equal(new Set(keys).size, keys.length, 'no key twice');
  for (const s of SWEEPS) {
    assert.equal(typeof s.create, 'function', `${s.key}: create is a function`);
    assert.ok(s.tag && s.label, `${s.key}: has a tag and a label`);
  }
});

await check('the daemon builds no self-clocked sweep by hand that the registry builds', async () => {
  const src = daemonSource();
  const { SWEEPS } = await import(LIB('detachedsweeps.js'));
  for (const s of SWEEPS) {
    assert.ok(!src.includes(`${s.create.name}(`), `${s.create.name} is called in the daemon — it is built by lib/detachedsweeps.js`);
    assert.ok(!src.includes(`app.${s.key}?.sweep`), `app.${s.key} is kicked by hand in the daemon — kickDetachedSweeps does that`);
  }
});

console.log(`\n${ran - failures}/${ran} checks passed\n`);
process.exit(failures ? 1 : 0);
