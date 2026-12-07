#!/usr/bin/env node
/**
 * The Claude Code hooks install.sh wires (bc-ip8t0.24), and the health signal for when
 * they are not reaching the daemon.
 *
 *   npm test
 *   node test/claudehooks.mjs
 *
 * Pinned: a fresh file gets claim-guard (guard + release) and bash-guard; unrelated keys
 * and hooks of the user's own survive; a re-run changes nothing; the hand-wired `$HOME`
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
const commands = (s) =>
  Object.values(s.hooks || {})
    .flat()
    .flatMap((g) => (g.hooks || []).map((h) => h.command));

check('a fresh file gets all three hooks, on the right events', () => {
  const { settings, changes } = planInstall({}, '/opt/bc');
  assert.equal(changes.length, 3);
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'Write|Edit|NotebookEdit');
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'bash "/opt/bc/scripts/claim-guard.sh" guard');
  assert.equal(settings.hooks.PreToolUse[1].matcher, 'Bash');
  assert.equal(settings.hooks.SessionEnd[0].hooks[0].command, 'bash "/opt/bc/scripts/claim-guard.sh" release');
  assert.equal(settings.hooks.SessionEnd[0].matcher, undefined);
  assert.ok(claimWired(settings));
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
  assert.deepEqual(once.settings.hooks.Stop, start.hooks.Stop);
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
    ['update', 'update', 'add']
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
});

check('uninstall gives back the file it started from, from any checkout', () => {
  const start = { env: { A: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } };
  const installed = planInstall(start, '/elsewhere').settings;
  const { settings, removed } = planUninstall(installed);
  assert.equal(removed, 3);
  assert.deepEqual(settings, start);
  assert.deepEqual(planUninstall(planInstall({}, '/x').settings).settings, {});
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
  const first = installHooks({ root: '/opt/bc', env, home });
  assert.equal(first.length, 1, 'two dirs, one real file');
  assert.equal(first[0].changes.length, 3);
  assert.ok(fs.lstatSync(path.join(other, 'settings.json')).isSymbolicLink());
  assert.equal(wiredOnHost({ env, home }), true);
  const again = installHooks({ root: '/opt/bc', env, home });
  assert.equal(again[0].changes.length, 0);
  const back = uninstallHooks({ env, home });
  assert.equal(back[0].removed, 3);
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
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '' };
  delete env.CLAUDE_CONFIG_DIR;
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'claude-hooks.mjs'), ...a], { env, encoding: 'utf8' });
  const one = run();
  assert.equal(one.status, 0, one.stderr);
  const written = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(commands(written).sort(), hooksFor(ROOT).map((h) => h.hook.command).sort());
  const two = run();
  assert.equal(two.status, 0);
  assert.match(two.stdout, /already wired/);
  assert.equal(run('--uninstall').status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')), {});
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
  return { home, root, env: {}, read };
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
  assert.deepEqual(rows.map((r) => r.command), [`bash ${JSON.stringify(path.join(h.root, 'scripts', 'bash-guard.sh'))}`]);
  const after = h.read();
  assert.deepEqual(after.permissions, hand.permissions);
  assert.deepEqual(after.hooks.PreToolUse[0], hand.hooks.PreToolUse[0], 'the hook already there is not re-pointed');
  assert.deepEqual(after.hooks.SessionEnd, hand.hooks.SessionEnd);
  assert.equal(after.hooks.PreToolUse[1].matcher, 'Bash');
  const stamp = fs.statSync(path.join(h.home, '.claude', 'settings.json')).mtimeMs;
  assert.deepEqual(refreshHooks(h), [], 'a second promotion is a no-op');
  assert.equal(fs.statSync(path.join(h.home, '.claude', 'settings.json')).mtimeMs, stamp, 'and writes nothing');
});

check('refresh wires a host that has none, and install can still re-point afterwards', () => {
  const h = fakeHost({ settings: { theme: 'dark' } });
  assert.equal(refreshHooks(h).length, 3);
  assert.equal(wiredOnHost(h), true);
  assert.equal(h.read().theme, 'dark');
  assert.equal(installHooks({ root: '/opt/bc', env: h.env, home: h.home })[0].changes.length, 3, 'install re-points all three');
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
