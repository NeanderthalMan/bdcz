/**
 * Wiring scripts/statusline.sh into Claude Code's status line (bc-i2np7).
 *
 * The segment itself is bash (scripts/statusline.sh): a status line runs on every
 * repaint of every session, and a node start per paint is the cost the segment exists to
 * avoid. What lives here is the one decision the installer has to make, and it is the
 * one that can do damage — **what to do with the `statusLine` already in
 * settings.json.**
 *
 * - **None set** → set ours.
 * - **Ours** (its command runs a `scripts/statusline.sh` with `beadcause` in the path)
 *   → point it at this checkout, which is how a moved checkout heals on re-install.
 * - **Anybody else's** → leave it exactly as it is, and say how to embed the segment in
 *   it. A status line is somebody's own script; replacing it is how an installer loses
 *   a person's cost gauge or context meter without asking.
 *
 * Every other key in settings.json is kept, the file is written atomically, and a file
 * that does not parse is never written at all — rewriting a settings file we could not
 * read would drop whatever was in it.
 *
 * Settings live at `$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`,
 * the same rule Claude Code uses.
 *
 *   node lib/statusline.js install <root>     what scripts/install.sh runs
 *   node lib/statusline.js uninstall          what scripts/uninstall.sh runs
 *
 * Pure apart from `settingsPath`, `readSettings`, `writeSettings` and the CLI, so
 * test/statusline.mjs drives every branch on objects.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The command we install, for a checkout at `root`. */
export const commandFor = (root) => `bash ${JSON.stringify(path.join(root, 'scripts', 'statusline.sh'))}`;

/**
 * The line to paste into a status line of your own, which has read Claude Code's JSON
 * into `$input` — handing that on is what lets the segment find this session's bead.
 * (`--segment` and `--bead --session <id>` print the two halves separately.)
 * `BEADCAUSE_STATUSLINE_SESSION=0` because a status line of your own already draws its
 * own session lines, and the whole command would otherwise add a second set (bc-5req8).
 */
export const embedLineFor = (root) =>
  `printf '%s  |  ' "$(printf '%s' "$input" | BEADCAUSE_STATUSLINE_SESSION=0 bash ${JSON.stringify(path.join(root, 'scripts', 'statusline.sh'))})"`;

/**
 * Is this `statusLine` one we installed? Exactly the shape `commandFor` writes, for any
 * checkout — `bash "<somewhere>/scripts/statusline.sh"` and nothing else. A command that
 * merely *mentions* the script (a wrapper of somebody's own that embeds the segment)
 * is theirs, and is left alone.
 */
export function isOurs(statusLine) {
  const cmd = typeof statusLine?.command === 'string' ? statusLine.command.trim() : '';
  return /^bash "[^"]*\/scripts\/statusline\.sh"$/.test(cmd);
}

/**
 * What to do with `settings` for a checkout at `root`:
 * `{ action: 'set' | 'update' | 'keep' | 'current', settings, note }`. `settings` is
 * the object to write (the input, unchanged, for `keep` and `current`).
 */
export function planInstall(settings, root) {
  const command = commandFor(root);
  const existing = settings?.statusLine;
  if (!existing) {
    return { action: 'set', settings: { ...settings, statusLine: { type: 'command', command } }, note: 'set' };
  }
  if (isOurs(existing)) {
    if (existing.command === command) return { action: 'current', settings, note: 'already this checkout' };
    return {
      action: 'update',
      settings: { ...settings, statusLine: { ...existing, type: 'command', command } },
      note: `was ${existing.command}`,
    };
  }
  return { action: 'keep', settings, note: embedLineFor(root) };
}

/** Uninstall: remove `statusLine` only if it is ours. `{ action: 'remove' | 'keep' | 'none', settings }`. */
export function planUninstall(settings) {
  if (!settings?.statusLine) return { action: 'none', settings };
  if (!isOurs(settings.statusLine)) return { action: 'keep', settings };
  const { statusLine, ...rest } = settings;
  return { action: 'remove', settings: rest };
}

/* ------------------------------------------------------------------ files */

export const settingsPath = (env = process.env) =>
  path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');

/** `{ settings }`, `{ settings: {} , missing: true }`, or `{ error }` for a file that does not parse. */
export function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { settings: {}, missing: true };
    return { error: `could not read ${file}: ${err.message}` };
  }
  if (!text.trim()) return { settings: {} };
  try {
    const settings = JSON.parse(text);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return { error: `${file} is not a JSON object` };
    }
    return { settings };
  } catch (err) {
    return { error: `${file} is not valid JSON (${err.message}) — left untouched` };
  }
}

export function writeSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.beadcause-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/* ------------------------------------------------------------------ cli */

function main([verb, root]) {
  const file = settingsPath();
  const read = readSettings(file);
  if (read.error) {
    console.log(`warn ${read.error}`);
    return 0;
  }
  if (verb === 'install') {
    if (!root) {
      console.error('usage: node lib/statusline.js install <root>');
      return 2;
    }
    const plan = planInstall(read.settings, root);
    if (plan.action === 'set' || plan.action === 'update') writeSettings(file, plan.settings);
    if (plan.action === 'set') console.log(`set the Claude Code status line in ${file}`);
    else if (plan.action === 'update') console.log(`pointed the Claude Code status line at this checkout (${plan.note})`);
    else if (plan.action === 'current') console.log('the Claude Code status line already shows beadcause');
    else {
      console.log(`left your own Claude Code status line alone (${file}).`);
      console.log('to add beadcause to it, put this line in your status line script (after it reads stdin into $input):');
      console.log(`  ${plan.note}`);
    }
    return 0;
  }
  if (verb === 'uninstall') {
    const plan = planUninstall(read.settings);
    if (plan.action === 'remove') {
      writeSettings(file, plan.settings);
      console.log(`removed the beadcause status line from ${file}`);
    }
    return 0;
  }
  console.error('usage: node lib/statusline.js install <root> | uninstall');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
