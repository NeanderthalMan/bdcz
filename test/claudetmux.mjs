#!/usr/bin/env node
/**
 * Every interactive `claude` on a tmux host runs inside tmux — scripts/claude-tmux.sh,
 * bc-60iyf.
 *
 *     node test/claudetmux.mjs
 *
 * Driven for real in a scratch HOME with a fake `claude` and a fake `tmux` on PATH: the
 * fake tmux logs its argv and answers `has-session` from a flag file, so nothing here
 * touches a real tmux server or a real Claude Code.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'claude-tmux.sh');

let failures = 0;
let ran = 0;
const check = (name, cond, detail = '') => {
  ran += 1;
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claudetmux-'));
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const log = path.join(home, 'tmux.log');
const hasFlag = path.join(home, 'has-session');
fs.writeFileSync(
  path.join(bin, 'claude'),
  '#!/bin/sh\nprintf "CLAUDE"; for a in "$@"; do printf " [%s]" "$a"; done; echo\n'
);
fs.writeFileSync(
  path.join(bin, 'tmux'),
  `#!/bin/sh
printf '%s\\0' "$@" >> ${JSON.stringify(log)}; printf '\\n' >> ${JSON.stringify(log)}
case "$1" in
  has-session) [ -f ${JSON.stringify(hasFlag)} ] && exit 0 || exit 1 ;;
  new-session|new-window) echo '@77' ;;
  list-windows) echo '@5'; echo '@77' ;;
  display-message) echo '@5' ;;
esac
`
);
fs.chmodSync(path.join(bin, 'claude'), 0o755);
fs.chmodSync(path.join(bin, 'tmux'), 0o755);

// A repo whose name needs sanitising, and a worktree of it.
const repo = path.join(home, 'projects', 'ada.log');
fs.mkdirSync(repo, { recursive: true });
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
git('init', '-q');
git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
const wt = path.join(repo, '.claude', 'worktrees', 'side-1');
git('worktree', 'add', '-q', wt);
const plain = path.join(home, 'notarepo');
fs.mkdirSync(plain);

const baseEnv = {
  HOME: home,
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin`,
  BEADCAUSE_CONFIG_DIR: path.join(home, 'nocfg'),
  FOO_MARK: 'carried',
};
const sh = (args, { cwd = repo, env = {} } = {}) =>
  spawnSync('bash', [SCRIPT, ...args], { cwd, env: { ...baseEnv, ...env }, encoding: 'utf8' });
const calls = () =>
  fs.existsSync(log)
    ? fs
        .readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split('\0').filter((x) => x !== ''))
    : [];
const reset = () => fs.rmSync(log, { force: true });

check('session-for: a repo is bc-<repo>, sanitised as sessionName does', sh(['session-for', repo]).stdout.trim() === 'bc-ada_log', sh(['session-for', repo]).stdout);
check('session-for: a worktree belongs to its repo', sh(['session-for', wt]).stdout.trim() === 'bc-ada_log', sh(['session-for', wt]).stdout);
check('session-for: outside a repo it is `claude`', sh(['session-for', plain]).stdout.trim() === 'claude');

reset();
let r = sh(['run', 'hello'], { env: { TMUX: '/tmp/x,1,0' } });
check('inside tmux: plain claude, tmux never asked', r.stdout.trim() === 'CLAUDE [hello]' && calls().length === 0, r.stdout + r.stderr);

r = sh(['run', 'hello']);
check('not a terminal (a script, a pipe): plain claude', r.stdout.trim() === 'CLAUDE [hello]' && calls().length === 0, r.stdout + r.stderr);

const forced = { BEADCAUSE_CLAUDE_TMUX_FORCE: '1', BEADCAUSE_CLAUDE_TMUX_NO_ATTACH: '1' };
for (const args of [['-p', 'hi'], ['--version'], ['mcp', 'list'], ['--model', 'opus', '--help']]) {
  reset();
  r = sh(['run', ...args], { env: forced });
  check(`non-interactive \`claude ${args.join(' ')}\`: plain claude`, r.stdout.startsWith('CLAUDE') && calls().length === 0, r.stdout + r.stderr);
}

reset();
r = sh(['run', '--model', 'opus', 'fix the mcp thing'], { env: forced });
let c = calls();
const ns = c.find((a) => a[0] === 'new-session');
check('no session yet: a detached new session bc-<repo>, in this directory', r.stdout.trim() === 'bc-ada_log @77' && ns && ns.includes('-d') && ns[ns.indexOf('-s') + 1] === 'bc-ada_log' && fs.realpathSync(ns[ns.indexOf("-c") + 1]) === fs.realpathSync(repo), JSON.stringify(c) + r.stderr);
const tail = ns ? ns.slice(ns.indexOf('--') + 1) : [];
check('the window runs the real claude with the arguments as typed', tail[0] === path.join(bin, 'claude') && tail.slice(1).join('|') === '--model|opus|fix the mcp thing', JSON.stringify(tail));
const envs = ns ? ns.filter((_, i) => ns[i - 1] === '-e') : [];
check('this shell\'s environment is carried into the window, minus tmux\'s own', envs.includes('FOO_MARK=carried') && envs.some((e) => e.startsWith('PATH=')) && !envs.some((e) => /^(TMUX|PWD|SHLVL)=/.test(e)), JSON.stringify(envs).slice(0, 300));

reset();
fs.writeFileSync(hasFlag, '');
r = sh(['run', 'hi'], { env: forced, cwd: wt });
c = calls();
const nw = c.find((a) => a[0] === 'new-window');
check('session exists (beadcause made it): a new window in it, from the worktree', nw && nw[nw.indexOf('-t') + 1] === '=bc-ada_log:' && fs.realpathSync(nw[nw.indexOf("-c") + 1]) === fs.realpathSync(wt) && !c.some((a) => a[0] === 'new-session'), JSON.stringify(c));
fs.rmSync(hasFlag);

reset();
r = sh(['run', 'hi'], { env: { BEADCAUSE_CLAUDE_TMUX_FORCE: '1', BEADCAUSE_CLAUDE_TMUX_NO_ATTACH: '1', BEADCAUSE_TMUX_SOCKET: 'beadsock' } });
c = calls();
check('a beadcause tmux socket is used for every call', c.length > 0 && c.every((a) => a[0] === '-L' && a[1] === 'beadsock'), JSON.stringify(c));

reset();
r = sh(['run', 'hi'], { env: { BEADCAUSE_CLAUDE_TMUX_FORCE: '1' } });
c = calls();
const att = c[c.length - 1] || [];
check('then attaches through a grouped viewer that dies on detach, on that window', att[0] === 'new-session' && att[1] === '-t' && att[2] === '=bc-ada_log' && att.includes('destroy-unattached') && att.includes('select-window') && att[att.length - 1].endsWith(':@77'), JSON.stringify(att));

// Resuming after a dropped connection: LC_BC_TERM names the client's terminal tab.
const termsDir = path.join(home, '.local', 'state', 'beadcause', 'claude-tmux', 'terms');
const rec = (id) => path.join(termsDir, id);
reset();
r = sh(['run', 'hi'], { env: { BEADCAUSE_CLAUDE_TMUX_FORCE: '1', LC_BC_TERM: 'tab/1 x' } });
c = calls();
const tracked = c[c.length - 1] || [];
const hook = tracked[tracked.indexOf('session-window-changed') + 1] || '';
check('a terminal id records its session and window, under a safe file name', fs.existsSync(rec('tab_1_x')) && fs.readFileSync(rec('tab_1_x'), 'utf8') === 'bc-ada_log @77\n', fs.existsSync(rec('tab_1_x')) ? fs.readFileSync(rec('tab_1_x'), 'utf8') : 'no record');
check('…and the viewer keeps that record current as windows change', tracked.includes('set-hook') && hook.includes('#{window_id}') && hook.includes(rec('tab_1_x')) && tracked[tracked.length - 1].endsWith(':@77'), JSON.stringify(tracked));

reset();
r = sh(['run', 'hi'], { env: { BEADCAUSE_CLAUDE_TMUX_FORCE: '1' } });
c = calls();
check('no terminal id: no hook, nothing recorded', !(c[c.length - 1] || []).includes('set-hook'), JSON.stringify(c[c.length - 1]));

reset();
r = sh(['resume', 'nobody']);
check('resume: an unknown terminal says so and fails', r.status === 1 && /no tmux window recorded/.test(r.stderr) && calls().length === 0, r.stderr);
r = sh(['resume']);
check('resume: no id is a usage error', r.status === 2, r.stderr);

r = sh(['resume', 'tab_1_x']);
check('resume: a session that is gone fails and drops the record', r.status === 1 && /is gone/.test(r.stderr) && !fs.existsSync(rec('tab_1_x')), r.stderr);

fs.writeFileSync(hasFlag, '');
fs.mkdirSync(termsDir, { recursive: true });
fs.writeFileSync(rec('tabB'), 'bc-ada_log @77\n');
reset();
r = sh(['resume', 'tabB']);
c = calls();
const res = c[c.length - 1] || [];
check('resume: reattaches a fresh grouped viewer on the recorded window', res[0] === 'new-session' && res[2] === '=bc-ada_log' && res.includes('destroy-unattached') && res.includes('set-hook') && res[res.length - 1].endsWith(':@77'), JSON.stringify(res));

fs.writeFileSync(rec('tabB'), 'bc-ada_log @99\n');
reset();
r = sh(['resume', 'tabB']);
c = calls();
const fell = c[c.length - 1] || [];
check('resume: a closed window falls back to the session\'s current one', /has closed/.test(r.stderr) && fell[fell.length - 1].endsWith(':@5') && fs.readFileSync(rec('tabB'), 'utf8') === 'bc-ada_log @5\n', JSON.stringify(fell) + r.stderr);
fs.rmSync(hasFlag);

reset();
r = sh(['run', 'hi'], { env: { ...forced, BEADCAUSE_NO_CLAUDE_TMUX: '1' } });
check('BEADCAUSE_NO_CLAUDE_TMUX: plain claude', r.stdout.trim() === 'CLAUDE [hi]' && calls().length === 0);

// BEADS_DIR for a hand-typed claude (bc-obucr.32, bc-13qcy). A second fake claude that
// prints the variable it was handed, first on PATH for these checks only.
const bin2 = path.join(home, 'bin2');
fs.mkdirSync(bin2);
fs.writeFileSync(path.join(bin2, 'claude'), '#!/bin/sh\necho "BEADS=$BEADS_DIR"\n');
fs.chmodSync(path.join(bin2, 'claude'), 0o755);
const beadsOf = (cwd, env = {}) =>
  sh(['run', 'hi'], { cwd, env: { PATH: `${bin2}:${baseEnv.PATH}`, ...env } }).stdout.trim();
// bd's own per-machine data directory: a `.beads` above every checkout that is not a workspace.
fs.mkdirSync(path.join(home, '.beads', 'eventsData'), { recursive: true });
fs.writeFileSync(path.join(home, '.beads', 'machine-id'), 'x\n');
check('no workspace anywhere: ~/.beads (bd\'s data dir) is not taken for one', beadsOf(repo) === 'BEADS=', beadsOf(repo));
const provisioned = path.join(home, 'beads', 'ada_log', '.beads');
fs.mkdirSync(provisioned, { recursive: true });
check('~/.beads is walked past to the ~/beads/<repo> fallback', beadsOf(repo) === `BEADS=${provisioned}`, beadsOf(repo));
fs.mkdirSync(path.join(repo, '.beads'));
fs.writeFileSync(path.join(repo, '.beads', 'metadata.json'), '{}');
check('a .beads with metadata.json above the cwd is the workspace', fs.realpathSync(beadsOf(wt).replace(/^BEADS=/, '') || '/') === fs.realpathSync(path.join(repo, '.beads')), beadsOf(wt));
check('a BEADS_DIR already set is left alone', beadsOf(repo, { BEADS_DIR: '/set/by/hand' }) === 'BEADS=/set/by/hand');
fs.rmSync(path.join(repo, '.beads'), { recursive: true });

// install / remove
const bashrc = path.join(home, '.bashrc');
fs.writeFileSync(bashrc, 'export KEEP=1\n');
sh(['install']);
sh(['install']);
let rc = fs.readFileSync(bashrc, 'utf8');
check('install: one block in ~/.bashrc however often it runs, the rest kept', (rc.match(/>>> beadcause claude-tmux >>>/g) || []).length === 1 && rc.startsWith('export KEEP=1\n'), rc);
check('install: no ~/.zshrc is created for a shell nobody uses', !fs.existsSync(path.join(home, '.zshrc')));
check('the installed function parses in bash', spawnSync('bash', ['-n', bashrc]).status === 0);
const zsh = spawnSync('zsh', ['-n', bashrc]);
check('…and in zsh', zsh.error ? true : zsh.status === 0, zsh.stderr?.toString());
const viaFn = spawnSync('bash', ['-c', `. ${JSON.stringify(bashrc)}; claude hi`], { cwd: repo, env: baseEnv, encoding: 'utf8' });
check('the function runs the wrapper (no terminal here, so plain claude)', viaFn.stdout.trim() === 'CLAUDE [hi]', viaFn.stdout + viaFn.stderr);
sh(['remove']);
rc = fs.readFileSync(bashrc, 'utf8');
check('remove: the block is gone, the rest kept', rc === 'export KEEP=1\n', JSON.stringify(rc));

const inst = fs.readFileSync(path.join(ROOT, 'scripts', 'install.sh'), 'utf8');
check('install.sh: Linux runs install, --no-claude-tmux runs remove', /--no-claude-tmux\)\s+CLAUDE_TMUX=0/.test(inst) && inst.includes('scripts/claude-tmux.sh" install') && inst.includes('scripts/claude-tmux.sh" remove'));

// Through the shared helper, not a bare rmSync: a teardown that throws here would fail the
// run after every check had passed (test/tmpadoption.mjs holds every suite to this, bc-ncdvi).
await cleanupTmp(home);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m` : `\n\x1b[32mall ${ran} checks passed\x1b[0m`);
process.exit(failures ? 1 : 0);
