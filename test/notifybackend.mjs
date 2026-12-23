#!/usr/bin/env node
/**
 * Pushes go through a backend chosen per space, and ntfy's privacy rules live in the
 * ntfy backend (bc-oibj1).
 *
 *     npm test
 *     node test/notifybackend.mjs
 *
 * lib/notify.js composes a message; lib/notifybackend.js picks the backend from the
 * workspace's space (`notifyBackend`), else `notify.backend`, else ntfy; and
 * lib/notifybackend-ntfy.js decides what of the message may reach the relay. This suite
 * pins the selection rule, and that the ntfy backend still does exactly what
 * lib/notify.js used to do by itself — minimal nudge, no buttons when minimal or sealed,
 * at most three buttons, nothing from an unconfigured ntfy. test/notify.mjs and
 * test/outagepush.mjs pin the rest of the published shape, unchanged.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-notifybackend-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

let failures = 0;
const check = async (fn, name) => {
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      ${err.message}`);
  }
};

const seam = await import(LIB('notifybackend.js'));
const notify = await import(LIB('notify.js'));
const { unseal } = await import(LIB('ntfyseal.js'));

/** Run `fn` with fetch stubbed; hand back every body it would have published. */
async function published(fn) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  let result;
  try {
    result = await fn();
  } finally {
    globalThis.fetch = real;
  }
  return { sent, result };
}

const base = {
  baseUrl: 'http://beadcause.example.ts.net:9000',
  token: 'nb-token',
  ntfy: { enabled: true, topic: 'nb-topic', server: 'http://ntfy.invalid', actionButtons: true, detail: 'full', minimalWorkspaces: [] },
  spaces: [
    { name: 'Personal', workspaces: ['notes'] },
    { name: 'Work', workspaces: ['acme'], ntfyDetail: 'minimal' },
    { name: 'Silent', workspaces: ['hush'], notifyBackend: 'none' },
  ],
};

const options = ['one', 'two', 'three', 'four'].map((id) => ({ id, label: `Option ${id}`, response: `Pick ${id}.` }));
const question = (workspace) => ({
  key: `${workspace}/x-1`,
  workspace,
  id: 'x-1',
  title: 'A title',
  question: 'Which one?',
  priority: 1,
  decision: { options },
});

console.log('\nselection\n');

await check(() => assert.equal(seam.notifyBackendName(base, 'notes'), 'ntfy'), 'no setting anywhere is ntfy');
await check(() => assert.equal(seam.notifyBackendName(base, 'hush'), 'none'), "a space's notifyBackend picks its backend");
await check(
  () => assert.equal(seam.notifyBackendName({ ...base, notify: { backend: 'none' } }, 'notes'), 'none'),
  'notify.backend is the default for a space that names none'
);
await check(
  () => assert.equal(seam.notifyBackendName({ ...base, notify: { backend: 'none' } }, 'hush'), 'none'),
  'and the space still wins'
);
await check(
  () =>
    assert.equal(
      seam.notifyBackendName({ ...base, notify: { backend: 'none' }, spaces: [{ name: 'Loud', workspaces: ['notes'], notifyBackend: 'ntfy' }] }, 'notes'),
      'ntfy'
    ),
  'in both directions'
);
await check(() => assert.equal(seam.notifyBackendName({ ...base, notify: { backend: 'none' } }), 'none'), 'a push with no workspace uses the global');
await check(
  () => assert.throws(() => seam.notifyBackendName({ ...base, spaces: [{ name: 'Odd', workspaces: ['w'], notifyBackend: 'pager' }] }, 'w'), /Odd.*pager/),
  'a backend this build does not have is an error naming the space, not a fallback to the public relay'
);

console.log('\ndelivery through the chosen backend\n');

await check(async () => {
  const { sent, result } = await published(() => notify.pushQuestion(base, question('hush')));
  assert.deepEqual(result, { skipped: true });
  assert.equal(sent.length, 0);
}, 'a space on `none` sends nothing and says it skipped');

await check(async () => {
  const { sent } = await published(() => notify.pushServingAgain({ ...base, notify: { backend: 'none' } }));
  assert.equal(sent.length, 0);
}, 'an install-wide push follows notify.backend');

await check(async () => {
  const { sent } = await published(() => notify.pushQuestion({ ...base, ntfy: { ...base.ntfy, enabled: false } }, question('notes')));
  assert.equal(sent.length, 0);
}, 'ntfy switched off sends nothing, as before');

console.log('\nthe ntfy backend keeps ntfy’s rules\n');

await check(async () => {
  const { sent } = await published(() => notify.pushQuestion(base, question('notes')));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].topic, 'nb-topic');
  assert.equal(sent[0].title, 'notes · x-1');
  assert.equal(sent[0].message, 'Which one?');
  assert.equal(sent[0].actions.length, 3, 'ntfy allows three buttons');
  assert.equal(sent[0].actions[0].action, 'http');
  assert.equal(sent[0].actions[0].clear, true);
  assert.equal(JSON.parse(sent[0].actions[2].body).option, 'three');
}, 'a full workspace gets the text and at most three buttons');

await check(async () => {
  const { sent } = await published(() => notify.pushQuestion(base, { ...question('acme'), demo: '/demo?open=7' }));
  assert.equal(sent[0].title, 'Beadcause');
  assert.equal(sent[0].message, 'A decision is waiting — tap to open.');
  assert.equal(sent[0].click, `${base.baseUrl}/#${encodeURIComponent('acme/x-1')}`);
  assert.equal(sent[0].actions, undefined);
  assert.ok(!JSON.stringify(sent[0]).includes('Which one?'));
}, "a space's ntfyDetail: minimal gets the nudge, the card link and no buttons");

await check(async () => {
  const cfg = { ...base, token: undefined };
  const { sent } = await published(() => notify.pushQuestion(cfg, question('acme')));
  assert.equal(sent.length, 1);
}, 'a minimal push mints no answer grant (so needs no token to sign one)');

await check(async () => {
  const cfg = { ...base, ntfy: { ...base.ntfy, encrypt: true } };
  const { sent } = await published(() => notify.pushQuestion(cfg, question('acme')));
  assert.deepEqual(Object.keys(sent[0]).sort(), ['message', 'topic']);
  const inner = unseal(cfg.token, 'nb-topic', sent[0].message);
  assert.equal(inner.kind, 'question');
  assert.equal(inner.key, 'acme/x-1');
  assert.equal(inner.message, 'Which one?', 'sealed, minimal is moot: the full text goes inside');
}, 'sealed: the relay gets an envelope with the full text and no buttons');

await cleanupTmp(tmp);
console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
process.exit(failures ? 1 : 0);
