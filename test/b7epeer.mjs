#!/usr/bin/env node
/**
 * bin/b7e-peer — reads the other machine's files, settings and pmset log through ssh, and
 * says which way it failed when it cannot.
 *
 *     node test/b7epeer.mjs
 *
 * What breaks if this is wrong: five bc-tnd4y sessions each reached the Mac with their own
 * transport and options, and the one that skipped BatchMode and a timeout could hang a
 * window; a host-key refusal and an unreachable host both look like "ssh failed" unless
 * something names them. Here ssh is a fake that runs the command locally with HOME pointed
 * at a fixture "peer", so the real remote script (find, stat, tar) is what is exercised,
 * and with FAKE_SSH_FAIL set it fails the way ssh does (stderr text, exit 255).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { parsePmset, classify, validHost } from '../lib/peer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CMD = path.join(ROOT, 'bin', 'b7e-peer');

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
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7epeer-'));
const peerHome = path.join(tmp, 'peerhome');
const scratch = path.join(tmp, 'scratch');
const fakeBin = path.join(tmp, 'fakebin');
fs.mkdirSync(path.join(peerHome, '.claude', 'hooks'), { recursive: true });
fs.mkdirSync(path.join(peerHome, '.claude-personal'), { recursive: true });
fs.mkdirSync(fakeBin);

fs.writeFileSync(path.join(peerHome, '.claude', 'hooks', 'guard.sh'), '#!/bin/sh\necho guard\n');
fs.writeFileSync(path.join(peerHome, '.claude', 'hooks', 'nudge.sh'), 'nudge\n');
fs.symlinkSync('guard.sh', path.join(peerHome, '.claude', 'hooks', 'alias.sh'));
const settings = {
  statusLine: { type: 'command', command: '~/.claude/statusline.sh' },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'bash-guard.sh' }, { type: 'command', command: 'second.sh' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'idle-stamp.sh' }] }],
  },
};
fs.writeFileSync(path.join(peerHome, '.claude-personal', 'settings.json'), JSON.stringify(settings));
fs.symlinkSync('../.claude-personal/settings.json', path.join(peerHome, '.claude', 'settings.json'));

// The fake ssh: skip the -o options, take host and command, run the command on this machine
// with HOME at the fixture — or fail like ssh does.
const fakeSsh = path.join(tmp, 'fakessh');
fs.writeFileSync(
  fakeSsh,
  `#!/bin/sh
while [ "$1" = "-o" ]; do shift 2; done
host="$1"; cmd="$2"
case "$FAKE_SSH_FAIL" in
  host-key) echo "Host key verification failed." >&2; exit 255;;
  unreachable) echo "ssh: Could not resolve hostname $host: Name or service not known" >&2; exit 255;;
  auth) echo "$host: Permission denied (publickey)." >&2; exit 255;;
  timeout) echo "ssh: connect to host $host port 22: Operation timed out" >&2; exit 255;;
esac
echo "$host" >> "$FAKE_SSH_LOG"
echo "$cmd" >> "$FAKE_SSH_LOG.cmds"
HOME="$PEER_HOME" PATH="$FAKE_BIN:$PATH" exec sh -c "$cmd"
`,
  { mode: 0o755 },
);
fs.writeFileSync(
  path.join(fakeBin, 'pmset'),
  `#!/bin/sh
cat <<'EOF'
2026-12-10 08:00:00 -0500 Sleep               Entering Sleep state due to 'Clamshell Sleep'
2026-12-10 09:30:15 -0500 Wake                Wake from Normal Sleep [CDNVA]
2026-12-10 09:30:20 -0500 Notification        Display is turned on
2026-12-10 09:31:00 -0500 Assertions          PID 1 Summary PrevSleep
2026-12-10 12:00:00 -0500 Sleep               Entering Sleep state
EOF
`,
  { mode: 0o755 },
);

const env = (extra = {}) => ({
  ...process.env,
  B7E_PEER_SSH: fakeSsh,
  PEER_HOME: peerHome,
  FAKE_BIN: fakeBin,
  FAKE_SSH_LOG: path.join(tmp, 'sshlog'),
  B7E_PEER_SCRATCH: scratch,
  FAKE_SSH_FAIL: '',
  ...extra,
});
const run = (args, extra) => spawnSync(process.execPath, [CMD, ...args], { encoding: 'utf8', env: env(extra) });

/* ------------------------------------------------------------------ files */

{
  const r = run(['laptop', '~/.claude/hooks', '--json', '--out', scratch]);
  check('files: exit 0', r.status === 0, r.stderr);
  const j = JSON.parse(r.stdout || '{}');
  const names = (j.files || []).map((f) => path.basename(f.path)).sort();
  check('files: every file under the dir is listed', names.join() === 'alias.sh,guard.sh,nudge.sh', names.join());
  const guard = (j.files || []).find((f) => f.path.endsWith('guard.sh'));
  check('files: size and mtime reported', guard && guard.size === 21 && /^\d{4}-/.test(guard.mtime), JSON.stringify(guard));
  const copied = path.join(scratch, 'laptop', peerHome.replace(/^\//, ''), '.claude', 'hooks', 'guard.sh');
  check('files: copied into the scratch dir', fs.existsSync(copied) && fs.readFileSync(copied, 'utf8').includes('echo guard'), copied);
  const link = (j.files || []).find((f) => f.path.endsWith('alias.sh'));
  check('symlinks: reported with their target', link && link.kind === 'symlink' && link.target === 'guard.sh', JSON.stringify(link));
  const aliasCopy = path.join(path.dirname(copied), 'alias.sh');
  check('symlinks: the copy has the content, not a dangling link', fs.existsSync(aliasCopy) && fs.readFileSync(aliasCopy, 'utf8').includes('echo guard'));
}
{
  const r = run(['laptop', '~/.claude/hooks']);
  check('files: text form prints one line per file with the link arrow', /alias\.sh -> guard\.sh/.test(r.stdout), r.stdout);
}
{
  const r = run(['laptop', '~/nope']);
  check('files: a missing path says so and exits 4', r.status === 4 && /^missing /m.test(r.stdout), `${r.status} ${r.stdout}`);
}
{
  fs.rmSync(`${env().FAKE_SSH_LOG}`, { force: true });
  run(['~/.claude/hooks']);
  const used = fs.readFileSync(env().FAKE_SSH_LOG, 'utf8').trim().split('\n')[0];
  check('host: with none named, the config default (laptop) is used', used === 'laptop', used);
}
{
  const r = run(['1.2.3.4', '~/x']);
  check('host: a raw address is refused (exit 2)', r.status === 2 && /ssh alias/.test(r.stderr), `${r.status} ${r.stderr}`);
  check('host: validHost accepts aliases', validHost('laptop') && validHost('mbp.local') && !validHost('-oProxy') && !validHost(''));
}
/* --------------------------------------------------------------- settings */

{
  const r = run(['laptop', '--settings', '--json', '--out', scratch]);
  check('settings: exit 0', r.status === 0, r.stderr);
  const rows = JSON.parse(r.stdout || '{}').settings || [];
  const mine = rows.filter((x) => x.dir.endsWith('.claude-personal'));
  const cmds = mine.map((x) => `${x.kind}|${x.event}|${x.matcher}|${x.command}`);
  assert.deepEqual(cmds, [
    'statusLine|-|-|~/.claude/statusline.sh',
    'hook|PreToolUse|Bash|bash-guard.sh',
    'hook|PreToolUse|Bash|second.sh',
    'hook|Stop|-|idle-stamp.sh',
  ]);
  ok('settings: one row per event and command, matching the fixture');
  const linked = rows.filter((x) => x.dir.endsWith('/.claude'));
  check('settings: the symlinked settings.json is marked with its target', linked.length === 4 && linked.every((x) => x.linkedTo === '../.claude-personal/settings.json'), JSON.stringify(linked[0]));
}
{
  const r = run(['laptop', '~/.claude/hooks', '--settings']);
  check('settings: with a path too, both are printed', /guard\.sh/.test(r.stdout) && /idle-stamp\.sh/.test(r.stdout), r.stdout);
}

/* ------------------------------------------------------------------ pmset */

{
  const r = run(['laptop', '--log', 'pmset', '--since', '2026-12-10T14:00:00Z', '--until', '2026-12-10T15:00:00Z', '--json']);
  check('pmset: exit 0', r.status === 0, r.stderr);
  const ev = JSON.parse(r.stdout || '{}').pmset || [];
  check('pmset: the window is applied in UTC (09:30 -0500 is 14:30Z)', ev.length === 2 && ev[0].utc === '2026-12-10T14:30:15.000Z' && ev[1].utc === '2026-12-10T14:30:20.000Z', JSON.stringify(ev));
  check('pmset: non-power events are left out', !ev.some((e) => /Assertions/.test(e.text)));
  const all = parsePmset(fs.readFileSync(path.join(fakeBin, 'pmset'), 'utf8'));
  check('pmset: parsePmset converts every stamp to UTC', all[0].utc === '2026-12-10T13:00:00.000Z' && all.length === 4, JSON.stringify(all));
  const t = run(['laptop', '--log', 'pmset']);
  check('pmset: text form prints UTC stamps', /2026-12-10T13:00:00\.000Z/.test(t.stdout), t.stdout);
}
{
  const r = run(['laptop', '--log', 'syslog']);
  check('pmset: any other log is refused (exit 2)', r.status === 2, `${r.status}`);
  const b = run(['laptop', '--log', 'pmset', '--since', 'yesterday']);
  check('pmset: a bad time is refused (exit 2)', b.status === 2, `${b.status}`);
}

/* --------------------------------------------------------------- failures */

for (const kind of ['host-key', 'unreachable', 'auth', 'timeout']) {
  const r = run(['laptop', '~/.claude'], { FAKE_SSH_FAIL: kind });
  check(`failure: ${kind} exits 3 with its own named line`, r.status === 3 && new RegExp(`^b7e-peer: ${kind}: laptop: `, 'm').test(r.stderr), `${r.status} ${r.stderr}`);
}
check('failure: classify names an unknown ssh error ssh-failed', classify('Something odd', false).kind === 'ssh-failed');

/* ------------------------------------------------------------------ usage */

check('usage: nothing to read is exit 2', run([]).status === 2);
check('usage: --help is exit 0', run(['--help']).status === 0);

/* --------------------------------------------------------------------- done */

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
