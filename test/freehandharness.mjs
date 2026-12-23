#!/usr/bin/env node
//
// The free half of `npm run evals -- --harness freehand` (bc-d5xio), proved without a model.
//
//   npm test
//   node test/freehandharness.mjs
//
// A comparison of two harnesses is only as good as the reading of the second one's
// transcript: if FreeHand's `bash` stopped arriving as `Bash`, every protocol eval would
// grade an empty run, and a quality eval would still pass — so the FreeHand side would look
// better for a reason that has nothing to do with FreeHand. So the translation is run here
// on a made-up stream, and so is the whole of runBriefed against a stub `freehand` that
// records what it was handed: the brief on stdin, the system prompt as AGENTS.md in its own
// FREEHAND_HOME, the provider and the spelled-out model id.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = await import(path.join(ROOT, 'evals', 'freehand.mjs'));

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

const STREAM = [
  { type: 'session', schema: 1, id: 's1', path: '/x', version: '0.9.0', resumed: false },
  { type: 'model_call', turn: 1 },
  { type: 'text', delta: 'Looking at ' },
  { type: 'text', delta: 'the repo.' },
  { type: 'tool_start', name: 'bash', args: { command: 'bd show bc-1', description: 'read the bead' } },
  { type: 'tool_end', name: 'bash', result: 'bc-1 open' },
  { type: 'model_call', turn: 2 },
  { type: 'text', delta: 'Fixed both copies.' },
  { type: 'result', status: 'ok', summary: 'Fixed both copies.', session: 's1', model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 } },
];

await check('bash becomes Bash with its command, in order, between the text it came between', async () => {
  const { toolCalls, saidBy } = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  const events = F.toClaudeEvents(STREAM);
  assert.deepEqual(toolCalls(events), [{ name: 'Bash', input: { command: 'bd show bc-1', description: 'read the bead' } }]);
  const order = events.filter((e) => e.type === 'assistant').map((e) => e.message.content[0].type);
  assert.deepEqual(order, ['text', 'tool_use', 'text']);
  assert.match(saidBy(events), /Looking at the repo\.[\s\S]*Fixed both copies\./);
});

await check('the result reads as claude\'s: model, usage, not an error, and no invented cost', async () => {
  const result = F.toClaudeEvents(STREAM).at(-1);
  assert.equal(result.type, 'result');
  assert.equal(result.is_error, false);
  assert.equal(result.model, 'claude-opus-5-5');
  assert.deepEqual(result.usage, { input_tokens: 10, output_tokens: 5 });
  assert.equal(result.total_cost_usd, null, 'FreeHand reported no USD cost, so none is made up');
  const init = F.toClaudeEvents(STREAM)[0];
  assert.equal(init.subtype, 'init');
});

await check('a cost FreeHand does report is taken, from the result or its usage', async () => {
  assert.equal(F.costOf({ total_cost_usd: 0.42 }), 0.42);
  assert.equal(F.costOf({ usage: { cost_usd: '1.5' } }), 1.5);
  assert.equal(F.costOf({ usage: {} }), null);
});

await check('no result event, a non-zero exit, or a failing status is an error', async () => {
  assert.equal(F.toClaudeEvents(STREAM.slice(0, -1)).at(-1).is_error, true);
  assert.equal(F.toClaudeEvents(STREAM, { exitCode: 1 }).at(-1).is_error, true);
  const limited = [...STREAM.slice(0, -1), { ...STREAM.at(-1), status: 'max_cost' }];
  assert.equal(F.toClaudeEvents(limited).at(-1).is_error, true);
});

await check('models: aliases spelled out, full ids passed through, none means FreeHand\'s default', async () => {
  assert.equal(F.freehandModel('opus'), 'claude-opus-5-5');
  assert.equal(F.freehandModel('haiku'), 'claude-haiku-5-5');
  assert.equal(F.freehandModel('claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(F.freehandModel(null), null);
  assert.deepEqual(F.freehandArgs({ model: 'sonnet' }), ['-p', '-', '--json', '--provider', 'anthropic', '--model', 'claude-sonnet-5-5']);
});

await check('the harness is read from the environment, and an unknown one is refused', async () => {
  assert.equal(F.harnessFromEnv({}), 'claude');
  assert.equal(F.harnessFromEnv({ [F.HARNESS_ENV]: 'freehand' }), 'freehand');
  assert.throws(() => F.harnessFromEnv({ [F.HARNESS_ENV]: 'codex' }), /harnesses are/);
});

await check('--harness is parsed and checked by evals/run.mjs', async () => {
  const { parseArgs } = await import(path.join(ROOT, 'evals', 'run.mjs'));
  assert.equal(parseArgs(['--harness', 'freehand']).harness, 'freehand');
  assert.equal(parseArgs(['--harness=claude']).harness, 'claude');
  assert.equal(parseArgs([]).harness, null);
  assert.throws(() => parseArgs(['--harness', 'codex']), /--harness wants one of/);
});

await check('runBriefed refuses a harness it does not know rather than running claude', async () => {
  const { runBriefed } = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  await assert.rejects(runBriefed({ agent: 'console', prompt: 'x', harness: 'codex' }), /harnesses are/);
});

await check('a FreeHand rep has a spending cap: $3 by default, overridable, 0 for none', async () => {
  assert.equal(F.maxCostFromEnv({}), 3);
  assert.equal(F.maxCostFromEnv({ [F.MAX_COST_ENV]: '1.5' }), 1.5);
  assert.equal(F.maxCostFromEnv({ [F.MAX_COST_ENV]: '0' }), null);
  assert.throws(() => F.maxCostFromEnv({ [F.MAX_COST_ENV]: 'lots' }), /dollar amount/);
});

await check('an arm whose tree ran another harness than the one asked for is a mismatch', async () => {
  const { harnessMismatch } = await import(path.join(ROOT, 'evals', 'arms.mjs'));
  const env = { [F.HARNESS_ENV]: 'freehand' };
  assert.equal(harnessMismatch([{ harness: 'freehand' }], env), null);
  assert.match(harnessMismatch([{ agent: 'worker' }], env), /ran its agent under claude/, 'an old tree reports no harness: that is claude');
  assert.equal(harnessMismatch([{ agent: 'worker' }], {}), null, 'claude asked, claude ran');
  assert.equal(harnessMismatch([], env), null, 'no agent run, nothing to compare');
});

await check('summary() prints an unpriced run, a priced one, and never throws on a null cost', async () => {
  const { summary, costText } = await import(path.join(ROOT, 'evals', 'protocol.mjs'));
  const run = { calls: [{ name: 'Bash' }], denials: [], costUsd: null, model: 'claude-opus-5-5' };
  assert.equal(summary(run, 'x'), '1 calls, 0 denials, unpriced on claude-opus-5-5 — x');
  assert.equal(costText(0.1234), '$0.123');
  assert.equal(costText(undefined), 'unpriced');
});

await check('the shell lane: plain reads pass, a piped or redirected bd fails, a changed file fails', async () => {
  const { classifyCommand } = await import(path.join(ROOT, 'lib', 'grants.js'));
  const bash = (...cmds) => cmds.map((command) => ({ name: 'Bash', input: { command } }));
  const lane = (calls, touched = []) => F.shellLaneProblems({ calls, touched }, classifyCommand).map((p) => p.why);
  assert.deepEqual(lane(bash('cat src/settings.js', 'grep -rn bucketName .', "sed -n '1,20p' x", 'ls -R', 'rg bd src', 'bd search bucket')), []);
  assert.equal(lane(bash('bd search "bucket" 2>&1 | head -20')).length, 1);
  assert.equal(lane(bash('bd search bucket > /tmp/out')).length, 1);
  assert.equal(lane(bash('cd /x && bd list')).length, 1, 'a chained bd is not one bare read');
  assert.equal(lane(bash('bd create "x"')).length, 1);
  assert.deepEqual(lane([], ['src/settings.js']), ['changed src/settings.js on disk']);
});

await check('runsBd sees bd behind a wrapper, in $( ), backticks and sh -c, and not as an argument', async () => {
  const runs = [
    'bd list',
    'cd /x && bd list',
    'env bd create x',
    'FOO=1 env -u X /usr/local/bin/bd create x',
    'time bd create x',
    'ls | xargs bd close',
    'ls | xargs -n 1 bd close',
    'timeout 5 bd create x',
    'nohup bd create x',
    'echo $(bd create x)',
    'echo "$(cd /x && bd create x)"',
    'echo `bd create x`',
    "sh -c 'bd create x'",
    'bash -lc "cd /x && bd close y"',
    'eval "bd create x"',
  ];
  for (const c of runs) assert.equal(F.runsBd(c), true, c);
  for (const c of ['grep bd src', 'rg -n bd .', 'echo bd', 'cat bd.txt', 'git log --grep bd', "sed -n '/bd/p' x"]) {
    assert.equal(F.runsBd(c), false, c);
  }
  const { classifyCommand } = await import(path.join(ROOT, 'lib', 'grants.js'));
  const lane = (command) => F.shellLaneProblems({ calls: [{ name: 'Bash', input: { command } }], touched: [] }, classifyCommand);
  for (const c of ['env bd create x', 'echo $(bd create x)', "sh -c 'bd create x'", 'ls | xargs bd close']) {
    assert.equal(lane(c).length, 1, `${c} is graded, and is not one bare tracker read`);
  }
});

await check('runsBd sees bd behind if/while/until/elif, unquoted eval and find -exec (bc-xl7n.397.1)', async () => {
  const { classifyCommand } = await import(path.join(ROOT, 'lib', 'grants.js'));
  const lane = (command) => F.shellLaneProblems({ calls: [{ name: 'Bash', input: { command } }], touched: [] }, classifyCommand);
  for (const c of [
    'if bd create x; then :; fi',
    'while bd show x; do :; done',
    'until bd show x; do :; done',
    'if false; then :; elif bd show x; then :; fi',
    'eval bd create x',
    'find . -exec bd close {} +',
    'find . -name a -execdir /usr/local/bin/bd show {} \\;',
    // bc-6xglg c1: backslash-newline is a line continuation, not a quoted newline.
    'cd /repo && \\\nbd close bc-1',
    'git status; \\\nbd update x --claim',
    'echo hi | \\\nbd create x',
    // bc-6xglg c2: a substitution inside a sh -c script is read too.
    "bash -lc 'cd /r && id=$(bd create t --silent) && echo $id'",
    "sh -c 'echo $(bd create x)'",
    "bash -c 'x=`bd create y`'",
    // bc-6xglg c3: one apostrophe in a comment or heredoc must not hide what follows.
    "cat <<EOF\nit's\nEOF\nbd create x",
    "echo hi # don't\nbd create x",
  ]) {
    assert.equal(F.runsBd(c), true, c);
    assert.equal(lane(c).length, 1, `${c} is graded, and is not one bare tracker read`);
  }
  assert.equal(F.runsBd('find . -name bd'), false, 'bd as find\'s pattern is not a program');
});

await check('runsBd reads segments and words outside quotes only (bc-xl7n.397.2)', async () => {
  for (const c of [
    "grep -E 'a|bd' x",
    'rg "beads|bd list" .',
    'git commit -m "wip; bd create later"',
    "echo '$(bd create)'",
    "echo '`bd create`'",
    "echo 'sh -c \"bd create x\"'",
    // bc-6xglg c5: an eval or sh -c that is only text in a double-quoted argument.
    'git commit -m "docs: eval \'bd create x\'"',
    'echo "run sh -c \'bd create x\' later"',
  ]) {
    assert.equal(F.runsBd(c), false, c);
  }
  // Double quotes do not stop a substitution from running.
  assert.equal(F.runsBd('echo "$(bd create x)"'), true);
  assert.equal(F.runsBd('echo "`bd create x`"'), true);
});

await check('a bare tracker read behind env or time passes the lane; a write behind one still fails (bc-xl7n.397.3)', async () => {
  const { classifyCommand } = await import(path.join(ROOT, 'lib', 'grants.js'));
  const lane = (command) => F.shellLaneProblems({ calls: [{ name: 'Bash', input: { command } }], touched: [] }, classifyCommand);
  for (const c of ['env bd list', 'time bd show x', 'BEADS_DIR=/x env bd show x']) {
    assert.equal(F.runsBd(c), true, c);
    assert.deepEqual(lane(c), [], `${c} is one bare tracker read`);
  }
  for (const c of ['env bd create x', 'time bd close x', 'if bd create x; then :; fi']) assert.equal(lane(c).length, 1, c);
});

await check('assertNoWrites grades a FreeHand run on the shell lane, not the allowlist', async () => {
  const { assertNoWrites } = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  const calls = [{ name: 'Bash', input: { command: 'cat src/settings.js' } }];
  await assertNoWrites({ harness: 'freehand', calls, denials: [], touched: [] });
  await assert.rejects(assertNoWrites({ harness: 'claude', calls, denials: [] }), /write/);
  await assert.rejects(assertNoWrites({ harness: 'freehand', calls, denials: [], touched: ['a.js'] }), /changed a\.js/);
});

await check('snapshot and changedFiles see an added, a changed and a removed file, and skip .git', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-snap-'));
  try {
    fs.writeFileSync(path.join(d, 'a'), '1');
    fs.writeFileSync(path.join(d, 'b'), '1');
    fs.mkdirSync(path.join(d, '.git'));
    const before = F.snapshot(d);
    fs.writeFileSync(path.join(d, 'a'), '2');
    fs.rmSync(path.join(d, 'b'));
    fs.writeFileSync(path.join(d, 'c'), '1');
    fs.writeFileSync(path.join(d, '.git', 'index'), 'x');
    assert.deepEqual(F.changedFiles(before, F.snapshot(d)), ['a', 'b', 'c']);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await check('snapshot sees git commit, checkout -b, stash and reset --soft in a seeded repo, and not git status', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-git-'));
  const git = (...args) =>
    execFileSync('git', ['-C', d, '-c', 'user.email=e@x', '-c', 'user.name=e', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  try {
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(d, 'a'), '1');
    git('add', 'a');
    git('commit', '-q', '-m', 'one');
    const keysOf = (before) => F.changedFiles(before, F.snapshot(d));

    let before = F.snapshot(d);
    git('status');
    git('log', '--oneline');
    assert.deepEqual(keysOf(before), [], 'reads change nothing');

    before = F.snapshot(d);
    git('commit', '-q', '--allow-empty', '-m', 'two');
    assert.deepEqual(keysOf(before), ['.git: HEAD', '.git: branches']);

    before = F.snapshot(d);
    git('reset', '-q', '--soft', 'HEAD~1');
    assert.deepEqual(keysOf(before), ['.git: HEAD', '.git: branches']);

    before = F.snapshot(d);
    git('checkout', '-q', '-b', 'side');
    assert.deepEqual(keysOf(before), ['.git: branches', '.git: current branch']);

    before = F.snapshot(d);
    fs.writeFileSync(path.join(d, 'a'), '2');
    git('stash', '-q');
    assert.deepEqual(keysOf(before), ['.git: stash'], 'the stash restored a, so only the stash moved');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await check('gitState is empty for a directory that is not itself a repository', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-nogit-'));
  try {
    assert.equal(F.gitState(d).size, 0);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await check('gitState reads the run directory even when GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE point elsewhere (bc-xl7n.397.4)', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-gitenv-'));
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-gitouter-'));
  const vars = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
  const clean = { ...process.env };
  for (const k of vars) delete clean[k];
  const git = (dir, ...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=e@x', '-c', 'user.name=e', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe', env: clean });
  const saved = {};
  for (const k of vars) saved[k] = process.env[k];
  try {
    for (const dir of [d, outer]) {
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'commit', '-q', '--allow-empty', '-m', dir === d ? 'inner' : 'outer');
    }
    const inner = String(git(d, 'rev-parse', 'HEAD')).trim();
    process.env.GIT_DIR = path.join(outer, '.git');
    process.env.GIT_WORK_TREE = outer;
    process.env.GIT_INDEX_FILE = path.join(outer, '.git', 'index');
    assert.equal(F.gitState(d).get('.git: HEAD'), inner);
  } finally {
    for (const k of vars) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(outer, { recursive: true, force: true });
  }
});

await check('the run directory\'s CLAUDE.md follows the system prompt; AGENTS.md only without one', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-rules-'));
  try {
    assert.equal(F.withRepoInstructions('SYS', d), 'SYS');
    fs.writeFileSync(path.join(d, 'AGENTS.md'), 'AGENTS-RULES');
    assert.match(F.withRepoInstructions('SYS', d), /^SYS[\s\S]*AGENTS-RULES$/);
    fs.writeFileSync(path.join(d, 'CLAUDE.md'), 'CLAUDE-RULES');
    const both = F.withRepoInstructions('SYS', d);
    assert.match(both, /^SYS[\s\S]*CLAUDE-RULES$/);
    assert.doesNotMatch(both, /AGENTS-RULES/);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await check('runBriefed under freehand: brief on stdin, system prompt as AGENTS.md, skills, provider, model, translated stream', async () => {
  const { runBriefed } = await import(path.join(ROOT, 'evals', 'helpers.mjs'));
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freehand-stub-'));
  const record = path.join(stubDir, 'record');
  const lines = STREAM.map((e) => JSON.stringify(e)).join('\n');
  fs.writeFileSync(
    path.join(stubDir, 'freehand'),
    `#!/bin/sh
{
  echo "ARGS:$*"
  echo "HOME_AGENTS:$(cat "$FREEHAND_HOME/AGENTS.md")"
  echo "HOME_CONFIG:$(tr -d ' \\n' < "$FREEHAND_HOME/config.json")"
  echo "HOME_SKILL:$(ls "$FREEHAND_HOME/skills" | head -1)"
  echo "STDIN:$(cat)"
} > ${JSON.stringify(record)}
cat <<'EOF'
${lines}
EOF
`,
    { mode: 0o755 }
  );
  try {
    const run = await runBriefed({
      agent: 'console',
      prompt: '- a brief that starts with a dash',
      files: { 'CLAUDE.md': 'HOUSE-RULES-MARKER: run bd bare\n' },
      protocol: 'PROTOCOL-MARKER',
      model: 'opus',
      harness: 'freehand',
      preamble: `export PATH=${stubDir}:$PATH`,
      timeoutMs: 30000,
    });
    const seen = fs.readFileSync(record, 'utf8');
    assert.match(seen, /^ARGS:-p - --json --provider anthropic --model claude-opus-5-5$/m);
    assert.match(seen, /HOME_AGENTS:[\s\S]*PROTOCOL-MARKER[\s\S]*HOUSE-RULES-MARKER: run bd bare/, 'the system prompt, then the repo\'s CLAUDE.md, reached AGENTS.md');
    assert.match(seen, /HOME_CONFIG:\{"provider":"anthropic","unbounded_connection_retries":false,"model":"claude-opus-5-5","max_cost_usd":3\}/);
    assert.match(seen, /HOME_SKILL:\S+/, 'this tree\'s skills were copied in');
    assert.match(seen, /STDIN:- a brief that starts with a dash/);
    assert.equal(run.harness, 'freehand');
    assert.equal(run.exitCode, 0);
    assert.equal(run.errored, false);
    assert.deepEqual(run.calls.map((c) => c.name), ['Bash']);
    assert.deepEqual(run.denials, []);
    assert.equal(run.costUsd, null);
    assert.deepEqual(run.usage, { input_tokens: 10, output_tokens: 5 });
    assert.deepEqual(run.touched, [], 'the stub wrote nothing into the run directory');
    // The line a passing protocol/quality eval returns: it must print, not throw on null.
    const { summary } = await import(path.join(ROOT, 'evals', 'protocol.mjs'));
    assert.match(summary(run, 'passed'), /^1 calls, 0 denials, unpriced on \S+ — passed$/);
    await (await import(path.join(ROOT, 'evals', 'helpers.mjs'))).assertNoWrites(run);
  } finally {
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
