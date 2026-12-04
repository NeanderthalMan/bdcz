#!/usr/bin/env node
/**
 * Claude Code's folder-trust prompt, noticed on a fresh launch (bc-obucr.17).
 *
 *     node test/trustprompt.mjs
 *
 *   - **recognition** — the real prompt text is one, ordinary screens are not;
 *   - **the card** — names the bead and the folder, carries a parseable decision with a
 *     recommended option, and never offers to press Yes for anybody;
 *   - **the wiring** — the advocate asks the terminal's read-only `capture` and nothing
 *     in lib/ writes trust into Claude Code's config;
 *   - **tmux** — a real pane's text comes back through `capture`, against a private server.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { scratchTmux } from './helpers/tmux.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-trust-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });
// test/helpers/tmux.mjs stops it on exit and removes its socket file (bc-m6srf).
const SOCKET = scratchTmux('bctp').name;
process.env.BEADCAUSE_TMUX_SOCKET = SOCKET;
delete process.env.TMUX;
for (const k of Object.keys(process.env)) if (k === 'LANG' || k.startsWith('LC_')) delete process.env[k];

const { isTrustPrompt, trustedFolder, trustCard, TRUST_LABEL } = await import(path.join(ROOT, 'lib', 'trustprompt.js'));
const { tmuxBackend } = await import(path.join(ROOT, 'lib', 'termbackend-tmux.js'));
const { parseDecision } = await import(path.join(ROOT, 'lib', 'decision.js')).catch(() => ({}));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.stack || err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
}

const PROMPT = `
 /home/adam/beadcause

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team).

 ❯ 1. Yes, I trust this folder
   2. No, exit

 Enter to confirm · Esc to cancel
`;

await check('the real prompt is recognised, an ordinary screen is not', () => {
  assert.equal(isTrustPrompt(PROMPT), true);
  assert.equal(isTrustPrompt('╭──╮\n│ > Try "fix lint errors" │\n╰──╯'), false);
  assert.equal(isTrustPrompt('Is this a project you trust? asked the docs'), false, 'the question alone is not the prompt');
  assert.equal(isTrustPrompt(''), false);
  assert.equal(isTrustPrompt(null), false);
});

await check('the folder is read off the prompt', () => {
  assert.equal(trustedFolder(PROMPT), '/home/adam/beadcause');
  assert.equal(trustedFolder('no path here'), null);
});

await check('the card names the bead and folder, and is a parseable decision', () => {
  const card = trustCard({ id: 'bc-x1', folder: '/home/adam/beadcause' });
  assert.match(card, /bc-x1/);
  assert.match(card, /\/home\/adam\/beadcause/);
  assert.equal(TRUST_LABEL, 'needs-trust');
  if (parseDecision) {
    const d = parseDecision(card);
    assert.ok(d.decision && d.decision.options.length === 2, 'the decision block parses with both options');
  }
  assert.equal((card.match(/recommended: true/g) || []).length, 1);
});

await check('"I trusted it" commissions the work rather than closing the bead', () => {
  const d = parseDecision(trustCard({ id: 'bc-x1' }));
  const trusted = d.decision.options.find((o) => o.id === 'trusted');
  assert.equal(trusted.closes, false, 'trusted must carry closes:false');
  assert.equal(trusted.recommended, true);
  assert.match(read('lib/bd.js'), /removeLabel\(workspace, id, TRUST_LABEL\)/, 'a commission clears needs-trust');
});

await check('the advocate reads the pane and nothing writes trust for anyone', () => {
  const adv = read('lib/advocate.js');
  assert.match(adv, /isTrustPrompt\(text\)/);
  assert.match(adv, /await screen\(w\.term\)/);
  for (const f of fs.readdirSync(path.join(ROOT, 'lib')).filter((n) => n.endsWith('.js'))) {
    const src = read(`lib/${f}`);
    assert.doesNotMatch(src, /hasTrustDialogAccepted/, `${f} writes Claude Code's trust flag`);
  }
});

const tmuxPath = (() => {
  try {
    return execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
})();

if (!tmuxPath) {
  console.log('  skip tmux capture — tmux is not on PATH');
} else {
  await check('tmux capture returns the pane text, null for a gone pane', async () => {
    try {
      {
        execFileSync('tmux', ['-L', SOCKET, 'new-session', '-d', '-s', 'probe', `printf '%s' 'Is this a project you created or one you trust? No, exit'; sleep 30`]);
        const pane = execFileSync('tmux', ['-L', SOCKET, 'list-panes', '-a', '-F', '#{pane_id}'], { encoding: 'utf8' }).trim().split('\n')[0];
        await new Promise((r) => setTimeout(r, 400));
        const text = await tmuxBackend.capture(pane);
        assert.match(text, /Is this a project you created or one you trust/);
        assert.equal(isTrustPrompt(text), true);
        execFileSync('tmux', ['-L', SOCKET, 'kill-server']);
        assert.equal(await tmuxBackend.capture(pane), null);
      }
    } finally {
      try {
        execFileSync('tmux', ['-L', SOCKET, 'kill-server'], { stdio: 'ignore' });
      } catch {}
    }
  });
}


/* ---------------------------------------- the lapse check (bc-obucr.29) */

const { createAdvocates } = await import(path.join(ROOT, 'lib', 'advocate.js'));

/** One tick over a trust-raised worker with no status file, 15 minutes old (lapseMinutes is 10). */
async function lapseTick({ screen, workerAgeMin = 15, trustRaised = true }) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  const sessions = path.join(tmp, 'claude-sessions');
  fs.rmSync(sessions, { recursive: true, force: true });
  fs.mkdirSync(sessions, { recursive: true });
  const repo = path.join(tmp, 'projects', 'alpha');
  fs.mkdirSync(repo, { recursive: true });
  const at = new Date(Date.now() - workerAgeMin * 60_000).toISOString();
  const worker = { id: 'x-1', title: 'x-1', at, attempt: 1, dir: repo, claimed: false, term: 'term-1', trustRaised };
  fs.writeFileSync(path.join(dir, 'advocates.json'), JSON.stringify({ alpha: { workers: [worker], attempts: {} } }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ opened: {}, parked: {} }));
  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: sessions,
    claudeProjectsDir: path.join(tmp, 'claude-projects'),
    spaces: [],
    workspaces: [{ name: 'alpha', dir: path.join(os.homedir(), 'beads', 'alpha', '.beads') }],
    sessionDirs: { alpha: repo },
    advocates: {
      enabled: true, workspaces: '*', maxWorkers: 5, maxWorkersLimit: 5, settleSeconds: 0,
      launchCooldownSeconds: 0, closeFinishedSessions: false, parkIdleWindows: false,
      propose: false, sessionLog: false, tidyWorktrees: false, respectQuietHours: false,
      reconcileLanded: false, askSuperseded: false, flagInMain: false, goneMinutes: 0,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  const bead = { id: 'x-1', title: 'x-1', priority: 2, issue_type: 'task', status: 'open', labels: [], created_at: '2020-01-01T00:00:00Z' };
  const events = [];
  const bd = {
    ready: async () => [], listLabel: async () => [], listStatus: async () => [],
    show: async () => bead, children: async () => [], comments: async () => [],
    create: async () => 'new-1', addLabel: async () => {}, heartbeat: async () => {},
    reopenAbandoned: async () => {},
  };
  const advocates = createAdvocates(cfg, {
    bd, bus: { emit: (e) => events.push(e) }, screen,
    open: async () => { throw new Error('should not open'); },
    openPlan: async () => { throw new Error('should not open'); },
    openAdvocate: async () => { throw new Error('should not open'); },
    prs: async () => ({ ok: true, reason: '', checked: 0, beads: new Map() }),
    terminals: () => [], psLines: async () => [],
  });
  await advocates.tick();
  const slots = JSON.parse(fs.readFileSync(path.join(dir, 'advocates.json'), 'utf8')).alpha || {};
  return { events, kept: (slots.workers || []).map((w) => w.id), worker: (slots.workers || [])[0] };
}

await check('trust-raised worker, no status file, past lapseMinutes, window present -> kept', async () => {
  const r = await lapseTick({ screen: async () => PROMPT });
  assert.deepEqual(r.kept, ['x-1']);
  assert.ok(!r.events.some((e) => e.action === 'lapsed'), 'not finished as lapsed');
  assert.equal(r.worker.trustRaised, true, 'trustRaised survives the persist round trip');
});

await check('trust-raised worker, window gone (screen null) -> lapsed', async () => {
  const r = await lapseTick({ screen: async () => null });
  assert.deepEqual(r.kept, []);
  assert.ok(r.events.some((e) => e.action === 'lapsed'));
});

await check('a worker that never raised trust still lapses with its window present', async () => {
  const r = await lapseTick({ screen: async () => PROMPT, trustRaised: false });
  assert.deepEqual(r.kept, []);
});

await check('trust-raised worker past workerTimeoutMinutes is still ended', async () => {
  const r = await lapseTick({ screen: async () => PROMPT, workerAgeMin: 24 * 60 });
  assert.deepEqual(r.kept, []);
  assert.ok(r.events.some((e) => e.action === 'timeout'), 'ended by the timeout backstop');
});

await cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
