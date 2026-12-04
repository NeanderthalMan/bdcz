/**
 * What a workspace repo's own gates will demand of a file, before a word of it is
 * written — `bin/b7e-rules` is the argv shell; this is the extraction and the matching.
 *
 * bc-dgx7.174: five sessions in one content repo (dv-gr6.15, dv-gr6.14, dv-k4n.70, dv-k4n.73,
 * dv-k4n.105) each opened a gate's source to reconstruct its rule table by hand — a
 * `grep -n` for `BANNED|RULES|def `, then two or three `sed -n 'a,bp'` slices — each
 * slicing it differently, all before writing the file the gate governs. What they were
 * after was the gate's CONTENTS, not which gate applies (that is `b7e-covers`): the
 * compiled patterns and their messages, and the positive assertions keyed to one chapter.
 *
 * ## Built on b7e-covers, not beside it
 *
 * Which gates apply to a path is `lib/covers.js`'s `coverageMap` + `whichCover`, unchanged
 * and sharing its cache. This file only adds what to do with a gate once it is known to
 * read the path: `lib/rulesaudit.py` pulls its tables out, and `rulesFor` below keeps the
 * ones that apply to THIS path.
 *
 * ## "Applies to this path" is per-gate, and here is what is computed
 *
 * Three kinds of thing come out of a gate, and each answers the question differently:
 *
 *   * `prohibitions` — a table entry with no integer key (BANNED, CITY_REFERENT,
 *     ATHIRA_MALE …). The gate sweeps every file it covers with these, so all of them
 *     apply once the gate covers the path.
 *   * `keyed` — a table entry whose key is an integer (`NIGHT_SIGHT = {8: …, 3: …}`,
 *     `ORDINAL_REVERSIONS = [(25, …), …]`). It applies only if that integer is one of the
 *     path's own numbers (`CHAPTER_25.text.draft1.md` → 25; see `pathNumbers`).
 *   * `loops` — a module-level `for n in (5, 7):` over literal integers: how an imperative
 *     gate says which chapters a positive assertion governs, with the comment block above
 *     it (which is where the Entry number is) and the messages the loop can emit.
 *
 * A gate with none of those — `check_atlas_overlay_wiring.py` keeps its four requirements
 * in its docstring and in `fail("…")` calls — is reported as `fallback`: the docstring
 * and every failure message, verbatim, with the reason it could not be introspected.
 * It is never silently omitted.
 *
 * The honest limit: a number in a file name is a heuristic, and a gate that keys on
 * something else (a slug, a directory) shows its keyed rules under `keyed` only if the
 * caller passes `--key`. The prohibitions are never filtered, so the failure direction
 * is showing too much, not too little.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TIMEOUT_MS } from './checks.js';
import { coverageMap, whichCover, discoverChecks } from './covers.js';

export { coverageMap, whichCover, discoverChecks };

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The extraction wrapper `extractRules` spawns — never run directly, never on any allowlist. */
export const RULES_WRAPPER = path.join(HERE, 'rulesaudit.py');

/**
 * Integers a path's own name carries as a standalone run: `CHAPTER_25.text.draft1.md` → `[25]`
 * (`draft1` is not one — a digit glued to a letter is a version, not a key). Basename only.
 */
export function pathNumbers(rel) {
  const base = path.basename(rel);
  const out = [];
  for (const m of base.matchAll(/(?<![A-Za-z0-9])(\d+)(?![A-Za-z0-9])/g)) out.push(Number(m[1]));
  return out;
}

/**
 * Runs one gate under `lib/rulesaudit.py`. Never throws: a gate that cannot even start comes
 * back `{ mode: 'fallback', reason }` rather than failing the whole report over one script.
 */
export function extractRules(root, check, { timeoutMs = DEFAULT_TIMEOUT_MS, env } = {}) {
  const [scriptRel, ...restArgv] = check.argv;
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'b7e-rules-'));
  const outPath = path.join(tmp, 'out.json');
  try {
    spawnSync('python3', [RULES_WRAPPER, outPath, scriptRel, ...restArgv], {
      cwd: root,
      timeout: timeoutMs || undefined,
      stdio: 'ignore',
      env: { ...process.env, ...(env || {}) },
    });
    try {
      return JSON.parse(fs.readFileSync(outPath, 'utf8'));
    } catch {
      return { mode: 'fallback', reason: 'the gate could not be run (no python3, or it timed out)', docstring: null,
        entries: [], loops: [], messages: [], tables: [], verbatim: [], exitCode: null, output: '' };
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const matchesKey = (key, keys) => keys.includes(key);

/**
 * One gate's extraction, narrowed to `rel`. `keys` defaults to `pathNumbers(rel)`.
 * `result` is the gate's own verdict restricted to this path: its exit code, and the
 * output lines that name the file.
 */
export function rulesFor(extract, rel, { keys } = {}) {
  const ks = keys && keys.length ? keys : pathNumbers(rel);
  const base = path.basename(rel);
  const prohibitions = extract.entries.filter((e) => e.key === undefined);
  const keyed = extract.entries.filter((e) => e.key !== undefined && matchesKey(e.key, ks));
  const loops = extract.loops.filter((l) => l.keys.some((k) => matchesKey(k, ks)));
  // A gate may name a file by its full name or by the stem before the first dot ("CHAPTER_7 Entry 98: …").
  const stem = base.split('.')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`(?<![A-Za-z0-9])${stem}(?![A-Za-z0-9])`);
  const lines = String(extract.output || '').split('\n').filter((l) => l.includes(base) || named.test(l));
  const out = {
    mode: extract.mode,
    reason: extract.reason || null,
    keys: ks,
    result: { exitCode: extract.exitCode, lines },
  };
  if (extract.mode === 'introspected') {
    out.prohibitions = prohibitions;
    out.keyed = keyed;
    out.loops = loops;
  } else {
    out.docstring = extract.docstring;
    out.messages = extract.messages;
    out.verbatim = extract.verbatim;
  }
  return out;
}

/**
 * `rels` (repo-relative), each reported against every gate that covers it (or against
 * `gate` alone, covered or not — `covered` says which). Returns `{ results, unmatched }`.
 * `results` is one `{ path, gates: [{ name, reason, covered, ...rulesFor }] }` per path.
 */
export function rulesAll(root, rels, { gate, refresh = false, timeoutMs, env, keys } = {}) {
  const map = coverageMap(root, { refresh, timeoutMs, env });
  const checks = new Map(discoverChecks(root).map((c) => [c.name, c]));
  const cache = new Map();
  // `--gate check_prose.py` or `--gate scripts/check_prose.py`: a gate is named by its path, and nobody types it.
  const gateName = gate && (checks.has(gate) ? gate : [...checks.keys()].find((n) => path.basename(n) === gate || path.basename(n, path.extname(n)) === gate));
  const results = rels.map((rel) => {
    const covers = whichCover(root, map, rel);
    let picked = covers.map((c) => ({ ...c, covered: true }));
    if (gate) {
      const hit = picked.filter((c) => c.name === gateName);
      picked = hit.length ? hit : gateName ? [{ name: gateName, reason: 'named with --gate; it does not read this path', covered: false }] : [];
    }
    const gates = picked.map((c) => {
      if (!cache.has(c.name)) cache.set(c.name, extractRules(root, checks.get(c.name), { timeoutMs, env }));
      return { name: c.name, coveredBy: c.reason, covered: c.covered, ...rulesFor(cache.get(c.name), rel, { keys }) };
    });
    return { path: rel, gates };
  });
  const unmatched = results.filter((r) => !r.gates.length).map((r) => r.path);
  const knownGate = !gate || Boolean(gateName);
  return { results, unmatched, knownGate };
}
