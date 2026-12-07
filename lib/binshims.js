/**
 * Put every package.json "bin" command on PATH, the same way on macOS and Linux (bc-rqxn7).
 *
 * `beadcause-merge`, `beadcause-file`, `beadcause-endorse` and the rest existed only as
 * "bin" entries in package.json. Nothing ever installed the package, so on a fresh install
 * none of them resolved, and a skill that called one failed after the decision it carried
 * had been made. `npm run install-service` now writes one small shim per entry into a
 * single folder, `~/.local/bin`, and `npm run uninstall-service` takes back exactly those.
 *
 * Choices, and why:
 *
 * 1. **A shim, not a symlink, and not `npm link`.** Several bin/ scripts find the checkout
 *    from their own path; a symlink makes that path `~/.local/bin`, a shim that `exec`s the
 *    real file keeps it. Five `.js` entries are not executable in git, so a `.js` target is
 *    run with `node`; everything else is exec'd directly and must be executable
 *    (test/skillcommands.mjs pins that). `npm link` writes into npm's global prefix, which
 *    differs between Homebrew, nvm and apt node, needs root on some of them, and has no
 *    record of what it wrote.
 * 2. **`~/.local/bin` on both platforms.** It is the XDG user bin folder; this installer
 *    already puts `bd` there on Linux, Ubuntu's ~/.profile adds it to PATH when it exists,
 *    and on a Mac it needs no root. `BEADCAUSE_BIN_DIR` overrides it (and the suite uses it).
 * 3. **Each shim says whose it is.** Its second line is `# beadcause-shim: <checkout>`, so
 *    a file that does not carry that line is somebody else's and is never overwritten, and
 *    a shim from another beadcause checkout is re-pointed, since it is the same command.
 * 4. **A ledger, like lib/claudeskills.js.** `bin-shims.json` in beadcause's config dir
 *    records each shim written. A re-run removes shims for entries package.json no longer
 *    has; uninstall removes only ledger entries that still carry the marker.
 * 5. **PATH itself is touched only when it has to be.** When the folder is already on the
 *    PATH the installer was started with (`BEADCAUSE_USER_PATH`, else `PATH`) nothing else changes. Otherwise a marked block — the same
 *    `# >>> … >>>` shape scripts/claude-tmux.sh uses — goes into ~/.zshrc and ~/.bashrc
 *    (whichever exist; the login shell's when neither does), and uninstall takes it out.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LEDGER_NAME = 'bin-shims.json';
export const MARKER = '# beadcause-shim:';
export const BEGIN_MARK = '# >>> beadcause bin >>>';
export const END_MARK = '# <<< beadcause bin <<<';

/** The package.json "bin" entries, as `{ name, file }` with `file` absolute. */
export function binEntries(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const bin = typeof pkg.bin === 'string' ? { [pkg.name]: pkg.bin } : pkg.bin || {};
  return Object.entries(bin)
    .map(([name, rel]) => ({ name, file: path.resolve(root, rel) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Where the shims go: `$BEADCAUSE_BIN_DIR`, else `~/.local/bin`. */
export function binDir({ env = process.env, home = os.homedir() } = {}) {
  return env.BEADCAUSE_BIN_DIR ? path.resolve(env.BEADCAUSE_BIN_DIR) : path.join(home, '.local', 'bin');
}

/** Single-quote for sh, so a checkout path with spaces or quotes survives. */
function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** The text of the shim for one entry. */
export function shimText(root, file) {
  const run = /\.(c|m)?js$/.test(file) ? `exec node ${shq(file)} "$@"` : `exec ${shq(file)} "$@"`;
  return [
    '#!/bin/sh',
    `${MARKER} ${root}`,
    '# Written by beadcause\'s install (lib/binshims.js); `npm run uninstall-service` removes it.',
    run,
    '',
  ].join('\n');
}

/** The checkout a shim at `dest` belongs to, or null when it is not a beadcause shim. */
export function shimOwner(dest) {
  let text;
  try {
    const st = fs.lstatSync(dest);
    if (!st.isFile()) return null;
    text = fs.readFileSync(dest, 'utf8');
  } catch {
    return null;
  }
  const line = text.split('\n', 3)[1] || '';
  return line.startsWith(MARKER) ? line.slice(MARKER.length).trim() : null;
}

/**
 * What to do at `dest`: `write` (nothing there), `ok` (already this shim), `repoint` (a
 * beadcause shim from another checkout, or an older text of ours), or `skip` with a reason.
 */
export function plan(dest, text) {
  let st;
  try {
    st = fs.lstatSync(dest);
  } catch {
    return { action: 'write' };
  }
  const owner = shimOwner(dest);
  if (owner === null) {
    return { action: 'skip', reason: st.isSymbolicLink() ? 'a link of your own' : 'a file of your own' };
  }
  if (fs.readFileSync(dest, 'utf8') === text) return { action: 'ok' };
  return { action: 'repoint', from: owner };
}

export function readLedger(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, LEDGER_NAME), 'utf8'));
    return {
      shims: Array.isArray(parsed?.shims) ? parsed.shims : [],
      rc: Array.isArray(parsed?.rc) ? parsed.rc : [],
    };
  } catch {
    return { shims: [], rc: [] };
  }
}

function writeLedger(configDir, ledger) {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, LEDGER_NAME), `${JSON.stringify(ledger, null, 2)}\n`);
}

/** Is `dir` one of the entries of a PATH string? */
export function onPath(dir, pathVar = process.env.PATH || '') {
  const want = path.resolve(dir);
  return pathVar.split(path.delimiter).some((p) => p && path.resolve(p) === want);
}

/** The rc files to put the PATH block in: those that exist, else the login shell's. */
export function rcFiles({ env = process.env, home = os.homedir() } = {}) {
  const all = ['.zshrc', '.bashrc'].map((n) => path.join(home, n));
  const existing = all.filter((p) => fs.existsSync(p));
  if (existing.length) return existing;
  return [path.join(home, path.basename(env.SHELL || '') === 'bash' ? '.bashrc' : '.zshrc')];
}

/** The PATH block for `dir`, written with `$HOME` when it is under home. */
export function pathBlock(dir, home = os.homedir()) {
  const rel = path.relative(home, dir);
  const shown = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `$HOME/${rel}` : dir;
  return [
    BEGIN_MARK,
    "# beadcause's commands (beadcause-*, b7e-*); `npm run uninstall-service` removes this block.",
    `case ":$PATH:" in *":${shown}:"*) ;; *) export PATH="${shown}:$PATH" ;; esac`,
    END_MARK,
  ].join('\n');
}

/** `text` with any beadcause bin block taken out (and the blank line before it). */
export function stripBlock(text) {
  const re = new RegExp(`\\n?${escapeRe(BEGIN_MARK)}[\\s\\S]*?${escapeRe(END_MARK)}\\n?`, 'g');
  return text.replace(re, '');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Write a shim for every bin entry into the bin folder, drop shims for entries that are
 * gone, and — only when the folder is not on the user's PATH (`BEADCAUSE_USER_PATH`, else `PATH`) — add the PATH block to the rc
 * files. Returns `{ dir, rows, rc }`: one row per entry or removed shim
 * (`{ name, dest, action, reason?, from? }`), and one `{ file, action }` per rc file.
 */
export function installShims({ root, configDir, env = process.env, home = os.homedir(), dryRun = false }) {
  const dir = binDir({ env, home });
  const ledger = readLedger(configDir);
  const rows = [];
  const entries = binEntries(root);
  const wanted = new Set(entries.map((e) => path.join(dir, e.name)));
  if (!dryRun) fs.mkdirSync(dir, { recursive: true });

  for (const { name, file } of entries) {
    const dest = path.join(dir, name);
    const text = shimText(root, file);
    const step = plan(dest, text);
    rows.push({ name, dest, ...step });
    if (dryRun || step.action === 'ok' || step.action === 'skip') continue;
    fs.writeFileSync(dest, text, { mode: 0o755 });
    fs.chmodSync(dest, 0o755);
  }
  // A ledger entry that is still ours but no longer in package.json is a stale command.
  for (const s of ledger.shims.filter((x) => !wanted.has(x.dest))) {
    if (shimOwner(s.dest) === null) continue;
    rows.push({ name: path.basename(s.dest), dest: s.dest, action: 'remove' });
    if (!dryRun) fs.rmSync(s.dest, { force: true });
  }
  ledger.shims = rows.filter((r) => ['write', 'repoint', 'ok'].includes(r.action)).map((r) => ({ dest: r.dest }));

  const rc = [];
  // install.sh adds ~/.local/bin to its own PATH when it downloads bd, so it passes the
  // PATH it was started with — the one the user's next shell will have (bc-36muh).
  if (!onPath(dir, env.BEADCAUSE_USER_PATH ?? env.PATH ?? '')) {
    const block = pathBlock(dir, home);
    for (const file of rcFiles({ env, home })) {
      let text = '';
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch {}
      if (text.includes(block)) {
        rc.push({ file, action: 'ok' });
      } else {
        const base = stripBlock(text);
        const next = `${base}${base && !base.endsWith('\n') ? '\n' : ''}${base ? '\n' : ''}${block}\n`;
        if (!dryRun) fs.writeFileSync(file, next);
        rc.push({ file, action: text.includes(BEGIN_MARK) ? 'update' : 'add' });
      }
      if (!ledger.rc.includes(file)) ledger.rc.push(file);
    }
  }

  if (!dryRun) writeLedger(configDir, ledger);
  return { dir, rows, rc, onPath: rc.length === 0 };
}

/** Remove the shims and PATH blocks install recorded, where they are still ours. */
export function uninstallShims({ configDir, dryRun = false }) {
  const ledger = readLedger(configDir);
  const rows = [];
  for (const { dest } of ledger.shims) {
    if (!fs.existsSync(dest) && !isLink(dest)) {
      rows.push({ dest, action: 'gone' });
      continue;
    }
    if (shimOwner(dest) === null) {
      rows.push({ dest, action: 'kept', reason: 'no longer a beadcause shim' });
      continue;
    }
    if (!dryRun) fs.rmSync(dest, { force: true });
    rows.push({ dest, action: 'removed' });
  }
  const rc = [];
  for (const file of ledger.rc) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes(BEGIN_MARK)) continue;
    if (!dryRun) fs.writeFileSync(file, stripBlock(text));
    rc.push({ file, action: 'removed' });
  }
  if (!dryRun) fs.rmSync(path.join(configDir, LEDGER_NAME), { force: true });
  return { rows, rc };
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}
