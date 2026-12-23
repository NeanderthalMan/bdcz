#!/usr/bin/env node
//
// The menu bar icon installs and updates itself (bc-rme1a).
//
//   npm test              (runs it alongside the rest)
//   node test/tray.mjs
//
// Two halves, both about "nobody re-runs the installer for it":
//
// - lib/tray.js decides whether the daemon, on its way up, should install the icon. Every
//   guard is a way a daemon that is *not* the install — a worktree preview, a test server,
//   a Linux box, a Mac that said --no-tray — could otherwise put an icon on somebody's
//   menu bar pointing at the wrong checkout. Pure: every input is passed in.
// - scripts/tray.sh run is what the LaunchAgent runs. It must build when the source moved,
//   not build when it did not, and relaunch when the icon exits 75 (its source changed
//   under it). Driven for real in a scratch HOME with a fake swiftc whose "binary" is a
//   bash script, so no Swift toolchain is needed and nothing touches the real menu bar.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { trayDecision, ensureTray, TRAY_LABEL } from '../lib/tray.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-tray-'));
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(home, 'Library', 'LaunchAgents'), { recursive: true });

console.log('\nwhen the daemon installs the icon');

const ours = { exists: true, program: path.join(ROOT, 'bin', 'router.js') };
const base = { cfg: {}, root: ROOT, home, env: {}, platform: 'darwin', manager: 'launchd', installed: ours };
const d = (over) => trayDecision({ ...base, ...over });

check('a Mac whose service runs this checkout, with no icon yet: install', d({}).install === true, JSON.stringify(d({})));
check('not on Linux', d({ platform: 'linux', manager: 'systemd' }).install === false);
check('not when BEADCAUSE_NO_TRAY is set', /BEADCAUSE_NO_TRAY/.test(d({ env: { BEADCAUSE_NO_TRAY: '1' } }).why || ''));
check('not after --no-tray (tray.enabled false in config)', /no-tray/.test(d({ cfg: { tray: { enabled: false } } }).why || ''));
check('tray.enabled true is no obstacle', d({ cfg: { tray: { enabled: true } } }).install === true);
check('not with no service installed', d({ installed: { exists: false } }).install === false);
check(
  'not from a worktree or any checkout the service does not run',
  /another checkout/.test(d({ installed: { exists: true, program: '/elsewhere/beadcause/bin/router.js' } }).why || '')
);
{
  const plist = path.join(home, 'Library', 'LaunchAgents', `${TRAY_LABEL}.plist`);
  fs.writeFileSync(plist, '<plist/>');
  check('not when an icon agent is already on disk — quitting the icon is not uninstalling it', /already/.test(d({}).why || ''));
  fs.rmSync(plist);
}
{
  // ensureTray takes the config as its first argument; base's own `cfg` would override it.
  const { cfg: _unused, ...opts } = base;
  const calls = [];
  const r = ensureTray({}, { ...opts, log: () => {}, spawnFn: (...a) => (calls.push(a), { on() {}, unref() {} }) });
  check('ensureTray runs scripts/tray.sh install, detached', r.install && calls.length === 1 && calls[0][1].join(' ').endsWith('scripts/tray.sh install') && calls[0][2].detached === true, JSON.stringify(calls));
  const none = [];
  ensureTray({ tray: { enabled: false } }, { ...opts, log: () => {}, spawnFn: (...a) => (none.push(a), {}) });
  check('and runs nothing when a guard refuses', none.length === 0);
  const r2 = ensureTray({}, { ...opts, log: () => {}, spawnFn: () => { throw new Error('boom'); } });
  check('a spawn that throws is swallowed, never thrown at the router', r2.install === false && /boom/.test(r2.why));
}

console.log('\nscripts/tray.sh run keeps the build current');

// The fake swiftc: logs each build, and writes a "binary" that records each run and
// exits with the next code from codes.txt — 75 asks for a rebuild-and-relaunch. When
// told to, the first run also edits the source, the way a deploy does under a live icon.
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const logs = path.join(tmp, 'logs');
fs.mkdirSync(logs);
fs.writeFileSync(
  path.join(bin, 'swiftc'),
  `#!/bin/bash
echo build >> "${logs}/builds"
while [ $# -gt 0 ]; do
  if [ "$1" = -o ]; then
    cat > "$2" <<'EXE'
#!/bin/bash
echo run >> "$TRAY_TEST_LOGS/runs"
n=$(wc -l < "$TRAY_TEST_LOGS/runs" | tr -d ' ')
[ -n "$TRAY_TEST_EDIT" ] && [ "$n" = 1 ] && echo "// edited" >> "$BEADCAUSE_TRAY_SOURCE"
exit "$(sed -n "\${n}p" "$TRAY_TEST_LOGS/codes")"
EXE
    chmod +x "$2"
  fi
  shift
done
`
);
fs.chmodSync(path.join(bin, 'swiftc'), 0o755);

function runTray(name, codes, { edit = false } = {}) {
  const h = path.join(tmp, name);
  fs.mkdirSync(h, { recursive: true });
  for (const f of ['builds', 'runs']) fs.rmSync(path.join(logs, f), { force: true });
  fs.writeFileSync(path.join(logs, 'codes'), codes.join('\n') + '\n');
  const src = path.join(h, 'BeadcauseTray.swift');
  if (!fs.existsSync(src)) fs.writeFileSync(src, '// the icon\n');
  const r = spawnSync('bash', [path.join(ROOT, 'scripts', 'tray.sh'), 'run'], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      HOME: h,
      TMPDIR: h,
      PATH: `${bin}:/usr/bin:/bin`,
      BEADCAUSE_SWIFTC: path.join(bin, 'swiftc'),
      BEADCAUSE_TRAY_SOURCE: src,
      TRAY_TEST_LOGS: logs,
      ...(edit ? { TRAY_TEST_EDIT: '1' } : {}),
    },
  });
  const lines = (f) => (fs.existsSync(path.join(logs, f)) ? fs.readFileSync(path.join(logs, f), 'utf8').trim().split('\n').filter(Boolean).length : 0);
  return { status: r.status, out: `${r.stdout}${r.stderr}`, builds: lines('builds'), runs: lines('runs') };
}

{
  const r = runTray('fresh', [0]);
  check('first run builds, then runs it', r.builds === 1 && r.runs === 1 && r.status === 0, JSON.stringify(r));
  const again = runTray('fresh', [0]);
  check('an unchanged source is not rebuilt', again.builds === 0 && again.runs === 1, JSON.stringify(again));
}
{
  const r = runTray('relaunch', [75, 0]);
  check('exit 75 relaunches it; a source that did not change is not rebuilt for it', r.runs === 2 && r.builds === 1 && r.status === 0, JSON.stringify(r));
}
{
  const r = runTray('edited', [75, 0], { edit: true });
  check('a source edited under the running icon is rebuilt before the relaunch', r.runs === 2 && r.builds === 2 && r.status === 0, JSON.stringify(r));
}
{
  const r = runTray('crash', [3]);
  check('any other exit is passed up, so launchd restarts a crash and leaves a Quit alone', r.status === 3 && r.runs === 1, JSON.stringify(r));
}

fs.rmSync(tmp, { recursive: true, force: true });

// The activity HUD (bc-4jcpe). No Swift toolchain here, so these read the source for the
// contracts that would otherwise break silently: which click opens what, which endpoints
// it reads, and that the dump still covers it so a Mac can check it without a click.
console.log('\nthe activity HUD');
{
  const s = fs.readFileSync(path.join(ROOT, 'macos', 'BeadcauseTray.swift'), 'utf8');
  check('the status item has no standing menu, so a left click can be the HUD', !/item\.menu = menu\n\s*render\(\)/.test(s) && /button\.sendAction\(on: \[\.leftMouseUp, \.rightMouseUp\]\)/.test(s));
  check('right click or ⌃/⌥-click is the menu; anything else toggles the HUD', /rightMouseUp \|\| alt \{ showMenu\(\) \} else \{ toggleHud\(\) \}/.test(s));
  check('the menu is detached again when it closes', /func menuDidClose[\s\S]{0,200}item\.menu = nil/.test(s));
  check('it reads /api/work and /api/queues', /get\(inst, "\/api\/work"/.test(s) && /get\(inst, "\/api\/queues"/.test(s));
  check('the fast poll stops once the popover is gone', /if !self\.popover\.isShown \{ self\.hudTimer\?\.invalidate\(\)/.test(s));
  check('released and merged-awaiting-release rows are folded, not listed', /if row\.stageId == "live" \{ continue \}/.test(s) && /awaiting\[ws, default: 0\] \+= 1/.test(s));
  check('a bead opens as #<workspace>/<id> on its own daemon, the token in the query before the fragment', /instance\(o\)\.page\("\/"\) \+ "#" \+ key/.test(s));
  check('the dump prints the HUD for every daemon', /=== HUD: /.test(s) && /Activity\(\)\)\.lines\(\)/.test(s));
  check('the bus is long-polled without making the daemon sweep bd for us', /"\/api\/poll\?want=presence&wait=25"/.test(s));
  check('presence alone does not wake an activity refresh', /filter \{ \(\$0\["type"\] as\? String\) != "presence" \}/.test(s));
  check('a failed long poll backs off rather than spinning', /asyncAfter\(deadline: \.now\(\) \+ 15\) \{ self\.longPoll/.test(s));
  check('transcript tails are read with peek=1, and only while the HUD is open', /session-log\?pid=\\\(pid\)&peek=1/.test(s) && /if self\.popover\.isShown && self\.shown\.contains/.test(s));
  check('notifications come from diffing two pictures, and never from the dump', /changes\(from: old, to: new\)/.test(s) && /if notifyOn && !Env\.dump/.test(s));
  check('the first picture and a stale one notify nothing', /guard old\.known, old\.ok, new\.ok else \{ return \[\] \}/.test(s));
  check('the Swift self-test is reachable (BEADCAUSE_TRAY_SELFTEST, run on a Mac)', /if Env\.selfTest \{ exit\(selfTest\(\)\) \}/.test(s));
  const server = fs.readFileSync(path.join(ROOT, 'lib', 'server.js'), 'utf8');
  check('the server skips the focus touch on a peek', /if \(url\.searchParams\.get\('peek'\) !== '1'\) touchFocus\(pid\);/.test(server));
}

console.log(failed ? `\n${failed} failed` : '\nall good');
process.exit(failed ? 1 : 0);
