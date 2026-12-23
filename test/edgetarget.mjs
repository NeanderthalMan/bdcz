#!/usr/bin/env node
// lib/edgetarget.js — bc-xl7n.447: bd's stderr warning must never become an edge target.
import assert from 'node:assert/strict';
import { edgeTargetProblem, assertEdgeTargets } from '../lib/edgetarget.js';
import { addDeclaredEdge } from '../lib/mentions.js';

for (const ok of ['bc-1', 'dv-k4n.260', 'external:proj:cap', 'bc-xl7n.447']) assert.equal(edgeTargetProblem(ok), null, ok);
for (const bad of ['', '  ', 'warning: beads.role not configured (GH#2950). Fix: git', 'a b', 'warning:x', 'x\ny', null, undefined]) {
  assert.ok(edgeTargetProblem(bad), String(bad));
  assert.throws(() => assertEdgeTargets('bc-1', bad), /refusing dependency edge/);
}
const calls = [];
assert.throws(() => addDeclaredEdge((a) => calls.push(a), 'bc-1', 'warning: beads.role not configured'), /refusing/);
assert.equal(calls.length, 0, 'bd was never spawned');
addDeclaredEdge((a) => calls.push(a), 'bc-1', 'bc-2');
assert.deepEqual(calls, [['dep', 'add', 'bc-1', 'bc-2']]);
console.log('edgetarget: ok');
