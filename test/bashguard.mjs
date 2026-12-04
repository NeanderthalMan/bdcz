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
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
fs.mkdirSync(path.join(home, 'proj', '.git'));
fs.mkdirSync(path.join(dirs.repo, 'sub'));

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
  // git clean -x in architecture
  ['deny', 'git clean -fdx', dirs.arch, /cl- beads database/],
  ['deny', 'git clean -X -n', path.join(dirs.arch)],
  ['deny', 'cd ~/northwind.dev/architecture && git clean -xdf'],
  ['deny', 'git -C ~/northwind.dev/architecture clean -f -x'],
  ['pass', 'git clean -fd', dirs.arch],
  ['pass', 'git clean -fdx', dirs.plain],
  ['pass', 'git clean --dry-run', dirs.arch],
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
