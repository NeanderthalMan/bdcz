#!/usr/bin/env node
/**
 * A `claude` typed on the Mac in a studio workspace opens on studio — scripts/claude-studio.sh,
 * bc-1jws0.
 *
 *     node test/claudestudio.mjs
 *
 * Driven for real in a scratch HOME with a fake `claude` and a fake `ssh` on PATH. The fake
 * ssh logs its argv and fails the reachability probe when a flag file says the host is
 * down, so nothing here opens a connection.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'claude-studio.sh');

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

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'claudestudio-')));
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const log = path.join(home, 'ssh.log');
const downFlag = path.join(home, 'down');
fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "LOCAL"; for a in "$@"; do printf " [%s]" "$a"; done; echo\n');
fs.writeFileSync(
  path.join(bin, 'ssh'),
  `#!/bin/sh
for a in "$@"; do printf '%s\\n' "$a"; done >> ${JSON.stringify(log)}; echo --- >> ${JSON.stringify(log)}
for a in "$@"; do [ "$a" = true ] && { [ -f ${JSON.stringify(downFlag)} ] && exit 255 || exit 0; }; done
echo REMOTE
`
);
fs.chmodSync(path.join(bin, 'claude'), 0o755);
fs.chmodSync(path.join(bin, 'ssh'), 0o755);

const cfgDir = path.join(home, 'cfg');
fs.mkdirSync(cfgDir);
fs.writeFileSync(
  path.join(cfgDir, 'config.json'),
  JSON.stringify({ remoteWorkspaces: { 'ada.log': { url: 'https://studio:4318', ssh: 'studio' }, nossh: { url: 'https://x' } } })
);

const mkrepo = (name) => {
  const dir = path.join(home, 'projects', name);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  return { dir, git };
};
const life = mkrepo('ada.log');
const wt = path.join(life.dir, '.claude', 'worktrees', 'w1');
life.git('worktree', 'add', '-q', '-b', 'w1', wt);
const other = mkrepo('nossh');
const work = mkrepo('northwind-thing');

const env = (extra = {}) => ({
  ...process.env,
  HOME: home,
  PATH: `${bin}:${process.env.PATH}`,
  BEADCAUSE_CONFIG_DIR: cfgDir,
  BEADCAUSE_CLAUDE_STUDIO_FORCE: '1',
  BEADCAUSE_CLAUDE_LOCAL: '',
  ...extra,
});
const run = (cwd, args = [], extra = {}) => {
  fs.rmSync(log, { force: true });
  const r = spawnSync('bash', [SCRIPT, 'run', ...args], { cwd, env: env(extra), encoding: 'utf8' });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('---\n').filter(Boolean).map((c) => c.trimEnd().split('\n')) : [];
  return { ...r, calls };
};

console.log('claude-studio');

const hf = (dir) => spawnSync('bash', [SCRIPT, 'host-for', dir], { env: env(), encoding: 'utf8' }).stdout.trim();
check('host-for: a repo with a remote ssh names it', hf(life.dir) === 'studio', hf(life.dir));
check('host-for: a worktree of it goes where the repo goes', hf(wt) === 'studio', hf(wt));
check('host-for: a remote with no ssh, or no entry at all, is empty', hf(other.dir) === '' && hf(work.dir) === '');

{
  const r = run(life.dir, ['--permission-mode', 'auto', 'it\'s a "prompt" $HOME']);
  const last = r.calls.at(-1) || [];
  const remote = last.at(-1) || '';
  check('run: probes, then ssh -t to the host', r.calls.length === 2 && r.calls[0].includes('true') && last.includes('-t') && last.includes('studio'), JSON.stringify(r.calls));
  check('run: the remote is an interactive bash running claude', remote.startsWith('exec bash -ic '), remote);
  // Unwrap the remote string the way the remote bash would, then the inner one too.
  const inner = spawnSync('bash', ['-c', `set -- ${remote.replace(/^exec bash -ic /, '')}; printf '%s' "$1"`], { encoding: 'utf8' }).stdout;
  check('run: cd to the same path under the remote $HOME', inner.includes('d=$HOME/projects/ada.log;'), inner);
  const argv = spawnSync('bash', ['-c', `claude() { for a in "$@"; do printf '[%s]' "$a"; done; }; HOME=${home}; cd() { :; }; ${inner}`], { encoding: 'utf8' }).stdout;
  check('run: arguments arrive intact, quotes and $ unexpanded', argv === `[--permission-mode][auto][it's a "prompt" $HOME]`, argv);
}
{
  const r = run(wt);
  const remote = (r.calls.at(-1) || []).at(-1) || '';
  check('run: from a worktree, falls back to the repo root when studio has no such dir', remote.includes('.claude/worktrees/w1') && remote.includes('projects/ada.log'), remote);
}

for (const [why, cwd, args, extra] of [
  ['-p', life.dir, ['-p', 'hi'], {}],
  ['--resume', life.dir, ['--resume', 'abc'], {}],
  ['-c', life.dir, ['-c'], {}],
  ['a subcommand', life.dir, ['mcp', 'list'], {}],
  ['BEADCAUSE_CLAUDE_LOCAL', life.dir, [], { BEADCAUSE_CLAUDE_LOCAL: '1' }],
  ['no remote ssh', other.dir, [], {}],
  ['a work repo', work.dir, [], {}],
  ['outside $HOME', os.tmpdir(), [], {}],
]) {
  const r = run(cwd, args, extra);
  check(`run: ${why} stays local`, r.stdout.startsWith('LOCAL') && r.calls.length === 0, `${r.stdout}${r.stderr} ${JSON.stringify(r.calls)}`);
}
{
  const r = run(life.dir, [], { BEADCAUSE_CLAUDE_STUDIO_FORCE: '' });
  check('run: not a terminal stays local', r.stdout.startsWith('LOCAL') && r.calls.length === 0, r.stdout);
}
{
  fs.writeFileSync(downFlag, '');
  const r = run(life.dir);
  fs.rmSync(downFlag);
  check('run: an unreachable host runs locally and says so', r.stdout.startsWith('LOCAL') && /does not answer/.test(r.stderr) && r.calls.length === 1, r.stderr);
}
{
  fs.writeFileSync(path.join(life.dir, 'dirty'), 'x');
  const r = run(life.dir);
  fs.rmSync(path.join(life.dir, 'dirty'));
  check('run: warns when the laptop checkout has uncommitted work', /uncommitted or unpushed/.test(r.stderr), r.stderr);
}

{
  const rc = path.join(home, '.zshrc');
  fs.writeFileSync(rc, 'export KEEP=1\n');
  const inst = () => spawnSync('bash', [SCRIPT, 'install'], { env: env(), encoding: 'utf8' });
  inst();
  inst();
  const text = fs.readFileSync(rc, 'utf8');
  check('install: one block in ~/.zshrc however often it runs, the rest kept', (text.match(/>>> beadcause claude-studio >>>/g) || []).length === 1 && text.startsWith('export KEEP=1\n'), text);
  check('install: the function stands aside under zsh -c', text.includes('ZSH_EXECUTION_STRING'), text);
  spawnSync('bash', [SCRIPT, 'remove'], { env: env(), encoding: 'utf8' });
  check('remove: block gone, the rest kept', fs.readFileSync(rc, 'utf8') === 'export KEEP=1\n');
}

{
  const oh = fs.readFileSync(path.join(ROOT, 'bin', 'open-handoff'), 'utf8');
  check('open-handoff: its local iTerm path pins claude local', oh.includes("BEADCAUSE_CLAUDE_LOCAL=1 claude -n %q --permission-mode auto"));
}

cleanupTmp(home);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
