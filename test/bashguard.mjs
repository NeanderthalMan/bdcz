#!/usr/bin/env node
//
// scripts/bash-guard.sh — the PreToolUse hook that refuses the shell commands this setup
// used to forbid only in prose (bc-lca3m.5).
//
//   npm test
//   node test/bashguard.mjs
//
// Every rule is shown biting AND staying quiet on the near miss, because a guard nobody has
// seen fail is a guard nobody knows the shape of, and a guard that fires on prose about the
// command is one that gets switched off. HOME is a temp dir so the northwind path and the
// "inside a git checkout" walk are fixtures, not this machine.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'scripts', 'bash-guard.sh');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bashguard-'));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const dirs = {
  plain: path.join(home, 'scratch'),
  repo: path.join(home, 'proj', 'app'),
  beadcause: path.join(home, 'projects', 'beadcause'),
  worktree: path.join(home, 'projects', 'beadcause-wt-x1'),
  arch: path.join(home, 'northwind.dev', 'architecture'),
  onmain: path.join(home, 'co', 'main-checkout'),
  onbranch: path.join(home, 'co', 'bc-x1-wt'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(home, 'proj', '.git'));
fs.mkdirSync(path.join(dirs.repo, 'sub'));
// Two real checkouts for the hard-reset rule (bc-tnd4y.1), which asks git what branch the
// checkout named by -C is on.
for (const [d, branch] of [[dirs.onmain, 'main'], [dirs.onbranch, 'bc-x1-work']]) {
  for (const a of [['init', '-q', '-b', branch], ['commit', '-q', '--allow-empty', '-m', 'first']]) {
    const g = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: d, encoding: 'utf8' });
    assert.equal(g.status, 0, g.stderr);
  }
}

function run(command, cwd = dirs.plain, raw) {
  const input = raw ?? JSON.stringify({ session_id: 's', cwd, tool_name: 'Bash', tool_input: { command } });
  const r = spawnSync('bash', [SCRIPT], { input, encoding: 'utf8', env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, `exit status for ${command}: ${r.stderr}`);
  if (!r.stdout.trim()) return { kind: 'pass' };
  const out = JSON.parse(r.stdout);
  const h = out.hookSpecificOutput || {};
  if (h.permissionDecision === 'deny') return { kind: 'deny', reason: h.permissionDecisionReason };
  assert.equal(h.permissionDecision, undefined, 'a warning must never grant permission');
  return { kind: 'warn', reason: h.additionalContext, system: out.systemMessage };
}

const cases = [
  // gh auth switch
  ['deny', 'gh auth switch --user other', null, /GH_TOKEN=\$\(gh auth token --user/],
  ['deny', 'ls 2>&1 | gh auth switch'],
  ['deny', 'x=$(gh auth switch)'],
  ['deny', '/opt/homebrew/bin/gh auth switch'],
  ['pass', 'GH_TOKEN=$(gh auth token --user a) gh pr list'],
  ['pass', 'gh auth status'],
  ['pass', 'bd comment bc-1 "never run gh auth switch here"'],
  ['pass', 'ls # gh auth switch'],
  // gh run rerun, beadcause only
  ['deny', 'gh run rerun 123', dirs.beadcause, /old merge sha/i],
  ['deny', 'gh run rerun 123 --failed', path.join(dirs.worktree)],
  ['deny', 'gh run rerun 1 -R NeanderthalMan/beadcause', dirs.plain],
  ['deny', `cd ${dirs.beadcause} && gh run rerun 9`],
  ['pass', 'gh run rerun 123', dirs.plain],
  ['pass', 'gh -R other/thing run rerun 1', dirs.beadcause],
  ['pass', 'gh run view 123', dirs.beadcause],
  // bd init in a git checkout
  ['deny', 'bd init', path.join(dirs.repo, 'sub'), /bd-newws/],
  ['deny', `bd -C ${dirs.repo} init --prefix zz`],
  ['deny', 'cd ~/proj && bd init'],
  ['pass', 'bd init', dirs.plain],
  ['pass', 'bd init --skip-agents --prefix zz', dirs.repo],
  // bd dep add with captured output as the target (bc-xl7n.447)
  ['deny', 'bd dep add dv-1 "warning: beads.role not configured (GH#2950)"', null, /captured command output/],
  ['deny', 'bd dep add dv-1 $(bd create x --silent 2>&1)'],
  ['deny', 'bd dep add dv-1 `bd create x 2>&1`'],
  ['pass', 'bd dep add dv-1 dv-2'],
  ['pass', 'bd dep add dv-1 dv-2 --type blocks'],
  ['pass', 'id=$(bd create x --silent) && bd dep add dv-1 "$id"'],
  ['pass', 'bd dep list dv-1 2>&1'],
  // the incident shape: the id is captured with 2>&1 in one command, used in another
  ['deny', 'id=$(bd create "Decide: x" --silent 2>&1); echo "$id"; bd dep add dv-unolo "$id"', null, /stderr merged/],
  ['deny', 'id=$(bd q "x (y)" |& tail -1)'],
  ['deny', 'id=$(bd create x &>/dev/stdout)'],
  ['deny', 'id=`bd create x --silent 2>&1`'],
  ['deny', 'id=$( (bd create x --silent) 2>&1 )'],
  ['deny', 'BEADS_DIR=/b id=$(env BEADS_DIR=/b bd new x --silent 2>&1) && bd dep add a "$id"'],
  ['pass', 'id=$(bd create x --silent 2>/dev/null) && bd dep add dv-1 "$id"'],
  ['pass', 'out=$(bd show dv-1 2>&1)'],
  ['pass', 'bd create x --silent 2>&1'],
  ['pass', 'id=$(bd create x --silent); log=$(bd list 2>&1)'],
  ['pass', "bd comment dv-1 'do not write id=$(bd create x 2>&1)'"],
  ['deny', 'id="$(bd create x --silent 2>&1)"; bd dep add dv-1 "$id"', null, /stderr merged/],
  ['deny', 'bd dep add dv-1 "$(BEADS_DIR=/b bd q x |& tail -1)"'],
  // review c2: clean commands stay clean
  ['pass', 'bd dep add dv-1 "$(bd create x --silent)"'],
  ['pass', 'bd dep add dv-1 dv-2\nout=$(npm test 2>&1)'],
  // review c3: the flag spellings of the target, and the same words lib/edgetarget.js refuses
  ['deny', 'bd dep add dv-1 --blocked-by="warning: x"', null, /captured command output/],
  ['deny', 'bd dep add dv-1 --depends-on=Error:boom'],
  ['deny', 'bd dep add dv-1 WARNING:x'],
  ['pass', 'bd dep add dv-1 --blocked-by=dv-2'],
  // bd jira sync
  ['deny', 'bd jira sync', dirs.plain, /--pull/],
  ['deny', 'bd jira sync --push'],
  ['deny', 'bd jira sync --pull --push'],
  ['pass', 'bd jira sync --pull'],
  ['pass', 'bd jira sync --push --dry-run'],
  ['pass', 'bd jira status'],
  // bd create of a question with no effort (bc-or3e3)
  ['deny', 'bd create --type=decision --labels=human,author-decision --title="A or B?" --silent', dirs.plain, /--parent <effort>/],
  ['deny', 'bd create -l human --title x'],
  ['deny', 'bd create --title x --label human'],
  ['deny', 'bd create --title x -l=author-decision,human'],
  ['deny', 'bd new --labels human --title x'],
  ['deny', 'bd create --labels=human --parent= --title x'],
  ['deny', 'bd create --labels=human --parent "" --title x'],
  ['deny', 'cd /tmp && bd create -l human -t x'],
  ['pass', 'bd create --labels=human,author-decision --parent=cl-abc --title x'],
  ['pass', 'bd create -l human --parent cl-abc --title x'],
  ['pass', 'bd create --labels=human --parent="$(bd show cl-x --json | jq -r .[0].parent)" -t x'],
  ['pass', 'bd create --labels=humane,human-replied --title x'],
  ['pass', 'bd create --title "ask the human" --labels=handoff'],
  ['pass', 'bd list -l human'],
  ['pass', 'bd update cl-x --add-label human'],
  ['pass', `bd comment cl-1 'run bd create -l human without --parent'`],
  // bd update --notes replaces; --append-notes adds
  ['deny', 'bd update bc-1 --notes "new text"', dirs.plain, /--append-notes/],
  ['deny', 'bd update bc-1 --notes="x"'],
  ['deny', 'FOO=1 bd update bc-1 --status open --notes x'],
  ['deny', 'BD_REPLACE_NOTES=0 bd update bc-1 --notes x'],
  ['pass', 'BD_REPLACE_NOTES=1 bd update bc-1 --notes x'],
  ['pass', 'env BD_REPLACE_NOTES=1 bd update bc-1 --notes x'],
  ['pass', 'bd update bc-1 --append-notes x'],
  ['pass', 'bd update bc-1 --title "about --notes"'],
  ['pass', 'bd comment bc-1 "never bd update --notes"'],
  // grep -- PATTERN with an option after it (bc-uytt)
  ['deny', 'grep -rn -- --foo lib --exclude-dir=node_modules', dirs.plain, /FILE name/],
  ['deny', 'ugrep -n -- pat src -i'],
  ['deny', 'ls | egrep -- x - -v'],
  ['pass', 'grep -rn --exclude-dir=node_modules -- --foo lib'],
  ['pass', 'grep -n -- -pattern-with-dash file -'],
  ['pass', 'grep -rn foo lib --include=*.js'],
  ['pass', 'echo "grep -- x y --z"'],
  // git clean -x in architecture
  ['deny', 'git clean -fdx', dirs.arch, /cl- beads database/],
  ['deny', 'git clean -X -n', path.join(dirs.arch)],
  ['deny', 'cd ~/northwind.dev/architecture && git clean -xdf'],
  ['deny', 'git -C ~/northwind.dev/architecture clean -f -x'],
  ['pass', 'git clean -fd', dirs.arch],
  ['pass', 'git clean -fdx', dirs.plain],
  ['pass', 'git clean --dry-run', dirs.arch],
  // git reset --hard names its checkout with -C, and that checkout is not on main (bc-tnd4y.1)
  ['deny', 'git reset --hard HEAD~1', dirs.onbranch, /'git -C <absolute path to the checkout> reset --hard <sha>'/],
  ['deny', `cd ${dirs.onbranch} && git reset --hard HEAD`],
  ['deny', 'git stash && git reset -q --hard origin/main', dirs.onbranch],
  ['deny', `git -C ${dirs.onmain} reset --hard HEAD`, dirs.plain, /is on 'main'/],
  ['deny', `git -C ${dirs.onbranch}/../main-checkout reset --hard HEAD`, dirs.plain, /is on 'main'/],
  ['deny', 'git -C "$WT" reset --hard HEAD', dirs.plain, /through a variable/],
  ['deny', `git -C ${path.join(dirs.plain, 'nowhere')} reset --hard HEAD`, dirs.plain, /Cannot read the current branch/],
  ['pass', `git -C ${dirs.onbranch} reset --hard HEAD`],
  ['pass', `git -C "${dirs.onbranch}" reset -q --hard HEAD`, dirs.onmain],
  ['pass', 'git reset --soft HEAD~1', dirs.onmain],
  ['pass', 'git reset HEAD some/file', dirs.onmain],
  ['pass', 'bd comment bc-1 "never git reset --hard without -C"'],
  // a pattern kill naming a gate takes every session's gate (bc-tnd4y.1)
  ['deny', 'pkill -f b7e-gate', dirs.plain, /kill <pid>/],
  ['deny', 'killall beadcause-gate'],
  ['deny', 'sudo pkill -9 -f bin/b7e-gate'],
  ['deny', 'pgrep -f b7e-gate | xargs kill', dirs.plain, /xargs kill/],
  ['deny', "ps aux | grep beadcause-gate | awk '{print $2}' | xargs -r kill -9"],
  ['pass', 'pgrep -af b7e-gate'],
  ['pass', 'kill 12345'],
  ['pass', 'pkill -f my-dev-server'],
  ['pass', 'git ls-files | xargs wc -l'],
  ['pass', 'bd remember "never pkill -f b7e-gate"'],
  ['pass', 'echo "pgrep -f b7e-gate | xargs kill"'],
  // …and the same kill written as a substitution (bc-tnd4y.14.4)
  ['deny', 'kill $(pgrep -f b7e-gate)', dirs.plain, /machine-wide kill/],
  ['deny', 'kill `pgrep -f b7e-gate`', dirs.plain, /machine-wide kill/],
  ['deny', 'kill -9 $(pgrep -f bin/b7e-gate) 2>/dev/null'],
  ['deny', 'sudo kill -TERM `pgrep -f beadcause-gate`'],
  ['deny', "kill $(ps aux | grep b7e-gate | awk '{print $2}')"],
  ['deny', 'kill "$(pgrep -f b7e-gate)"'],
  ['deny', 'cd /tmp && kill $(pgrep -f b7e-gate) || true'],
  ['pass', 'kill $(pgrep -f my-dev-server)'],
  ['pass', 'kill `cat /tmp/beadcause-gate-123.pid`'],
  ['pass', 'kill $(cat /tmp/beadcause-gate-123.pid); pgrep -af b7e-gate'],
  ['pass', 'echo $(pgrep -af b7e-gate); kill 12345'],
  ['pass', 'kill 12345 && pgrep -af b7e-gate'],
  ['pass', 'bd comment bc-1 "never kill $(pgrep -f b7e-gate)"'],
  // a gate substitution after another one on the same kill (bc-tnd4y.29.1)
  ['deny', 'kill $(cat p) $(pgrep -f b7e-gate)', dirs.plain, /machine-wide kill/],
  ['deny', 'kill `cat p` `pgrep -f b7e-gate`'],
  ['deny', 'kill -9 $(cat a) 12 $(echo $(cat b)) $(pgrep -f b7e-gate)'],
  ['pass', 'kill $(cat p) $(cat q); pgrep -af b7e-gate'],
  ['pass', 'kill $(cat p) && echo $(pgrep -af b7e-gate)'],
  // …and through a variable (bc-tnd4y.28)
  ['deny', 'p=$(pgrep -f b7e-gate); kill $p', dirs.plain, /machine-wide kill/],
  ['deny', 'p=`pgrep -f b7e-gate` && kill -9 "$p"'],
  ['deny', 'p=$(pgrep -f b7e-gate)\nkill ${p}'],
  ['deny', 'pids=$(ps aux | grep b7e-gate | awk \'{print $2}\'); kill -TERM $pids'],
  ['deny', 'p="$(pgrep -f b7e-gate)"; kill $p'],
  ['deny', 'p=$(pgrep -f b7e-gate); q=$(cat f); kill $q $p'],
  ['pass', 'p=$(cat pidfile); kill $p'],
  ['pass', 'p=$(pgrep -f b7e-gate); echo $p'],
  ['pass', 'p=$(pgrep -f b7e-gate); p=12345; kill $p'],
  ['pass', 'p=$(pgrep -f b7e-gate); kill 12345'],
  ['pass', 'p=$(pgrep -f b7e-gate); q=$(cat f); kill $q'],
  ['pass', 'p=$(pgrep -f my-dev-server); kill $p'],
  // the grep self-exclusion idiom is still a gate (bc-tnd4y.29.2)
  ['deny', "pgrep -f '[b]7e-gate' | xargs kill"],
  ['deny', `kill "$(ps aux | grep '[b]7e-gate' | awk '{print $2}')"`],
  ['deny', "pkill -f '[b]eadcause-gate'"],
  ['deny', "p=$(pgrep -f 'b7e-[g]ate'); kill $p"],
  ['pass', "pgrep -f '[m]y-dev-server' | xargs kill"],
  ['pass', `kill "$(ps aux | grep '[n]ode' | awk '{print $2}')"`],
  // BEADS_DOLT_SHARED_SERVER
  ['deny', 'BEADS_DOLT_SHARED_SERVER=1 bd list', dirs.plain, /BEADS_DIR/],
  ['deny', 'export BEADS_DOLT_SHARED_SERVER=1'],
  ['deny', 'env FOO=1 BEADS_DOLT_SHARED_SERVER=true bd ready'],
  ['pass', 'BEADS_DOLT_SHARED_SERVER=0 bd list'],
  ['pass', 'echo "BEADS_DOLT_SHARED_SERVER=1 is forbidden"'],
  // backticks in double quotes: warn, never deny
  ['warn', 'bd comment bc-1 "use `foo` here"', dirs.plain, /single quotes/],
  ['warn', 'b7e-say "the `bd` call"'],
  ['warn', 'beadcause-memory note k "run `npm test`" --evidence=x'],
  ['pass', "bd comment bc-1 'use `foo` here'"],
  ['pass', 'bd comment bc-1 "escaped \\`foo\\` is fine"'],
  ['pass', 'echo "`date`"'],
  // heredoc bodies are data, not commands
  ['pass', "cat <<'EOF' > /tmp/x\ngh auth switch\nbd jira sync --push\nEOF\nbd list"],
  ['pass', "bd create --body-file - <<-EOF\n\tgit clean -fdx\n\tEOF\n"],
  ['deny', "cat <<'EOF'\nprose\nEOF\ngh auth switch"],
  // a deny outranks a warning in the same command
  ['deny', 'bd comment x "a `b`" && gh auth switch'],
  // ordinary commands
  ['pass', 'ls -la && npm test'],
  ['pass', 'git status --short'],
  ['pass', 'bd show bc-lca3m.5'],
];

let n = 0;
for (const [want, command, cwd, re] of cases) {
  const got = run(command, cwd ?? dirs.plain);
  assert.equal(got.kind, want, `${JSON.stringify(command)} in ${cwd ?? 'scratch'}: wanted ${want}, got ${got.kind} ${got.reason ?? ''}`);
  if (re) assert.match(got.reason, re, `reason for ${command}`);
  if (got.reason) assert.match(got.reason, /^bash-guard: /);
  n++;
}

// Fails open: garbage, empty, and a payload with no command say nothing.
assert.equal(run(null, null, 'not json at all gh auth switch').kind, 'pass');
assert.equal(run(null, null, '').kind, 'pass');
assert.equal(run(null, null, JSON.stringify({ tool_input: {} })).kind, 'pass');

// The fast path spawns nothing: an ordinary command never reaches jq. Prove it by
// running with a PATH whose only jq is a tripwire.
const trip = path.join(home, 'tripbin');
fs.mkdirSync(trip);
fs.writeFileSync(path.join(trip, 'jq'), '#!/bin/sh\necho TRIPPED >&2\nexit 3\n', { mode: 0o755 });
const fast = spawnSync('bash', [SCRIPT], {
  input: JSON.stringify({ cwd: dirs.plain, tool_input: { command: 'ls -la && npm test' } }),
  encoding: 'utf8',
  env: { ...process.env, HOME: home, PATH: `${trip}:/usr/bin:/bin` },
});
assert.equal(fast.status, 0);
assert.equal(fast.stderr, '', 'an ordinary command must not reach jq');

// The refusal is the same sentence bin/ask.js prints (lib/homing.js `NO_EFFORT_HELP`) —
// the script carries a copy because it is shell, and this is what keeps the two one text.
const { NO_EFFORT_HELP } = await import('../lib/homing.js');
const loose = run('bd create -l human -t x');
assert.equal(loose.reason, `bash-guard: ${NO_EFFORT_HELP}`, 'bash-guard.sh NO_EFFORT_REASON drifted from lib/homing.js');

console.log(`bashguard: ${n} commands + fail-open + fast path + shared refusal ok`);
