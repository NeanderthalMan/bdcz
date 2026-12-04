#!/usr/bin/env node
/**
 * Every command a shipped skill calls exists, and every command package.json names is a
 * real file (bc-rqxn7).
 *
 *     npm test
 *     node test/skillcommands.mjs
 *
 * /merge called `beadcause-merge` for months on a laptop where it was never on PATH; the
 * skill hid that with an absolute path to the author's own checkout. Shipped skills now
 * call the commands by name, and install puts every package.json "bin" entry on PATH
 * (lib/binshims.js). That only holds while two things stay true, and both break silently:
 *
 * 1. **A skill names only commands that exist.** Every `beadcause-*` or `b7e-*` word in any
 *    file under skills/ must be a package.json "bin" entry or a file in bin/. A renamed
 *    or deleted command otherwise fails only when somebody runs the skill.
 * 2. **Every "bin" entry points at a runnable file.** The shim `exec`s it: a `.js` one
 *    through `node`, anything else directly, so a non-`.js` target must be executable and
 *    every target must start with a `#!` line.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { binEntries } from '../lib/binshims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`);
  }
};

/**
 * The beadcause-* / b7e-* words in a text. A word inside a path or a file name
 * (`lib/b7e-foo.js`, `/tmp/beadcause-x/`) is not a command, so neighbours of `/`, `.`+word
 * and word characters on either side rule a match out.
 */
export function commandWords(text) {
  const re = /(?<![\w./-])((?:beadcause|b7e)-[a-z0-9][a-z0-9-]*[a-z0-9])(?![\w/-]|\.\w)/g;
  return [...new Set([...text.matchAll(re)].map((m) => m[1]))];
}

function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const entries = binEntries(ROOT);
const binNames = new Set(entries.map((e) => e.name));
const binFiles = new Set(fs.readdirSync(path.join(ROOT, 'bin')));

console.log('\nthe word scanner');

check('finds commands in prose, code fences and stderr prefixes, not in paths or file names', () => {
  const text = [
    '```bash',
    'beadcause-merge -n',
    '```',
    'a `beadcause-merge:` line on stderr; run b7e-gate.',
    'see lib/b7e-foo.js and /tmp/beadcause-xyz/ and bin/beadcause-top',
    'the beadcause-config.json file',
  ].join('\n');
  assert.deepEqual(commandWords(text).sort(), ['b7e-gate', 'beadcause-merge']);
});

console.log('\nskills/ — every command a skill names exists');

const skillFiles = filesUnder(path.join(ROOT, 'skills'));
check('there are shipped skills to scan, /merge among them', () => {
  assert.ok(skillFiles.some((f) => f.endsWith(path.join('skills', 'merge', 'SKILL.md'))));
});

const missing = [];
let seen = 0;
for (const file of skillFiles) {
  for (const word of commandWords(fs.readFileSync(file, 'utf8'))) {
    seen += 1;
    if (!binNames.has(word) && !binFiles.has(word)) missing.push(`${path.relative(ROOT, file)}: ${word}`);
  }
}
check(`every beadcause-* / b7e-* a skill names is a package.json bin entry or a file in bin/ (${seen} found)`, () => {
  assert.ok(seen > 0, 'no command found at all — the scanner is broken');
  assert.deepEqual(missing, [], `skills call commands that do not exist:\n${missing.join('\n')}`);
});

check('the commands /merge and /endorse depend on are package.json bin entries, so install puts them on PATH', () => {
  for (const name of ['beadcause-merge', 'beadcause-endorse', 'beadcause-file']) assert.ok(binNames.has(name), name);
});

check('no shipped skill points at one person\'s checkout', () => {
  const personal = skillFiles.filter((f) => /\/Users\/|~\/projects\/beadcause\/bin\//.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(personal.map((f) => path.relative(ROOT, f)), []);
});

console.log('\npackage.json "bin" — every entry is a runnable file');

check(`every one of the ${entries.length} entries points at a file that exists`, () => {
  const gone = entries.filter((e) => !fs.existsSync(e.file)).map((e) => `${e.name} → ${path.relative(ROOT, e.file)}`);
  assert.deepEqual(gone, []);
});

check('every entry starts with a #! line', () => {
  const bad = entries
    .filter((e) => fs.existsSync(e.file))
    .filter((e) => !fs.readFileSync(e.file, 'utf8').startsWith('#!'))
    .map((e) => e.name);
  assert.deepEqual(bad, []);
});

check('every non-.js entry is executable (the shim execs it directly)', () => {
  const bad = entries
    .filter((e) => fs.existsSync(e.file) && !/\.(c|m)?js$/.test(e.file))
    .filter((e) => !(fs.statSync(e.file).mode & 0o111))
    .map((e) => e.name);
  assert.deepEqual(bad, []);
});

if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mall passed\x1b[0m');
