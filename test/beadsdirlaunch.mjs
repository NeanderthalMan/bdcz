// bc-obucr.32: a launched session carries BEADS_DIR in its own command, so a host with no
// login-shell hook (studio, tmux backend) still gets the tracker.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sessionCommand, resumeCommand, launchCommand, trackerDirFor } from '../lib/session.js';
import * as foundation from '../lib/foundation.js';

const cfg = { workspaces: [{ name: 'safehold', dir: '/home/x/beads/safehold/.beads' }, { name: 'nodir' }] };
assert.equal(trackerDirFor(cfg, 'safehold'), '/home/x/beads/safehold/.beads');
assert.equal(trackerDirFor(cfg, 'nodir'), null);
assert.equal(trackerDirFor(cfg, 'unknown'), null);
assert.equal(trackerDirFor(cfg, null), null);

const f = foundation.baseline('worker');
const line = sessionCommand(f, { dir: '/tmp', promptFile: '/tmp/p.md', beadsDir: trackerDirFor(cfg, 'safehold') });
assert.match(line, /^cd '\/tmp' && export BEADS_DIR='\/home\/x\/beads\/safehold\/\.beads' && /);
assert.ok(line.indexOf('BEADS_DIR=') < line.indexOf('claude'), 'exported before claude starts');
assert.doesNotMatch(sessionCommand(f, { dir: '/tmp', promptFile: '/tmp/p.md' }), /BEADS_DIR/);

// The tmux backend runs exactly this line from the command file `launchCommand` names.
assert.match(launchCommand('/tmp/beadcause-cmd-ab12.zsh'), /source \/tmp\/beadcause-cmd-ab12\.zsh/);
// Run the export for real: the variable is in the environment of what follows.
const out = execFileSync('bash', ['-c', `${line.split(' && P=')[0]} && printenv BEADS_DIR`], { env: { PATH: process.env.PATH } }).toString().trim();
assert.equal(out, '/home/x/beads/safehold/.beads');

assert.match(resumeCommand('/tmp', 'abc', '/tmp/c.zsh', { beadsDir: '/b/.beads' }), /export BEADS_DIR='\/b\/\.beads' && claude --resume/);
assert.doesNotMatch(resumeCommand('/tmp', 'abc', '/tmp/c.zsh'), /BEADS_DIR/);
console.log('ok beadsdirlaunch');
