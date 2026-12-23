/**
 * Shell scripts sessions call by their `~/.claude/` path, shipped from this checkout and
 * linked there (bc-tnd4y.2).
 *
 * `~/.claude/rename-session.sh` and `~/.claude/session-title.sh` were hand-made on the
 * Mac and never existed on studio, so a studio session told to rename itself could not,
 * and the tray showed Claude Code's own derived names for every window there. The
 * scripts now live in `scripts/`; this links each one to `<config dir>/<name>` so every
 * caller that names that path — the global CLAUDE.md, skills/deploy, b7e-signoff — keeps
 * working, on every host.
 *
 * The rules are lib/claudeskills.js's, for files instead of directories:
 *
 * 1. **A symlink, not a copy**, so a `git pull` is an update.
 * 2. **`$CLAUDE_CONFIG_DIR` and `~/.claude`**, each resolved to its real path and
 *    deduplicated (`configTargets`).
 * 3. **Never replace what someone else put there without being told.** A link into
 *    another beadcause checkout is re-pointed; any other link is left alone and reported.
 *    A real file is the hand-made copy this migrates away from, so `replace: true` (what
 *    install.sh passes) moves it into beadcause's config dir, `replaced-scripts/`, and
 *    links ours — nothing is deleted. Without `replace` it is reported and kept.
 * 4. **Uninstall removes only its own links**, from a ledger in beadcause's config dir.
 * 5. **An update links what is missing** (`refreshScripts`, at the backend's promotion),
 *    and does nothing else.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR } from './config.js';

export const LEDGER_NAME = 'claude-scripts.json';

/** The scripts linked into the Claude Code config dir, by file name under `scripts/`. */
export const SHIPPED_SCRIPTS = Object.freeze(['rename-session.sh', 'session-title.sh']);

/** `{ name, source }` for each shipped script this checkout actually has. */
export function bundledScripts(root) {
  return SHIPPED_SCRIPTS.map((name) => ({ name, source: path.join(root, 'scripts', name) })).filter((s) =>
    fs.existsSync(s.source)
  );
}

/**
 * The config dirs to link into, as `{ path, real }`, deduplicated by real path. With
 * neither present, `~/.claude` is used and created on install.
 */
export function configTargets({ env = process.env, home = os.homedir() } = {}) {
  const dirs = [];
  if (env.CLAUDE_CONFIG_DIR) dirs.push(path.resolve(env.CLAUDE_CONFIG_DIR));
  dirs.push(path.join(home, '.claude'));
  const existing = dirs.filter(isDir);
  const chosen = existing.length ? existing : [path.join(home, '.claude')];
  const seen = new Set();
  const out = [];
  for (const dir of chosen) {
    const real = realOrSelf(dir);
    if (seen.has(real)) continue;
    seen.add(real);
    out.push({ path: dir, real });
  }
  return out;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Does this link target look like `<some beadcause checkout>/scripts/<name>`? */
function isBeadcauseScriptLink(target, name) {
  if (path.basename(target) !== name || path.basename(path.dirname(target)) !== 'scripts') return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(target)), 'package.json'), 'utf8'));
    return pkg.name === 'beadcause';
  } catch {
    return false;
  }
}

/**
 * What to do at `dest` for `source`: `link` (nothing there), `ok` (already ours),
 * `repoint` (another beadcause checkout's), `replace` (a real file, only with `replace`),
 * or `skip` with a reason.
 */
export function plan(dest, source, name, { replace = false } = {}) {
  let st;
  try {
    st = fs.lstatSync(dest);
  } catch {
    return { action: 'link' };
  }
  if (st.isSymbolicLink()) {
    const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
    if (target === source) return { action: 'ok' };
    if (isBeadcauseScriptLink(target, name)) return { action: 'repoint', from: target };
    return { action: 'skip', reason: `a link to ${target}, not beadcause's` };
  }
  if (st.isFile()) {
    return replace
      ? { action: 'replace' }
      : { action: 'skip', reason: 'a file of your own (re-run with --replace to move it aside and link beadcause\'s)' };
  }
  return { action: 'skip', reason: 'not a file' };
}

export function readLedger(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, LEDGER_NAME), 'utf8'));
    return parsed && Array.isArray(parsed.links) ? parsed : { links: [] };
  } catch {
    return { links: [] };
  }
}

function writeLedger(configDir, ledger) {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, LEDGER_NAME), `${JSON.stringify(ledger, null, 2)}\n`);
}

/**
 * Link every shipped script into every target. One row per (target, script):
 * `{ dest, name, action, reason?, movedTo? }`. With `dryRun`, nothing is written.
 */
export function installScripts({ root, configDir, env, home, replace = false, dryRun = false, onlyNew = false, now = new Date() }) {
  const scripts = bundledScripts(root);
  const ledger = readLedger(configDir);
  const rows = [];
  for (const target of configTargets({ env, home })) {
    for (const { name, source } of scripts) {
      const dest = path.join(target.real, name);
      const step = plan(dest, source, name, { replace });
      const row = { dest, name, ...step };
      rows.push(row);
      if (dryRun || step.action === 'ok' || step.action === 'skip') continue;
      if (onlyNew && step.action !== 'link') continue;
      fs.mkdirSync(target.real, { recursive: true });
      if (step.action === 'repoint') fs.unlinkSync(dest);
      if (step.action === 'replace') {
        const stamp = now.toISOString().replace(/[:.]/g, '-');
        const aside = path.join(configDir, 'replaced-scripts', `${name}-${stamp}`);
        fs.mkdirSync(path.dirname(aside), { recursive: true });
        fs.renameSync(dest, aside);
        row.movedTo = aside;
      }
      fs.symlinkSync(source, dest);
      ledger.links = ledger.links.filter((l) => l.dest !== dest).concat({ dest, source });
    }
  }
  if (!dryRun && rows.some((r) => ['link', 'repoint', 'replace'].includes(r.action))) writeLedger(configDir, ledger);
  return rows;
}

/**
 * Link any shipped script that is missing, every time the backend is promoted — so a
 * host installed before these shipped (studio) gets them with the merge that ships them,
 * not at the next `npm run install-service`. `refreshSkills`'s narrowness, for the same
 * reason (nobody reads its output): a main checkout only, missing links only — a
 * hand-made file is install's to move aside, with a person reading — never under a suite
 * (`BEADCAUSE_NO_LAUNCH`), `BEADCAUSE_SCRIPT_REFRESH=off` turns it off, and it never throws.
 */
export function refreshScripts({ root, configDir, env = process.env, home, now = new Date() }) {
  try {
    configDir ??= CONFIG_DIR;
    if (env.BEADCAUSE_NO_LAUNCH || String(env.BEADCAUSE_SCRIPT_REFRESH || '').toLowerCase() === 'off') return [];
    if (!fs.statSync(path.join(root, '.git')).isDirectory()) return [];
    const planned = installScripts({ root, configDir, env, home, dryRun: true, now });
    if (!planned.some((r) => r.action === 'link')) return [];
    return installScripts({ root, configDir, env, home, now, onlyNew: true }).filter((r) => r.action === 'link');
  } catch {
    return [];
  }
}

/** Remove the links install made that still point where it pointed them. */
export function uninstallScripts({ configDir, dryRun = false }) {
  const ledger = readLedger(configDir);
  const rows = [];
  for (const { dest, source } of ledger.links) {
    let target = null;
    try {
      if (fs.lstatSync(dest).isSymbolicLink()) target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
    } catch {
      rows.push({ dest, action: 'gone' });
      continue;
    }
    if (target !== source) {
      rows.push({ dest, action: 'kept', reason: 'no longer beadcause\'s link' });
      continue;
    }
    if (!dryRun) fs.unlinkSync(dest);
    rows.push({ dest, action: 'removed' });
  }
  if (!dryRun) fs.rmSync(path.join(configDir, LEDGER_NAME), { force: true });
  return rows;
}
