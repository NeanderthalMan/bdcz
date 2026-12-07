#!/usr/bin/env node
// b7e-retire — the inverse of a command's registrations, and a refusal while anything
// else still names it (bc-ip8t0.43). Fabricated checkouts, not this repo's tree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planRetire, removeBinKey } from '../lib/retire.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'b7e-retire');
const tmps = [];
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message.split('\n')[0]}`);
  }
};
const put = (r, rel, s) => {
  fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true });
  fs.writeFileSync(path.join(r, rel), s);
};
const BINS = (keys) => `{\n  "name": "x",\n  "bin": {\n${keys.map((k, i) => `    "${k}": "bin/${k}"${i < keys.length - 1 ? ',' : ''}`).join('\n')}\n  }\n}\n`;
const LOCK = (keys) => `{\n  "packages": {\n    "": {\n      "bin": {\n${keys.map((k, i) => `        "${k}": "bin/${k}"${i < keys.length - 1 ? ',' : ''}`).join('\n')}\n      }\n    }\n  }\n}\n`;

function fixture({ caller = false } = {}) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'retire-'));
  tmps.push(r);
  const keys = ['b7e-alpha', 'b7e-gone', 'b7e-zeta'];
  put(r, 'package.json', BINS(keys));
  put(r, 'package-lock.json', LOCK(keys));
  put(r, 'bin/b7e-gone', '#!/usr/bin/env node\n// b7e-gone\n');
  put(r, 'bin/b7e-alpha', `#!/usr/bin/env node\n${caller ? "spawn('b7e-gone')\n" : '// b7e-gone-ish b7e-gones\n'}`);
  put(r, 'bin/b7e-zeta', '#!/usr/bin/env node\n');
  put(r, 'docs/b7e/b7e-gone.md', '### x — `b7e-gone`\n');
  put(r, 'test/gone.mjs', "const B = path.join(ROOT, 'bin', 'b7e-gone');\n");
  put(r, 'test/alpha.mjs', "const B = path.join(ROOT, 'bin', 'b7e-alpha');\n");
  put(r, 'docs/other.md', 'see b7e-gone\n');
  fs.mkdirSync(path.join(r, 'lib'));
  fs.mkdirSync(path.join(r, 'skills'));
  return r;
}

check('plans the bin file, doc, test and both bin-map lines', () => {
  const p = planRetire(fixture(), 'b7e-gone');
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.delete.sort(), ['bin/b7e-gone', 'docs/b7e/b7e-gone.md', 'test/gone.mjs']);
  assert.deepEqual(p.edits.map((e) => e.rel), ['package.json', 'package-lock.json']);
  assert.ok(!p.edits[0].after.includes('b7e-gone'));
  assert.deepEqual(JSON.parse(p.edits[0].after).bin, { 'b7e-alpha': 'bin/b7e-alpha', 'b7e-zeta': 'bin/b7e-zeta' });
  assert.deepEqual(p.mentions, ['docs/other.md']);
});
check('a name that is only a prefix or longer name does not block', () => {
  assert.deepEqual(planRetire(fixture(), 'b7e-gone').blockers, []);
});
check('refuses while another command still spawns it', () => {
  const p = planRetire(fixture({ caller: true }), 'b7e-gone');
  assert.deepEqual(p.blockers, ['bin/b7e-alpha still names b7e-gone']);
});
check('removing the last bin line drops the trailing comma', () => {
  const out = removeBinKey(BINS(['b7e-a', 'b7e-b']), 'b7e-b');
  assert.deepEqual(JSON.parse(out).bin, { 'b7e-a': 'bin/b7e-a' });
});
check('an unknown command and a bad name are refused', () => {
  assert.equal(planRetire(fixture(), 'b7e-nope').blockers.length, 1);
  assert.equal(planRetire(fixture(), 'nope').blockers.length, 1);
});
check('--commit makes one commit that removes it, and refuses a caller', () => {
  const r = fixture();
  const g = (...a) => execFileSync('git', a, { cwd: r, encoding: 'utf8' });
  g('init', '-q', '-b', 'work');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  const run = (...a) => spawnSync('node', [BIN, ...a], { cwd: r, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const dry = run('b7e-gone');
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(fs.existsSync(path.join(r, 'bin/b7e-gone')), 'a dry run deletes nothing');
  const res = run('b7e-gone', '--commit');
  assert.equal(res.status, 0, res.stderr);
  assert.ok(!fs.existsSync(path.join(r, 'bin/b7e-gone')));
  assert.equal(g('rev-list', '--count', 'HEAD').trim(), '2');
  assert.equal(g('status', '--porcelain').trim(), '');
  assert.ok(g('show', '--stat', '--format=', 'HEAD').includes('docs/b7e/b7e-gone.md'));
  assert.equal(run('b7e-nothing').status, 2);
});
check('refuses on a caller with exit 2', () => {
  const r = fixture({ caller: true });
  execFileSync('git', ['init', '-q'], { cwd: r });
  const res = spawnSync('node', [BIN, 'b7e-gone', '--apply'], { cwd: r, encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /bin\/b7e-alpha still names b7e-gone/);
  assert.ok(fs.existsSync(path.join(r, 'bin/b7e-gone')));
});

for (const r of tmps) fs.rmSync(r, { recursive: true, force: true });
if (failures) process.exit(1);
