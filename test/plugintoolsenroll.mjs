#!/usr/bin/env node
//
// b7e-enroll and b7e-readme judge a bead-space's own plugin tools against the space's repo,
// not beadcause's (bc-irzp7.2). The namespace is made up (`x3y`); no real space's name
// appears here or in the code under test.
//
//   node test/plugintoolsenroll.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const ENROLL = path.join(ROOT, 'bin', 'b7e-enroll');
const README = path.join(ROOT, 'bin', 'b7e-readme');

const { pluginDocFiles, readDocs } = await import(path.join(ROOT, 'lib', 'docset.js'));
const { pluginIndex } = await import(path.join(ROOT, 'lib', 'which.js'));

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${String(err.message).split('\n').join('\n      ')}`);
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-pluginenroll-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const TOOL = (name, grant = ' * @grant read\n') =>
  `#!/usr/bin/env node\n/**\n * ${name} — answers a question.\n *\n${grant} */\n`;

/** A throwaway space: tools x3y-a (complete) and x3y-b (nothing but a bare file) by default. */
function space(over = {}) {
  const root = path.join(scratch, `space${(n += 1)}`);
  const files = {
    '.beadcause/tools.json': JSON.stringify({ namespace: 'x3y', dir: 'tools/bin', docs: 'tools/README.md' }),
    '.beadcause/checks.json': JSON.stringify({ checks: [{ glob: 'tools/test/*.py' }] }),
    'tools/bin/x3y-a': TOOL('x3y-a'),
    'tools/bin/x3y-b': TOOL('x3y-b', ''),
    'tools/test/test_a.py': '# drives x3y-a\nprint("x3y-a")\n',
    'tools/README.md': '# tools\n\n### What a is — `x3y-a`\n\nProse.\n',
    ...over,
  };
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    if (rel.startsWith('tools/bin/')) fs.chmodSync(path.join(root, rel), 0o755);
  }
  // a real checkout: b7e-enroll answers for `git rev-parse --show-toplevel`, and falls back to
  // beadcause's own tree outside any repo.
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}
const run = (cwd, ...args) => spawnSync('node', [ENROLL, ...args], { cwd, encoding: 'utf8' });

console.log('\nb7e-enroll <ns>-<tool> in a space with .beadcause/tools.json\n');

check('a complete tool owes nothing, and exits 0', () => {
  const r = run(space(), 'x3y-a');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /nothing owed/);
});

check('a bare tool owes its @grant, a suite and a docs section — and not beadcause\'s registries', () => {
  const r = run(space(), 'x3y-b');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no @grant line/);
  assert.match(r.stdout, /checks\.json: no suite names x3y-b/);
  assert.match(r.stdout, /tools\/README\.md: no ### section names x3y-b/);
  assert.doesNotMatch(r.stdout, /package\.json|package-lock|docs\/b7e|test\/: no test/);
});

check('this checkout having no package.json does not matter', () => {
  const root = space();
  assert.ok(!fs.existsSync(path.join(root, 'package.json')));
  assert.equal(run(root, 'x3y-a').status, 0);
});

check('no argument checks every declared tool, and only those', () => {
  const r = run(space());
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^x3y-b: /m);
  assert.doesNotMatch(r.stdout, /^x3y-a: /m);
});

check('a suite that names a different tool does not count', () => {
  const r = run(space({ 'tools/test/test_a.py': 'print("x3y-ab")\n' }), 'x3y-a');
  assert.match(r.stdout, /no suite names x3y-a/);
});

check('a non-executable tool is owed a chmod', () => {
  const root = space();
  fs.chmodSync(path.join(root, 'tools/bin/x3y-a'), 0o644);
  assert.match(run(root, 'x3y-a').stdout, /not executable/);
});

check('a tool whose file is missing says so', () => {
  assert.match(run(space(), 'x3y-zzz').stdout, /no such file/);
});

check('no checks.json at all is owed, with its reason', () => {
  assert.match(run(space({ '.beadcause/checks.json': null }), 'x3y-a').stdout, /checks\.json: none declared/);
});

check('a manifest with no "docs" says there is nowhere for the section', () => {
  const r = run(space({ '.beadcause/tools.json': JSON.stringify({ namespace: 'x3y', dir: 'tools/bin' }) }), 'x3y-a');
  assert.match(r.stdout, /declares no "docs"/);
});

check('docs may be a directory of markdown files', () => {
  const root = space({
    '.beadcause/tools.json': JSON.stringify({ namespace: 'x3y', dir: 'tools/bin', docs: 'tools/docs' }),
    'tools/README.md': null,
    'tools/docs/one.md': '### `x3y-a`\n',
  });
  assert.equal(run(root, 'x3y-a').status, 0);
});

check('a name outside the declared namespace is not judged against the space', () => {
  const r = run(space(), 'q9z-a');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not a tool this checkout declares/);
});

check('a broken manifest is reported, not swallowed', () => {
  const r = run(space({ '.beadcause/tools.json': '{"namespace":"b7e","dir":"tools/bin"}' }), 'b7e-a');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /tools\.json/);
});

check('a broken manifest is said once, under its own name, not doubled', () => {
  const r = run(space({ '.beadcause/tools.json': '{"namespace":"x3y","dir":"tools/nope"}' }), 'x3y-a');
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.filter((l) => /"dir" tools\/nope is not a directory/.test(l)).length, 1, r.stdout);
  assert.doesNotMatch(r.stdout, /tools\.json: \.beadcause\/tools\.json/);
  assert.match(r.stdout, /^x3y-a: cannot be judged until \.beadcause\/tools\.json/m);
});

// One tool's refused header is that tool's problem. Before bc-irzp7.2's second run it was
// matched by substring (so `x3y-a` inherited `x3y-ab`'s) and it emptied the declared docs for
// every tool, so each was also told its ### section was missing.
const REFUSED = {
  'tools/bin/x3y-ab': TOOL('x3y-ab', ' * @grant write: short\n'),
  'tools/test/test_a.py': 'print("x3y-a", "x3y-ab", "x3y-b")\n',
  'tools/README.md': '### `x3y-a`\n\n### `x3y-ab`\n',
};
check('a refused header on one tool is not blamed on a tool whose name it starts with', () => {
  const r = run(space(REFUSED), 'x3y-a');
  assert.equal(r.status, 0, r.stdout);
});
check('a refused header is reported once, under its own tool, and its docs are still found', () => {
  const r = run(space(REFUSED), 'x3y-ab');
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, r.stdout);
  assert.match(lines[0], /^x3y-ab: tools\/bin\/x3y-ab declares @grant write with no reason/);
});
check('the no-argument run does not repeat a tool\'s problem under tools.json', () => {
  const r = run(space(REFUSED));
  assert.doesNotMatch(r.stdout, /^\.beadcause\/tools\.json/m);
  assert.doesNotMatch(r.stdout, /^x3y-a: /m);
  assert.doesNotMatch(r.stdout, /no ### section names x3y-ab?\b/);
  assert.match(r.stdout, /no ### section names x3y-b\b/); // the bare one is still owed its own
});
check('a complete space says what it checked, not beadcause\'s bin/', () => {
  const r = run(space(), 'x3y-a');
  assert.match(r.stdout, /each x3y-\* tool has its @grant, a suite .* and a ### section in tools\/README\.md/);
});

check('beadcause itself (no tools.json) still gets the seven checks', () => {
  const r = spawnSync('node', [ENROLL, 'b7e-enroll'], { cwd: ROOT, encoding: 'utf8' });
  assert.ok(r.status === 0 || r.status === 1);
  assert.doesNotMatch(r.stdout, /checks\.json/);
});

console.log('\nthe docset: a space\'s declared docs join the searchable set\n');

check('pluginDocFiles names the declared file, relative to the checkout', () => {
  assert.deepEqual(pluginDocFiles(space()), ['tools/README.md']);
});
check('one tool\'s refused header does not take the declared docs out of the set', () => {
  assert.deepEqual(pluginDocFiles(space(REFUSED)), ['tools/README.md']);
});
check('b7e-which anchors a tool in the same declared docs', () => {
  const index = pluginIndex(space());
  assert.equal(index.find((e) => e.name === 'x3y-a').readme?.file, 'tools/README.md');
  assert.equal(index.find((e) => e.name === 'x3y-b').readme, null);
});
check('a checkout declaring nothing contributes nothing', () => {
  assert.deepEqual(pluginDocFiles(space({ '.beadcause/tools.json': null })), []);
});
check('readDocs adds them after the specification only when asked, once', () => {
  const root = space();
  const plain = readDocs(ROOT).map((d) => d.file);
  assert.ok(!plain.includes('tools/README.md'));
  const plus = readDocs(ROOT, { plus: root }).map((d) => d.file);
  assert.equal(plus.at(-1), 'tools/README.md');
  assert.equal(plus.length, plain.length + 1);
});
check('b7e-readme finds a section in the space\'s docs when run from the checkout', () => {
  const r = spawnSync('node', [README, 'What a is'], { cwd: space(), encoding: 'utf8' });
  assert.match(r.stdout, /tools\/README\.md/);
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
