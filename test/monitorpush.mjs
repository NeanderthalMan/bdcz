/**
 * The monitor's per-space bell must ask the space's notification backend (bc-xl7n.394.1).
 *
 * bc-oibj1 made "a space that never pushes" possible — `notifyBackend: "none"` on a
 * space, or `notify.backend: "none"` for the whole install. The monitor's space rows
 * kept deciding `🔔 push on` from `cfg.ntfy` alone, so with ntfy configured such a space
 * was reported as pushing: the one screen that says whether a space pushes said it wrong.
 *
 * Driven end to end: a scratch config, a fake daemon that answers `/api/poll` with two
 * spaces, and `bin/monitor.js --once` drawing the frame. Three configs:
 *
 *   1. ntfy on, one space `notifyBackend: "none"` — that space says no push, the other
 *      still says push on (the control: the check is per space, not global);
 *   2. ntfy on, `notify.backend: "none"` — neither space pushes;
 *   3. ntfy on, `notify.backend: "none"`, one space `notifyBackend: "ntfy"` — the space
 *      overrides the global, so it alone pushes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}`);
    console.log(`      ${err.message.split('\n').join('\n      ')}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-monitorpush-'));
// `loadConfig()` reconciles workspaces against `~/beads`, so the child's HOME is `tmp`.
for (const ws of ['alpha', 'beta']) fs.mkdirSync(path.join(tmp, 'beads', ws, '.beads'), { recursive: true });
const CLAUDE_SESSIONS = path.join(tmp, 'claude', 'sessions');
const CLAUDE_PROJECTS = path.join(tmp, 'claude', 'projects');
fs.mkdirSync(CLAUDE_SESSIONS, { recursive: true });
fs.mkdirSync(CLAUDE_PROJECTS, { recursive: true });

const TOKEN = 'monitorpush-test-token';

// The daemon side: one snapshot, two spaces of one workspace each.
const server = http.createServer((req, res) => {
  if (!req.url.startsWith('/api/poll')) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      seq: 1,
      workspaces: ['alpha', 'beta'],
      questions: [],
      requests: [],
      events: [],
      advocates: [],
      spaces: [
        { name: 'Loud', count: 0, quiet: false, muted: false, workspaces: ['alpha'] },
        { name: 'Silent', count: 0, quiet: false, muted: false, workspaces: ['beta'] },
      ],
    })
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;

/** Draw one frame under `extra` merged into a base config; returns stdout. */
function frame(label, extra) {
  const dir = path.join(tmp, `config-${label}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      token: TOKEN,
      port: 4318,
      workspaces: ['alpha', 'beta'].map((name) => ({ name, dir: path.join(tmp, 'beads', name, '.beads') })),
      claudeSessionsDir: CLAUDE_SESSIONS,
      claudeProjectsDir: CLAUDE_PROJECTS,
      ntfy: { enabled: true, topic: 'monitorpush-test-topic' },
      ...extra,
    })
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin/monitor.js'), '--once', '--url', url], {
      cwd: ROOT,
      env: { ...process.env, HOME: tmp, BEADCAUSE_CONFIG_DIR: dir, NO_COLOR: '1', COLUMNS: '120' },
    });
    let out = '';
    let err = '';
    const guard = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(guard);
      if (code !== 0) reject(new Error(`monitor --once exited ${code}\n${err}\n${out}`));
      else resolve(out);
    });
  });
}

/** The frame line for one space. */
function spaceLine(out, name) {
  const line = out.split('\n').find((l) => new RegExp(`\\b${name}\\b.*(push on|no push)`).test(l));
  assert.ok(line, `no row for space ${name} in the frame:\n${out}`);
  return line;
}

const space = (name, ws, more = {}) => ({ name, workspaces: [ws], ...more });

console.log('bin/monitor.js — the per-space bell asks the notification backend\n');

const perSpace = await frame('perspace', {
  spaces: [space('Loud', 'alpha'), space('Silent', 'beta', { notifyBackend: 'none' })],
});

await check('a space with notifyBackend none is not shown as pushing', () => {
  assert.match(spaceLine(perSpace, 'Silent'), /no push/);
});

await check('its neighbour, on ntfy, still is', () => {
  assert.match(spaceLine(perSpace, 'Loud'), /push on/);
});

const globalNone = await frame('globalnone', {
  notify: { backend: 'none' },
  spaces: [space('Loud', 'alpha'), space('Silent', 'beta')],
});

await check('a global notify.backend none means no space pushes', () => {
  assert.match(spaceLine(globalNone, 'Loud'), /no push/);
  assert.match(spaceLine(globalNone, 'Silent'), /no push/);
});

const override = await frame('override', {
  notify: { backend: 'none' },
  spaces: [space('Loud', 'alpha', { notifyBackend: 'ntfy' }), space('Silent', 'beta')],
});

await check("a space's own backend wins over the global one", () => {
  assert.match(spaceLine(override, 'Loud'), /push on/);
  assert.match(spaceLine(override, 'Silent'), /no push/);
});

server.close();
await cleanupTmp(tmp);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
