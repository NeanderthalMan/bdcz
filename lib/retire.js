/**
 * `lib/retire.js` — the inverse of what a new `b7e-*` command registers (bc-ip8t0.43).
 *
 * Retiring a command used to mean finding by hand everything that names it: `bin/<cmd>`,
 * `docs/b7e/<cmd>.md`, its package.json and package-lock.json `bin` lines (which is also
 * what its `~/.local/bin` shim is generated from — lib/binshims.js removes a shim whose
 * entry is gone on the next `npm run install-service`), and the tests that spawn it. The
 * grant list needs no edit: lib/tooldecl.js derives it from each tool's own header, so
 * deleting the file deletes the declaration.
 *
 * `planRetire` is pure over a checkout: it returns what would be deleted, which files
 * would be edited, and what still blocks it. It refuses (`blockers` non-empty) while any
 * other file in bin/, lib/, skills/ or test/ still names the command — a spawn, a doc
 * pointer or a comment all count, because a leftover name is a command that was meant to
 * be gone and is not. Files that merely mention it elsewhere in the docs are returned as
 * `mentions`, which are reported and do not block.
 */
import fs from 'node:fs';
import path from 'node:path';

import { binBlockRange, binEntries, deriveName } from './enroll.js';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The command name as a whole word: `b7e-x` is not found inside `b7e-x-y` or `b7e-xy`. */
export function nameRe(name) {
  return new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`);
}

function walk(root, rel, exts, out = []) {
  const dir = path.join(root, rel);
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const r = path.join(rel, e.name);
    if (e.name === 'node_modules' || e.name.startsWith('.git')) continue;
    if (e.isDirectory()) walk(root, r, exts, out);
    else if (e.isFile() && (!exts || exts.some((x) => e.name.endsWith(x)))) out.push(r);
  }
  return out;
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/** `src` without the `"name": "…"` line in a bin map, commas repaired. */
export function removeBinKey(src, name, { lock = false } = {}) {
  const lines = src.split('\n');
  const entries = binEntries(lines, binBlockRange(lines, { lock }));
  const hit = entries.find((e) => e.key === name);
  if (!hit) return src;
  lines.splice(hit.line, 1);
  const rest = binEntries(lines, binBlockRange(lines, { lock }));
  rest.forEach((e, i) => {
    lines[e.line] = `${e.indent}"${e.key}": "${e.value}"${i === rest.length - 1 ? '' : ','}`;
  });
  return lines.join('\n');
}

/** The distinct `bin/<x>` names a test file spawns via `path.join(ROOT, 'bin', 'x')`. */
function spawnedBy(src) {
  const re = /path\.join\(\s*ROOT,\s*'bin',\s*'([^']+)'\s*\)/g;
  const out = new Set();
  for (let m; (m = re.exec(src)); ) out.add(deriveName(m[1]));
  return out;
}

/**
 * What retiring `name` does to the checkout at `root`.
 * `{ name, delete: [rel…], edits: [{ rel, before, after }], blockers: [string…], mentions: [rel…] }`
 */
export function planRetire(root, name) {
  const plan = { name, delete: [], edits: [], blockers: [], mentions: [] };
  if (!/^b7e-[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name || '')) {
    plan.blockers.push(`"${name}" is not a b7e-* command name`);
    return plan;
  }
  const binFiles = [`bin/${name}`, `bin/${name}.js`].filter((r) => fs.existsSync(path.join(root, r)));
  const pkgSrc = read(root, 'package.json');
  const inPkg = Object.hasOwn(JSON.parse(pkgSrc).bin || {}, name);
  if (!binFiles.length && !inPkg) {
    plan.blockers.push(`nothing to retire: no bin/${name} and no package.json "bin" entry`);
    return plan;
  }
  plan.delete.push(...binFiles);
  const doc = `docs/b7e/${name}.md`;
  if (fs.existsSync(path.join(root, doc))) plan.delete.push(doc);

  // Tests that spawn it are removed with it — but only a test that spawns nothing else.
  const re = nameRe(name);
  for (const rel of walk(root, 'test', ['.mjs', '.js'])) {
    const src = read(root, rel);
    if (!re.test(src)) continue;
    const spawned = spawnedBy(src);
    if (spawned.has(name) && spawned.size === 1) plan.delete.push(rel);
  }

  // Everything else that names it blocks.
  const gone = new Set(plan.delete);
  const scanned = [
    ...walk(root, 'bin'),
    ...walk(root, 'lib', ['.js', '.mjs']),
    ...walk(root, 'skills'),
    ...walk(root, '.claude/skills'),
    ...walk(root, 'test', ['.mjs', '.js', '.json']),
    ...walk(root, 'scripts'),
    ...walk(root, 'public', ['.js', '.html']),
  ];
  for (const rel of scanned) {
    if (gone.has(rel)) continue;
    let src;
    try {
      src = read(root, rel);
    } catch {
      continue;
    }
    if (re.test(src)) plan.blockers.push(`${rel} still names ${name}`);
  }
  for (const rel of [...walk(root, 'docs', ['.md']), 'README.md']) {
    if (gone.has(rel) || !fs.existsSync(path.join(root, rel))) continue;
    if (re.test(read(root, rel))) plan.mentions.push(rel);
  }

  for (const [rel, lock] of [['package.json', false], ['package-lock.json', true]]) {
    const before = read(root, rel);
    const after = removeBinKey(before, name, { lock });
    if (after !== before) plan.edits.push({ rel, before, after });
  }
  return plan;
}

/** Write the plan to disk: edits first, then deletions. Refuses a plan with blockers. */
export function applyRetire(root, plan) {
  if (plan.blockers.length) throw new Error(`refusing: ${plan.blockers.join('; ')}`);
  for (const e of plan.edits) fs.writeFileSync(path.join(root, e.rel), e.after);
  for (const rel of plan.delete) fs.rmSync(path.join(root, rel), { force: true });
}
