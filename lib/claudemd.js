/**
 * beadcause's workflow rules reach every session through one `@`-import line in the
 * user's global CLAUDE.md (bc-tnd4y.3).
 *
 * The rules — worktrees via EnterWorktree, rename every turn, claim with beadcause-claim,
 * beads' division of labour — lived only in the Mac's hand-written `~/.claude/CLAUDE.md`,
 * so sessions on studio, which had none, never saw them. They now ship as
 * `claude/beadcause-rules.md` in this checkout, and this adds
 *
 *     <!-- beadcause: … -->
 *     @/abs/path/to/checkout/claude/beadcause-rules.md
 *
 * to the end of `<config dir>/CLAUDE.md`, so a `git pull` is an update to the rules. The
 * import names the checkout by its absolute path, written on each machine by that
 * machine's install, which is what makes a macOS and a Linux home directory both resolve.
 *
 * Rules:
 *
 * 1. **Never rewrite the person's own content.** The block is appended; only the two
 *    lines this wrote (the marker comment and the import under it) are ever changed or
 *    removed. A file that does not exist is created holding just the block.
 * 2. **`$CLAUDE_CONFIG_DIR` and `~/.claude`**, deduplicated by real path — the targets
 *    lib/claudescripts.js links scripts into.
 * 3. **An import of the rules someone added by hand counts.** If it names this checkout,
 *    nothing is added; if it names another file, it is reported and left alone.
 * 4. **A marked import pointing at another checkout is re-pointed** by install, because
 *    that line is beadcause's.
 * 5. **Uninstall removes only the marked block**, and deletes the file only when install
 *    created it and nothing else is left in it (ledger in beadcause's config dir).
 * 6. **An update adds what is missing** (`refreshClaudeMd`, at the backend's promotion),
 *    from a main checkout only, and does nothing else.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from './config.js';
import { configTargets } from './claudescripts.js';

export const LEDGER_NAME = 'claude-md.json';
export const RULES_REL = path.join('claude', 'beadcause-rules.md');
export const MARKER =
  '<!-- beadcause: its workflow rules, imported from the checkout. `npm run install-service` keeps the line below current; uninstall removes both lines. -->';

const IMPORT_RE = /^@(\S*[\\/]claude[\\/]beadcause-rules\.md)\s*$/;

/** The absolute path of this checkout's rules file. */
export function rulesPath(root) {
  return path.join(path.resolve(root), RULES_REL);
}

/** The import line for this checkout. */
export function importLine(root) {
  return `@${rulesPath(root)}`;
}

function expandHome(p, home) {
  return p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
}

/**
 * Where the rules import stands in `text`: `{ marked, line, target }` for the first
 * import of a `claude/beadcause-rules.md`, `marked` when the marker sits right above it;
 * null when there is none. A `~/` import expands against `home`, which defaults to the
 * user's home directory as configTargets' does — never the cwd, or a hand-written
 * `@~/…/claude/beadcause-rules.md` of this checkout reads as another file (bc-tnd4y.18.2).
 */
export function findImport(text, { home = os.homedir() } = {}) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(IMPORT_RE);
    if (!m) continue;
    return { line: i, marked: i > 0 && lines[i - 1].trim() === MARKER, target: expandHome(m[1], home) };
  }
  return null;
}

/**
 * What to do to the CLAUDE.md at `file` for `root`: `create` (no file), `append` (no
 * import in it), `ok` (imports this checkout's rules), `repoint` (our marked import names
 * another path), or `skip` with a reason (an unmarked import of another file, not a file,
 * or a file that exists but cannot be read — only ENOENT means `create`).
 */
export function plan(file, root, { home } = {}) {
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { action: 'skip', reason: 'not a file' };
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    // Only a file that is not there is ours to create. Any other failure (EACCES, EIO)
    // means a CLAUDE.md that exists and cannot be read, and writing one would replace it.
    if (err?.code === 'ENOENT') return { action: 'create' };
    return { action: 'skip', reason: `cannot read it (${err?.code || err?.message || err})` };
  }
  const found = findImport(text, { home });
  if (!found) return { action: 'append' };
  if (path.resolve(found.target) === rulesPath(root)) return { action: 'ok' };
  if (found.marked) return { action: 'repoint', from: found.target };
  return { action: 'skip', reason: `it already imports ${found.target} by hand` };
}

/** `text` with the marked block appended, after one blank line. */
export function withBlock(text, root) {
  const block = `${MARKER}\n${importLine(root)}\n`;
  if (!text.trim()) return block;
  return `${text.replace(/\n*$/, '')}\n\n${block}`;
}

/** `text` with the marked block removed, and the blank line that preceded it. */
export function withoutBlock(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === MARKER && IMPORT_RE.test(lines[i + 1] ?? '')) {
      if (out.length && out[out.length - 1].trim() === '') out.pop();
      i += 1;
      continue;
    }
    out.push(lines[i]);
  }
  let joined = out.join('\n');
  if (text.endsWith('\n') && joined && !joined.endsWith('\n')) joined += '\n';
  return joined;
}

export function readLedger(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, LEDGER_NAME), 'utf8'));
    return parsed && Array.isArray(parsed.files) ? parsed : { files: [] };
  } catch {
    return { files: [] };
  }
}

function writeLedger(configDir, ledger) {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, LEDGER_NAME), `${JSON.stringify(ledger, null, 2)}\n`);
}

/**
 * The file `file` names once every symlink on it is followed — dangling or not, unlike
 * realpathSync. A link's own directory is kept as written; only the links are followed.
 */
function followLinks(file) {
  let p = file;
  for (let hops = 0; hops < 40; hops += 1) {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return p;
    }
    if (!st.isSymbolicLink()) return p;
    p = path.resolve(path.dirname(p), fs.readlinkSync(p));
  }
  return p;
}

/** Write `text` to `file` through a symlink if it is one, keeping its mode. */
function writeKeeping(file, text) {
  let real = file;
  try {
    real = fs.realpathSync(file);
  } catch {
    /* new file */
  }
  fs.writeFileSync(real, text);
}

/**
 * Add the import to every target's CLAUDE.md. One row per target:
 * `{ file, action, reason?, from? }`. With `dryRun`, nothing is written; with `onlyNew`,
 * only `create` and `append` are carried out. Each file is entered in the ledger as soon
 * as it is written, not once after the loop: uninstall works only from the ledger, so a
 * later target that throws must not cost it the earlier ones (bc-tnd4y.18.4).
 */
export function installClaudeMd({ root, configDir, env, home, dryRun = false, onlyNew = false }) {
  const rows = [];
  const ledger = readLedger(configDir);
  if (!fs.existsSync(rulesPath(root))) return [{ file: rulesPath(root), action: 'skip', reason: 'this checkout has no rules file' }];
  for (const target of configTargets({ env, home })) {
    const file = path.join(target.real, 'CLAUDE.md');
    const step = plan(file, root, { home });
    rows.push({ file, ...step });
    if (dryRun || step.action === 'ok' || step.action === 'skip') continue;
    if (onlyNew && step.action === 'repoint') continue;
    if (step.action === 'create') {
      fs.mkdirSync(target.real, { recursive: true });
      fs.writeFileSync(file, withBlock('', root));
    } else {
      const text = fs.readFileSync(file, 'utf8');
      const base = step.action === 'repoint' ? withoutBlock(text) : text;
      writeKeeping(file, withBlock(base, root));
    }
    // The ledger names the file written, never a link to it: a dangling CLAUDE.md link
    // plans as `create`, and uninstall must delete what the link names, not the person's
    // link (bc-tnd4y.46).
    const written = followLinks(file);
    const prior = ledger.files.find((f) => f.file === written || f.file === file);
    ledger.files = ledger.files.filter((f) => f.file !== written && f.file !== file).concat({
      file: written,
      created: prior?.created ?? step.action === 'create',
    });
    writeLedger(configDir, ledger);
  }
  return rows;
}

/**
 * Add the import where it is missing, every time the backend is promoted — so a host
 * installed before the rules shipped gets them with the merge that ships them. The same
 * narrowness as refreshScripts: a main checkout only, additions only, never under a suite
 * (`BEADCAUSE_NO_LAUNCH`), `BEADCAUSE_CLAUDEMD_REFRESH=off` turns it off, never throws.
 */
export function refreshClaudeMd({ root, configDir, env = process.env, home }) {
  try {
    configDir ??= CONFIG_DIR;
    if (env.BEADCAUSE_NO_LAUNCH || String(env.BEADCAUSE_CLAUDEMD_REFRESH || '').toLowerCase() === 'off') return [];
    if (!fs.statSync(path.join(root, '.git')).isDirectory()) return [];
    const planned = installClaudeMd({ root, configDir, env, home, dryRun: true });
    if (!planned.some((r) => r.action === 'create' || r.action === 'append')) return [];
    return installClaudeMd({ root, configDir, env, home, onlyNew: true }).filter(
      (r) => r.action === 'create' || r.action === 'append'
    );
  } catch {
    return [];
  }
}

/**
 * Remove the marked block from every CLAUDE.md install wrote to. A file install created
 * and that holds nothing else afterwards is deleted — the file, never a symlink to it. Rows: `{ file, action }` with
 * `removed`, `deleted`, `gone` or `kept` (the block is no longer there).
 */
export function uninstallClaudeMd({ configDir, dryRun = false }) {
  const ledger = readLedger(configDir);
  const rows = [];
  for (const { file, created } of ledger.files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      rows.push({ file, action: 'gone' });
      continue;
    }
    const next = withoutBlock(text);
    if (next === text) {
      rows.push({ file, action: 'kept' });
      continue;
    }
    if (created && !next.trim()) {
      // Never the link itself: a ledger from before bc-tnd4y.46 may name one.
      if (!dryRun) fs.rmSync(followLinks(file), { force: true });
      rows.push({ file, action: 'deleted' });
      continue;
    }
    if (!dryRun) writeKeeping(file, next);
    rows.push({ file, action: 'removed' });
  }
  if (!dryRun) fs.rmSync(path.join(configDir, LEDGER_NAME), { force: true });
  return rows;
}
