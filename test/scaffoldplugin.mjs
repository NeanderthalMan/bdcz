#!/usr/bin/env node
// lib/scaffoldplugin.js — insertSuite's sorted insertion, suiteKeys, and planPlugin's
// refusals. The end-to-end plugin-mode cases (writes, refusals, dry-run) live in test/scaffold.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insertSuite, planPlugin, suiteKeys } from '../lib/scaffoldplugin.js';

const src = 'X = 1\nSUITES = {\n    "a-b": "ab.mjs",\n    "a-d": "ad.mjs",\n}\nprint(X)\n';
let ran = 0;
function check(label, fn) {
  ran += 1;
  fn();
  console.log(`  ok   ${label}`);
}

check('inserts in the middle, sorted', () => {
  assert.equal(insertSuite(src, 'a-c', 'ac.mjs'),
    'X = 1\nSUITES = {\n    "a-b": "ab.mjs",\n    "a-c": "ac.mjs",\n    "a-d": "ad.mjs",\n}\nprint(X)\n');
});
check('inserts at the start and the end', () => {
  assert.match(insertSuite(src, 'a-a', 'aa.mjs'), /\{\n    "a-a": "aa.mjs",\n    "a-b"/);
  assert.match(insertSuite(src, 'a-z', 'az.mjs'), /"a-d": "ad.mjs",\n    "a-z": "az.mjs",\n\}/);
});
check('no SUITES dict returns null', () => {
  assert.equal(insertSuite('x = 1\n', 'a-c', 'ac.mjs'), null);
});
check('a last entry with no trailing comma gets one before the new entry (bc-xl7n.360.1)', () => {
  const bare = 'SUITES = {\n    "a-b": "ab.mjs",\n    "a-d": "ad.mjs"\n}\n';
  assert.equal(insertSuite(bare, 'a-z', 'az.mjs'),
    'SUITES = {\n    "a-b": "ab.mjs",\n    "a-d": "ad.mjs",\n    "a-z": "az.mjs",\n}\n');
  // In the middle the entry before already has its comma; nothing else changes.
  assert.equal(insertSuite(bare, 'a-c', 'ac.mjs'),
    'SUITES = {\n    "a-b": "ab.mjs",\n    "a-c": "ac.mjs",\n    "a-d": "ad.mjs"\n}\n');
});
check('suiteKeys reads only the SUITES keys', () => {
  assert.deepEqual(suiteKeys('# "a-x" here\nSUITES = {\n    "a-b": "ab.mjs",\n    "a-d": "ad.mjs",\n}\n'), ['a-b', 'a-d']);
  assert.equal(suiteKeys('x = 1\n'), null);
});

// ---- planPlugin refusals ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffoldplugin-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
function repo(label, { rootJs = true, check: checkText } = {}) {
  const root = fs.mkdtempSync(path.join(tmp, `${label}-`));
  fs.mkdirSync(path.join(root, '.beadcause'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'tools', 'zz', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, '.beadcause', 'tools.json'), JSON.stringify({ namespace: 'zz', dir: 'tools/zz/bin' }));
  fs.writeFileSync(path.join(root, 'scripts', 'check_zz_tools.py'),
    checkText || 'SUITES = {\n    "zz-alpha": "zzalpha.mjs",\n}\n');
  if (rootJs) {
    fs.mkdirSync(path.join(root, 'tools', 'zz', 'lib'));
    fs.writeFileSync(path.join(root, 'tools', 'zz', 'lib', 'root.js'), 'export function resolveRoot() {}\n');
  }
  return root;
}

check('planPlugin refuses when <dir>/../lib/root.js is missing (bc-xl7n.360.2)', () => {
  const r = planPlugin('zz-demo', repo('noroot', { rootJs: false }));
  assert.ok(r.error, 'expected a refusal');
  assert.match(r.error, /tools\/zz\/lib\/root\.js is missing/);
  assert.equal(r.writes, undefined);
});
check('planPlugin plans the writes when root.js is present', () => {
  const r = planPlugin('zz-demo', repo('ok'));
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.writes.length, 2);
});
check('a quoted mention outside SUITES does not block the scaffold (bc-xl7n.360.3)', () => {
  const r = planPlugin('zz-demo', repo('mention', {
    check: '# "zz-demo" is planned\nSUITES = {\n    "zz-alpha": "zzalpha.mjs",\n}\nskip = ["zz-demo"]\n',
  }));
  assert.equal(r.error, undefined, r.error);
  assert.match(r.edits[0].content, /"zz-alpha": "zzalpha.mjs",\n    "zz-demo": "zzdemo.mjs",\n\}/);
});
check('a name already among the SUITES keys is still refused', () => {
  const r = planPlugin('zz-alpha-two', repo('dup', {
    check: 'SUITES = {\n    "zz-alpha": "zzalpha.mjs",\n    "zz-alpha-two": "zzalphatwo.mjs",\n}\n',
  }));
  assert.match(r.error || '', /already in scripts\/check_zz_tools\.py SUITES/);
});

console.log(`\n${ran}/${ran} scaffoldplugin checks passed`);
