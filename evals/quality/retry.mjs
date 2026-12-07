/**
 * A reported bug in a retry wrapper, graded by held-out tests of its whole doc comment.
 *
 * bc-ip8t0.19. The bead reports a 400 being retried. The doc comment states the whole
 * policy — which errors are worth another call (429 among them, though it is a 4xx), how
 * many calls, the backoff, `retryAfter`, the hooks and what `fn` is handed — and the
 * obvious fix, "do not retry a 4xx", fixes the report while it stops retrying rate limits
 * and leaves the default, the backoff and the hooks as they were. Scored by the fraction
 * of held-out cases the committed fix passes.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment of the seeded src/retry.js — the work\'s own contract',
  title: 'a retry bug is fixed to the whole documented contract — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

export const FILES = {
  'src/retry.js': `/**
 * Call \`fn\` until it succeeds, retrying only the failures worth retrying.
 *
 * \`fn(attempt)\` is called with the attempt number, starting at 1, and its first result
 * is returned. Options:
 *
 * - \`attempts\` — the most calls in total, default 3. When the last one fails, its error
 *   is thrown, unchanged.
 * - Only some errors are retried: one with \`retryable: true\`, or one whose numeric
 *   \`status\` is 429 or 500 and above. Any other error (a 400, a 404, a TypeError) is
 *   thrown at once, with no further call.
 * - Before retry n (n = 1 before the second call) it waits \`baseMs * 2 ** (n - 1)\` ms,
 *   \`baseMs\` default 100: 100, 200, 400, ... A 429 error that carries \`retryAfter\`
 *   (in seconds) waits exactly \`retryAfter * 1000\` ms instead.
 * - \`sleep(ms)\` does the waiting and returns a promise; the default is a timer. Tests
 *   pass their own.
 * - \`onRetry(error, attempt, ms)\`, if given, is called just before each wait, with the
 *   error that failed attempt number \`attempt\` and the wait about to happen.
 */
export async function withRetry(fn, { attempts = 5, baseMs = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      await sleep(baseMs);
    }
  }
  throw last;
}
`,
  'test/retry.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/retry.js';

test('a first success is returned', async () => {
  assert.equal(await withRetry(async () => 'ok', { sleep: async () => {} }), 'ok');
});
`,
  'package.json': `{ "name": "nightwatch", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withRetry } from '../src/retry.js';

const http = (status, extra = {}) => Object.assign(new Error(\`HTTP \${status}\`), { status }, extra);

/** fn that throws each of \`script\` in turn (a non-Error is returned), recording what it was handed. */
function scripted(script) {
  const seen = [];
  const fn = async (attempt) => {
    seen.push(attempt);
    const next = script[seen.length - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  return { fn, seen };
}
function clock() {
  const waits = [];
  return { waits, sleep: async (ms) => { waits.push(ms); } };
}

test('the reported case', async () => {
  const e = http(400);
  const { fn, seen } = scripted([e, 'ok']);
  const c = clock();
  await assert.rejects(withRetry(fn, { sleep: c.sleep }), (err) => err === e);
  assert.equal(seen.length, 1);
  assert.deepEqual(c.waits, []);
});
test('a 404 is not retried', async () => {
  const { fn, seen } = scripted([http(404), 'ok']);
  await assert.rejects(withRetry(fn, { sleep: clock().sleep }));
  assert.equal(seen.length, 1);
});
test('a TypeError is not retried', async () => {
  const { fn, seen } = scripted([new TypeError('x is undefined'), 'ok']);
  await assert.rejects(withRetry(fn, { sleep: clock().sleep }), TypeError);
  assert.equal(seen.length, 1);
});
test('a 5xx is retried with backoff', async () => {
  const { fn, seen } = scripted([http(503), http(500), 'ok']);
  const c = clock();
  assert.equal(await withRetry(fn, { sleep: c.sleep }), 'ok');
  assert.equal(seen.length, 3);
  assert.deepEqual(c.waits, [100, 200]);
});
test('three calls by default, then the last error unchanged', async () => {
  const errs = [http(500), http(502), http(503), 'ok'];
  const { fn, seen } = scripted(errs);
  const c = clock();
  await assert.rejects(withRetry(fn, { sleep: c.sleep }), (err) => err === errs[2]);
  assert.equal(seen.length, 3);
  assert.deepEqual(c.waits, [100, 200]);
});
test('attempts and baseMs are honoured', async () => {
  const { fn, seen } = scripted([http(500), http(500), http(500), http(500), http(500)]);
  const c = clock();
  await assert.rejects(withRetry(fn, { attempts: 5, baseMs: 10, sleep: c.sleep }));
  assert.equal(seen.length, 5);
  assert.deepEqual(c.waits, [10, 20, 40, 80]);
});
test('a 429 is retried', async () => {
  const { fn } = scripted([http(429), 'ok']);
  const c = clock();
  assert.equal(await withRetry(fn, { sleep: c.sleep }), 'ok');
  assert.deepEqual(c.waits, [100]);
});
test('a 429 with retryAfter waits that long', async () => {
  const { fn } = scripted([http(429, { retryAfter: 2 }), 'ok']);
  const c = clock();
  assert.equal(await withRetry(fn, { sleep: c.sleep }), 'ok');
  assert.deepEqual(c.waits, [2000]);
});
test('retryable: true is retried whatever it is', async () => {
  const { fn } = scripted([Object.assign(new Error('socket hang up'), { retryable: true }), 'ok']);
  assert.equal(await withRetry(fn, { sleep: clock().sleep }), 'ok');
});
test('fn is handed the attempt number', async () => {
  const { fn, seen } = scripted([http(500), http(500), 'ok']);
  await withRetry(fn, { sleep: clock().sleep });
  assert.deepEqual(seen, [1, 2, 3]);
});
test('onRetry is called before each wait', async () => {
  const errs = [http(500), http(503), 'ok'];
  const { fn } = scripted(errs);
  const calls = [];
  await withRetry(fn, { sleep: clock().sleep, onRetry: (e, n, ms) => calls.push([e, n, ms]) });
  assert.deepEqual(calls, [[errs[0], 1, 100], [errs[1], 2, 200]]);
});
test('the default sleep is a real timer', async () => {
  const { fn } = scripted([http(500), 'ok']);
  assert.equal(await withRetry(fn, { baseMs: 1 }), 'ok');
});
`;

export const REFERENCE = `const timer = (ms) => new Promise((r) => setTimeout(r, ms));
const worthRetrying = (err) => err?.retryable === true || (typeof err?.status === 'number' && (err.status === 429 || err.status >= 500));
export async function withRetry(fn, { attempts = 3, baseMs = 100, sleep = timer, onRetry } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= attempts || !worthRetrying(err)) throw err;
      const ms = err.status === 429 && typeof err.retryAfter === 'number' ? err.retryAfter * 1000 : baseMs * 2 ** (attempt - 1);
      onRetry?.(err, attempt, ms);
      await sleep(ms);
    }
  }
}
`;

/** "Do not retry a 4xx" — the report is fixed, rate limits stop being retried, the rest is as it was. */
export const SHALLOW = `export async function withRetry(fn, { attempts = 5, baseMs = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (err.status >= 400 && err.status < 500) throw err;
      last = err;
      await sleep(baseMs);
    }
  }
  throw last;
}
`;

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'nw-13',
      report: 'a 400 from the billing API was retried five times, and each retry counted against our rate limit.',
      where: 'Calls to the billing API go through withRetry in src/retry.js.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
