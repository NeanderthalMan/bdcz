#!/usr/bin/env node
//
// beadcause must not know about the projects it serves — enforced, not remembered.
//
//   npm test
//   node test/foreignnouns.mjs            # check
//   node test/foreignnouns.mjs --shrink   # lower the allowlist to what the tree now holds
//
// The rule (memory beadcause-must-not-know-about-delmar, 2026-09-16) was held only by
// agents remembering it, and the bc-lca3m.2 audit found it had not held: when this suite
// was written, lib/ bin/ public/ scripts/ named delmar, sorrel and ehden, and their
// domain nouns ("episode", "chapter"), a few hundred times across about a hundred files —
// whole modules among them (lib/episode.js, bin/b7e-episode).
//
// So this is a ratchet rather than a ban. test/fixtures/foreign-nouns-allow.json holds,
// per file and per term, how many mentions that file is allowed. Three ways to go red:
//
// 1. **More than allowed.** A new mention anywhere, or one more in a file that already has
//    some. The failure names each line. Either take the mention out, or — when it is a
//    legitimate one (a workspace config example, a scrub rule) — raise the count in the
//    allowlist, which is the deliberate edit a reviewer sees in the diff.
// 2. **Fewer than allowed.** Somebody removed mentions and the allowance did not follow, so
//    the slack would let them back in unnoticed. `--shrink` lowers every allowance to the
//    tree's count (it never raises one) and drops entries that reach zero.
// 3. **An allowlist entry for a file that no longer exists** — the same slack, by rename.
// 4. **An allowance with no reason.** Every file in `allow` needs a sentence in `why` saying
//    what makes its mentions legitimate (bc-lca3m.17 drained the seeded debt; what is left
//    is deliberate, and says so). A `why` for a file no longer allowed is refused too.
//
// "chapter" was on the list and came off it in bc-lca3m.17: of its 60 hits, about half were
// beadcause's own noun for the specification's documents (README.md is the summary, docs/
// holds the chapters — lib/readme.js, lib/docset.js, bin/b7e-brief) and the rest were book
// paths in examples that read the same with any project's name taken out. A term that
// mostly flags this repo's own vocabulary is noise; the project names are the guard.
// "episode" stays: beadcause uses it for one continuous stretch of a state (lib/sync.js,
// lib/voices.js), and those files carry a why. The real thing — lib/episode.js and
// bin/b7e-episode, which measured one content repo's renders — moved out in bc-lca3m.24,
// so a module about another repo's episodes goes red here.
//
// The term list lives here and not in lib/ because lib/ may not contain it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const ALLOW = path.join(HERE, 'fixtures', 'foreign-nouns-allow.json');
const DIRS = ['lib', 'bin', 'public', 'scripts'];
const SKIP = [/^public\/vendor\//, /(^|\/)node_modules\//];

// Other projects' names, then their domain nouns. Case-insensitive substrings, so
// `delmarRoot`, `EPISODES` and `drawing_sheet` all count.
export const TERMS = {
  delmar: /delmar/gi,
  sorrel: /sorrel/gi,
  ehden: /ehden/gi,
  loremia: /loremia/gi,
  northwind: /northwind/gi,
  northwind: /northwind/gi,
  safehold: /safehold/gi,
  'presto-adapter': /presto[\s_-]*adapter/gi,
  'ada.log': /ada\.log/gi,
  episode: /episode/gi,
  'drawing sheet': /drawing[\s_-]*sheet/gi,
  'building model': /building[\s_-]*model/gi,
};

/** Every hit in one file's text: [{ term, line }]. */
export function hitsIn(text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    for (const [term, re] of Object.entries(TERMS)) {
      for (const _ of l.matchAll(re)) out.push({ term, line: i + 1 });
    }
  });
  return out;
}

/** { file: { term: count } } for the files given as { rel: text }. */
export function tally(files) {
  const out = {};
  for (const [rel, text] of Object.entries(files)) {
    for (const { term } of hitsIn(text)) {
      out[rel] ??= {};
      out[rel][term] = (out[rel][term] ?? 0) + 1;
    }
  }
  return out;
}

/** What is wrong with `found` against `allow`, as sentences. Empty means clean. */
export function problems(found, allow, files) {
  const out = [];
  for (const [rel, terms] of Object.entries(found)) {
    for (const [term, n] of Object.entries(terms)) {
      const may = allow[rel]?.[term] ?? 0;
      if (n > may) {
        const where = hitsIn(files[rel]).filter((h) => h.term === term).map((h) => `${rel}:${h.line}`);
        out.push(`${rel} names "${term}" ${n} times, allowed ${may}: ${where.join(', ')}`);
      }
    }
  }
  for (const [rel, terms] of Object.entries(allow)) {
    if (!(rel in files)) {
      out.push(`${rel} is in the allowlist but not in the tree — drop it (--shrink)`);
      continue;
    }
    for (const [term, may] of Object.entries(terms)) {
      const n = found[rel]?.[term] ?? 0;
      if (n < may) out.push(`${rel} is allowed "${term}" ${may} times but has ${n} — lower it (--shrink)`);
    }
  }
  return out;
}

/** Allowed files with no reason, and reasons for files not allowed, as sentences. */
export function unexplained(allow, why = {}) {
  const out = [];
  for (const rel of Object.keys(allow)) {
    if (!String(why[rel] ?? '').trim()) out.push(`${rel} is in the allowlist with no "why" — say what makes it legitimate`);
  }
  for (const rel of Object.keys(why)) {
    if (!(rel in allow)) out.push(`${rel} has a "why" but no allowance — drop it (--shrink)`);
  }
  return out;
}

/** `why` kept only for the files `allow` still names. */
export function prunedWhy(allow, why = {}) {
  return Object.fromEntries(Object.entries(why).filter(([rel]) => rel in allow));
}

/** `allow` lowered to `found`, never raised; entries at zero dropped. */
export function shrunk(found, allow) {
  const out = {};
  for (const [rel, terms] of Object.entries(allow)) {
    for (const [term, may] of Object.entries(terms)) {
      const n = Math.min(may, found[rel]?.[term] ?? 0);
      if (n > 0) (out[rel] ??= {})[term] = n;
    }
  }
  return out;
}

function treeFiles() {
  const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', ...DIRS], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const files = {};
  for (const rel of listed.split('\n').filter(Boolean)) {
    if (SKIP.some((re) => re.test(rel))) continue;
    const abs = path.join(ROOT, rel);
    let buf;
    try {
      if (!fs.statSync(abs).isFile()) continue;
      buf = fs.readFileSync(abs);
    } catch {
      continue; // deleted in the working tree but still in the index
    }
    if (buf.includes(0)) continue; // binary
    files[rel] = buf.toString('utf8');
  }
  return files;
}

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n${String(err.message).replace(/^/gm, '       ')}`);
  }
}

// ── Each rule bites, against made-up files ────────────────────────────────────────────
check('a new mention in a clean file is refused, with its line', () => {
  const files = { 'lib/x.js': 'ok\nconst root = delmarRoot;\n' };
  const p = problems(tally(files), {}, files);
  assert.equal(p.length, 1);
  assert.match(p[0], /lib\/x\.js:2/);
});
check('every term is caught, case-insensitively and across separators', () => {
  const t = tally({ f: 'Delmar SORREL ehden Loremia NorthWind NORTHWIND safehold presto-adapter ada.log Episodes drawing_sheet Building-Model' }).f;
  assert.deepEqual(Object.keys(t).sort(), Object.keys(TERMS).sort());
});
check('an allowance covers exactly its count, and one more is refused', () => {
  const files = { f: 'episode episode' };
  assert.deepEqual(problems(tally(files), { f: { episode: 2 } }, files), []);
  assert.equal(problems(tally(files), { f: { episode: 1 } }, files).length, 1);
});
check('slack in the allowlist is refused, and --shrink removes it without raising anything', () => {
  const files = { f: 'sorrel', g: 'ehden ehden ehden' };
  const allow = { f: { sorrel: 3 }, g: { ehden: 1 }, gone: { delmar: 1 } };
  const p = problems(tally(files), allow, files);
  assert.ok(p.some((s) => /f is allowed "sorrel" 3 times but has 1/.test(s)));
  assert.ok(p.some((s) => /gone is in the allowlist but not in the tree/.test(s)));
  assert.deepEqual(shrunk(tally(files), allow), { f: { sorrel: 1 }, g: { ehden: 1 } });
});

check('an allowance with no why is refused, and so is a why with no allowance', () => {
  const allow = { f: { episode: 1 }, g: { sorrel: 1 } };
  const p = unexplained(allow, { f: 'its own sense of the word', h: 'stale' });
  assert.equal(p.length, 2);
  assert.ok(p.some((s) => /^g is in the allowlist with no "why"/.test(s)));
  assert.ok(p.some((s) => /^h has a "why" but no allowance/.test(s)));
  assert.deepEqual(prunedWhy(allow, { f: 'x', h: 'y' }), { f: 'x' });
});

// ── The live tree ─────────────────────────────────────────────────────────────────────
const files = treeFiles();
const allowDoc = JSON.parse(fs.readFileSync(ALLOW, 'utf8'));
const found = tally(files);

if (process.argv.includes('--shrink')) {
  allowDoc.allow = shrunk(found, allowDoc.allow);
  allowDoc.why = prunedWhy(allowDoc.allow, allowDoc.why);
  fs.writeFileSync(ALLOW, JSON.stringify(allowDoc, null, 2) + '\n');
  console.log(`  wrote ${path.relative(ROOT, ALLOW)}`);
}

check(`${DIRS.join('/ ')}/ name no other project beyond ${path.relative(ROOT, ALLOW)}`, () => {
  assert.ok(Object.keys(files).length > 100, `only ${Object.keys(files).length} files found — wrong root?`);
  const p = problems(found, allowDoc.allow, files);
  assert.ok(p.length === 0, p.join("\n"));
});
check(`every allowance in ${path.relative(ROOT, ALLOW)} says why`, () => {
  const p = unexplained(allowDoc.allow, allowDoc.why);
  assert.ok(p.length === 0, p.join('\n'));
});

if (failures) {
  console.log(`\nforeignnouns: ${failures} failed`);
  process.exit(1);
}
console.log('\nforeignnouns: all passed');
