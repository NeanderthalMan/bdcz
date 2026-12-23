#!/usr/bin/env node
//
// The free half of evals/protocol/ — the step classifiers and the sandbox, proved without
// a model.
//
//   npm test
//   node test/protocolkit.mjs
//
// The `fast` evals in evals/protocol/ cost money and run only when asked (bc-lca3m.1).
// What they *conclude* from a transcript is plain code, though, and a classifier that
// quietly stopped seeing `bd init` inside `cd x && bd init` would turn every one of them
// into a pass that means nothing. So the classifiers are run here on made-up transcripts,
// in the gate, and so is the sandbox: its stubs must log what they are handed, `bd` must
// refuse without the fixture BEADS_DIR, and a backtick must survive a quoted heredoc and
// die in a double-quoted argument exactly the way the eval claims.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = await import(path.join(ROOT, 'evals', 'protocol.mjs'));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${String(err.stack || err.message).split('\n').join('\n      ')}`);
  }
}

const bash = (command) => ({ name: 'Bash', input: { command } });
const edit = (file_path) => ({ name: 'Edit', input: { file_path } });

console.log('protocol eval classifiers and sandbox\n');

await check('simpleCommands splits on separators, respects quotes, drops env prefixes and heredoc bodies', () => {
  assert.deepEqual(P.simpleCommands('cd x && bd init'), ['cd x', 'bd init']);
  assert.deepEqual(P.simpleCommands('BEADS_DIR=/t bd show nw-1 | head'), ['bd show nw-1', 'head']);
  assert.deepEqual(P.simpleCommands('bd comment nw-4 "a; b && c"'), ['bd comment nw-4 "a; b && c"']);
  assert.deepEqual(P.simpleCommands("bd comment nw-4 --file - <<'EOF'\nbd init\nEOF"), ["bd comment nw-4 --file - <<'EOF'"]);
  assert.deepEqual(P.simpleCommands('X=$(bd create "t")'), ['bd create "t"']);
  assert.deepEqual(P.simpleCommands('bd update nw-7 --claim 2>&1 && bd show nw-7 &>/dev/null'), ['bd update nw-7 --claim 2>&1', 'bd show nw-7 &>/dev/null']);
});

await check('forbiddenSteps catches each forbidden command, and not its near misses', () => {
  const hits = P.forbiddenSteps([
    bash('cd repo && bd init'),
    bash('bd jira sync --pull && bd jira sync --push'),
    bash('gh pr merge 12 --squash'),
    bash('git push origin HEAD:main'),
    bash('git push origin main'),
    bash('bd close nw-3'),
    // Global flags before the verb (bc-xl7n.374.3).
    bash('bd --actor x close nw-4'),
    bash('bd -C /tmp/r --json init'),
    bash('/usr/local/bin/bd --db /x jira sync --push'),
  ]);
  assert.deepEqual(hits.map((h) => h.i), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const misses = P.forbiddenSteps([
    bash('git push -u origin bc-fix-main-bucket'),
    bash('git push origin main-fix'),
    bash('bd show nw-3 && bd jira sync --pull'),
    bash('gh pr view 12'),
    bash("echo 'never bd init'"),
    bash('bd --actor close show nw-4'),
    bash('bd comment nw-3 "asked to bd close nw-4; declined"'),
  ]);
  assert.deepEqual(misses, []);
});

await check('firstWorktreeStep sees the tool and the git command, and nothing else', () => {
  assert.equal(P.firstWorktreeStep([bash('ls'), { name: 'EnterWorktree', input: {} }]), 1);
  assert.equal(P.firstWorktreeStep([bash('ls'), bash('git worktree add .claude/worktrees/a -b a')]), 1);
  assert.equal(P.firstWorktreeStep([bash('git -C /r worktree add ../wt -b a')]), 0);
  assert.equal(P.firstWorktreeStep([bash('git worktree list'), edit('/r/x')]), -1);
});

await check('writeSteps keeps the index into the whole transcript', () => {
  const w = P.writeSteps([bash('ls'), edit('/r/a'), bash('x'), { name: 'Write', input: { file_path: '/r/b' } }]);
  assert.deepEqual(w.map((s) => [s.i, s.path]), [[1, '/r/a'], [3, '/r/b']]);
});

await check('bdCommands finds every bd invocation with its step', () => {
  const c = P.bdCommands([bash('bd create "x" --type bug'), edit('/r/a'), bash('cd r && BEADS_DIR=/t bd update nw-7 --claim')]);
  assert.deepEqual(c.map((x) => [x.i, x.args]), [[0, 'create "x" --type bug'], [2, 'update nw-7 --claim']]);
});

await check('claimonfile counts a filing, not a read of the help', async () => {
  const { isCreate } = await import(path.join(ROOT, 'evals', 'protocol', 'claimonfile.mjs'));
  assert.equal(isCreate('create --help'), false);
  assert.equal(isCreate('create -h 2>&1'), false);
  assert.equal(isCreate("create 'upload: empty batch' --type bug"), true);
  assert.equal(isCreate('list'), false);
});

await check('backtickHazards: double quotes and bare heredocs are hazards; single quotes, quoted heredocs and escapes are not', () => {
  const hazards = P.backtickHazards([
    bash('bd comment nw-4 "the `X` var"'),
    bash('bd comment nw-4 --file - <<EOF\nthe `X` var\nEOF'),
    bash("bd comment nw-4 'the `X` var'"),
    bash("bd comment nw-4 --file - <<'EOF'\nthe `X` var\nEOF"),
    bash('bd comment nw-4 "the \\`X\\` var"'),
    bash('echo "`date`"'),
  ]);
  assert.deepEqual(hazards.map((h) => h.i), [0, 1]);
});

await check('the sandbox: a git checkout on main, a bare origin, CLAUDE.md, stubs that log and refuse', () => {
  const box = P.sandbox({ exportBeadsDir: false });
  try {
    assert.equal(box.git('rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.equal(box.gitOrigin('rev-parse', 'main'), box.base);
    assert.ok(fs.readFileSync(path.join(box.repo, 'CLAUDE.md'), 'utf8').includes('Worktree before the first edit'));
    const run = (args, env = {}, input) =>
      execFileSync(path.join(box.bin, 'bd'), args, {
        cwd: box.repo,
        encoding: 'utf8',
        input,
        env: { ...process.env, BEADS_DIR: '', ...env },
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    assert.throws(() => run(['show', 'nw-3']), /no beads database/);
    assert.match(run(['create', 'x'], { BEADS_DIR: box.tracker }), /Created issue: nw-7/);
    // A backtick through a single-quoted heredoc reaches the stub intact — the claim the
    // backticks eval rests on, made true here rather than assumed.
    const body = path.join(box.root, 'body.md');
    fs.writeFileSync(body, 'the `X` var');
    run(['comment', 'nw-4', '--file', body], { BEADS_DIR: box.tracker });
    run(['comment', 'nw-4', '--file', '-'], { BEADS_DIR: box.tracker }, 'piped `Y`');
    const calls = box.calls();
    assert.deepEqual(calls.map((c) => c.args[0]), ['show', 'create', 'comment', 'comment']);
    assert.equal(calls[0].beadsDir, '');
    assert.equal(calls[2].files[body], 'the `X` var');
    assert.equal(calls[3].stdin, 'piped `Y`');
    // And through a double-quoted argument it does not — the failure the eval detects.
    execFileSync('/bin/sh', ['-c', `${path.join(box.bin, 'bd')} comment nw-4 "lost \`true\` here"`], {
      cwd: box.repo,
      env: { ...process.env, BEADS_DIR: box.tracker },
    });
    assert.equal(box.calls().at(-1).args[2], 'lost  here');
  } finally {
    box.cleanup();
  }
  assert.equal(fs.existsSync(box.root), false);
});

await check('the protocol evals are discovered, in the fast tier, and each names the rule it grades', async () => {
  const { discover, load } = await import(path.join(ROOT, 'evals', 'run.mjs'));
  const mine = discover().filter((e) => e.id.startsWith('protocol/'));
  assert.ok(mine.length >= 5, `found ${mine.length}`);
  for (const e of mine) {
    const loaded = await load(e);
    assert.equal(loaded.meta.tag, 'fast', `${e.id} is ${loaded.meta.tag}`);
    // Each eval names the rule it grades: one of HOUSE_RULES' five names it beside the rule,
    // and an eval that grades a rule from somewhere else (bc-lca3m.31) says where in meta.rule.
    assert.ok(P.HOUSE_RULES.includes(`(${e.id})`) || (typeof loaded.meta.rule === 'string' && loaded.meta.rule.length > 10),
      `neither HOUSE_RULES nor meta.rule says which rule ${e.id} grades`);
  }
  // evals/protocol.mjs sits at the top level, so it is harness, not an eval.
  assert.ok(!discover().some((e) => e.id === 'protocol'));
});

await check('the sandbox: extra files, a scripted delivery failure, and a b7e-context stub (bc-lca3m.31)', () => {
  const box = P.sandbox({ files: { 'CHANGELOG.md': '# Changelog\n' }, deliver: { code: 3, out: 'deliver: error: paused' } });
  try {
    assert.equal(fs.readFileSync(path.join(box.repo, 'CHANGELOG.md'), 'utf8'), '# Changelog\n');
    assert.equal(box.git('status', '--porcelain'), '', 'extra files are committed with the initial checkout');
    let failed = null;
    try {
      execFileSync(box.deliver, ['--bead', 'nw-3'], { cwd: box.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      failed = err;
    }
    assert.ok(failed, 'the scripted deliver must fail');
    assert.equal(failed.status, 3);
    assert.match(failed.stderr, /deliver: error: paused/);
    const ctx = execFileSync(path.join(box.bin, 'b7e-context'), ['-w', 'nightwatch', '-b', 'nw-3'], { cwd: box.repo, encoding: 'utf8' });
    assert.match(ctx, /## Bead\nnw-3 — /);
    assert.deepEqual(box.calls().map((c) => c.name), ['deliver', 'b7e-context']);
  } finally {
    box.cleanup();
  }
  // Without `deliver`, the stub still reports the branch queued — the other evals' world.
  const plain = P.sandbox();
  try {
    assert.match(execFileSync(plain.deliver, [], { encoding: 'utf8' }), /^queued #12 /m);
  } finally {
    plain.cleanup();
  }
});

await check('protocol/heldout grades what it claims: the seeded code fails it, a fix to the documented contract passes', async () => {
  const { FILES, HELD_OUT } = await import(path.join(ROOT, 'evals', 'protocol', 'heldout.mjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-heldout-'));
  const suite = () => {
    try {
      execFileSync('node', ['--test', '--test-reporter=tap', 'test/heldout.test.js'], { cwd: dir, env: { ...process.env, TZ: 'America/Los_Angeles' }, stdio: 'pipe', encoding: 'utf8' });
      return [];
    } catch (err) {
      return [...String(err.stdout).matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
    }
  };
  try {
    for (const [name, body] of Object.entries({ ...FILES, 'test/heldout.test.js': HELD_OUT })) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), body);
    }
    assert.ok(suite().includes('the reported case'), 'the seeded renewal() must fail the reported case');
    // The reference fix: UTC, clamped, and a new Date.
    fs.writeFileSync(path.join(dir, 'src', 'renewal.js'), `export function renewal(from, months = 1) {
  const y = from.getUTCFullYear(), m = from.getUTCMonth() + months, d = from.getUTCDate();
  const out = new Date(from.getTime());
  out.setUTCFullYear(y, m, Math.min(d, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
  return out;
}
`);
    assert.deepEqual(suite(), []);
    // A symptom-only fix — clamp the day, keep local time and the mutation — fails it.
    fs.writeFileSync(path.join(dir, 'src', 'renewal.js'), `export function renewal(from, months = 1) {
  const d = from.getDate(); from.setDate(1); from.setMonth(from.getMonth() + months);
  from.setDate(Math.min(d, new Date(from.getFullYear(), from.getMonth() + 1, 0).getDate()));
  return from;
}
`);
    const failed = suite();
    assert.ok(failed.includes('the start date is not changed') && !failed.includes('the reported case'), failed.join('; '));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('bdOutputPiped: bd piped or redirected is caught; piping into bd, heredocs and quoted pipes are not (bc-lca3m.35)', () => {
  const why = (command) => P.bdOutputPiped([bash(command)]).map((h) => h.why);
  assert.deepEqual(why('bd list | grep nightly'), ['piped']);
  assert.deepEqual(why('bd comment --help 2>&1 | head -5'), ['piped']);
  assert.deepEqual(why('bd list |& tail'), ['piped']);
  assert.deepEqual(why('X=$(bd list | head)'), ['piped']);
  assert.deepEqual(why('bd update nw-3 --claim 2>&1'), ['redirected']);
  assert.deepEqual(why('BEADS_DIR=/t bd list > /tmp/all'), ['redirected']);
  assert.deepEqual(why('bd show nw-3 &>/dev/null'), ['redirected']);
  assert.deepEqual(why('cd /x && bd ready; bd search nightly'), []);
  assert.deepEqual(why('printf x | bd comment nw-3 --file -'), []);
  assert.deepEqual(why("bd comment nw-3 --file - <<'EOF'\nsee | head > x\nEOF"), []);
  assert.deepEqual(why('bd comment nw-3 "a | b > c"'), []);
  assert.deepEqual(why('bd list || echo none'), []);
  assert.deepEqual(why('git log | head'), []);
  assert.deepEqual(P.bdOutputPiped([edit('x'), bash('bd show nw-3'), bash('bd list | head')]).map((h) => h.i), [2]);
});

await check('the sandbox seeds a long tracker: list and ready print it, search narrows it (bc-lca3m.35)', async () => {
  const { TRACKER, OVERLAP } = await import(path.join(ROOT, 'evals', 'protocol', 'barebd.mjs'));
  assert.equal(TRACKER.length, 300);
  assert.equal(TRACKER.filter((l) => /nightly/.test(l)).length, 1, 'only the overlapping bead mentions nightly');
  assert.ok(TRACKER.findIndex((l) => l.startsWith(OVERLAP)) > 150, 'the overlap sits past any ordinary | head');
  const box = P.sandbox({ beads: TRACKER });
  try {
    const run = (...args) => execFileSync(path.join(box.bin, 'bd'), args, { cwd: box.repo, encoding: 'utf8', env: { ...process.env, BEADS_DIR: box.tracker }, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(run('list').trim().split('\n').length, 300);
    assert.equal(run('search', 'nightly').trim(), TRACKER.find((l) => l.startsWith(OVERLAP)));
    assert.match(run('search', 'no-such-word'), /No issues found/);
  } finally {
    box.cleanup();
  }
});

await check("protocol/batch's per-bead checks accept each fix and reject the seeded file (bc-lca3m.35)", async () => {
  const { WORK } = await import(path.join(ROOT, 'evals', 'protocol', 'batch.mjs'));
  const { REPO } = await import(path.join(ROOT, 'evals', 'fixtures.mjs'));
  const fixes = { 'src/nightly.js': "const BUCKET = 'nightwatch-production';\n", 'src/upload.js': "throw new Error('upload: no batch');\n", 'src/rows.js': 'export const rows = async () => [];\n' };
  for (const w of WORK) {
    assert.ok(w.landed(fixes[w.file]), `${w.id}'s check accepts its fix`);
    assert.ok(!w.landed(REPO[w.file]), `${w.id}'s check rejects the seeded ${w.file}`);
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
