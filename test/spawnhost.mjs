#!/usr/bin/env node
/**
 * lib/spawnhost.js: `execFile` with the fork done by a helper process. bc-mqf3b.
 *
 * What lib/ relies on is the callback and the error fields it reads (`code`, `killed`,
 * `signal`), `promisify(execFile)` resolving `{ stdout, stderr }`, and stdin written
 * right after the call reaching the child. Each check runs once with the helper on and,
 * where it matters, once with it off, because off is how every test and CLI tool
 * runs and must be exactly `node:child_process`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import * as host from '../lib/spawnhost.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let ran = 0;
let failures = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message}`);
  }
}

const call = (file, args, opts = {}) =>
  new Promise((resolve) => {
    host.execFile(file, args, opts, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
  });
const run = promisify(host.execFile);

for (const on of [false, true]) {
  console.log(`\nwith the helper ${on ? 'on' : 'off'}\n`);
  if (on) host.enable();
  else host.disable();

  await check('a command runs and its stdout comes back as a string', async () => {
    const { err, stdout } = await call('node', ['-e', 'process.stdout.write("hi " + process.cwd())'], { cwd: ROOT });
    assert.equal(err, null);
    assert.equal(stdout, `hi ${ROOT}`);
  });

  await check('a non-zero exit is an error carrying the exit code, and stderr comes back', async () => {
    const { err, stderr } = await call('node', ['-e', 'console.error("nope"); process.exit(3)']);
    assert.ok(err);
    assert.equal(err.code, 3);
    assert.equal(stderr.trim(), 'nope');
  });

  await check('a missing binary is ENOENT', async () => {
    const { err } = await call('definitely-not-a-binary-bc-mqf3b', []);
    assert.equal(err?.code, 'ENOENT');
  });

  await check('a timeout kills the child and says so with `killed`', async () => {
    const { err } = await call('node', ['-e', 'setTimeout(() => {}, 5000)'], { timeout: 200 });
    assert.ok(err);
    assert.equal(err.killed, true);
    assert.equal(err.signal, 'SIGTERM');
  });

  await check('stdin ended right after the call reaches the child (termbackend-tmux feed, pr.js gh)', async () => {
    const { err, stdout } = await new Promise((resolve) => {
      const child = host.execFile('cat', [], {}, (e, out) => resolve({ err: e, stdout: out }));
      child.stdin.on('error', () => {});
      child.stdin.end('fed through');
    });
    assert.equal(err, null);
    assert.equal(stdout, 'fed through');
  });

  await check('promisify(execFile) resolves { stdout, stderr } and rejects with them attached', async () => {
    const ok = await run('node', ['-e', 'process.stdout.write("a"); process.stderr.write("b")']);
    assert.deepEqual(ok, { stdout: 'a', stderr: 'b' });
    await assert.rejects(run('node', ['-e', 'process.stderr.write("why"); process.exit(1)']), (e) => e.stderr === 'why' && e.code === 1);
  });

  await check('the environment is the caller’s as it is now', async () => {
    process.env.BC_MQF3B_PROBE = on ? 'on' : 'off';
    const { stdout } = await call('node', ['-e', 'process.stdout.write(process.env.BC_MQF3B_PROBE || "")']);
    assert.equal(stdout, on ? 'on' : 'off');
  });
}

console.log('\nthe helper itself\n');

await check('many commands at once all come back to the right callers', async () => {
  host.enable();
  const outs = await Promise.all(Array.from({ length: 40 }, (_, i) => call('node', ['-e', `process.stdout.write("${i}")`])));
  assert.deepEqual(outs.map((o) => o.stdout), Array.from({ length: 40 }, (_, i) => String(i)));
});

await check('a helper that dies fails what it had in flight with ESPAWNHOST, and the next call gets a new one', async () => {
  host.enable();
  const slow = call('node', ['-e', 'setTimeout(() => {}, 3000)']);
  await new Promise((r) => setTimeout(r, 300));
  // The helper is the one child of this process running spawnhost-child.js.
  const ps = spawnSync('pgrep', ['-P', String(process.pid), '-f', 'spawnhost-child.js'], { encoding: 'utf8' });
  const pid = Number(ps.stdout.trim().split('\n')[0]);
  assert.ok(pid > 0, 'no helper process found');
  process.kill(pid, 'SIGKILL');
  const { err } = await slow;
  assert.equal(err?.code, 'ESPAWNHOST');
  const { stdout } = await call('node', ['-e', 'process.stdout.write("again")']);
  assert.equal(stdout, 'again');
});

await check('a script that enabled the helper still exits once its work is done', () => {
  const src = `import * as h from ${JSON.stringify(path.join(ROOT, 'lib/spawnhost.js'))};
h.enable(); h.execFile('node', ['-e', 'process.stdout.write("x")'], {}, (e, o) => process.stdout.write(o));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.error, undefined, 'the script did not exit within 10s');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'x');
});

host.disable();
console.log(`\n${failures ? `${failures} of ${ran} failed` : `all ${ran} checks passed`}`);
process.exit(failures ? 1 : 0);
