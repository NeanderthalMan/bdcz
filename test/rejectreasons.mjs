#!/usr/bin/env node
/**
 * Every rejection carries a reason from a short fixed list — bc-ip8t0.12.
 *
 *     npm test
 *     node test/rejectreasons.mjs
 *
 * What is held here, in the order it would break:
 *
 * 1. **The browser's list is the server's list.** public/reasons.js is a copy, because the
 *    pages that draw chips are classic scripts; a chip whose id the server refuses is a
 *    rejection that can never be sent. Same ids, same order, same names.
 * 2. **A code on the wire is checked, and its absence is not refused.** An unknown id is
 *    an error (a typo stored as a label is a cause nobody counts); no id is an older phone
 *    or an ntfy button and still goes through.
 * 3. **The delivery wire round-trips.** The cause rides in the answer string as `[id]`;
 *    `splitReason` reads it back, and leaves a sentence that merely starts with brackets
 *    alone. The ntfy Decline button's own response carries `[approach]`.
 * 4. **It is countable.** `labelRejected` writes `rejected:<id>` on each bead, once each,
 *    and reports a failed write rather than throwing.
 * 5. **It reaches the brief.** `workPromptFor` says what the bead was rejected for when it
 *    carries the label, and does not shift by a character when it does not.
 * 6. **Every rejection path in the server reads `reasonCode`** — a scan, because driving
 *    six routes that each need GitHub is the job of their own suites.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// session.js reads config at import; keep it off the real one.
process.env.BEADCAUSE_CONFIG_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'rejectreasons-'));

const R = await import(path.join(ROOT, 'lib/rejectreasons.js'));
const { deliveryBody, deliveryAction, parseDelivery } = await import(path.join(ROOT, 'lib/delivery.js'));

let n = 0;
const t = async (name, fn) => {
  await fn();
  n += 1;
  console.log(`  ✓ ${name}`);
};

console.log('rejectreasons');

await t('the list is short and its ids are label-safe', () => {
  assert.ok(R.REJECT_REASONS.length >= 3 && R.REJECT_REASONS.length <= 6, 'a phone row, not a menu');
  for (const r of R.REJECT_REASONS) {
    assert.match(r.id, /^[a-z-]+$/);
    assert.ok(r.label && r.brief);
  }
  assert.deepEqual(
    R.REJECT_REASONS.map((r) => r.id),
    ['scope', 'approach', 'quality', 'duplicate', 'stale']
  );
});

await t('public/reasons.js is the same list, in the same order', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/reasons.js'), 'utf8');
  const window = {};
  vm.runInNewContext(src, { window });
  // Through JSON: the arrays are from the vm's realm, and deepStrictEqual compares prototypes.
  const list = JSON.parse(JSON.stringify(window.beadcause.reasons.list('decline')));
  assert.deepEqual(
    list.map((r) => [r.id, r.label]),
    R.REJECT_REASONS.map((r) => [r.id, r.label])
  );
  assert.equal(window.beadcause.reasons.get('quality').label, 'Quality');
  const chips = window.beadcause.reasons.chipsHtml({ picked: 'stale' });
  assert.equal((chips.match(/data-reason=/g) || []).length, R.REJECT_REASONS.length);
  assert.match(chips, /data-reason="stale" aria-pressed="true"/);
  assert.match(chips, /data-reason="scope" aria-pressed="false"/);
});

await t('both inbox and DemoMode load the list before the script that draws it', () => {
  for (const [page, after] of [
    ['public/index.html', '/app.js'],
    ['public/demo.html', '/demo.js'],
  ]) {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    const at = html.indexOf('src="/reasons.js"');
    assert.ok(at > 0, `${page} loads reasons.js`);
    assert.ok(at < html.indexOf(`src="${after}"`), `${page} loads it before ${after}`);
  }
});

await t('readReasonCode: known ids pass, none is allowed, anything else is an error', () => {
  assert.deepEqual(R.readReasonCode('approach'), { code: 'approach' });
  assert.deepEqual(R.readReasonCode(' Quality '), { code: 'quality' });
  for (const none of [undefined, null, '']) assert.deepEqual(R.readReasonCode(none), { code: null });
  assert.match(R.readReasonCode('vibes').error, /one of scope, approach/);
});

await t('reasonLine and reasonLabel', () => {
  assert.equal(R.reasonLine('approach', 'use the queue'), 'Wrong approach — use the queue');
  assert.equal(R.reasonLine('stale', ''), 'Stale');
  assert.equal(R.reasonLine(null, 'just words'), 'just words');
  assert.equal(R.reasonLine(null, ''), '');
  assert.equal(R.reasonLabel('scope'), 'rejected:scope');
  assert.equal(R.reasonLabel('nope'), null);
});

await t('the delivery wire carries the cause and gives it back', () => {
  assert.equal(R.withReason('quality', 'tests are thin'), '[quality] tests are thin');
  assert.equal(R.withReason('quality', ''), '[quality]');
  assert.equal(R.withReason(null, 'plain'), 'plain');
  const act = deliveryAction(`CHANGES: ${R.withReason('quality', 'tests are thin')}`);
  assert.equal(act.action, 'changes');
  assert.deepEqual(R.splitReason(act.note), { code: 'quality', note: 'tests are thin' });
  assert.deepEqual(R.splitReason('[quality]'), { code: 'quality', note: '' });
  // Not ours: left in the sentence, not eaten.
  assert.deepEqual(R.splitReason('[wip] keep going'), { code: null, note: '[wip] keep going' });
  assert.deepEqual(R.splitReason('no brackets'), { code: null, note: 'no brackets' });
});

await t("the ntfy Decline button's response names its cause", () => {
  const body = deliveryBody({
    number: 7,
    url: 'https://github.com/o/r/pull/7',
    branch: 'b',
    base: 'main',
    bead: 'zz-1',
    workspace: 'zz',
    method: 'merge',
  });
  const line = body.split('\n').find((l) => l.includes('DECLINE:'));
  assert.ok(line, 'a decline option');
  const response = JSON.parse(line.slice(line.indexOf('"')));
  const act = deliveryAction(response);
  assert.equal(act.action, 'decline');
  assert.equal(R.splitReason(act.note).code, 'approach');
  assert.ok(parseDelivery(body), 'the block still parses');
});

await t('labelRejected labels each bead once and reports a failure instead of throwing', async () => {
  const calls = [];
  const bd = {
    async addLabel(ws, id, label) {
      if (id === 'zz-bad') throw new Error('locked\nmore');
      calls.push([ws, id, label]);
    },
  };
  const failed = await R.labelRejected(bd, 'W', ['zz-1', 'zz-1', null, 'zz-bad', 'zz-2'], 'scope');
  assert.deepEqual(calls, [
    ['W', 'zz-1', 'rejected:scope'],
    ['W', 'zz-2', 'rejected:scope'],
  ]);
  assert.equal(failed.length, 1);
  assert.match(failed[0], /zz-bad rejected:scope — locked$/);
  assert.deepEqual(await R.labelRejected(bd, 'W', ['zz-3'], null), [], 'no code, no write');
  assert.equal(calls.length, 2);
});

await t('the brief names the cause, and is silent for a bead nobody rejected', async () => {
  assert.equal(R.rejectedBrief(undefined), '');
  assert.equal(R.rejectedBrief(['human', 'repo:x']), '');
  const said = R.rejectedBrief(['rejected:approach', 'rejected:stale', 'human'], { owner: 'Adam' });
  assert.match(said, /rejected by Adam/);
  assert.match(said, /\*\*Wrong approach\*\*/);
  assert.match(said, /\*\*Stale\*\*/);
  assert.doesNotMatch(said, /\*\*Scope\*\*/);

  const { workPromptFor } = await import(path.join(ROOT, 'lib/session.js'));
  const plain = workPromptFor('zz', { id: 'zz-1', title: 'x' }, 1, null, 'Adam');
  const tagged = workPromptFor('zz', { id: 'zz-1', title: 'x', labels: ['rejected:quality'] }, 1, null, 'Adam');
  assert.doesNotMatch(plain, /was rejected by/);
  assert.match(tagged, /Earlier work on this bead was rejected by Adam/);
  assert.match(tagged, /\*\*Quality\*\*/);
  assert.equal(tagged.replace(R.rejectedBrief(['rejected:quality'], { owner: 'Adam' }), ''), plain);
});

await t('every rejection route in lib/server.js reads reasonCode or the wire cause', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib/server.js'), 'utf8');
  const route = (p) => {
    const at = src.indexOf(`p === '${p}'`);
    assert.ok(at > 0, `${p} exists`);
    return src.slice(at, at + 4000);
  };
  for (const p of ['/api/pr/close', '/api/demo/decline', '/api/plan/decline', '/api/bead/revoke']) {
    const body = route(p);
    assert.match(body, /readReasonCode\(body\.reasonCode\)/, `${p} reads reasonCode`);
    assert.match(body, /labelRejected\(/, `${p} labels`);
  }
  const resolve = src.slice(src.indexOf('async function resolveDeliveryFor'));
  assert.match(resolve.slice(0, 12000), /splitReason\(act\.note\)/, 'delivery changes and decline read the wire cause');
});

console.log(`rejectreasons: ${n} passed`);
