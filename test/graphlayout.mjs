#!/usr/bin/env node
/**
 * The graph's fixed family layout — bc-1kwl.41.
 *
 *     npm test
 *     node test/graphlayout.mjs
 *
 * The graph used to be a d3 force simulation fed five beads every 130ms, refitting the
 * camera on every batch: a picture that bounced for seconds before it could be read.
 * Since bc-1kwl.40 `/api/graph?id=` answers one bead's family with a `role` on every
 * node, and public/graph.js places each one from that role alone — parent on top, the
 * bead in a row with its siblings, children below, dependencies in a column to its left
 * — in one pass, then fits once.
 *
 * **How it runs the real code.** public/graph.js is one IIFE over a live DOM and cannot
 * be imported, so `familyLayout` and `chooseLayout` (adjacent, and pure: no DOM, no d3)
 * are sliced out of it by name and run in a vm, the way test/graphfit.mjs runs
 * `fitTransform`. A rename fails here loudly rather than passing against a copy.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const GRAPH = fs.readFileSync(path.join(ROOT, 'public/graph.js'), 'utf8');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}\n      ${err.message.split('\n')[0]}`);
  }
};

/* ------------------------------------------------- the real code, in a bare room */

const slice = (name) => {
  const from = GRAPH.indexOf(`function ${name}(`);
  if (from < 0) {
    console.log(`  \x1b[31m✗\x1b[0m public/graph.js no longer has a ${name} function to slice`);
    process.exit(1);
  }
  // Through the line-initial `  }` that closes the function.
  const close = GRAPH.indexOf('\n  }\n', from);
  return GRAPH.slice(from, close + 4);
};

const ctx = vm.createContext({});
const { familyLayout, chooseLayout } = vm.runInContext(
  `${slice('familyLayout')}\n${slice('chooseLayout')}\n;({ familyLayout, chooseLayout })`,
  ctx,
  { filename: 'graph.js#familyLayout' }
);

// A bead with a parent, ten siblings, three children and two dependencies — the shape
// the acceptance names ("a bead with around 10 siblings").
const family = () => [
  { id: 'bc-1', role: 'parent' },
  { id: 'bc-1.5', role: 'self' },
  ...[1, 2, 3, 4, 6, 7, 8, 9, 10, 11].map((n) => ({ id: `bc-1.${n}`, role: 'sibling' })),
  { id: 'bc-1.5.1', role: 'child' },
  { id: 'bc-1.5.2', role: 'child' },
  { id: 'bc-1.5.3', role: 'child' },
  { id: 'bc-9', role: 'dependency' },
  { id: 'bc-8', role: 'dependency' },
];

const H = 40;
const W = 132;

/* ------------------------------------------------------------------ the checks */

console.log('\nlaying a family out from its roles');

check('every member is placed, and no two boxes overlap', () => {
  const nodes = family();
  for (const cols of [1, 2, 3, 11]) {
    const { pos } = familyLayout(nodes, cols);
    assert.equal(pos.size, nodes.length, `cols=${cols}: placed ${pos.size} of ${nodes.length}`);
    const ps = [...pos.entries()];
    for (let i = 0; i < ps.length; i++)
      for (let j = i + 1; j < ps.length; j++) {
        const [a, p] = ps[i];
        const [b, q] = ps[j];
        const apart = Math.abs(p.x - q.x) >= W || Math.abs(p.y - q.y) >= H;
        assert.ok(apart, `cols=${cols}: ${a} and ${b} overlap`);
      }
  }
});

check('parent above the bead\'s row, children below it', () => {
  const { pos } = familyLayout(family(), 11);
  const y = (id) => pos.get(id).y;
  assert.ok(y('bc-1') < y('bc-1.5'), 'parent is not above the bead');
  assert.equal(y('bc-1.1'), y('bc-1.5'), 'a sibling is not in the bead\'s row');
  for (const c of ['bc-1.5.1', 'bc-1.5.2', 'bc-1.5.3']) assert.ok(y(c) > y('bc-1.11'), `${c} is not below the siblings`);
});

check('dependencies stand to the left of everything, level with the bead', () => {
  const { pos } = familyLayout(family(), 3);
  const deps = ['bc-8', 'bc-9'].map((id) => pos.get(id));
  const others = [...pos.entries()].filter(([id]) => !['bc-8', 'bc-9'].includes(id)).map(([, p]) => p);
  const leftmost = Math.min(...others.map((p) => p.x));
  for (const d of deps) assert.ok(d.x + W <= leftmost, `a dependency at x=${d.x} is not clear of the bands`);
  assert.equal(deps[0].x, deps[1].x, 'the dependencies are not one column');
  const mid = (deps[0].y + deps[1].y) / 2;
  assert.ok(Math.abs(mid - pos.get('bc-1.5').y) < 1e-9, 'the column is not centred on the bead');
});

check('with dependencies the bead leads its row, so their arrows cross no sibling', () => {
  const { pos } = familyLayout(family(), 4);
  const self = pos.get('bc-1.5');
  const row = [...pos.entries()].filter(([, p]) => p.y === self.y && p.x > -1000).map(([id, p]) => [id, p.x]);
  const sib = row.filter(([id]) => id.startsWith('bc-1.') && id.split('.').length === 2);
  assert.equal(Math.min(...sib.map(([, x]) => x)), self.x, 'the bead is not at the left end of its row');
});

check('without dependencies the bead sits mid-row, under its parent', () => {
  const nodes = family().filter((n) => n.role !== 'dependency');
  const { pos } = familyLayout(nodes, 11);
  assert.ok(Math.abs(pos.get('bc-1.5').x - pos.get('bc-1').x) < 1, 'the bead is not under its parent');
});

check('siblings are ordered by id numerically, so .10 follows .9', () => {
  const nodes = family().filter((n) => n.role !== 'dependency');
  const { pos } = familyLayout(nodes, 20);
  assert.ok(pos.get('bc-1.9').x < pos.get('bc-1.10').x, '.10 was placed before .9');
});

check('a family with only its bead is one box at the origin', () => {
  const { pos, extent } = familyLayout([{ id: 'x-1', role: 'self' }], 3);
  // Through JSON, because the objects were made in the vm's realm and deepEqual is strict
  // about prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(pos.get('x-1'))), { x: 0, y: H / 2 });
  assert.deepEqual(JSON.parse(JSON.stringify(extent)), [-W / 2, 0, W / 2, H]);
});

check('a payload with no self still has a centre', () => {
  const { pos } = familyLayout([{ id: 'a' }, { id: 'b', role: 'child' }], 3);
  assert.ok(pos.get('a').y < pos.get('b').y, 'the first node did not stand in for the bead');
});

console.log('\nchoosing a width for the screen');

check('a phone holds a bead and ten siblings at full size', () => {
  // The iPhone 14 Pro the phone check emulates, less the top bar.
  const best = chooseLayout(family().filter((n) => n.role !== 'dependency'), 393, 760);
  assert.equal(best.k, 1, `drawn at ${best.k}, which needs a pinch`);
  assert.ok(best.cols <= 2, `${best.cols} across does not fit 393px at full size`);
});

check('with two dependencies as well, a phone still draws it readably', () => {
  const best = chooseLayout(family(), 393, 760);
  // A title is 10.5px at 1:1; 0.75 keeps it near 8px, the floor phone-check holds to.
  assert.ok(best.k >= 0.75, `drawn at ${best.k}`);
});

check('a desktop puts the bead and its ten siblings in one row', () => {
  const best = chooseLayout(family().filter((n) => n.role !== 'dependency'), 1800, 900);
  assert.equal(best.k, 1);
  assert.equal(best.selfRows, 1, `the row wrapped into ${best.selfRows}`);
});

check('the choice is the largest scale on offer', () => {
  const nodes = family();
  const best = chooseLayout(nodes, 393, 760);
  for (let c = 1; c <= 11; c++) {
    const [x0, y0, x1, y1] = familyLayout(nodes, c).extent;
    const k = Math.min(1, 393 / (x1 - x0 + 80), 760 / (y1 - y0 + 80));
    assert.ok(k <= best.k + 1e-3, `cols=${c} would draw at ${k}, better than the chosen ${best.k}`);
  }
});

console.log(failures ? `\n${failures} failed\n` : '\nall good\n');
process.exit(failures ? 1 : 0);
