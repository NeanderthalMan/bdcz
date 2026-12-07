#!/usr/bin/env node
//
// A bead-space's own tools: declared in its repo's `.beadcause/tools.json`, discovered,
// put on PATH, granted to dispatch and indexed by `b7e-which` — and every way the
// declaration can be wrong, each one ending in fewer tools rather than more.
//
//   npm test
//   node test/plugintools.mjs
//
// bc-irzp7. The namespace used throughout is `x3y`, made up: the mechanism must not know
// any real space's name, and neither does its suite.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (f) => path.join(ROOT, 'lib', f);

const { loadToolsManifest, pluginTools, pluginBinFor, toolListFor, RESERVED } = await import(LIB('plugintools.js'));
const { agentEnv, agentExports } = await import(LIB('foundation.js'));
const { pluginIndex } = await import(LIB('which.js'));
const { classifyCommand, isWriteCall, writeCalls } = await import(LIB('grants.js'));

let failures = 0;
let ran = 0;
function check(name, fn) {
  ran += 1;
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${String(err.message).split('\n').join('\n      ')}`);
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-plugintools-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
let n = 0;
/** A throwaway repo root: `files` maps a relative path to its text; `manifest` is tools.json (an object, a string, or absent). */
function fakeRepo({ manifest, files = {} } = {}) {
  const root = path.join(scratch, `repo${(n += 1)}`);
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  if (manifest !== undefined) {
    fs.mkdirSync(path.join(root, '.beadcause'), { recursive: true });
    fs.writeFileSync(path.join(root, '.beadcause', 'tools.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  return root;
}
const tool = (question, grant) => `#!/usr/bin/env node\n/**\n * ${question}\n *\n${grant ? ` * @grant ${grant}\n` : ''} */\n`;
const GOOD = {
  manifest: { namespace: 'x3y', dir: 'tools/x3y/bin', docs: 'tools/x3y/README.md' },
  files: {
    'tools/x3y/bin/x3y-count': tool('How many widgets a ledger holds.', 'read'),
    'tools/x3y/bin/x3y-stamp': tool('Stamps a ledger as reconciled.', 'write: it rewrites the ledger file in place'),
    'tools/x3y/bin/x3y-purge': tool('Deletes old ledgers.', 'excluded'),
    'tools/x3y/bin/x3y-draft': tool('Not decided yet.', null),
    'tools/x3y/bin/helper.js': tool('Not a tool: no namespace prefix.', 'read'),
    'tools/x3y/README.md': '# tools\n\n### `x3y-count` — counting\n\nCounts.\n',
  },
};

console.log('\nplugin tools per bead-space (bc-irzp7)\n');

check('no tools.json is no tools, and no problem', () => {
  const root = fakeRepo();
  const m = loadToolsManifest(root);
  assert.equal(m.declared, false);
  assert.deepEqual(m.problems, []);
  assert.equal(pluginBinFor(root), null);
  assert.deepEqual(pluginTools(root, { root }).grants, {});
});

check('a good declaration yields its granted tools, keyed the way b7e-* grants are', () => {
  const root = fakeRepo(GOOD);
  const p = pluginTools(root, { root });
  assert.deepEqual(p.problems, []);
  assert.equal(p.namespace, 'x3y');
  assert.equal(p.bin, path.join(root, 'tools/x3y/bin'));
  assert.deepEqual(Object.keys(p.grants).sort(), ['Bash(x3y-count:*)', 'Bash(x3y-stamp:*)']);
  assert.deepEqual(p.grants['Bash(x3y-count:*)'], { kind: 'read' });
  assert.deepEqual(p.grants['Bash(x3y-stamp:*)'], { kind: 'write', why: 'it rewrites the ledger file in place', granted: ['dispatch'] });
  assert.deepEqual(p.excluded, ['x3y-purge']);
  assert.ok(!p.tools.some((t) => t.name === 'helper'), 'a file outside the namespace is not a tool');
});

check('the tool dir is what goes on PATH', () => {
  const root = fakeRepo(GOOD);
  assert.equal(pluginBinFor(root), path.join(root, 'tools/x3y/bin'));
});

for (const [why, manifest, needle] of [
  ['a reserved namespace', { namespace: RESERVED[0], dir: 'tools/x3y/bin' }, 'beadcause\'s own commands use'],
  ['a namespace with a capital', { namespace: 'X3y', dir: 'tools/x3y/bin' }, '"namespace" must be'],
  ['a dir outside the repo', { namespace: 'x3y', dir: '../elsewhere' }, 'inside the repo'],
  ['an absolute dir', { namespace: 'x3y', dir: '/usr/bin' }, 'inside the repo'],
  ['a dir that is not there', { namespace: 'x3y', dir: 'tools/nope' }, 'is not a directory'],
  ['docs that are not there', { namespace: 'x3y', dir: 'tools/x3y/bin', docs: 'missing.md' }, 'does not exist'],
  ['JSON that does not parse', '{ namespace: ', 'does not parse'],
  ['an array', '[]', 'is not an object'],
]) {
  check(`${why} is refused out loud, and puts nothing on PATH or the allowlist`, () => {
    const root = fakeRepo({ manifest, files: GOOD.files });
    const p = pluginTools(root, { root });
    assert.ok(p.declared);
    assert.ok(p.problems.some((x) => x.includes(needle)), p.problems.join('\n') || '(no problems)');
    assert.deepEqual(p.grants, {});
    assert.equal(pluginBinFor(root), null);
  });
}

check('a tool with a bad @grant is a problem naming its file, and is not granted', () => {
  const root = fakeRepo({ manifest: GOOD.manifest, files: { ...GOOD.files, 'tools/x3y/bin/x3y-odd': tool('Odd.', 'sometimes') } });
  const p = pluginTools(root, { root });
  assert.ok(p.problems.some((x) => x.startsWith('tools/x3y/bin/x3y-odd declares @grant sometimes')), p.problems.join('\n'));
  assert.ok(!('Bash(x3y-odd:*)' in p.grants));
  assert.ok('Bash(x3y-count:*)' in p.grants, 'one bad tool does not cost the others');
});

check('toolListFor appends the space\'s grants to the baseline, once each', () => {
  const root = fakeRepo(GOOD);
  const list = toolListFor(root, ['Read', 'Bash(x3y-count:*)']);
  assert.deepEqual(list, ['Read', 'Bash(x3y-count:*)', 'Bash(x3y-stamp:*)']);
  assert.deepEqual(toolListFor(null, ['Read']), ['Read']);
  assert.deepEqual(toolListFor(fakeRepo(), ['Read']), ['Read']);
});

check('agentEnv and agentExports put the checkout\'s tool dir on PATH, after bin/', () => {
  const root = fakeRepo(GOOD);
  const bin = path.join(root, 'tools/x3y/bin');
  const f = { id: 'dispatch' };
  const env = agentEnv(f, {}, null, { dir: root });
  const parts = env.PATH.split(':');
  assert.ok(parts.indexOf(bin) === 1, `tool dir second on PATH: ${env.PATH.slice(0, 300)}`);
  assert.ok(!agentEnv(f).PATH.includes(bin), 'no dir, no plugin');
  const line = agentExports(f, {}, null, { dir: root });
  assert.match(line, new RegExp(`export PATH='[^']*/bin':'${bin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}':"\\$PATH"`));
  assert.ok(!agentExports(f).includes(bin));
});

check('a declared tool is runnable by name from the PATH agentEnv builds', () => {
  const root = fakeRepo({
    manifest: GOOD.manifest,
    files: { ...GOOD.files, 'tools/x3y/bin/x3y-hello': '#!/bin/sh\n# @grant read\necho hello-from-the-space\n' },
  });
  fs.chmodSync(path.join(root, 'tools/x3y/bin/x3y-hello'), 0o755);
  const out = execFileSync('/bin/sh', ['-c', 'x3y-hello'], { env: agentEnv({ id: 'dispatch' }, {}, null, { dir: root }), encoding: 'utf8' });
  assert.equal(out.trim(), 'hello-from-the-space');
});

check('b7e-which indexes the space\'s tools with their own docs anchors', () => {
  const root = fakeRepo(GOOD);
  const idx = pluginIndex(root);
  assert.deepEqual(idx.map((e) => e.name), ['x3y-count', 'x3y-draft', 'x3y-purge', 'x3y-stamp']);
  const count = idx.find((e) => e.name === 'x3y-count');
  assert.equal(count.plugin, 'x3y');
  assert.equal(count.question, 'How many widgets a ledger holds.');
  assert.deepEqual(count.allowlist, { granted: true, decided: true });
  assert.equal(count.readme?.file, 'tools/x3y/README.md');
  assert.equal(idx.find((e) => e.name === 'x3y-draft').allowlist.decided, false);
  assert.equal(idx.find((e) => e.name === 'x3y-stamp').readme, null);
});

check('b7e-which --dir on a space checkout finds its tool beside the core commands', () => {
  const root = fakeRepo(GOOD);
  const lines = execFileSync(process.execPath, [path.join(ROOT, 'bin/b7e-which'), 'widgets', '--json', '--dir', root], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines[0].name, 'x3y-count');
  const all = execFileSync(process.execPath, [path.join(ROOT, 'bin/b7e-which'), '--json', '--dir', root], { encoding: 'utf8' }).trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(all.some((e) => e.name === 'b7e-which'), 'core commands still indexed');
  assert.ok(all.some((e) => e.name === 'x3y-stamp'));
});

check('b7e-which --dir on a tree with neither bin/ nor tools.json still refuses', () => {
  const root = fakeRepo();
  let code = 0;
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'bin/b7e-which'), '--dir', root], { encoding: 'utf8', stdio: 'pipe' });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2);
});

check('a read-only eval does not count a declared @grant read tool as a write (bc-irzp7.3)', () => {
  const root = fakeRepo(GOOD);
  const { grants } = pluginTools(root, { root });
  const bash = (command) => ({ name: 'Bash', input: { command } });
  // Without the checkout's grants the tool is unrecognised, so a write: deny by default.
  assert.equal(classifyCommand('x3y-count ledger.csv'), 'write');
  assert.ok(isWriteCall(bash('x3y-count ledger.csv')));
  // With them, the declared read is a read — in a compound too, and behind an env prefix.
  assert.equal(classifyCommand('x3y-count ledger.csv', { grants }), 'read');
  assert.equal(classifyCommand('FOO=1 x3y-count a; bd show bc-x', { grants }), 'read');
  assert.equal(isWriteCall(bash('x3y-count ledger.csv'), { grants }), null);
  assert.deepEqual(writeCalls([bash('x3y-count a'), bash('x3y-count b')], { grants }), []);
});

check('only @grant read widens the classification: declared writes, excluded, undeclared and look-alikes stay writes', () => {
  const root = fakeRepo(GOOD);
  const { grants } = pluginTools(root, { root });
  for (const c of ['x3y-stamp ledger.csv', 'x3y-purge', 'x3y-draft', 'x3y-counter', 'x3y-count ledger && rm -rf /x', 'nope-count']) {
    assert.equal(classifyCommand(c, { grants }), 'write', c);
  }
  // another checkout's grants (here: none) do not leak
  assert.equal(classifyCommand('x3y-count a', { grants: {} }), 'write');
  assert.equal(classifyCommand('x3y-count a', { grants: null }), 'write');
});

console.log(`\n${ran - failures}/${ran} ok`);
if (failures) process.exit(1);
