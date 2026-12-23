#!/usr/bin/env node
// A decision option whose response says "keep it open" must carry closes: false (bc-xl7n.307).
import assert from 'node:assert/strict';
import { keepOpenContradictions, decisionTail } from '../lib/decision.js';

const opt = (response, extra = {}) => ({ id: 'x', response, closes: true, defers: false, ...extra });
const hit = (r, e) => keepOpenContradictions([opt(r, e)]).length === 1;

assert.ok(hit('Chase the lawyer and keep al-54q.15.1 open until it is in writing.'));
assert.ok(hit('Leave the bead open.'));
assert.ok(hit('Reopen it later.'));
assert.ok(hit('It should stay open.'));
assert.ok(!hit('Keep it open.', { closes: false }));
assert.ok(!hit('Keep it open.', { defers: true }));
assert.ok(!hit('No need to keep it open; closing.'));
assert.ok(!hit('Confirmed — closing.'));

const block = (extra) => '```decision\nquestion: q?\noptions:\n  - id: a\n    label: A\n    response: "Keep it open until written."\n    recommended: true\n' + extra + '```\n';
const bad = decisionTail(block(''));
assert.equal(bad.ok, false);
assert.match(bad.reason, /closes: false/);
assert.equal(decisionTail(block('    closes: false\n')).ok, true);
console.log('  ✓ keep-open contradictions flagged');
