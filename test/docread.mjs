#!/usr/bin/env node
/**
 * A read-marks store that cannot be read is never overwritten (bc-xl7n.446.3, lib/docread.js).
 *
 *     npm test
 *     node test/docread.mjs
 *
 * setMark rewrites docread.json whole, and marks keep no history. So only a missing file
 * may start empty. A file that is there but broken (bad JSON, JSON that is not an object,
 * or a file that cannot be opened) makes setMark throw, and the file is left as it was.
 * marksFor, which only reads, still answers {} for it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
const check = (what, ok, detail = '') => {
  console.log(`${ok ? '  \x1b[32m✓\x1b[0m' : '  \x1b[31m✗\x1b[0m'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
};
const section = (s) => console.log(`\n${s}`);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-docread-')));
// Before lib/ is imported: CONFIG_DIR is read once, at import. It does not exist yet, so
// the first setMark also has to create it.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
const FILE = path.join(process.env.BEADCAUSE_CONFIG_DIR, 'docread.json');

const { marksFor, setMark } = await import(path.join(ROOT, 'lib', 'docread.js'));
const A = 'a'.repeat(40);

const tryMark = () => {
  try {
    setMark('alpha', { file: '/r/new.md', blob: A });
    return null;
  } catch (err) {
    return err;
  }
};

section('a missing file is an empty store');
{
  check('there is no docread.json yet', !fs.existsSync(FILE));
  check('nothing marked is {}', JSON.stringify(marksFor('alpha')) === '{}');
  const err = tryMark();
  check('setMark starts it', err === null, String(err));
  const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  check('holding just the new mark', Object.keys(saved).join() === 'alpha' && saved.alpha['/r/new.md']?.blob === A, JSON.stringify(saved));
}

const kept = JSON.stringify({ alpha: { '/r/old.md': { blob: A, ref: 'main', at: '2026-12-01T00:00:00.000Z' } }, beta: { '/r/b.md': { blob: '', ref: '', at: '2026-12-02T00:00:00.000Z' } } });

for (const [what, text] of [
  ['JSON a hand edit broke', kept.slice(0, -3)],
  ['JSON that is an array', '[1,2,3]'],
  ['JSON that is null', 'null'],
]) {
  section(`a docread.json holding ${what}`);
  fs.writeFileSync(FILE, text);
  const err = tryMark();
  check('setMark throws', err instanceof Error, 'it returned');
  check('and says which file', String(err?.message).includes(FILE), String(err?.message));
  check('the file is untouched', fs.readFileSync(FILE, 'utf8') === text);
  check('marksFor still answers {}', JSON.stringify(marksFor('alpha')) === '{}');
}

section('a docread.json that cannot be opened');
if (process.getuid?.() === 0) {
  console.log('  - skipped: root reads a mode-000 file anyway');
} else {
  fs.writeFileSync(FILE, kept);
  fs.chmodSync(FILE, 0o000);
  const err = tryMark();
  fs.chmodSync(FILE, 0o600);
  check('setMark throws the read error', err?.code === 'EACCES', String(err?.code || err));
  check('the file is untouched', fs.readFileSync(FILE, 'utf8') === kept);
}

section('a good store keeps every other mark');
{
  fs.writeFileSync(FILE, kept);
  const err = tryMark();
  check('setMark writes', err === null, String(err));
  const saved = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  check('the old mark in the same workspace is still there', saved.alpha['/r/old.md']?.ref === 'main' && saved.alpha['/r/new.md']?.blob === A);
  check('and the other workspace is still there', saved.beta['/r/b.md']?.at === '2026-12-02T00:00:00.000Z');
}

cleanupTmp(tmp);
if (failures) {
  console.log(`\n\x1b[31m${failures} failed\x1b[0m`);
  process.exit(1);
}
console.log('\n\x1b[32mall passed\x1b[0m');
