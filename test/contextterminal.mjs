#!/usr/bin/env node
/**
 * The in-view terminal button (bc-6e2xt) — what it reads off a screen, what the server keeps
 * of it, the brief it writes, and which attached tmux view it brings the window to.
 *
 *     npm test
 *     node test/contextterminal.mjs
 *
 *   - **the context is a description** — lib/contextsession.js `normalizeContext` keeps
 *     fields of a known shape and refuses a malformed one, so a crafted body cannot put a
 *     command or a paragraph in the brief;
 *   - **the brief** names the thing on screen, says how to look at it, says not to act
 *     on it, and carries the phone rules only on a phone;
 *   - **the viewer** — `pickViewer` picks the most recent client on the workspace's session
 *     or a grouped view of it, and the `=<view>:@N` target `showInAttached` selects with is
 *     one tmux accepts (against a scratch server, never the user's);
 *   - **the page** — public/ctxterm.js reads the three card key shapes and a bead URL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { scratchTmux } from './helpers/tmux.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (name) => path.join(ROOT, 'lib', name);

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-ctxterm-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });
const SOCKET = scratchTmux('bctx').name;
process.env.BEADCAUSE_TMUX_SOCKET = SOCKET;
delete process.env.TMUX;

const { normalizeContext, contextPrompt, contextTitle, whereFrom, cleanText } = await import(LIB('contextsession.js'));
const { pickViewer } = await import(LIB('termbackend-tmux.js'));

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.stack || err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
}

console.log('the context');

await check('keeps the fields of a pull request context, typed', () => {
  const c = normalizeContext({ kind: 'pr', number: '42', repo: 'NeanderthalMan/beadcause', view: 'advocates', query: 'tab=prs' });
  assert.deepEqual(c, { kind: 'pr', number: 42, repo: 'NeanderthalMan/beadcause', view: 'advocates', query: 'tab=prs' });
});

await check('an unknown kind is a plain view, and nothing is invented', () => {
  assert.deepEqual(normalizeContext({ kind: 'rm -rf' }), { kind: 'view' });
  assert.deepEqual(normalizeContext(null), { kind: 'view' });
});

await check('refuses a malformed field rather than dropping it', () => {
  const status = (fn) => {
    try {
      fn();
    } catch (err) {
      return err.status;
    }
    return 'no throw';
  };
  assert.equal(status(() => normalizeContext({ kind: 'bead', id: 'bc-1; rm -rf ~' })), 400);
  assert.equal(status(() => normalizeContext({ kind: 'pr', number: -3 })), 400);
  assert.equal(status(() => normalizeContext({ kind: 'pr', number: 1, repo: 'a/b/c' })), 400);
  assert.equal(status(() => normalizeContext({ kind: 'jira', key: 'not a key' })), 400);
  assert.equal(status(() => normalizeContext({ view: 'x y' })), 400);
});

await check('a kind without its id is refused', () => {
  assert.throws(() => normalizeContext({ kind: 'bead' }), /needs an id/);
  assert.throws(() => normalizeContext({ kind: 'pr' }), /needs a number/);
  assert.throws(() => normalizeContext({ kind: 'jira' }), /needs a key/);
});

await check('prose is one printable line, capped', () => {
  assert.equal(cleanText('a\n\u001b[31mb\t c', 50), 'a [31mb c');
  assert.equal(normalizeContext({ label: 'x'.repeat(500) }).label.length, 120);
});

console.log('the brief');

await check('a bead brief names the bead and its title, says read it, and says do not act', () => {
  const ctx = normalizeContext({ kind: 'bead', id: 'bc-abc', view: 'epics' });
  const p = contextPrompt('beadcause', ctx, { bead: { id: 'bc-abc', title: 'Fix the thing', status: 'open' }, owner: 'Adam' });
  assert.match(p, /beadcause\/bc-abc/);
  assert.match(p, /> Fix the thing/);
  assert.match(p, /bd show bc-abc/);
  assert.match(p, /Do not work it/);
  assert.match(p, /wait for me/);
  assert.doesNotMatch(p, /typing this on a phone/);
});

await check('the phone rules ride along only on a phone', () => {
  const p = contextPrompt('beadcause', { kind: 'view', view: 'history' }, { phone: true });
  assert.match(p, /typing this on a phone/);
});

await check('pull request, merge queue and advocate briefs say how to look and what not to touch', () => {
  const pr = contextPrompt('beadcause', normalizeContext({ kind: 'pr', number: 7, repo: 'o/r' }));
  assert.match(pr, /gh pr view 7 --repo o\/r/);
  assert.match(pr, /Do not merge/);
  assert.match(contextPrompt('beadcause', { kind: 'merge' }), /MergeAdvocate owns the queue/);
  assert.match(contextPrompt('beadcause', { kind: 'advocate' }), /bd ready/);
});

await check('where it came from, and the window title', () => {
  assert.equal(whereFrom({ view: 'history', query: 'status=closed' }), "beadcause's **history** view (`status=closed`)");
  assert.equal(whereFrom({ page: 'graph' }), "beadcause's **graph** page");
  assert.equal(contextTitle({ kind: 'pr', number: 3, repo: 'o/r' }), 'PR #3 o/r');
  assert.equal(contextTitle({ kind: 'merge' }), 'merge queue');
});

console.log('the viewer');

await check('pickViewer: the most recent client on the session or a grouped view of it', () => {
  const rows = [
    ['100', '/dev/pts/1', 'view-1', 'bc-beadcause'],
    ['300', '/dev/pts/2', 'view-2', 'bc-other'],
    ['200', '/dev/pts/3', 'view-3', 'bc-beadcause'],
    ['50', '/dev/pts/4', 'bc-beadcause', 'bc-beadcause'],
  ]
    .map((r) => r.join('\t'))
    .join('\n');
  assert.deepEqual(pickViewer(rows, 'bc-beadcause'), { client: '/dev/pts/3', view: 'view-3' });
  assert.equal(pickViewer(rows, 'bc-nobody'), null);
  assert.equal(pickViewer('', 'bc-beadcause'), null);
});

const hasTmux = (() => {
  try {
    execFileSync('/bin/sh', ['-c', 'command -v tmux'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (hasTmux) {
  await check('tmux accepts the `=<view>:@N` target showInAttached selects with, and only the view moves', () => {
    const t = (...a) => execFileSync('tmux', ['-L', SOCKET, '-f', '/dev/null', ...a], { encoding: 'utf8' }).trim();
    t('new-session', '-d', '-s', 'bc-ws', '-n', 'one', 'sleep 60');
    const second = t('new-window', '-d', '-t', '=bc-ws:', '-P', '-F', '#{window_id}', 'sleep 60');
    t('new-session', '-d', '-t', '=bc-ws', '-s', 'view-9');
    t('select-window', '-t', `=view-9:${second}`);
    assert.equal(t('display-message', '-p', '-t', '=view-9:', '#{window_id}'), second);
    assert.notEqual(t('display-message', '-p', '-t', '=bc-ws:', '#{window_id}'), second);
  });
} else {
  console.log('  skip tmux not on PATH');
}

console.log('the page');

await check('public/ctxterm.js reads card keys and bead URLs', () => {
  const noop = () => {};
  const window = {
    beadcause: {},
    matchMedia: () => ({ matches: false }),
  };
  window.top = window;
  const sandbox = {
    window,
    document: {
      documentElement: { classList: { contains: () => false } },
      readyState: 'loading',
      addEventListener: noop,
    },
    location: { pathname: '/', search: '', hash: '' },
    localStorage: { getItem: () => null },
    screen: { width: 1440, height: 900 },
    URLSearchParams,
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public', 'ctxterm.js'), 'utf8'), sandbox);
  const own = (f) => (...a) => JSON.parse(JSON.stringify(f(...a)));
  const fromKey = own(window.beadcause.ctxterm.fromKey);
  const fromParams = own(window.beadcause.ctxterm.fromParams);
  assert.deepEqual(fromKey('beadcause/bc-x1.2'), { workspace: 'beadcause', context: { kind: 'bead', id: 'bc-x1.2' } });
  assert.deepEqual(fromKey('pr:beadcause#651'), { workspace: 'beadcause', context: { kind: 'pr', number: 651 } });
  assert.deepEqual(fromKey('jira:northwind/CL-12'), { workspace: 'northwind', context: { kind: 'jira', key: 'CL-12' } });
  assert.equal(fromKey('history'), null);
  assert.deepEqual(fromParams('?ws=beadcause&id=bc-9&embed=1', 'graph'), {
    workspace: 'beadcause',
    context: { kind: 'bead', id: 'bc-9', page: 'graph' },
  });
  assert.equal(fromParams('?q=1', 'graph'), null);
});

await cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
