#!/usr/bin/env node
/**
 * `lib/shard.js` and `bin/b7e-shard` — every suite lands in exactly one CI shard.
 *
 *     npm test
 *     node test/shard.mjs
 *
 * The one property that matters (bc-xlz32.4): shard the suites N ways, run all N, union
 * the results, and you must get back exactly the list `scripts/test.mjs --list` would have
 * given you — no suite silently dropped (a hole in CI coverage nobody would see, because
 * the run still goes green) and no suite silently duplicated (wasted runner minutes, and a
 * stateful suite raced against itself would flake with no local repro). This checks that
 * property directly, for every shard count `.github/workflows/test.yml` actually asks for
 * plus a couple it does not, against both a synthetic list and the real suite list this
 * repo currently has — and separately smoke-tests `bin/b7e-shard` itself, since the pure
 * function passing proves nothing about the CLI's argv handling.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSuites, REPO_ROOT } from '../lib/gate.js';
import { narrowTo, shardOf } from '../lib/shard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CLI = path.join(ROOT, 'bin', 'b7e-shard');

let failures = 0;
let ran = 0;
const ok = (name) => {
  ran += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};
const bad = (name, detail) => {
  ran += 1;
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};

/** Union of every shard, with duplicate-count and coverage checked separately. */
const checkPartition = (label, suites, total) => {
  const shards = Array.from({ length: total }, (_, i) => shardOf(suites, i, total));
  const union = shards.flat();
  const seen = new Map();
  for (const s of union) seen.set(s, (seen.get(s) || 0) + 1);

  const dropped = suites.filter((s) => !seen.has(s));
  const duped = [...seen.entries()].filter(([, n]) => n > 1).map(([s]) => s);
  const extra = union.filter((s) => !suites.includes(s));

  if (dropped.length) bad(`${label}: total=${total} drops nothing`, `dropped: ${dropped.slice(0, 5).join(', ')}`);
  else if (duped.length) bad(`${label}: total=${total} duplicates nothing`, `duplicated: ${duped.slice(0, 5).join(', ')}`);
  else if (extra.length) bad(`${label}: total=${total} invents nothing`, `unexpected: ${extra.slice(0, 5).join(', ')}`);
  else if (union.length !== suites.length) bad(`${label}: total=${total} union is the same size as the input`, `${union.length} vs ${suites.length}`);
  else ok(`${label}: total=${total} — ${total} shards union to exactly the input (${suites.length} suites)`);
};

const synthetic = Array.from({ length: 53 }, (_, i) => `test/fake${String(i).padStart(2, '0')}.mjs`);
for (const total of [1, 2, 3, 4, 7, 53, 100]) checkPartition('synthetic list', synthetic, total);

const real = discoverSuites(REPO_ROOT);
if (!real.length) bad('discoverSuites(REPO_ROOT) finds suites to shard', 'got an empty list — is this run from the repo?');
else {
  ok(`discoverSuites(REPO_ROOT) finds suites to shard (${real.length})`);
  for (const total of [1, 4]) checkPartition('this repo\'s actual suite list', real, total);
}

/** `shardOf` refuses rather than silently misbehaving on nonsense input. */
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};
if (throws(() => shardOf(['a'], 0, 0))) ok('shardOf refuses total=0');
else bad('shardOf refuses total=0', 'did not throw');
if (throws(() => shardOf(['a'], -1, 4))) ok('shardOf refuses a negative index');
else bad('shardOf refuses a negative index', 'did not throw');
if (throws(() => shardOf(['a'], 4, 4))) ok('shardOf refuses index === total');
else bad('shardOf refuses index === total', 'did not throw');
if (throws(() => shardOf(['a'], 1.5, 4))) ok('shardOf refuses a non-integer index');
else bad('shardOf refuses a non-integer index', 'did not throw');

/** `bin/b7e-shard` itself: argv parsing, and it prints what `shardOf` would. */
const runCli = (args) => execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

{
  const total = 4;
  const cliUnion = [];
  for (let i = 0; i < total; i++) {
    const printed = runCli(['--index', String(i), '--total', String(total)]).split('\n').filter(Boolean);
    cliUnion.push(...printed);
  }
  const expected = shardOf(real, 0, total)
    .concat(shardOf(real, 1, total), shardOf(real, 2, total), shardOf(real, 3, total));
  if (cliUnion.length === expected.length && cliUnion.every((s, i) => s === expected[i])) {
    ok(`bin/b7e-shard prints exactly what shardOf() computes, across all ${total} shards`);
  } else {
    bad('bin/b7e-shard prints exactly what shardOf() computes', `${cliUnion.length} lines vs ${expected.length} expected`);
  }
}

/* ---------------------------------------------- narrowTo — a pull request's slice (bc-xlz32.8) */

{
  const wanted = [real[real.length - 1], real[3], real[1]];
  const narrowed = narrowTo(real, wanted);
  if (narrowed.length === 3 && narrowed.every((s, i) => s === [real[1], real[3], real[real.length - 1]][i])) {
    ok('narrowTo keeps discoverSuites() order, not the order it was asked in');
  } else {
    bad('narrowTo keeps discoverSuites() order', narrowed.join(' '));
  }

  if (narrowTo(real, []).length === real.length && narrowTo(real, null).length === real.length) {
    ok('an empty narrowing is the whole roster — nothing matched means run everything');
  } else {
    bad('an empty narrowing is the whole roster', `${narrowTo(real, []).length} vs ${real.length}`);
  }

  const withStranger = narrowTo(real, [real[2], 'scripts/spacebar-check.mjs']);
  if (withStranger.length === 1 && withStranger[0] === real[2]) {
    ok('a suite the gate has never heard of is dropped, not passed on to --only');
  } else {
    bad('a suite the gate has never heard of is dropped', withStranger.join(' '));
  }

  // The partition invariant has to survive narrowing too: four shards of a narrowed list,
  // unioned, are that list — not a suite more (a stateful suite run twice) and not one
  // fewer (a hole CI would go green through).
  checkPartition('a narrowed list, sharded 4 ways', narrowTo(real, real.filter((_, i) => i % 7 === 0)), 4);
}

{
  // The one part of bc-xlz32.8 that is shell rather than JavaScript, and the one whose
  // failure mode is silent and expensive: `b7e-gate` handed no `--only` at all runs every
  // suite, so a shard whose narrowed slice came out empty must exit, not fall through to
  // an unguarded `$ONLY_ARGS`. Asserted as text because there is nowhere else to assert it.
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
  const guards = /if \[ ! -s slice\.txt \]/.test(wf) && /--from affected\.txt/.test(wf);
  if (guards) ok('the workflow refuses to run a shard whose narrowed slice is empty');
  else bad('the workflow refuses to run a shard whose narrowed slice is empty', 'the -s slice.txt guard is gone — an empty slice would run every suite');
}

{
  // bc-rcrt.2 gave a downmerged branch the whole roster; bc-3crv6 narrows it on its own
  // diff against the base's tip, like any other branch. The step is shell inside YAML. It is lifted out of the workflow and
  // actually run, against a real repo, with the two shas GitHub would pass it and a
  // stand-in `bin/b7e-affected`. The only question is whether it narrowed, meaning whether
  // affected.txt exists afterwards: a missing affected.txt is how the next step spells
  // "every suite".
  const check = (name, cond, detail) => (cond ? ok(name) : bad(name, detail));
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8').split('\n');
  const at = wf.findIndex((l) => /- name: Work out which suites this pull request affects/.test(l));
  const runAt = wf.findIndex((l, i) => i > at && /^\s*run: \|\s*$/.test(l));
  const indent = runAt < 0 ? 0 : wf[runAt].match(/^\s*/)[0].length;
  const body = [];
  for (let i = runAt + 1; runAt > 0 && i < wf.length; i++) {
    if (wf[i].trim() && wf[i].match(/^\s*/)[0].length <= indent) break;
    body.push(wf[i].slice(indent + 2));
  }
  const script = body.join('\n');
  check('the narrowing step reads its shas from env, not from an interpolation inside the script', at > 0 && runAt > at && /BASE_SHA/.test(script) && !/\$\{\{/.test(script), script.slice(0, 200));
  // bc-xl7n.227: push: main narrows, and the whole roster moved to a nightly schedule.
  const stepIf = wf.slice(at, runAt).join('\n');
  check('the narrowing step runs on a push as well as a pull request', /github\.event_name == 'push'/.test(stepIf) && /github\.event\.before/.test(stepIf), stepIf);
  check('a nightly schedule runs the whole roster', /^\s*schedule:\s*$/m.test(wf.join('\n')) && /cron: '[^']+'/.test(wf.join('\n')), 'no schedule trigger');

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-shard-downmerge-'));
  const g = (...a) =>
    execFileSync('git', a, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' },
    }).trim();
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(repo, file), `${msg}\n`);
    g('add', file);
    g('commit', '-q', '-m', msg);
    return g('rev-parse', 'HEAD');
  };
  const step = (base, head) => {
    fs.rmSync(path.join(repo, 'affected.txt'), { force: true });
    fs.rmSync(path.join(repo, 'changed.txt'), { force: true });
    try {
      // `bash -e`, because that is what a GitHub `run:` step is.
      execFileSync('bash', ['-e', '-c', script], { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BASE_SHA: base, HEAD_SHA: head } });
    } catch (e) {
      return { exit: e.status, narrowed: null, changed: [], out: `${e.stdout}${e.stderr}` };
    }
    const changedPath = path.join(repo, 'changed.txt');
    const changed = fs.existsSync(changedPath) ? fs.readFileSync(changedPath, 'utf8').split('\n').filter(Boolean) : [];
    return { exit: 0, narrowed: fs.existsSync(path.join(repo, 'affected.txt')), changed };
  };
  try {
    g('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'bin'));
    // The stand-in names one suite for whatever it is asked about.
    fs.writeFileSync(path.join(repo, 'bin', 'b7e-affected'), "console.log('test/x.mjs');\n");
    g('add', 'bin');
    g('commit', '-q', '-m', 'root');
    commit('a.txt', 'main one');
    g('checkout', '-q', '-b', 'topic');
    const own = commit('b.txt', 'the branch');
    g('checkout', '-q', 'main');
    const moved = commit('c.txt', 'main moves on');

    // GitHub checks out a synthetic merge of the pull request onto its base, so HEAD is a
    // merge commit even for a branch that never brought main in. The rule must ignore that.
    g('checkout', '-q', '--detach', moved);
    g('merge', '-q', '--no-ff', '-m', 'synthetic', own);
    const plain = step(moved, own);
    check('a branch that never merged main in is narrowed, synthetic merge HEAD or not', plain.exit === 0 && plain.narrowed === true, JSON.stringify(plain));

    check('and it narrows on its own files only', plain.changed.join(' ') === 'b.txt', plain.changed.join(' '));

    // The queue's downmerge: main merged into the branch, as pr.updateBranch does it.
    // bc-3crv6: it narrows on its own files, the same as a branch that never merged main.
    g('checkout', '-q', 'topic');
    g('merge', '-q', '--no-ff', '-m', "Merge branch 'main' into topic", 'main');
    const down = g('rev-parse', 'HEAD');
    g('checkout', '-q', '--detach', moved);
    g('merge', '-q', '--no-ff', '-m', 'synthetic', down);
    const combined = step(moved, down);
    check('a downmerged branch is narrowed', combined.exit === 0 && combined.narrowed === true, JSON.stringify(combined));
    check('on its own files, not on what the downmerge brought in', combined.changed.join(' ') === 'b.txt', combined.changed.join(' '));

    // A branch that downmerged and then committed again narrows on all of its own commits.
    g('checkout', '-q', 'topic');
    const later = commit('d.txt', 'more on the branch');
    g('checkout', '-q', '--detach', moved);
    g('merge', '-q', '--no-ff', '-m', 'synthetic', later);
    const after = step(moved, later);
    check('a branch that downmerged earlier and committed since narrows on all its own commits', after.exit === 0 && after.narrowed === true && after.changed.join(' ') === 'b.txt d.txt', JSON.stringify(after));
    const unknown = step('0'.repeat(40), own);
    check('a sha the clone does not have is not narrowed, and does not fail the step', unknown.exit === 0 && unknown.narrowed === false, JSON.stringify(unknown));

    // bc-xl7n.227: a push to main narrows too, with BASE_SHA = `before` and HEAD_SHA = the
    // pushed sha, so the diff is exactly what the merge landed — not what main already had.
    g('checkout', '-q', 'main');
    g('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', later);
    const landed = g('rev-parse', 'HEAD');
    g('checkout', '-q', '--detach', landed);
    const push = step(moved, landed);
    check('a push to main narrows on what the merge landed', push.exit === 0 && push.narrowed === true && push.changed.join(' ') === 'b.txt d.txt', JSON.stringify(push));
    const firstPush = step('0'.repeat(40), landed);
    check('a first push (before is all zeros) runs the whole roster', firstPush.exit === 0 && firstPush.narrowed === false, JSON.stringify(firstPush));

    // bc-w75jm: every file placed, no suite selected (an android/-only diff) is "nothing
    // to run", which has to be said with a marker, because an empty affected.txt reads as
    // the whole roster. An unplaced file (exit 1, empty stdout) must not leave the marker.
    const marker = path.join(repo, 'nothing-to-run');
    const withStandIn = (src) => {
      fs.writeFileSync(path.join(repo, 'bin', 'b7e-affected'), src);
      fs.rmSync(marker, { force: true });
      return step(moved, own);
    };
    const none = withStandIn('');
    check('every file placed and no suite selected leaves the nothing-to-run marker', none.exit === 0 && fs.existsSync(marker), JSON.stringify(none));
    const shrug = withStandIn('process.exit(1);\n');
    check('an unplaced file (b7e-affected exits 1) does not', shrug.exit === 0 && !fs.existsSync(marker), JSON.stringify(shrug));
    const some = withStandIn("console.log('test/x.mjs');\n");
    check('nor does a narrowed list with suites in it', some.exit === 0 && !fs.existsSync(marker), JSON.stringify(some));
    const runStep = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8');
    check('and the suite step exits before b7e-gate when the marker is there', /if \[ -f nothing-to-run \]; then [^\n]*exit 0; fi\n\s*FROM=""/.test(runStep), 'guard missing or moved');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

{
  const fromFile = path.join(ROOT, 'package.json'); // deliberately not a suite list
  const printed = execFileSync(process.execPath, [CLI, '--index', '0', '--total', '1', '--from', fromFile], { encoding: 'utf8' }).split('\n').filter(Boolean);
  if (printed.length === 0) ok('bin/b7e-shard --from a file naming no known suite prints nothing');
  else bad('bin/b7e-shard --from a file naming no known suite prints nothing', printed.join(' '));
}

try {
  execFileSync(process.execPath, [CLI, '--index', '0', '--total', '4', '--from', path.join(ROOT, 'no-such-list.txt')], { encoding: 'utf8', stdio: 'pipe' });
  bad('bin/b7e-shard refuses an unreadable --from', 'exited 0');
} catch (e) {
  if (e.status === 2) ok('bin/b7e-shard refuses an unreadable --from (exit 2)');
  else bad('bin/b7e-shard refuses an unreadable --from', `exited ${e.status}, wanted 2`);
}

try {
  execFileSync(process.execPath, [CLI, '--index', '9', '--total', '4'], { encoding: 'utf8', stdio: 'pipe' });
  bad('bin/b7e-shard refuses an out-of-range --index', 'exited 0');
} catch (e) {
  if (e.status === 2) ok('bin/b7e-shard refuses an out-of-range --index (exit 2)');
  else bad('bin/b7e-shard refuses an out-of-range --index', `exited ${e.status}, wanted 2`);
}

console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n\x1b[32mall ${ran} checks passed\x1b[0m\n`);
process.exit(failures ? 1 : 0);
