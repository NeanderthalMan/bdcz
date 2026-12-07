#!/usr/bin/env node
//
// b7e-rules — what a workspace repo's own gates will demand of a file, read out of the
// gates themselves instead of out of `sed -n` slices of their source (bc-dgx7.174).
//
//   npm test
//   node test/b7erules.mjs
//
// Driven through the CLI against fabricated trees. Three fixture gates: one with a
// BANNED-style table and chapter-keyed assertions (and a sys.exit at the bottom, like
// every real gate), one whose rules live only in a docstring and fail() calls, and one that
// dies halfway — which must still hand over the table it built before dying.
// python3 is assumed present, the same assumption test/b7ecovers.mjs makes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';
import { pathNumbers, RULES_WRAPPER } from '../lib/rules.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, '..', 'bin', 'b7e-rules');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message}`);
  }
};

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-b7erules-test-'));
const cfgDir = path.join(tmp, '.config-beadcause');
fs.mkdirSync(cfgDir, { recursive: true });
const ENV = { ...process.env, BEADCAUSE_CONFIG_DIR: cfgDir };

const TABLE_GATE = `#!/usr/bin/env python3
"""Prose canon gate. Entry 91 bans modern kit; Entry 98 pins Ch. 7's builder."""
import os, re, sys
ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
BOOK = os.path.join(ROOT, "book")
chapter_prose = {int(f.split("_")[1].split(".")[0]): open(os.path.join(BOOK, f)).read()
                 for f in os.listdir(BOOK) if f.startswith("CHAPTER_")}

# (compiled pattern, what it means)
BANNED = [
    (re.compile(r"\\bslate\\s+chimed", re.I), "Entry 91: a slate that chimes is a smartphone"),
    (re.compile(r"\\bdata tablets?\\b"), "Entry 94: 'data' as a device adjective"),
]
ATHIRA_MALE = ["Athira did not look up. He"]
NIGHT_SIGHT = {
    8: (re.compile(r"star board"), re.compile(r"incised"), "Ch. 8: the star board is incised"),
}
fails = []
for n, text in chapter_prose.items():
    for pat, why in BANNED:
        if pat.search(text):
            fails.append("CHAPTER_%d %s" % (n, why))
# ---- Entry 98. Athira is named in Ch. 3 and 7
for n in (3, 7):
    if "Athira" not in chapter_prose.get(n, ""):
        fails.append("CHAPTER_%d Entry 98: Athira is absent" % n)
if fails:
    print("\\n".join(fails))
    sys.exit(1)
sys.exit(0)
`;

const DOC_GATE = `#!/usr/bin/env python3
"""Gate: every overlay is wired at all four sites.

  1. atlas.js   OVCFG entry
  2. atlas.js   the layerGroup key array
  3. atlas.js   the ov{} map
  4. index.html the checkbox
"""
import os, sys
ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
fails = []
for name in os.listdir(os.path.join(ROOT, "web")):
    fails.append("OVCFG %r has no L.layerGroup() entry" % name)
    fails.append(f"{name} has no <input id=ov_{name}> in index.html")
if fails:
    print("\\n".join(fails))
    sys.exit(1)
`;

const DYING_GATE = `#!/usr/bin/env python3
"""Dies on line 12."""
import re, os
BANNED = [(re.compile(r"forbidden"), "never write this")]
raise RuntimeError("the repo is not in the state this gate expects")
`;

const tree = (name, files) => {
  const dir = path.join(tmp, name);
  const all = { ...files, '.beadcause/checks.json': JSON.stringify({ checks: [{ glob: 'scripts/check_*.py', args: ['.'] }] }) };
  for (const [rel, body] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
};

const run = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: ENV });
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const json = (r) => r.stdout.trim().split('\n').map((l) => JSON.parse(l));

console.log('\nusage and refusals\n');

check('--help prints usage and exits 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: b7e-rules/);
});

check('neither -w nor --dir is refused with exit 2', () => {
  const r = run([]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /one of -w\/--workspace or --dir is required/);
});

check('a --key that is not an integer is refused', () => {
  assert.equal(run(['--dir', tmp, '--key', 'x', 'a.md']).status, 2);
});

check('a tree with no manifest is refused with exit 2', () => {
  const bare = path.join(tmp, 'bare');
  fs.mkdirSync(bare, { recursive: true });
  assert.equal(run(['--dir', bare, 'a.md']).status, 2);
});

console.log('\npath keys\n');

check('CHAPTER_25.text.draft1.md is keyed 25, and draft1 is a version, not a key', () => {
  assert.deepEqual(pathNumbers('novel/Book 3/CHAPTER_25.text.draft1.md'), [25]);
  assert.deepEqual(pathNumbers('overlays/funday.geojson'), []);
});

console.log('\na table gate\n');

const gated = tree('tbl', {
  'scripts/check_prose.py': TABLE_GATE,
  'book/CHAPTER_7.md': 'Athira worked.\n',
  'book/CHAPTER_8.md': 'The star board was incised.\n',
});

check('every BANNED entry comes back with its pattern, flags and message, and the literal list too', () => {
  const [r] = json(run(['--dir', gated, '--json', 'book/CHAPTER_7.md']));
  const g = r.gates.find((x) => x.name.includes('check_prose'));
  assert.ok(g, JSON.stringify(r));
  assert.equal(g.mode, 'introspected');
  const banned = g.prohibitions.filter((e) => e.table === 'BANNED');
  assert.equal(banned.length, 2);
  assert.equal(banned[0].pattern, '\\bslate\\s+chimed');
  assert.equal(banned[0].flags & 2, 2); // re.I
  assert.match(banned[0].message, /smartphone/);
  assert.ok(g.prohibitions.some((e) => e.table === 'ATHIRA_MALE' && /Athira did not look up/.test(e.text)));
});

check('the chapter-keyed loop that names 7 is returned for CHAPTER_7 and not for CHAPTER_8', () => {
  const [seven] = json(run(['--dir', gated, '--json', 'book/CHAPTER_7.md']));
  const [eight] = json(run(['--dir', gated, '--json', 'book/CHAPTER_8.md']));
  const l7 = seven.gates[0].loops;
  assert.equal(l7.length, 1);
  assert.deepEqual(l7[0].keys, [3, 7]);
  assert.match(l7[0].comment, /Entry 98/);
  assert.ok(l7[0].messages.some((m) => /Athira is absent/.test(m)));
  assert.equal(eight.gates[0].loops.length, 0);
});

check('a keyed dict entry (NIGHT_SIGHT[8]) is kept apart from prohibitions and only matches its own key', () => {
  const [eight] = json(run(['--dir', gated, '--json', 'book/CHAPTER_8.md']));
  const [seven] = json(run(['--dir', gated, '--json', 'book/CHAPTER_7.md']));
  assert.ok(eight.gates[0].keyed.some((e) => e.table === 'NIGHT_SIGHT' && e.key === 8));
  assert.ok(!eight.gates[0].prohibitions.some((e) => e.table === 'NIGHT_SIGHT'));
  assert.equal(seven.gates[0].keyed.length, 0);
});

check('run-time data the gate built (chapter_prose) is not mistaken for a rule table', () => {
  const [r] = json(run(['--dir', gated, '--json', 'book/CHAPTER_7.md']));
  assert.ok(!r.gates[0].prohibitions.some((e) => e.table === 'chapter_prose' || e.table === 'ROOT'));
});

check("the gate's own verdict is returned, restricted to lines naming the file", () => {
  const bad = tree('tblbad', {
    'scripts/check_prose.py': TABLE_GATE,
    'book/CHAPTER_7.md': 'The slate chimed. Athira.\n',
    'book/CHAPTER_9.md': 'The slate chimed.\n',
  });
  const [r] = json(run(['--dir', bad, '--json', 'book/CHAPTER_7.md']));
  assert.equal(r.gates[0].result.exitCode, 1);
  assert.ok(r.gates[0].result.lines.every((l) => l.includes('CHAPTER_7')));
  assert.equal(r.gates[0].result.lines.length, 1);
});

check('--key overrides what the file name says', () => {
  const [r] = json(run(['--dir', gated, '--json', '--key', '8', 'book/CHAPTER_7.md']));
  assert.ok(r.gates[0].keyed.some((e) => e.key === 8));
});

check('the printed report names the table, the message and the Entry comment', () => {
  const r = run(['--dir', gated, 'book/CHAPTER_7.md']);
  assert.equal(r.status, 0);
  const out = plain(r.stdout);
  assert.match(out, /BANNED:\d+ .*slate/);
  assert.match(out, /Entry 91: a slate that chimes is a smartphone/);
  assert.match(out, /Entry 98\. Athira is named/);
});

console.log('\na gate whose tables cannot be introspected\n');

const docTree = tree('doc', { 'scripts/check_wiring.py': DOC_GATE, 'web/funday.geojson': '{}' });

check('is reported as a fallback with its docstring and every failure message, not omitted', () => {
  const r = run(['--dir', docTree, '--json', 'web/funday.geojson']);
  const g = json(r)[0].gates[0];
  assert.equal(g.mode, 'fallback');
  assert.ok(g.reason);
  assert.match(g.docstring, /all four sites/);
  assert.match(g.docstring, /the checkbox/);
  assert.equal(g.messages.length, 2);
  assert.match(g.messages[1].text, /no <input id=/);
});

check('the printed fallback says so out loud', () => {
  const out = plain(run(['--dir', docTree, 'web/funday.geojson']).stdout);
  assert.match(out, /fallback/);
  assert.match(out, /failure messages \(2\)/);
});

console.log('\na gate that dies partway\n');

const dying = tree('dying', { 'scripts/check_dies.py': DYING_GATE, 'x.md': 'x' });

check('still yields the table it built before it raised, and says why it stopped', () => {
  const g = json(run(['--dir', dying, '--json', '--gate', 'check_dies.py', 'x.md']))[0].gates[0];
  assert.equal(g.mode, 'introspected');
  assert.ok(g.prohibitions.some((e) => e.pattern === 'forbidden'));
  assert.equal(g.result.exitCode, 1);
});

console.log('\n--gate and unmatched paths\n');

check('--gate narrows to one gate, and a gate that does not read the path is marked, not hidden', () => {
  const g = json(run(['--dir', gated, '--json', '--gate', 'check_prose.py', 'elsewhere/none.md']))[0].gates;
  assert.equal(g.length, 1);
  assert.equal(g[0].covered, false);
});

check('a path no gate reads exits 1 with a loud line', () => {
  const r = run(['--dir', docTree, 'nowhere/else.md']);
  assert.equal(r.status, 1);
  assert.match(plain(r.stdout), /no gate reads it/);
});

check('an unknown --gate exits 1', () => {
  assert.equal(run(['--dir', gated, '--gate', 'nope.py', 'book/CHAPTER_7.md']).status, 1);
});

check('the extraction wrapper lib/rulesaudit.py is the file lib/rules.js points at', () => {
  assert.ok(RULES_WRAPPER.endsWith('rulesaudit.py'));
  assert.ok(fs.existsSync('lib/rulesaudit.py')); // named by path so b7e-shipgate selects this suite for an edit to it
});

removeTreeSync(tmp);
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
