// Fixtures for semgrep/shell.yml — `npm run semgrep` runs these with `semgrep --test`.
// A `ruleid:` line must be reported and an `ok:` line must not. Never imported.
import { exec, execSync, execFile, spawn, spawnSync } from 'node:child_process';
import * as cp from 'node:child_process';

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function cases(branch, dir, files, tools, promptFile, t) {
  // ruleid: shell-unquoted-interpolation
  execSync(`git log ${branch}`);

  // ok: shell-unquoted-interpolation
  execSync(`git log ${shq(branch)}`);

  // ruleid: shell-unquoted-interpolation
  exec(`git log ${shq(branch)} -- ${dir}`, () => {});

  // ok: shell-unquoted-interpolation
  execSync('git log --oneline -1');

  // A hand-written quote is not quoting: a ' inside tools closes it.
  const command = `P="$(cat '${promptFile}')"; exec claude --allowedTools '${tools}'`;
  // ruleid: shell-unquoted-interpolation
  spawn('/bin/zsh', ['-lc', command], { cwd: dir });

  const quoted = `P="$(cat ${shq(promptFile)})"; exec claude --allowedTools ${shq(tools)}`;
  // ok: shell-unquoted-interpolation
  spawn('/bin/zsh', ['-lc', quoted], { cwd: dir });

  // ok: shell-unquoted-interpolation
  spawn('/bin/sh', ['-c', `rm -f ${files.map(shq).join(' ')}`]);

  // ruleid: shell-unquoted-interpolation
  execFile('bash', ['-c', `ls ${dir}`], () => {});

  // ruleid: shell-unquoted-interpolation
  spawnSync(`make ${branch}`, { shell: true, cwd: dir });

  // ruleid: shell-unquoted-interpolation
  cp.execSync(`cat ${dir}/x`);

  // An argv is never re-parsed, so interpolating into one is fine.
  // ok: shell-unquoted-interpolation
  spawn('git', ['log', `${branch}..HEAD`], { cwd: dir });

  // `python3 -c` runs Python, not shell.
  // ok: shell-unquoted-interpolation
  spawnSync('python3', ['-c', `print(${t.rows})`]);

  // A conditional whose branches are quoted is quoted; one with a raw branch is not.
  const model = `exec claude${branch ? ` --model ${shq(branch)}` : ''} -- "$P"`;
  // ok: shell-unquoted-interpolation
  spawn('/bin/zsh', ['-lc', model]);
  const raw = `exec claude${branch ? ` --model ${branch}` : ''}`;
  // ruleid: shell-unquoted-interpolation
  spawn('/bin/zsh', ['-lc', raw]);

  // A regex's exec is not child_process's.
  // ok: shell-unquoted-interpolation
  /x/.exec(`${branch}`);
}
