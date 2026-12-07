/**
 * Sealed ntfy pushes (bc-g9qzr): the relay holds ciphertext and nothing else.
 *
 * 1. seal/unseal round-trip, and an envelope will not open under another topic, another
 *    token, or with a flipped byte — GCM's tag is what lets the phone ignore a stranger
 *    posting to a guessed topic.
 * 2. The key derivation, done by hand as HMAC-extract then one HMAC-expand block — the
 *    exact construction android/.../Relay.kt writes out, since the app has no HKDF of its
 *    own. If the two ever disagree, every push stops opening on the phone without a
 *    single error anywhere, so this is the check that stands between them.
 * 3. What `publish` puts on the wire when sealing: topic and envelope only. No title,
 *    no click URL (it names the tailnet host), no action buttons (their grant headers
 *    would sit on the relay in the clear), and minimal mode lifted inside the envelope.
 * 4. Without `encrypt: true` the cleartext shape is untouched, and the default config
 *    turns it on.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupTmp } from './helpers/tmp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-ntfyseal-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { seal, unseal, ntfyKey, SEAL_PREFIX } = await import('../lib/ntfyseal.js');
const notify = await import('../lib/notify.js');

let failures = 0;
const check = async (fn, name) => {
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (e) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${e.message}`);
  }
};

console.log('\nseal and unseal\n');

const TOKEN = 'pairing-token-abc';
const TOPIC = 'beadcause-topic-xyz';
const payload = { v: 1, kind: 'question', key: 'demo/zz-1', title: 't', message: 'secret words' };

await check(() => {
  const s = seal(TOKEN, TOPIC, payload);
  assert.ok(s.startsWith(SEAL_PREFIX));
  assert.ok(!s.includes('secret'));
  assert.deepEqual(unseal(TOKEN, TOPIC, s), payload);
}, 'round-trips, and the envelope does not contain the text');

await check(() => {
  assert.notEqual(seal(TOKEN, TOPIC, payload), seal(TOKEN, TOPIC, payload));
}, 'a fresh IV every time — the same push twice is two different envelopes');

await check(() => {
  const s = seal(TOKEN, TOPIC, payload);
  assert.throws(() => unseal(TOKEN, 'other-topic', s));
  assert.throws(() => unseal('other-token', TOPIC, s));
  const raw = Buffer.from(s.slice(SEAL_PREFIX.length), 'base64url');
  raw[20] ^= 1;
  assert.throws(() => unseal(TOKEN, TOPIC, SEAL_PREFIX + raw.toString('base64url')));
}, 'will not open under another topic, another token, or tampered');

console.log('\nthe key matches the construction Relay.kt uses\n');

await check(() => {
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
  const prk = hmac(Buffer.from('beadcause-ntfy'), Buffer.from(TOKEN));
  const okm = hmac(prk, Buffer.concat([Buffer.from('v1'), Buffer.from([1])]));
  assert.equal(ntfyKey(TOKEN).toString('hex'), okm.toString('hex'));
}, 'HKDF-SHA256(token, "beadcause-ntfy", "v1") == HMAC(HMAC(salt, token), "v1"||0x01)');

console.log('\nwhat the relay is given\n');

async function published(fn) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => '' };
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(sent.length, 1);
  return sent[0];
}

const q = {
  workspace: 'demo',
  id: 'zz-1',
  key: 'demo/zz-1',
  priority: 1,
  title: 'Pick a database',
  question: 'Postgres or SQLite for the confidential project?',
  decision: { options: [{ id: 'a', label: 'Postgres', response: 'Postgres' }, { id: 'b', label: 'SQLite', response: 'SQLite' }] },
};
const base = {
  baseUrl: 'https://mac.tailnet-secret.ts.net:4318',
  token: TOKEN,
  ntfy: { enabled: true, topic: TOPIC, server: 'http://ntfy.invalid', actionButtons: true, detail: 'full', minimalWorkspaces: ['demo'] },
};
const sealedCfg = { ...base, ntfy: { ...base.ntfy, encrypt: true } };

await check(async () => {
  const body = await published(() => notify.pushQuestion(sealedCfg, q));
  assert.deepEqual(Object.keys(body).sort(), ['message', 'topic']);
  assert.equal(body.topic, TOPIC);
  const wire = JSON.stringify(body);
  for (const leak of ['Postgres', 'confidential', 'tailnet-secret', 'zz-1', 'demo']) assert.ok(!wire.includes(leak), `relay sees "${leak}"`);
}, 'pushQuestion: only topic and envelope reach the relay — no text, host, key or buttons');

await check(async () => {
  const body = await published(() => notify.pushQuestion(sealedCfg, q));
  const inner = unseal(TOKEN, TOPIC, body.message);
  assert.equal(inner.kind, 'question');
  assert.equal(inner.key, 'demo/zz-1');
  assert.match(inner.message, /confidential project/, 'minimal is lifted inside the envelope');
  assert.equal(inner.click, `${base.baseUrl}/#${encodeURIComponent(q.key)}`);
}, 'inside the envelope: kind, key, the full question and its link');

await check(async () => {
  const body = await published(() => notify.pushServingAgain(sealedCfg, { seconds: 12 }));
  const inner = unseal(TOKEN, TOPIC, body.message);
  assert.equal(inner.kind, 'serving-again');
  assert.equal(inner.key, null);
}, 'a daemon-health push is sealed too, with no bead key');

await check(async () => {
  const long = { ...q, workspace: 'other', question: 'x'.repeat(10_000) };
  const body = await published(() => notify.pushQuestion(sealedCfg, long));
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < 4096, 'over ntfy\'s attachment threshold');
}, 'a long question is capped so the envelope stays under 4096 bytes');

await check(async () => {
  const body = await published(() => notify.pushQuestion({ ...base, ntfy: { ...base.ntfy, minimalWorkspaces: [] } }, q));
  assert.equal(body.title, 'demo · zz-1');
  assert.equal(body.actions.length, 2);
}, 'without encrypt: true the cleartext shape, buttons and all, is unchanged');

await check(async () => {
  const { configDefaults } = await import('../lib/config.js');
  assert.equal(configDefaults().ntfy.encrypt, true);
}, 'the default config seals');

await cleanupTmp(tmp);
if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
