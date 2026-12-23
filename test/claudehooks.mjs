#!/usr/bin/env node
/**
 * The Claude Code hooks install.sh wires (bc-ip8t0.24), and the health signal for when
 * they are not reaching the daemon.
 *
 *   npm test
 *   node test/claudehooks.mjs
 *
 * Pinned: a fresh file gets claim-guard (guard + release), bash-guard, and since
 * bc-tnd4y.1 the worktree guard (guard + report), the branch release, the claim nudge and
 * bd prime; every script named is in scripts/ and parses; unrelated keys
 * and hooks of the user's own survive; a hand-made ~/.claude/hooks/ copy of a script that
 * ships here is re-pointed in place, never doubled, and kept by uninstall until it is;
 * another `bd prime` means none is added; a re-run changes nothing; the hand-wired `$HOME`
 * form counts as ours and is re-pointed at this checkout in place, keeping its matcher
 * group; uninstall gives back the file it started from; a symlinked settings.json stays a
 * symlink; a broken file is refused and left byte-for-byte; `scripts/claude-hooks.mjs`
 * run twice writes once; and `hookHealth` is quiet with no sessions, names an unwired hook,
 * names a register that has heard nothing for most of an hour, and is quiet otherwise —
 * fed by `claims.heard()`, which a claim moves.
 *
 * Never touches the real ~/.claude: every run gets its own HOME and CLAUDE_CONFIG_DIR.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SILENT_MS,
  claimWired,
  hookHealth,
  hooksFor,
  installHooks,
  isOurs,
  owns,
  planInstall,
  planUninstall,
  refreshHooks,
  uninstallHooks,
  wiredOnHost,
} from '../lib/claudehooks.js';
import * as claims from '../lib/claims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
};

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'claudehooks-'));
// How many hooks install writes: three until bc-tnd4y.1, eight after it.
const N = hooksFor('/').length;
// What install adds to a file with none, in hooksFor's order.
const at = (root, name, mode = '') => `bash ${JSON.stringify(path.join(root, 'scripts', name))}${mode ? ` ${mode}` : ''}`;
const commands = (s) =>
  Object.values(s.hooks || {})
    .flat()
    .flatMap((g) => (g.hooks || []).map((h) => h.command));

check('a fresh file gets every hook, on the right events', () => {
  const { settings, changes } = planInstall({}, '/opt/bc');
  assert.equal(N, 16);
  assert.equal(changes.length, N);
  const on = (event) => settings.hooks[event].map((g) => [g.matcher, ...g.hooks.map((h) => h.command)]);
  assert.deepEqual(on('PreToolUse'), [
    ['Write|Edit|NotebookEdit', 'bash "/opt/bc/scripts/claim-guard.sh" guard'],
    ['Write|Edit|NotebookEdit', 'bash "/opt/bc/scripts/worktree-guard.sh" guard'],
    ['Bash', 'bash "/opt/bc/scripts/bash-guard.sh"'],
    ['Bash', 'bash "/opt/bc/scripts/post-guard.sh" bash'],
    ['mcp__.*', 'bash "/opt/bc/scripts/post-guard.sh" mcp'],
  ]);
  assert.deepEqual(on('SessionEnd'), [[undefined, 'bash "/opt/bc/scripts/claim-guard.sh" release']]);
  assert.deepEqual(on('SessionStart'), [
    [undefined, 'bash "/opt/bc/scripts/worktree-guard.sh" report'],
    [undefined, 'bash "/opt/bc/scripts/worktree-branch-release.sh" detach'],
    [undefined, 'bd prime --hook-json'],
    [undefined, 'bash "/opt/bc/scripts/worktree-setup.sh" start'],
  ]);
  assert.deepEqual(on('PostToolUse'), [
    ['Bash', 'bash "/opt/bc/scripts/bd-create-claim-nudge.sh"'],
    ['EnterWorktree', 'bash "/opt/bc/scripts/worktree-setup.sh" enter'],
    [undefined, 'bash "/opt/bc/scripts/turn-meter.sh"'],
  ]);
  assert.equal(settings.hooks.PostToolUse[0].hooks[0].timeout, 10, 'the nudge parses output; it must never hold a turn up');
  assert.equal(settings.hooks.PostToolUse[2].hooks[0].timeout, 10, 'nor the meter, which runs after every tool');
  assert.deepEqual(on('Stop'), [[undefined, 'bash "/opt/bc/scripts/statusline-idle.sh" stamp']]);
  assert.deepEqual(on('UserPromptSubmit'), [
    [undefined, 'bash "/opt/bc/scripts/statusline-idle.sh" clear'],
    [undefined, 'bash "/opt/bc/scripts/prompt-clock.sh"'],
  ]);
  assert.ok(claimWired(settings));
});

check('every script a hook names ships in scripts/ and parses, on this host\'s bash', () => {
  for (const h of hooksFor(ROOT)) {
    if (!h.script) continue;
    const file = path.join(ROOT, 'scripts', h.script);
    assert.ok(fs.existsSync(file), `${h.script} is wired but scripts/ has no such file`);
    const r = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${h.script}: ${r.stderr}`);
  }
});

check('a re-run changes nothing, and every other key survives', () => {
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'bash ~/.claude/hooks/bash-guard.sh' }] };
  const start = {
    statusLine: { type: 'command', command: 'x' },
    permissions: { allow: ['Bash(ls:*)'] },
    env: { A: '1' },
    hooks: { PreToolUse: [mine], Stop: [{ hooks: [{ type: 'command', command: 'touch /tmp/idle' }] }] },
  };
  const once = planInstall(start, '/opt/bc');
  const twice = planInstall(once.settings, '/opt/bc');
  assert.equal(twice.changes.length, 0);
  assert.deepEqual(twice.settings, once.settings);
  assert.deepEqual(once.settings.statusLine, start.statusLine);
  assert.deepEqual(once.settings.permissions, start.permissions);
  assert.deepEqual(once.settings.hooks.Stop[0], start.hooks.Stop[0], "the user's own Stop hook is untouched and first");
  assert.deepEqual(once.settings.hooks.PreToolUse[0], mine, "the user's own Bash hook is untouched and first");
  assert.ok(start.hooks.PreToolUse.length === 1, 'input not mutated');
});

check('the hand-wired $HOME form is ours, re-pointed in place with its matcher and status kept', () => {
  const hand = {
    hooks: {
      PreToolUse: [
        {
          matcher: 'Write|Edit',
          hooks: [{ type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" guard', statusMessage: 'mine' }],
        },
      ],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" release' }] }],
    },
  };
  assert.ok(claimWired(hand));
  const { settings, changes } = planInstall(hand, '/opt/bc');
  assert.deepEqual(
    changes.map((c) => c.action),
    ['update', 'update', ...Array(N - 2).fill('add')]
  );
  const g = settings.hooks.PreToolUse[0];
  assert.equal(g.matcher, 'Write|Edit');
  assert.equal(g.hooks[0].statusMessage, 'mine');
  assert.equal(g.hooks[0].command, 'bash "/opt/bc/scripts/claim-guard.sh" guard');
  assert.equal(settings.hooks.SessionEnd.length, 1);
});

check('isOurs: our layouts in, wrappers and the other mode out', () => {
  assert.ok(isOurs('bash "/a/scripts/claim-guard.sh" guard', 'claim-guard.sh', 'guard'));
  assert.ok(isOurs('bash /a/scripts/claim-guard.sh release', 'claim-guard.sh', 'release'));
  assert.ok(!isOurs('bash "/a/scripts/claim-guard.sh" release', 'claim-guard.sh', 'guard'));
  assert.ok(!isOurs('bash "/a/scripts/claim-guard.sh" guard | tee log', 'claim-guard.sh', 'guard'));
  assert.ok(isOurs('bash "/a/scripts/bash-guard.sh"', 'bash-guard.sh'));
  assert.ok(!isOurs('bash ~/.claude/hooks/bash-guard.sh', 'bash-guard.sh'));
  assert.ok(!isOurs(undefined, 'bash-guard.sh'));
  assert.ok(isOurs('bash "/a/scripts/post-guard.sh" mcp', 'post-guard.sh', 'mcp'));
  assert.ok(!isOurs('bash "/a/scripts/post-guard.sh" mcp', 'post-guard.sh', 'bash'), 'the two post-guard entries are told apart');
});

// The Mac's settings as they stood on 2026-12-10, every path but the home made up: the
// worktree workflow and the nudge hand-made in ~/.claude/hooks/, a bash-guard of its own.
const macHand = () => ({
  hooks: {
    PreToolUse: [
      {
        matcher: 'Write|Edit|NotebookEdit',
        hooks: [
          { type: 'command', command: 'bash "$HOME/.claude/hooks/worktree-guard.sh" guard', statusMessage: 'Checking worktree isolation' },
          { type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" guard', statusMessage: 'Checking file claims' },
        ],
      },
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/bash-guard.sh"' }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'python3 -I "$HOME/.claude/hooks/post-guard.py"' }] },
      { matcher: 'mcp__a__send|mcp__b__reply', hooks: [{ type: 'command', command: 'python3 -I "$HOME/.claude/hooks/post-guard.py"' }] },
    ],
    PostToolUse: [
      { matcher: 'Bash', hooks: [{ type: 'command', command: '/Users/someone/.claude/hooks/bd-create-claim-nudge.sh', timeout: 10 }] },
      { matcher: 'EnterWorktree', hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/worktree-setup.sh" enter' }] },
    ],
    SessionStart: [
      { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/worktree-guard.sh" report' }] },
      { matcher: '', hooks: [{ type: 'command', command: 'bd prime --hook-json' }] },
      { hooks: [{ type: 'command', command: '( nohup bash "$HOME/.claude/hooks/worktree-branch-release.sh" >/dev/null 2>&1 & ) ; true' }] },
      { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/worktree-setup.sh" start' }] },
    ],
    SessionEnd: [{ hooks: [{ type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" release' }] }],
    // The idle pair sat in ~/.claude itself, beside a terminal-status hook of the owner's.
    Stop: [
      { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/idle-stamp.sh"' }] },
      { hooks: [{ type: 'command', command: '/Users/someone/.config/iterm2/cc-status' }] },
    ],
    UserPromptSubmit: [
      { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/idle-clear.sh"' }] },
      { hooks: [{ type: 'command', command: '/Users/someone/.config/iterm2/cc-status' }] },
    ],
  },
});

check('hand-made ~/.claude/hooks copies are re-pointed in place by install, never doubled', () => {
  const hand = macHand();
  const { settings, changes } = planInstall(hand, '/opt/bc');
  const was = Object.fromEntries(changes.map((c) => [c.command, c.was ?? c.action]));
  assert.equal(was[at('/opt/bc', 'worktree-guard.sh', 'guard')], 'bash "$HOME/.claude/hooks/worktree-guard.sh" guard');
  assert.equal(was[at('/opt/bc', 'worktree-guard.sh', 'report')], 'bash "$HOME/.claude/hooks/worktree-guard.sh" report');
  assert.match(was[at('/opt/bc', 'worktree-branch-release.sh', 'detach')], /^\( nohup bash/);
  assert.equal(was[at('/opt/bc', 'bd-create-claim-nudge.sh')], '/Users/someone/.claude/hooks/bd-create-claim-nudge.sh');
  assert.equal(was[at('/opt/bc', 'bash-guard.sh')], 'add', 'the hand-made bash-guard is not ours; ours goes beside it');
  assert.ok(!('bd prime --hook-json' in was), 'the exact bd prime is already ours, and is left alone');
  assert.equal(was[at('/opt/bc', 'worktree-setup.sh', 'enter')], 'bash "$HOME/.claude/hooks/worktree-setup.sh" enter');
  assert.equal(was[at('/opt/bc', 'worktree-setup.sh', 'start')], 'bash "$HOME/.claude/hooks/worktree-setup.sh" start');
  assert.equal(was[at('/opt/bc', 'post-guard.sh', 'bash')], 'python3 -I "$HOME/.claude/hooks/post-guard.py"');
  assert.equal(was[at('/opt/bc', 'post-guard.sh', 'mcp')], 'python3 -I "$HOME/.claude/hooks/post-guard.py"');
  assert.equal(was[at('/opt/bc', 'statusline-idle.sh', 'stamp')], 'bash "$HOME/.claude/idle-stamp.sh"');
  assert.equal(was[at('/opt/bc', 'statusline-idle.sh', 'clear')], 'bash "$HOME/.claude/idle-clear.sh"');
  assert.equal(settings.hooks.Stop.length, 2, 'the idle stamp re-pointed in place, not doubled');
  assert.equal(settings.hooks.Stop[1].hooks[0].command, '/Users/someone/.config/iterm2/cc-status', "the owner's own Stop hook kept");
  assert.equal(settings.hooks.UserPromptSubmit.length, 3, 'idle clear re-pointed, the prompt clock added');
  assert.equal(settings.hooks.PreToolUse[2].matcher, 'Bash');
  assert.equal(settings.hooks.PreToolUse[2].hooks[0].command, at('/opt/bc', 'post-guard.sh', 'bash'), 'the Bash copy becomes the bash entry');
  assert.equal(settings.hooks.PreToolUse[3].matcher, 'mcp__a__send|mcp__b__reply', 'the MCP copy keeps its own matcher');
  assert.equal(settings.hooks.PreToolUse[3].hooks[0].command, at('/opt/bc', 'post-guard.sh', 'mcp'));
  // In place: same groups, same matchers, same neighbours, same extra keys.
  assert.equal(settings.hooks.PreToolUse[0].hooks.length, 2);
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, at('/opt/bc', 'worktree-guard.sh', 'guard'));
  assert.equal(settings.hooks.PostToolUse.length, 3, 'two re-pointed in place, the turn meter added');
  assert.equal(settings.hooks.PostToolUse[0].hooks[0].timeout, 10);
  assert.equal(settings.hooks.SessionStart.length, 4);
  assert.equal(settings.hooks.SessionStart[1].matcher, '');
  assert.deepEqual(settings.hooks.PreToolUse[1], hand.hooks.PreToolUse[1], "somebody's own bash-guard is untouched");
  assert.equal(settings.hooks.PreToolUse.length, 5, 'ours added beside it');
  assert.equal(planInstall(settings, '/opt/bc').changes.length, 0, 'and a re-run changes nothing');
});

check('the refresh sees a hand-made copy and adds nothing beside it; uninstall keeps one never re-pointed', () => {
  const hand = macHand();
  const { settings, changes } = planInstall(hand, '/opt/bc', { onlyNew: true });
  assert.deepEqual(changes.map((c) => c.command), [at('/opt/bc', 'bash-guard.sh'), at('/opt/bc', 'prompt-clock.sh'), at('/opt/bc', 'turn-meter.sh')]);
  const back = planUninstall(settings);
  const left = commands(back.settings);
  for (const c of [
    'bash "$HOME/.claude/hooks/worktree-guard.sh" guard',
    'bash "$HOME/.claude/hooks/worktree-guard.sh" report',
    '/Users/someone/.claude/hooks/bd-create-claim-nudge.sh',
    'bash "$HOME/.claude/hooks/bash-guard.sh"',
    'bash "$HOME/.claude/hooks/worktree-setup.sh" enter',
    'python3 -I "$HOME/.claude/hooks/post-guard.py"',
    'bash "$HOME/.claude/idle-stamp.sh"',
    'bash "$HOME/.claude/idle-clear.sh"',
  ]) {
    assert.ok(left.includes(c), `uninstall took ${c}, which install never re-pointed`);
  }
  assert.ok(!left.some((c) => /scripts\/claim-guard\.sh/.test(c)), 'and our own forms went');
});

check('bd prime: its exact command is ours; another bd prime already there means none is added', () => {
  const [prime] = hooksFor('/opt/bc').filter((h) => !h.script);
  assert.ok(owns(prime, 'bd prime --hook-json'));
  assert.ok(owns(prime, '  bd prime   --hook-json '));
  assert.ok(!owns(prime, 'bd prime'));
  const theirs = { hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'bd prime' }] }] } };
  const { settings, changes } = planInstall(theirs, '/opt/bc');
  assert.ok(!changes.some((c) => /bd prime/.test(c.command)), 'two would inject the same context twice');
  assert.equal(commands(settings).filter((c) => /^bd prime/.test(c)).length, 1);
  assert.ok(commands(planUninstall(settings).settings).includes('bd prime'), "and uninstall leaves bd's own alone");
});

check('owns: a hand-made copy counts only for the entry that replaces it, and only with adopt', () => {
  const by = (script, mode) => hooksFor('/opt/bc').find((h) => h.script === script && h.mode === mode);
  const guard = by('worktree-guard.sh', 'guard');
  assert.ok(owns(guard, 'bash "$HOME/.claude/hooks/worktree-guard.sh" guard'));
  assert.ok(owns(guard, 'bash /home/x/.claude/hooks/worktree-guard.sh guard'));
  assert.ok(!owns(guard, 'bash "$HOME/.claude/hooks/worktree-guard.sh" guard', { adopt: false }));
  assert.ok(!owns(guard, 'bash "$HOME/.claude/hooks/worktree-guard.sh" report'), 'the other mode');
  assert.ok(!owns(guard, 'bash "$HOME/.claude/hooks/worktree-guard.sh" guard | tee x'), 'a wrapper');
  assert.ok(!owns(guard, 'bash "$HOME/bin/worktree-guard.sh" guard'), 'only ~/.claude/hooks/ is a hand-made copy');
  assert.ok(owns(by('bd-create-claim-nudge.sh', ''), '/Users/x/.claude/hooks/bd-create-claim-nudge.sh'));
  assert.ok(!owns(by('bash-guard.sh', ''), 'bash "$HOME/.claude/hooks/bash-guard.sh"'), 'bc-tnd4y.11 keeps that one its owner\'s');
  assert.ok(!owns(guard, undefined));
});

check('uninstall gives back the file it started from, from any checkout', () => {
  const start = { env: { A: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } };
  const installed = planInstall(start, '/elsewhere').settings;
  // What the ledger holds after that install: the one script-less hook it added.
  const added = ['bd prime --hook-json'];
  const { settings, removed } = planUninstall(installed, { added });
  assert.equal(removed, N);
  assert.deepEqual(settings, start);
  assert.deepEqual(planUninstall(planInstall({}, '/x').settings, { added }).settings, {});
});

check('bc-tnd4y.14.3: uninstall takes bd prime out only where the ledger says install added it', () => {
  const [prime] = hooksFor('/opt/bc').filter((h) => !h.script);
  // owns(): with adopt:false the exact command alone is not enough.
  assert.ok(!owns(prime, 'bd prime --hook-json', { adopt: false }), 'hand-wired: not ours to remove');
  assert.ok(owns(prime, 'bd prime --hook-json', { adopt: false, added: ['bd prime --hook-json'] }), 'install wrote it: ours');
  assert.ok(owns(prime, 'bd prime --hook-json'), 'install still sees it as present, so adds no second one');

  // The Mac: bd prime wired by hand before install ran, so install adds none and records none.
  const hand = { hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'bd prime --hook-json' }] }] } };
  const inst = planInstall(hand, '/opt/bc');
  assert.ok(!inst.changes.some((c) => c.command === 'bd prime --hook-json'), 'install added no bd prime');
  const back = planUninstall(inst.settings);
  assert.equal(back.removed, N - 1, 'every scripted hook of ours went');
  assert.deepEqual(back.settings, hand, 'and the hand-wired bd prime stayed exactly where it was');

  // Files, end to end, with a real ledger: one file hand-wired, one install wired from empty.
  const home = scratch();
  const configDir = path.join(home, 'cfg');
  const a = path.join(home, '.claude');
  const b = path.join(home, '.claude-work');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'settings.json'), `${JSON.stringify(hand)}\n`);
  fs.writeFileSync(path.join(b, 'settings.json'), '{}\n');
  const env = { CLAUDE_CONFIG_DIR: b };
  installHooks({ root: '/opt/bc', configDir, env, home });
  const ledger = JSON.parse(fs.readFileSync(path.join(configDir, 'claude-hooks.json'), 'utf8'));
  assert.deepEqual(ledger.files, { [path.join(b, 'settings.json')]: ['bd prime --hook-json'] }, 'only the add is recorded');
  installHooks({ root: '/opt/bc', configDir, env, home, dryRun: true });
  uninstallHooks({ configDir, env, home, dryRun: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(configDir, 'claude-hooks.json'), 'utf8')), ledger, 'dry runs leave the ledger');
  const out = uninstallHooks({ configDir, env, home });
  assert.deepEqual(out.map((r) => r.removed).sort(), [N - 1, N]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, 'settings.json'), 'utf8')), hand, 'hand-wired bd prime kept');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b, 'settings.json'), 'utf8')), {}, 'installed bd prime removed');
  assert.ok(!fs.existsSync(path.join(configDir, 'claude-hooks.json')), 'the settled ledger goes');

  // Without a ledger at all (installed before it existed), uninstall errs toward keeping.
  const bare = planInstall({}, '/opt/bc').settings;
  assert.deepEqual(commands(planUninstall(bare).settings), ['bd prime --hook-json']);
});

check('files: symlink kept, re-run writes once, broken file left alone', () => {
  const home = scratch();
  const real = path.join(home, '.claude');
  const other = path.join(home, '.claude-personal');
  fs.mkdirSync(real);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(real, 'settings.json'), '{"env":{"A":"1"}}\n');
  fs.symlinkSync(path.join(real, 'settings.json'), path.join(other, 'settings.json'));
  const env = { CLAUDE_CONFIG_DIR: other };
  const configDir = path.join(home, 'cfg');
  const first = installHooks({ root: '/opt/bc', configDir, env, home });
  assert.equal(first.length, 1, 'two dirs, one real file');
  assert.equal(first[0].changes.length, N);
  assert.ok(fs.lstatSync(path.join(other, 'settings.json')).isSymbolicLink());
  assert.equal(wiredOnHost({ env, home }), true);
  const again = installHooks({ root: '/opt/bc', env, home });
  assert.equal(again[0].changes.length, 0);
  const back = uninstallHooks({ configDir, env, home });
  assert.equal(back[0].removed, N);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(real, 'settings.json'), 'utf8')), { env: { A: '1' } });
  assert.equal(wiredOnHost({ env, home }), false);

  fs.writeFileSync(path.join(real, 'settings.json'), '{ not json');
  const broken = installHooks({ root: '/opt/bc', env, home });
  assert.ok(broken[0].error);
  assert.equal(fs.readFileSync(path.join(real, 'settings.json'), 'utf8'), '{ not json');
  assert.equal(wiredOnHost({ env, home }), null, 'unreadable is unknown, not unwired');
});

check('scripts/claude-hooks.mjs wires this checkout, then reports it already wired', () => {
  const home = scratch();
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '', BEADCAUSE_CONFIG_DIR: path.join(home, 'cfg') };
  delete env.CLAUDE_CONFIG_DIR;
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'claude-hooks.mjs'), ...a], { env, encoding: 'utf8' });
  const one = run();
  assert.equal(one.status, 0, one.stderr);
  const written = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(commands(written).sort(), hooksFor(ROOT).map((h) => h.hook.command).sort());
  const two = run();
  assert.equal(two.status, 0);
  assert.match(two.stdout, /already wired/);
  assert.ok(fs.existsSync(path.join(home, 'cfg', 'claude-hooks.json')), 'the bd prime it added is in the ledger');
  assert.equal(run('--uninstall').status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')), {});
  assert.ok(!fs.existsSync(path.join(home, 'cfg', 'claude-hooks.json')), 'and the settled ledger goes');
});

check('bc-tnd4y.26.1: a ledger that cannot be written is a warning on the rows, not a throw', () => {
  const home = scratch();
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{}\n');
  // A config dir under a plain file: mkdir fails (ENOTDIR) whoever runs the suite.
  fs.writeFileSync(path.join(home, 'blocker'), '');
  const configDir = path.join(home, 'blocker', 'cfg');
  const settings = path.join(home, '.claude', 'settings.json');
  const rows = installHooks({ root: '/opt/bc', configDir, env: {}, home });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].changes.length, N, 'every hook is still reported as added');
  assert.ok(!rows[0].error, 'the settings write itself did not fail');
  assert.match(rows[0].ledgerError, /claude-hooks\.json/);
  assert.ok(commands(JSON.parse(fs.readFileSync(settings, 'utf8'))).includes('bd prime --hook-json'), 'the hook did land');

  // The promotion path names it too, instead of swallowing it into [].
  fs.writeFileSync(settings, '{}\n');
  fs.mkdirSync(path.join(home, 'main', '.git'), { recursive: true });
  const refreshed = refreshHooks({ root: path.join(home, 'main'), configDir, env: {}, home });
  assert.equal(refreshed.length, N);
  assert.ok(refreshed.every((r) => /claude-hooks\.json/.test(r.ledgerError)));

  // Uninstall: a ledger it cannot rewrite is a warning as well.
  const good = path.join(home, 'cfg');
  fs.writeFileSync(settings, '{}\n');
  installHooks({ root: '/opt/bc', configDir: good, env: {}, home });
  fs.chmodSync(good, 0o500);
  try {
    let back;
    assert.doesNotThrow(() => {
      back = uninstallHooks({ configDir: good, env: {}, home });
    });
    assert.equal(back[0].removed, N);
    // Root ignores the mode, and then the ledger is settled after all.
    if (fs.existsSync(path.join(good, 'claude-hooks.json'))) assert.match(back[0].ledgerError, /claude-hooks\.json/);
  } finally {
    fs.chmodSync(good, 0o700);
  }

  // The CLI prints its per-target lines and the warning, exits 2, and no stack trace.
  fs.writeFileSync(settings, '{}\n');
  const env = { ...process.env, HOME: home, BEADCAUSE_CONFIG_DIR: configDir };
  delete env.CLAUDE_CONFIG_DIR;
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'claude-hooks.mjs')], { env, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stdout, /add hook in .*bd prime --hook-json/);
  assert.match(run.stderr, /warn.*claude-hooks\.json.*uninstall will not take out/);
  assert.doesNotMatch(run.stderr, /\n\s+at /, 'no stack trace');
});

check('install.sh and uninstall.sh run the step, on both platforms', () => {
  const inst = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
  const uninst = fs.readFileSync(path.join(ROOT, 'scripts', 'uninstall.sh'), 'utf8');
  assert.match(inst, /node scripts\/claude-hooks\.mjs \)/);
  assert.match(uninst, /node scripts\/claude-hooks\.mjs --uninstall/);
  // Not inside a launchd-only or systemd-only branch: it sits beside the bd allow rules,
  // which both platforms run.
  assert.ok(inst.indexOf('claude-hooks.mjs') > inst.indexOf('claude-permissions.mjs'));
  assert.ok(uninst.indexOf('claude-hooks.mjs') < uninst.indexOf('claude-skills.mjs --uninstall'));
});

// An update finishes wiring itself at the backend's promotion (bc-ip8t0.32): refreshHooks,
// narrower than install because nobody reads its output.
const fakeHost = ({ worktree = false, settings = null } = {}) => {
  const home = scratch();
  fs.mkdirSync(path.join(home, '.claude'));
  if (settings) fs.writeFileSync(path.join(home, '.claude', 'settings.json'), `${JSON.stringify(settings)}\n`);
  const root = path.join(home, worktree ? 'wt' : 'main');
  fs.mkdirSync(root);
  if (worktree) fs.writeFileSync(path.join(root, '.git'), 'gitdir: /elsewhere\n');
  else fs.mkdirSync(path.join(root, '.git'));
  const read = () => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  // Its own ledger dir: refreshHooks otherwise records into the real CONFIG_DIR.
  return { home, root, env: {}, configDir: path.join(home, 'cfg'), read };
};

check('refresh adds the hook an update brought, keeps the rest, and a second one writes nothing', () => {
  // The host as studio stood on 2026-11-29: claim-guard hand-wired, no shell guard.
  const hand = {
    permissions: { allow: ['Bash(bd list:*)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Write|Edit|NotebookEdit', hooks: [{ type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" guard' }] }],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'bash "$HOME/p/beadcause/scripts/claim-guard.sh" release' }] }],
    },
  };
  const h = fakeHost({ settings: hand });
  const rows = refreshHooks(h);
  assert.deepEqual(rows.map((r) => r.command), [
    at(h.root, 'worktree-guard.sh', 'guard'),
    at(h.root, 'worktree-guard.sh', 'report'),
    at(h.root, 'worktree-branch-release.sh', 'detach'),
    at(h.root, 'bd-create-claim-nudge.sh'),
    'bd prime --hook-json',
    at(h.root, 'bash-guard.sh'),
    at(h.root, 'worktree-setup.sh', 'enter'),
    at(h.root, 'worktree-setup.sh', 'start'),
    at(h.root, 'post-guard.sh', 'bash'),
    at(h.root, 'post-guard.sh', 'mcp'),
    at(h.root, 'statusline-idle.sh', 'stamp'),
    at(h.root, 'statusline-idle.sh', 'clear'),
    at(h.root, 'prompt-clock.sh'),
    at(h.root, 'turn-meter.sh'),
  ]);
  const after = h.read();
  assert.deepEqual(after.permissions, hand.permissions);
  assert.deepEqual(after.hooks.PreToolUse[0], hand.hooks.PreToolUse[0], 'the hook already there is not re-pointed');
  assert.deepEqual(after.hooks.SessionEnd, hand.hooks.SessionEnd);
  assert.equal(after.hooks.PreToolUse[2].matcher, 'Bash');
  const stamp = fs.statSync(path.join(h.home, '.claude', 'settings.json')).mtimeMs;
  assert.deepEqual(refreshHooks(h), [], 'a second promotion is a no-op');
  assert.equal(fs.statSync(path.join(h.home, '.claude', 'settings.json')).mtimeMs, stamp, 'and writes nothing');
});

check('refresh wires a host that has none, and install can still re-point afterwards', () => {
  const h = fakeHost({ settings: { theme: 'dark' } });
  assert.equal(refreshHooks(h).length, N);
  assert.equal(wiredOnHost(h), true);
  assert.equal(h.read().theme, 'dark');
  // Every one but bd prime, whose command names no checkout.
  assert.equal(installHooks({ root: '/opt/bc', env: h.env, home: h.home })[0].changes.length, N - 1, 'install re-points every script');
  assert.deepEqual(refreshHooks(h), [], 'refresh leaves hooks pointing at another checkout alone');
});

check('refresh does nothing from a linked worktree, under a suite, switched off, or on a broken file', () => {
  const wt = fakeHost({ worktree: true, settings: {} });
  assert.deepEqual(refreshHooks(wt), [], 'worktree');
  const h = fakeHost({ settings: {} });
  assert.deepEqual(refreshHooks({ ...h, env: { BEADCAUSE_NO_LAUNCH: '1' } }), [], 'suite');
  assert.deepEqual(refreshHooks({ ...h, env: { BEADCAUSE_HOOK_REFRESH: 'off' } }), [], 'off');
  assert.deepEqual(h.read(), {}, 'nothing written');
  assert.deepEqual(refreshHooks({ root: path.join(h.home, 'nowhere'), home: h.home, env: {} }), [], 'a missing root does not throw');
  fs.writeFileSync(path.join(h.home, '.claude', 'settings.json'), '{ not json');
  assert.deepEqual(refreshHooks(h), [], 'a broken file is left alone');
  assert.equal(fs.readFileSync(path.join(h.home, '.claude', 'settings.json'), 'utf8'), '{ not json');
});

check('the backend runs the refresh at promotion and at an active start, beside the skills one', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'beadcause.js'), 'utf8');
  assert.equal(src.split('wireNewHooks();').length - 1, 2, 'both call sites');
  assert.equal(src.split('linkNewSkills();').length, src.split('wireNewHooks();').length, 'wherever skills refresh, hooks do');
});

check('hookHealth: quiet with no sessions, loud when unwired', () => {
  assert.deepEqual(hookHealth({ wired: false, sessions: 0 }), { ok: true, code: 'idle' });
  const h = hookHealth({ wired: false, sessions: 5, heard: {} });
  assert.equal(h.ok, false);
  assert.equal(h.code, 'unwired');
  assert.match(h.summary, /not wired on this host/);
  assert.match(h.summary, /5 live sessions/);
  assert.match(h.summary, /npm run install-service/);
});

check('hookHealth: wired but silent for most of an hour is named; recent is quiet', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();
  const silent = hookHealth({ wired: true, sessions: 2, heard: { since: ago(SILENT_MS + 60000), last: null }, now });
  assert.equal(silent.code, 'silent');
  assert.match(silent.summary, /since the daemon started/);
  const stale = hookHealth({ wired: true, sessions: 1, heard: { since: ago(10 * SILENT_MS), last: ago(SILENT_MS) }, now });
  assert.equal(stale.code, 'silent');
  assert.match(stale.summary, /for 45 minutes with 1 session live/);
  assert.equal(hookHealth({ wired: true, sessions: 2, heard: { since: ago(10 * SILENT_MS), last: ago(60000) }, now }).ok, true);
  assert.equal(hookHealth({ wired: true, sessions: 2, heard: { since: ago(60000) }, now }).ok, true);
  assert.equal(hookHealth({ wired: null, sessions: 2, heard: { since: ago(60000) }, now }).code, 'unknown');
});

check('claims.heard(): a claim is what moves it', () => {
  const t0 = Date.parse('2026-11-29T10:00:00Z');
  claims.reset({ now: t0 });
  assert.deepEqual(claims.heard(), { since: new Date(t0).toISOString(), last: null, count: 0 });
  claims.claim('s1', { repo: '/r', file: 'a.js' }, t0 + 1000, { alive: () => true });
  assert.equal(claims.heard().count, 1);
  assert.equal(claims.heard().last, new Date(t0 + 1000).toISOString());
  claims.claim('s1', { repo: '/r' }, t0 + 2000, { alive: () => true }); // invalid: no file
  assert.equal(claims.heard().count, 1);
  claims.reset();
});

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nclaudehooks: all passed');
