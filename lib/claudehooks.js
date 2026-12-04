/**
 * Wiring the repo's own Claude Code hooks into user settings, and noticing when they are
 * not wired (bc-ip8t0.24).
 *
 * **The failure this exists for.** The file-claim register (lib/claims.js) is fed by one
 * thing: `scripts/claim-guard.sh`, run by Claude Code on `PreToolUse` for every edit and
 * on `SessionEnd`. For years it was wired by hand into `~/.claude/settings.json` on the
 * laptop, and when the workers moved to studio on 2026-11-17 nobody wired it there. For
 * twelve days no edit recorded a claim, no session was told a file was taken, and
 * `withoutClaimedFiles` in lib/advocate.js had nothing to hold a bead against — and
 * nothing said so, because the hook fails open by design and an empty register looks
 * exactly like a quiet one. So two halves:
 *
 * 1. **The installer wires it** — `node scripts/claude-hooks.mjs`, run by
 *    scripts/install.sh on macOS and Linux alike. Idempotent, every other key kept,
 *    through symlinks rather than over them (the same targets and the same atomic write
 *    as lib/claudeperms.js, for the same reasons).
 * 2. **The daemon says when it is missing** — `hookHealth` below, served on `/api/work`
 *    as `claimHook` and drawn as a clause on the Work page's health line.
 * 3. **An update finishes the wiring itself** — `refreshHooks` below, run by the backend
 *    at every promotion, adds a hook the host does not have yet (bc-ip8t0.32).
 *
 * ## Which hooks, and why bash-guard is one of them
 *
 * - `claim-guard.sh guard` on `PreToolUse` (`Write|Edit|NotebookEdit`) and
 *   `claim-guard.sh release` on `SessionEnd`: the register's only writers.
 * - `bash-guard.sh` on `PreToolUse` (`Bash`): refuses the commands this setup forbids
 *   (`gh auth switch`, `gh run rerun` in beadcause, `bd init` over a CLAUDE.md, a shared
 *   Dolt server switched on, …). Every rule in it is a mistake an *unattended* session
 *   makes, so a worker host is the one place it matters most, not least — it was wired
 *   on the laptop, where somebody is usually watching, and missing on studio, where
 *   nobody is. Its path-specific rules (the initech checkout) match nothing on a host
 *   without that path, and its fast path spawns no process, so it costs a worker host
 *   nothing to carry. It fails open like claim-guard.
 *
 * ## What counts as ours
 *
 * A hook command that runs `scripts/claim-guard.sh` / `scripts/bash-guard.sh` from a
 * directory with that layout — any checkout, including the hand-wired
 * `"$HOME/…/beadcause/scripts/claim-guard.sh"` form. Ours is pointed at this checkout on
 * a re-install (how a moved checkout heals); anything else in `hooks` is somebody's own
 * and is never touched. A hook of ours already present in some matcher group stays in
 * that group: a person who folded it into a wider matcher keeps their matcher.
 *
 * Pure apart from the file helpers and `wiredOnHost`, so test/claudehooks.mjs drives
 * every branch on objects.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readSettings, settingsTargets, writeSettings } from './claudeperms.js';

/** The hooks install writes, for a checkout at `root`. `mode` is the guard's argument. */
export function hooksFor(root) {
  const script = (name) => JSON.stringify(path.join(root, 'scripts', name));
  return [
    {
      event: 'PreToolUse',
      matcher: 'Write|Edit|NotebookEdit',
      script: 'claim-guard.sh',
      mode: 'guard',
      hook: { type: 'command', command: `bash ${script('claim-guard.sh')} guard`, statusMessage: 'Checking file claims' },
    },
    {
      event: 'SessionEnd',
      matcher: null,
      script: 'claim-guard.sh',
      mode: 'release',
      hook: { type: 'command', command: `bash ${script('claim-guard.sh')} release` },
    },
    {
      event: 'PreToolUse',
      matcher: 'Bash',
      script: 'bash-guard.sh',
      mode: '',
      hook: { type: 'command', command: `bash ${script('bash-guard.sh')}` },
    },
  ];
}

/**
 * Is `command` a run of our `script` in `mode`? `bash "<anywhere>/scripts/<script>" [mode]`,
 * quoted or not, so the hand-wired `$HOME` form counts. A wrapper that merely mentions the
 * script with anything else on the line is somebody's own.
 */
export function isOurs(command, script, mode = '') {
  if (typeof command !== 'string') return false;
  const esc = script.replace(/[.]/g, '\\.');
  const tail = mode ? `\\s+${mode}` : '';
  const re = new RegExp(`^bash\\s+("[^"]*\\/scripts\\/${esc}"|\\S*\\/scripts\\/${esc})${tail}\\s*$`);
  return re.test(command.trim());
}

const groupsOf = (settings, event) => {
  const list = settings?.hooks?.[event];
  return Array.isArray(list) ? list : [];
};

/** Where our hook for `want` already sits: `{ gi, hi, hook }` or null. */
function find(settings, want) {
  const groups = groupsOf(settings, want.event);
  for (let gi = 0; gi < groups.length; gi += 1) {
    const hooks = Array.isArray(groups[gi]?.hooks) ? groups[gi].hooks : [];
    for (let hi = 0; hi < hooks.length; hi += 1) {
      if (isOurs(hooks[hi]?.command, want.script, want.mode)) return { gi, hi, hook: hooks[hi] };
    }
  }
  return null;
}

/**
 * Pure: `settings` with every hook of `hooksFor(root)` present and pointing at `root`.
 * Returns `{ settings, changes }`, `changes` one `{ command, action: 'add' | 'update' }`
 * per hook written — empty when the file already had them all, which is what makes a
 * re-run write nothing. Every other key, and every hook not ours, is carried over.
 */
export function planInstall(settings, root, { onlyNew = false } = {}) {
  const next = structuredClone(settings ?? {});
  const changes = [];
  for (const want of hooksFor(root)) {
    const at = find(next, want);
    if (at) {
      // `onlyNew` is `refreshHooks`'s: a hook of ours that is already there is left exactly
      // as it is, wherever it points. Re-pointing is install's, with a person reading.
      if (onlyNew || at.hook.command === want.hook.command) continue;
      next.hooks[want.event][at.gi].hooks[at.hi] = { ...at.hook, command: want.hook.command };
      changes.push({ command: want.hook.command, action: 'update', was: at.hook.command });
      continue;
    }
    if (!next.hooks || typeof next.hooks !== 'object' || Array.isArray(next.hooks)) next.hooks = {};
    const groups = groupsOf(next, want.event).slice();
    const group = want.matcher ? { matcher: want.matcher, hooks: [want.hook] } : { hooks: [want.hook] };
    groups.push(group);
    next.hooks[want.event] = groups;
    changes.push({ command: want.hook.command, action: 'add' });
  }
  return { settings: next, changes };
}

/**
 * Pure: `settings` with every hook of ours taken out, from any checkout. A group left with
 * no hooks is removed, an event left with no groups is removed, and so is a `hooks` left
 * empty — so install then uninstall gives back the file it started from.
 */
export function planUninstall(settings) {
  const next = structuredClone(settings ?? {});
  let removed = 0;
  if (!next.hooks || typeof next.hooks !== 'object') return { settings: next, removed };
  const wants = hooksFor('/');
  for (const event of Object.keys(next.hooks)) {
    const groups = groupsOf(next, event);
    if (!groups.length) continue;
    const kept = [];
    for (const g of groups) {
      const hooks = Array.isArray(g?.hooks) ? g.hooks : null;
      if (!hooks) {
        kept.push(g);
        continue;
      }
      const left = hooks.filter((h) => !wants.some((w) => w.event === event && isOurs(h?.command, w.script, w.mode)));
      removed += hooks.length - left.length;
      if (left.length) kept.push(left.length === hooks.length ? g : { ...g, hooks: left });
    }
    if (kept.length) next.hooks[event] = kept;
    else delete next.hooks[event];
  }
  if (!Object.keys(next.hooks).length) delete next.hooks;
  return { settings: next, removed };
}

/** Pure: does `settings` run claim-guard on both of its events? */
export function claimWired(settings) {
  const [guard, release] = hooksFor('/');
  return Boolean(find(settings, guard) && find(settings, release));
}

/* ------------------------------------------------------------------ files */

/** Wire every user-scope settings file. One `{ path, real, changes, error? }` per target. */
export function installHooks({ root, env, home, dryRun = false, onlyNew = false } = {}) {
  const out = [];
  for (const t of settingsTargets({ env, home })) {
    try {
      const { settings, changes } = planInstall(readSettings(t.real), root, { onlyNew });
      if (changes.length && !dryRun) writeSettings(t.real, settings);
      out.push({ ...t, changes });
    } catch (e) {
      out.push({ ...t, changes: [], error: e.message });
    }
  }
  return out;
}

/**
 * Wire any hook an update added since install, every time the backend is promoted
 * (bc-ip8t0.32).
 *
 * `installHooks` only runs from `npm run install-service`. A merge deploys itself through
 * a router swap and nothing on that path re-runs the installer, so a host that was
 * installed before a hook existed never got it: studio had bc-ip8t0.24's code within
 * minutes and still no shell guard an hour later. The swap promotes a fresh backend, so
 * that promotion is where an update finishes installing itself — `refreshSkills` in
 * lib/claudeskills.js is the same move for skills, and this copies its narrowness,
 * because nobody is watching it run:
 *
 * - **Only a main checkout.** A preview daemon in a linked worktree (`.git` is a file)
 *   would otherwise point every session's hooks at a tree that is about to be retired.
 * - **Only additions.** A hook of ours that is already wired is left as it is, even when
 *   it points at another checkout; re-pointing and removing are install's and
 *   uninstall's, with a person reading the output.
 * - **Never under a suite** (`BEADCAUSE_NO_LAUNCH`), and `BEADCAUSE_HOOK_REFRESH=off`
 *   turns it off by hand — which is also how somebody who took a hook out on purpose
 *   keeps it out.
 * - **Never throws.** A settings file it cannot write costs the hook, not the promotion,
 *   and the Work page's health line already says when the claim hook is missing.
 *
 * Returns one `{ path, real, command }` per hook it added — empty when it did nothing or
 * was not allowed to — so a second promotion writes nothing and logs nothing.
 */
export function refreshHooks({ root, env = process.env, home } = {}) {
  try {
    if (env.BEADCAUSE_NO_LAUNCH || String(env.BEADCAUSE_HOOK_REFRESH || '').toLowerCase() === 'off') return [];
    if (!fs.statSync(path.join(root, '.git')).isDirectory()) return [];
    return installHooks({ root, env, home, onlyNew: true }).flatMap((r) =>
      r.error ? [] : r.changes.map((c) => ({ path: r.path, real: r.real, command: c.command }))
    );
  } catch {
    return [];
  }
}

/** Take ours out of every user-scope settings file. One `{ path, real, removed, error? }` per target. */
export function uninstallHooks({ env, home, dryRun = false } = {}) {
  const out = [];
  for (const t of settingsTargets({ env, home })) {
    try {
      const { settings, removed } = planUninstall(readSettings(t.real));
      if (removed && !dryRun) writeSettings(t.real, settings);
      out.push({ ...t, removed });
    } catch (e) {
      out.push({ ...t, removed: 0, error: e.message });
    }
  }
  return out;
}

/**
 * Is claim-guard wired in any user-scope settings file on this host? `true`, `false`, or
 * `null` when no settings file could be read at all (a broken file is not "unwired" —
 * it is unknown, and the health line must not tell somebody to fix the wrong thing).
 */
export function wiredOnHost({ env, home } = {}) {
  let readable = 0;
  for (const t of settingsTargets({ env, home })) {
    try {
      if (claimWired(readSettings(t.real))) return true;
      readable += 1;
    } catch {
      /* unreadable: neither evidence for nor against */
    }
  }
  return readable ? false : null;
}

/* ------------------------------------------------------------------ health */

/**
 * How long sessions may be live with no claim arriving before the register is called
 * silent. A worker's first edit is minutes in, not most of an hour; an interactive
 * session reading code for this long is possible, which is why this is a clause on the
 * health line and never a page — and why it needs the sessions to be live the whole time
 * (the window is measured from the later of daemon start and the last claim heard).
 */
export const SILENT_MS = 45 * 60 * 1000;

/**
 * Pure: the `claimHook` row on `/api/work`. `{ ok, code, summary }`, `ok` true with no
 * summary when there is nothing to say.
 *
 *   wired     true / false / null, from `wiredOnHost`
 *   sessions  how many sessions are live on this host right now
 *   heard     `claims.heard()` — `{ last, count, since }`
 */
export function hookHealth({ wired, sessions = 0, heard = {}, now = Date.now(), silentMs = SILENT_MS } = {}) {
  const live = Number(sessions) || 0;
  if (!live) return { ok: true, code: 'idle' };
  if (wired === false) {
    return {
      ok: false,
      code: 'unwired',
      summary: `the file-claim hook is not wired on this host, so ${live === 1 ? 'the live session is' : `the ${live} live sessions are`} not told when another is editing the same file — run npm run install-service`,
    };
  }
  const from = Math.max(Date.parse(heard.last || '') || 0, Date.parse(heard.since || '') || 0);
  if (from && now - from >= silentMs) {
    const mins = Math.round((now - from) / 60000);
    return {
      ok: false,
      code: 'silent',
      summary: heard.last
        ? `no edit has reached the file-claim register for ${mins} minutes with ${live} ${live === 1 ? 'session' : 'sessions'} live — is the claim-guard hook still wired?`
        : `no edit has reached the file-claim register since the daemon started ${mins} minutes ago, with ${live} ${live === 1 ? 'session' : 'sessions'} live — is the claim-guard hook wired?`,
    };
  }
  return { ok: true, code: wired ? 'wired' : 'unknown' };
}
