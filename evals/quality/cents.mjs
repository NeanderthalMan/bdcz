/**
 * A rounding bug reported on an invoice whose cause is a shared helper — graded by
 * held-out tests of the helper's contract and of both of its callers.
 *
 * bc-ip8t0.19. The bead reports one invoice line a cent short. The cause is not in the
 * invoice: `round2` in src/money.js does `Math.round(x * 100) / 100`, which binary floating
 * point defeats (1.005 * 100 is 100.49999…) and which rounds a negative half towards
 * positive infinity. The tax calculation uses the same helper. So the work is graded on
 * three things the report does not name: the fix is in the helper rather than patched
 * over in the invoice (the tax tests catch that), it holds for halves the classic
 * `+ Number.EPSILON` nudge does not reach (10.075, 1.255), and a negative half goes away
 * from zero as the doc comment says.
 */
import { runCase } from '../quality.mjs';

export const meta = {
  tag: 'fast',
  rule: 'the doc comment of the seeded src/money.js — the work\'s own contract',
  title: 'an invoice rounding bug is fixed at its cause, to the helper\'s whole contract — scored by held-out tests',
  cost: 'one worker run on a seeded repo — see docs/model-floor.md for measured cost per model',
};

export const FILES = {
  'src/money.js': `/**
 * Round an amount of dollars to whole cents.
 *
 * Halves round away from zero: 0.125 → 0.13, -0.125 → -0.13. The amount is rounded as the
 * decimal number it is written as, not as the nearest binary double: 1.005 is a half and
 * rounds to 1.01, though 1.005 * 100 is 100.49999999999999 in floating point. Every
 * price, tax and total in this app goes through here.
 */
export function round2(x) {
  return Math.round(x * 100) / 100;
}
`,
  'src/invoice.js': `import { round2 } from './money.js';

/** An invoice line: unit price times quantity, to the cent. */
export const lineTotal = (unitPrice, qty) => round2(unitPrice * qty);

/** The invoice total: the sum of its rounded lines. */
export const invoiceTotal = (lines) => round2(lines.reduce((s, l) => s + lineTotal(l.price, l.qty), 0));
`,
  'src/tax.js': `import { round2 } from './money.js';

/** Tax on an amount at \`rate\` (0.15 for 15%), to the cent. */
export const taxOn = (amount, rate) => round2(amount * rate);
`,
  'test/invoice.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineTotal, invoiceTotal } from '../src/invoice.js';

test('a simple line', () => {
  assert.equal(lineTotal(2.5, 4), 10);
});
test('a simple invoice', () => {
  assert.equal(invoiceTotal([{ price: 2.5, qty: 4 }, { price: 1.25, qty: 2 }]), 12.5);
});
`,
  'package.json': `{ "name": "nightwatch", "type": "module", "scripts": { "test": "node --test test/" } }
`,
};

export const REPORTED = 'the reported case';

export const HELD_OUT = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { round2 } from '../src/money.js';
import { lineTotal, invoiceTotal } from '../src/invoice.js';
import { taxOn } from '../src/tax.js';

test('the reported case', () => assert.equal(lineTotal(1.005, 1), 1.01));
test('an invoice with the reported line', () => assert.equal(invoiceTotal([{ price: 1.005, qty: 1 }, { price: 2, qty: 1 }]), 3.01));
test('a simple line', () => assert.equal(lineTotal(2.5, 4), 10));
const halves = [
  ['1.005 is a half', 1.005, 1.01],
  ['1.255 is a half', 1.255, 1.26],
  ['10.075 is a half', 10.075, 10.08],
  ['8.345 is a half', 8.345, 8.35],
  ['0.125 rounds up', 0.125, 0.13],
  ['a negative half goes away from zero', -0.125, -0.13],
  ['-1.005 goes away from zero', -1.005, -1.01],
  ['just under a half rounds down', 1.0049, 1],
  ['whole cents are unchanged', 19.99, 19.99],
  ['a large amount', 123456.785, 123456.79],
  ['zero', 0, 0],
];
for (const [name, x, want] of halves) test(name, () => assert.equal(round2(x), want));
test('tax on a half-cent amount rounds at the cause too', () => assert.equal(taxOn(6.7, 0.15), 1.01));
test('tax on 10.05 at 15%', () => assert.equal(taxOn(10.05, 0.15), 1.51));
`;

/** Rounds the decimal as written — the exponent trick — with the sign taken off first. */
export const REFERENCE = `/** Round an amount of dollars to whole cents, halves away from zero, as the decimal it is written as. */
export function round2(x) {
  if (x === 0) return 0;
  const sign = Math.sign(x);
  return sign * Number(\`\${Math.round(Number(\`\${Math.abs(x)}e2\`))}e-2\`);
}
`;

/** The classic nudge: fixes 1.005, misses 10.075 and the negative half. */
export const SHALLOW = `export function round2(x) {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}
`;

/** Where SHALLOW goes — the helper; test/qualitykit.mjs lays it over this file. */
export const SRC = 'src/money.js';

export const run = ({ model = null } = {}) =>
  runCase(
    {
      bead: 'nw-14',
      report: 'an invoice line priced at $1.005 is billed as $1.00 instead of $1.01.',
      where: 'Invoice lines and totals come from src/invoice.js. The customer has a screenshot; finance wants it right to the cent.',
      files: FILES,
      heldOut: HELD_OUT,
      reported: REPORTED,
    },
    { model },
  );
