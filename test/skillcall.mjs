#!/usr/bin/env node
/**
 * Every `b7e-*` call is recorded, attributable to a session — and recording never changes
 * what a command does (bc-dgx7.6).
 *
 *     npm test
 *     node test/skillcall.mjs
 *
 * Three things, in the order they would break:
 *
 * 1. **Every command imports the recorder.** The seam is one import line per command
 *    (lib/skillcall.js says why it is not a hook or `NODE_OPTIONS`), so a command written
 *    by hand without it is a command the Skills view will call dead while it is working.
 *    This is the ratchet that keeps the 157th one honest.
 * 2. **A record carries the session, the bead and the agent** from the environment the
 *    session already has, and a suite or the off switch records nothing.
 * 3. **A failed write is invisible.** A config directory that cannot be written costs the
 *    record and not the command: same output, same exit code.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-skillcall-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');

const {
  recordCall,
  callRecord,
  readCalls,
  callStats,
  skillOf,
  skipReason,
  callsPath,
  rotatedPath,
  ROTATE_BYTES,
  OFF_ENV,
  whereFrom,
  ancestorsOf,
  suiteAncestor,
  viaOf,
} = await import(
  path.join(ROOT, 'lib', 'skillcall.js')
);
const { scaffoldBin } = await import(path.join(ROOT, 'lib', 'scaffold.js'));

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

const IMPORT = "import '../lib/skillcall.js';";

console.log('\nthe seam — every command imports the recorder');

check('importing the module from anything that is not a b7e-* command wrote nothing', () => {
  assert.equal(fs.existsSync(callsPath()), false);
});

check('every bin/b7e-* imports lib/skillcall.js, before anything else it imports', () => {
  const bins = fs.readdirSync(path.join(ROOT, 'bin')).filter((n) => n.startsWith('b7e-'));
  assert.ok(bins.length > 100, `only ${bins.length} b7e-* commands found`);
  const missing = [];
  for (const b of bins) {
    const lines = fs.readFileSync(path.join(ROOT, 'bin', b), 'utf8').split('\n');
    const first = lines.find((l) => /^import /.test(l));
    if (first !== IMPORT) missing.push(b);
  }
  assert.deepEqual(missing, [], `these do not open with ${IMPORT}`);
});

check('and b7e-scaffold writes it into a new one, with or without a workspace', () => {
  for (const workspaceArg of [false, true]) {
    const text = scaffoldBin('b7e-example', { workspaceArg });
    assert.equal(text.split('\n').find((l) => /^import /.test(l)), IMPORT, `workspaceArg=${workspaceArg}`);
  }
});

console.log('\nwhat a record says');

const ENV = {
  BEADCAUSE_CONFIG_DIR: process.env.BEADCAUSE_CONFIG_DIR,
  CLAUDE_CODE_SESSION_ID: 'sess-1',
  BEADCAUSE_BEAD: 'bc-dgx7.6',
  BEADCAUSE_AGENT: 'worker',
};
const ARGV = ['node', '/somewhere/bin/b7e-context', '-w', 'beadcause'];
// Ancestries the record-time checks are handed, so no assertion depends on what ran this suite.
const SESSION = [['/bin/bash', '-c', 'b7e-context'], ['/home/u/.local/bin/claude', '--permission-mode', 'auto']];

check('the skill is the command name, and nothing else is one', () => {
  assert.equal(skillOf(ARGV), 'b7e-context');
  // A command whose file carries an extension is the library's name without it (bc-jsavy).
  assert.equal(skillOf(['node', '/x/bin/b7e-owes.js']), 'b7e-owes');
  assert.equal(skillOf(['node', '/x/bin/b7e-thing.mjs']), 'b7e-thing');
  assert.equal(skillOf(['node', '/x/bin/b7e-.js']), '');
  assert.equal(skillOf(['node', '/x/bin/beadcause.js']), '');
  assert.equal(skillOf(['node', '/x/test/skills.mjs']), '');
  assert.equal(skillOf(['node']), '');
});

check('a call is recorded with its session, bead and agent', () => {
  const rec = recordCall({ env: ENV, argv: ARGV, now: new Date('2026-11-18T12:00:00Z'), ancestors: SESSION });
  assert.equal(rec.skill, 'b7e-context');
  const calls = readCalls(ENV);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    { at: calls[0].at, skill: calls[0].skill, session: calls[0].session, bead: calls[0].bead, agent: calls[0].agent },
    { at: '2026-11-18T12:00:00.000Z', skill: 'b7e-context', session: 'sess-1', bead: 'bc-dgx7.6', agent: 'worker' }
  );
});

check('a call outside any session is still a call, with an empty session', () => {
  recordCall({ env: { BEADCAUSE_CONFIG_DIR: ENV.BEADCAUSE_CONFIG_DIR }, argv: ARGV, ancestors: SESSION });
  const last = readCalls(ENV).pop();
  assert.equal(last.session, '');
  assert.equal(last.skill, 'b7e-context');
});

check("a command run from a worktree's bin/ is recorded, tagged as the worktree's (bc-ip8t0.17)", () => {
  const wt = path.join(tmp, 'wt');
  fs.mkdirSync(path.join(wt, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: /elsewhere\n');
  fs.writeFileSync(path.join(wt, 'bin', 'b7e-context'), '');
  const argv = ['node', path.join(wt, 'bin', 'b7e-context')];
  // Anything under the temp directory is a suite's scaffolded copy, so for the worktree
  // and main-checkout assertions the temp directory is pointed somewhere else.
  assert.equal(whereFrom(argv), 'tmp');
  assert.match(skipReason(ENV, argv, SESSION), /temp copy/);
  assert.equal(skipReason({ ...ENV, [OFF_ENV]: 'on' }, argv, SESSION), '', 'on forces even a temp copy');
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = fs.mkdtempSync(path.join(wt, 'elsewhere-'));
  try {
    assert.equal(whereFrom(argv), 'worktree');
    assert.equal(skipReason(ENV, argv, SESSION), '', 'a worker running node bin/<x> in its worktree is a call');
    assert.equal(callRecord(ENV, argv, new Date(), SESSION).where, 'worktree');
    fs.rmSync(path.join(wt, '.git'));
    fs.mkdirSync(path.join(wt, '.git'));
    assert.equal(whereFrom(argv), 'main', 'a main checkout, whose .git is a directory');
    assert.equal(skipReason(ENV, argv, SESSION), '');
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
});

check('a suite run by hand, from any checkout, is found in the ancestry and not recorded', () => {
  const bySuite = [['node', '/r/wt/bin/b7e-outer'], ['/usr/bin/node', '/r/wt/test/skills.mjs'], ...SESSION];
  assert.equal(suiteAncestor(bySuite), '/r/wt/test/skills.mjs');
  assert.match(skipReason(ENV, ARGV, bySuite), /suite \(\/r\/wt\/test\/skills\.mjs\)/);
  assert.equal(suiteAncestor([['node', '--test', 'test/x.mjs']]), 'test/x.mjs', 'node --test');
  assert.equal(suiteAncestor(SESSION), '');
  assert.equal(suiteAncestor([['node', '/r/bin/b7e-test-things']]), '', 'a command named test is not a suite');
  assert.equal(skipReason({ ...ENV, [OFF_ENV]: 'on' }, ARGV, bySuite), '', 'on still forces it');
});

check('a command run by another command names it as via, and is a call', () => {
  const nested = [['/usr/bin/node', '/r/bin/b7e-detach', '-b', 'bc-x'], ...SESSION];
  assert.equal(viaOf(nested), 'b7e-detach');
  assert.equal(viaOf([['/bin/sh', '/home/u/.local/bin/b7e-owes'], ...SESSION]), 'b7e-owes', 'through a shim');
  assert.equal(viaOf(SESSION), '');
  assert.equal(viaOf([['node', '/r/test/x.mjs'], ['node', '/r/bin/b7e-gate'], ...SESSION]), '', 'not across a suite');
  assert.equal(skipReason(ENV, ARGV, nested), '');
  const rec = callRecord(ENV, ARGV, new Date(), nested);
  assert.equal(rec.via, 'b7e-detach');
  assert.equal('via' in callRecord(ENV, ARGV, new Date(), SESSION), false, 'a session typing it has no via');
  assert.ok(rec.host, 'the host is recorded, so two machines’ logs can be read together');
});

check('the process walk reads this suite’s own ancestry, by /proc and by ps, and stops at claude', () => {
  for (const proc of [true, false]) {
    if (proc && !fs.existsSync('/proc/self/stat')) continue;
    const mine = ancestorsOf(process.pid, { proc });
    assert.ok(mine.length >= 1, `proc=${proc}: nothing read`);
    assert.ok(mine[0].some((a) => a.endsWith('skillcall.mjs')), `proc=${proc}: ${JSON.stringify(mine[0])}`);
    assert.equal(suiteAncestor(mine), mine[0].find((a) => a.endsWith('skillcall.mjs')));
    const claudeAt = mine.findIndex((a) => /(^|\/)claude$/.test(a[0] || ''));
    if (claudeAt !== -1) assert.equal(claudeAt, mine.length - 1, 'walked past a claude process');
  }
  assert.deepEqual(ancestorsOf(999999999), [], 'a pid that does not exist is an empty ancestry');
});

check('a suite, and the off switch, record nothing', () => {
  assert.match(skipReason({ ...ENV, BEADCAUSE_NO_LAUNCH: '1' }, ARGV, SESSION), /suite/);
  assert.match(skipReason({ ...ENV, [OFF_ENV]: 'off' }, ARGV, SESSION), /off/);
  const before = readCalls(ENV).length;
  assert.equal(recordCall({ env: { ...ENV, BEADCAUSE_NO_LAUNCH: '1' }, argv: ARGV, ancestors: SESSION }), null);
  assert.equal(recordCall({ env: { ...ENV, [OFF_ENV]: '0' }, argv: ARGV, ancestors: SESSION }), null);
  assert.equal(readCalls(ENV).length, before);
});

check('the counts: calls, distinct sessions, last call', () => {
  const stats = callStats([
    { at: '2026-11-01T00:00:00Z', skill: 'b7e-a', session: 's1' },
    { at: '2026-11-03T00:00:00Z', skill: 'b7e-a', session: 's1' },
    { at: '2026-11-02T00:00:00Z', skill: 'b7e-a', session: '' },
    { at: '2026-11-02T00:00:00Z', skill: 'b7e-b', session: 's2' },
  ]);
  assert.deepEqual(stats['b7e-a'], { calls: 3, sessions: 1, lastAt: '2026-11-03T00:00:00Z', firstAt: '2026-11-01T00:00:00Z' });
  assert.equal(stats['b7e-b'].calls, 1);
});

check('a torn line is skipped, not fatal', () => {
  fs.appendFileSync(callsPath(ENV), '{"at":"2026-11-18T1');
  fs.appendFileSync(callsPath(ENV), '\n');
  const n = readCalls(ENV).length;
  recordCall({ env: ENV, argv: ARGV, ancestors: SESSION });
  assert.equal(readCalls(ENV).length, n + 1);
});

check('past the size limit the file rotates, and both generations are read', () => {
  const before = readCalls(ENV).length;
  // Pad the live file past the limit with one long line nothing will parse as a call.
  fs.appendFileSync(callsPath(ENV), `{"pad":"${'x'.repeat(ROTATE_BYTES)}"}\n`);
  recordCall({ env: ENV, argv: ARGV, ancestors: SESSION });
  assert.ok(fs.existsSync(rotatedPath(ENV)), 'no rotated generation');
  assert.ok(fs.statSync(callsPath(ENV)).size < 1024, 'the live file did not start over');
  assert.equal(readCalls(ENV).length, before + 1);
});

check('an unwritable config directory costs the record and does not throw', () => {
  const blocked = path.join(tmp, 'not-a-dir');
  fs.writeFileSync(blocked, 'a file where the directory would be');
  assert.equal(recordCall({ env: { ...ENV, BEADCAUSE_CONFIG_DIR: blocked }, argv: ARGV, ancestors: SESSION }), null);
});

console.log('\na real command, end to end');

// A command with no tracker and no network: `b7e-scaffold` prints a skeleton and exits.
const run = (env) =>
  spawnSync(process.execPath, [path.join(ROOT, 'bin', 'b7e-scaffold'), 'b7e-example'], {
    // `on`, because the command's ancestry includes this suite, and a suite's calls are not recorded.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, [OFF_ENV]: 'on', ...env },
    encoding: 'utf8',
  });

check('running bin/b7e-scaffold in a session leaves one record naming it', () => {
  const dir = path.join(tmp, 'e2e');
  const r = run({ BEADCAUSE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: 'sess-e2e', BEADCAUSE_BEAD: 'bc-x', BEADCAUSE_AGENT: 'worker' });
  assert.equal(r.status, 0, r.stderr);
  const calls = readCalls({ BEADCAUSE_CONFIG_DIR: dir });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].skill, 'b7e-scaffold');
  assert.equal(calls[0].session, 'sess-e2e');
  assert.equal(calls[0].bead, 'bc-x');
});

check('and with nowhere to write, the same output and the same exit code', () => {
  const good = run({ BEADCAUSE_CONFIG_DIR: path.join(tmp, 'e2e-good') });
  const blocked = path.join(tmp, 'e2e-blocked');
  fs.writeFileSync(blocked, 'a file where the directory would be');
  const bad = run({ BEADCAUSE_CONFIG_DIR: blocked });
  assert.equal(bad.status, good.status);
  assert.equal(bad.stdout, good.stdout);
  assert.equal(bad.stderr, good.stderr);
});

check('without the switch, a command this suite spawns is skipped: its ancestry has the suite in it', () => {
  const dir = path.join(tmp, 'e2e-suite');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'b7e-scaffold'), 'b7e-example'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, BEADCAUSE_CONFIG_DIR: dir, CLAUDE_CODE_SESSION_ID: 'sess-hand' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readCalls({ BEADCAUSE_CONFIG_DIR: dir }), [], 'a hand-run suite polluted the log');
});

check('a command that spawns another leaves two records, the inner one naming the outer as via', () => {
  const dir = path.join(tmp, 'e2e-nested');
  const outer = path.join(tmp, 'bin', 'b7e-outer');
  fs.mkdirSync(path.dirname(outer), { recursive: true });
  fs.writeFileSync(
    outer,
    `import ${JSON.stringify(path.join(ROOT, 'lib', 'skillcall.js'))};\n` +
      `import { spawnSync } from 'node:child_process';\n` +
      `const r = spawnSync(process.execPath, [${JSON.stringify(path.join(ROOT, 'bin', 'b7e-scaffold'))}, 'b7e-example'], { stdio: 'ignore' });\n` +
      `process.exit(r.status ?? 1);\n`
  );
  // An extensionless file is ESM only under a package.json that says so, as bin/ is.
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}\n');
  const r = spawnSync(process.execPath, [outer], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, BEADCAUSE_CONFIG_DIR: dir, [OFF_ENV]: 'on' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const calls = readCalls({ BEADCAUSE_CONFIG_DIR: dir });
  assert.deepEqual(
    calls.map((c) => [c.skill, c.via || '']),
    [
      ['b7e-outer', ''],
      ['b7e-scaffold', 'b7e-outer'],
    ]
  );
});

cleanupTmp(tmp);

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m\n` : '\n\x1b[32mall good\x1b[0m\n');
process.exit(failures ? 1 : 0);
