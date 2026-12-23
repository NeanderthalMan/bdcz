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
 * And the worktree workflow and the claim nudge, which until bc-tnd4y.1 were hand-made
 * copies in one Mac's `~/.claude/hooks/`, so a host that runs workers had none of them:
 *
 * - `worktree-guard.sh guard` on `PreToolUse` (`Write|Edit|NotebookEdit`): denies an edit
 *   in the main checkout of a repo that has `.claude/worktrees/`, and in a worktree whose
 *   lock names another *live* session. `worktree-guard.sh report` on `SessionStart` says
 *   which of those the session is standing in before its first edit.
 * - `worktree-branch-release.sh detach` on `SessionStart`: renames the branch of a worktree
 *   idle for a day to `worktree-<dir>`, in the background, so its name is free again.
 * - `bd-create-claim-nudge.sh` on `PostToolUse` (`Bash`): after a `bd create` that printed
 *   ids, tells the session to claim the ones it will work itself before the advocate
 *   dispatches them.
 * - `bd prime --hook-json` on `SessionStart`: bd's own workflow context. Not a script of
 *   ours, so it is matched by its exact command — and not added at all where some other
 *   `bd prime` is already on `SessionStart` (what `bd setup claude` writes), because two
 *   would put the same few kilobytes into every session twice. Its exact command proves
 *   nothing about who wrote it, so uninstall takes it out only where the ledger says
 *   install added it (below).
 *
 * And, from the same Mac on 2026-12-10, two more — each a chore or a rule that used to
 * be a sentence a session had to remember (bc-xfjr7):
 *
 * - `worktree-setup.sh enter` on `PostToolUse` (`EnterWorktree`) and `… start` on
 *   `SessionStart`: fast-forwards a fresh worktree's stale base (enter only), links
 *   node_modules, makes a main-checkout-only relative `core.hooksPath` absolute, warns
 *   about `env.BEADS_DIR` in settings.
 * - `post-guard.sh bash` on `PreToolUse` (`Bash`) and `… mcp` on `mcp__.*`: turns a post
 *   that notifies people (a PR comment, a chat message, an email) into an ask. It does
 *   nothing until `postGuard` is configured, and nothing in a session beadcause launched
 *   unless that config says so — the names and tools are config, never code. The mode
 *   word is only how the two entries tell themselves apart here; the script ignores it.
 *
 * And the status line's idle timer (bc-tnd4y.4), hand-made on the Mac as
 * `~/.claude/idle-stamp.sh` and `~/.claude/idle-clear.sh`:
 *
 * - `statusline-idle.sh stamp` on `Stop` and `… clear` on `UserPromptSubmit`: a file
 *   that exists while the session waits on a person, which scripts/statusline.sh turns
 *   into "💤 idle 4m 2s". Silent, always exit 0.
 *
 * And the prompt clock (bc-lca3m.45):
 *
 * - `prompt-clock.sh` on `UserPromptSubmit`: one line of context with the current time and
 *   the session's name. Fails open.
 *
 * And the turn meter (bc-00q5q):
 *
 * - `turn-meter.sh` on `PostToolUse` (every tool): hands a session beadcause launched one
 *   line of its own context size, tokens, estimated cost and elapsed time, at most once a
 *   minute. A session without `BEADCAUSE_AGENT` leaves it without spawning anything.
 *   lib/turnmeter.js has the rules.
 *
 * ## What counts as ours
 *
 * A hook command that runs `scripts/<script> [mode]` from a directory with that layout —
 * any checkout, including the hand-wired `"$HOME/…/beadcause/scripts/claim-guard.sh"`
 * form — or, for an entry with no script, exactly its command. Ours is pointed at this
 * checkout on a re-install (how a moved checkout heals); anything else in `hooks` is
 * somebody's own and is never touched. A hook of ours already present in some matcher
 * group stays in that group: a person who folded it into a wider matcher keeps their
 * matcher.
 *
 * **Adopted, too: a hand-made copy of a script that now ships here** (`handMade` on its
 * entry) — `bash "$HOME/.claude/hooks/worktree-guard.sh" guard` and the like. Install
 * re-points it at this checkout in place, which is how the hand-wired entries on the Mac
 * are replaced rather than doubled; the refresh at promotion sees it and adds nothing
 * beside it. Uninstall removes only the `scripts/` form, so a copy that was never
 * re-pointed stays its owner's. `~/.claude/hooks/bash-guard.sh` is deliberately *not*
 * adopted: it still carries a rule that does not belong in this repo (bc-tnd4y.11), so it
 * keeps running beside ours.
 *
 * **An entry with no script is ours to remove only if install wrote it** (bc-tnd4y.14.3).
 * Its command names no checkout, so the same `bd prime --hook-json` is just as likely
 * somebody's own — hand-wired, as on the Mac, or written by `bd setup claude`, in which
 * case install found it there and added nothing. Install records each one it actually
 * adds in `${CONFIG_DIR}/claude-hooks.json`, per settings file, and uninstall removes a
 * script-less entry only where that ledger lists it. No ledger (a host installed before
 * it existed) means it is left in place: the cost is one stray `bd prime`, never
 * somebody's own hook gone.
 *
 * ## Adding a hook
 *
 * One more object in `hooksFor`, and nothing else here changes: install, the refresh at
 * promotion and uninstall all walk that list. `event` and `matcher` are Claude Code's;
 * `script` + `mode` (a script in `scripts/`, run as `bash "<root>/scripts/<script>"
 * [mode]` — the mode word is also what tells two entries for one script apart) or, for a
 * command that is not ours, `command` alone; optional `handMade` (patterns for a copy
 * this entry replaces) and `doneBy` (a pattern for somebody else's hook that already does
 * the job, so none is added). Keep claim-guard's two entries first — `claimWired` reads
 * them by position. test/claudehooks.mjs counts the list, so it follows along.
 *
 * Pure apart from the file helpers and `wiredOnHost`, so test/claudehooks.mjs drives
 * every branch on objects.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readSettings, settingsTargets, writeSettings } from './claudeperms.js';
import { CONFIG_DIR } from './config.js';

/**
 * A hand-made copy of `script` in somebody's `~/.claude/hooks/`, run as `[bash] <path>
 * [mode]` — the shape the Mac's entries had before bc-tnd4y.1 brought them here.
 */
function handMade(script, mode = '') {
  const esc = script.replace(/[.]/g, '\\.');
  const tail = mode ? `\\s+${mode}` : '';
  return new RegExp(`^(bash\\s+)?("[^"]*\\/\\.claude\\/hooks\\/${esc}"|\\S*\\/\\.claude\\/hooks\\/${esc})${tail}\\s*$`);
}

/** A hand-made copy that sat directly in `~/.claude/`, not in its `hooks/` (the idle pair). */
function handMadeTop(script) {
  const esc = script.replace(/[.]/g, '\\.');
  return new RegExp(`^(bash\\s+)?("[^"]*\\/\\.claude\\/${esc}"|\\S*\\/\\.claude\\/${esc})\\s*$`);
}

/** The hooks install writes, for a checkout at `root`. `mode` is the script's argument. */
const HAND_POST_GUARD = /^python3?\s+(-I\s+)?("[^"]*\/\.claude\/hooks\/post-guard\.py"|\S*\/\.claude\/hooks\/post-guard\.py)\s*$/;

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
    // bc-tnd4y.1: the worktree workflow, the claim nudge and bd prime, hand-made on one Mac
    // until then. Placed here, ahead of bash-guard, only so that claim-guard stays first.
    {
      event: 'PreToolUse',
      matcher: 'Write|Edit|NotebookEdit',
      script: 'worktree-guard.sh',
      mode: 'guard',
      handMade: [handMade('worktree-guard.sh', 'guard')],
      hook: { type: 'command', command: `bash ${script('worktree-guard.sh')} guard`, statusMessage: 'Checking worktree isolation' },
    },
    {
      event: 'SessionStart',
      matcher: null,
      script: 'worktree-guard.sh',
      mode: 'report',
      handMade: [handMade('worktree-guard.sh', 'report')],
      hook: { type: 'command', command: `bash ${script('worktree-guard.sh')} report` },
    },
    {
      event: 'SessionStart',
      matcher: null,
      script: 'worktree-branch-release.sh',
      mode: 'detach',
      // The hand-made one was wrapped to detach: `( nohup bash "…/worktree-branch-release.sh" … & ) ; true`.
      handMade: [handMade('worktree-branch-release.sh'), /^\(\s*nohup\s+bash\s+\S*\/\.claude\/hooks\/worktree-branch-release\.sh\b/],
      hook: { type: 'command', command: `bash ${script('worktree-branch-release.sh')} detach` },
    },
    {
      event: 'PostToolUse',
      matcher: 'Bash',
      script: 'bd-create-claim-nudge.sh',
      mode: '',
      handMade: [handMade('bd-create-claim-nudge.sh')],
      hook: { type: 'command', command: `bash ${script('bd-create-claim-nudge.sh')}`, timeout: 10 },
    },
    {
      event: 'SessionStart',
      matcher: null,
      script: null,
      mode: '',
      doneBy: /^bd\s+prime(\s|$)/,
      hook: { type: 'command', command: 'bd prime --hook-json' },
    },
    {
      event: 'PreToolUse',
      matcher: 'Bash',
      script: 'bash-guard.sh',
      mode: '',
      hook: { type: 'command', command: `bash ${script('bash-guard.sh')}` },
    },
    // bc-xfjr7: the rest were hand-made in one Mac's ~/.claude until 2026-12-10.
    {
      event: 'PostToolUse',
      matcher: 'EnterWorktree',
      script: 'worktree-setup.sh',
      mode: 'enter',
      handMade: [handMade('worktree-setup.sh', 'enter')],
      hook: { type: 'command', command: `bash ${script('worktree-setup.sh')} enter` },
    },
    {
      event: 'SessionStart',
      matcher: null,
      script: 'worktree-setup.sh',
      mode: 'start',
      handMade: [handMade('worktree-setup.sh', 'start')],
      hook: { type: 'command', command: `bash ${script('worktree-setup.sh')} start` },
    },
    // The hand-made post-guard was one Python script wired twice with the same command, on
    // `Bash` and on a list of MCP tools. Each entry adopts the first copy still left on its
    // event, in file order — the Bash one first, as the Mac had it — and either way the
    // script decides from config, not from which matcher fired.
    {
      event: 'PreToolUse',
      matcher: 'Bash',
      script: 'post-guard.sh',
      mode: 'bash',
      handMade: [HAND_POST_GUARD],
      hook: { type: 'command', command: `bash ${script('post-guard.sh')} bash` },
    },
    {
      event: 'PreToolUse',
      matcher: 'mcp__.*',
      script: 'post-guard.sh',
      mode: 'mcp',
      handMade: [HAND_POST_GUARD],
      hook: { type: 'command', command: `bash ${script('post-guard.sh')} mcp` },
    },
    // bc-tnd4y.4: the status line's idle timer, hand-made on the Mac as
    // ~/.claude/idle-stamp.sh and ~/.claude/idle-clear.sh (not in hooks/).
    {
      event: 'Stop',
      matcher: null,
      script: 'statusline-idle.sh',
      mode: 'stamp',
      handMade: [handMadeTop('idle-stamp.sh')],
      hook: { type: 'command', command: `bash ${script('statusline-idle.sh')} stamp` },
    },
    {
      event: 'UserPromptSubmit',
      matcher: null,
      script: 'statusline-idle.sh',
      mode: 'clear',
      handMade: [handMadeTop('idle-clear.sh')],
      hook: { type: 'command', command: `bash ${script('statusline-idle.sh')} clear` },
    },
    // bc-lca3m.45: the current time and the session's name on every prompt, for a banner
    // rule that would otherwise cost a `date` call. It shipped unwired (bc-lca3m.13).
    {
      event: 'UserPromptSubmit',
      matcher: null,
      script: 'prompt-clock.sh',
      mode: '',
      hook: { type: 'command', command: `bash ${script('prompt-clock.sh')}`, timeout: 10 },
    },
    // bc-00q5q: the turn meter. Every tool, but the script leaves without spawning
    // anything in a session beadcause did not launch (no BEADCAUSE_AGENT).
    {
      event: 'PostToolUse',
      matcher: null,
      script: 'turn-meter.sh',
      mode: '',
      hook: { type: 'command', command: `bash ${script('turn-meter.sh')}`, timeout: 10 },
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

/**
 * Is `command` the hook `want` (one entry of `hooksFor`)? Its `scripts/` form from any
 * checkout; and, unless `adopt` is false, a hand-made copy the entry replaces.
 *
 * For an entry with no script, its exact command — but with `adopt: false` (uninstall's
 * question, "may I take this out?") only when `added`, the commands the ledger says
 * install wrote into this file, lists it: the same command wired by hand or by
 * `bd setup claude` is somebody's own.
 */
export function owns(want, command, { adopt = true, added = [] } = {}) {
  if (typeof command !== 'string') return false;
  const c = command.trim();
  if (!want.script) return c.replace(/\s+/g, ' ') === want.hook.command && (adopt || added.includes(want.hook.command));
  if (isOurs(c, want.script, want.mode)) return true;
  return adopt && (want.handMade || []).some((re) => re.test(c));
}

const groupsOf = (settings, event) => {
  const list = settings?.hooks?.[event];
  return Array.isArray(list) ? list : [];
};

/** Where the first hook on `want`'s event that `test` accepts sits: `{ gi, hi, hook }` or null. */
function find(settings, want, test = (command) => owns(want, command)) {
  const groups = groupsOf(settings, want.event);
  for (let gi = 0; gi < groups.length; gi += 1) {
    const hooks = Array.isArray(groups[gi]?.hooks) ? groups[gi].hooks : [];
    for (let hi = 0; hi < hooks.length; hi += 1) {
      const command = hooks[hi]?.command;
      if (typeof command === 'string' && test(command)) return { gi, hi, hook: hooks[hi] };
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
    // Somebody else's hook already does this one's job (bd prime from `bd setup claude`).
    if (want.doneBy && find(next, want, (command) => want.doneBy.test(command.trim()))) continue;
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
 * empty — so install then uninstall gives back the file it started from. A script-less
 * entry goes only if `added` (from the ledger, for this file) lists its command.
 */
export function planUninstall(settings, { added = [] } = {}) {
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
      const left = hooks.filter((h) => !wants.some((w) => w.event === event && owns(w, h?.command, { adopt: false, added })));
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

/* ------------------------------------------------------------------ ledger */

export const LEDGER_NAME = 'claude-hooks.json';

/**
 * `{ files: { <real settings path>: [command, …] } }` — the script-less hooks install
 * added to each file. Scripted ones need no record: their `scripts/` form is proof enough.
 */
export function readLedger(configDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, LEDGER_NAME), 'utf8'));
    return parsed && parsed.files && typeof parsed.files === 'object' ? parsed : { files: {} };
  } catch {
    return { files: {} };
  }
}

function writeLedger(configDir, ledger) {
  const file = path.join(configDir, LEDGER_NAME);
  if (!Object.keys(ledger.files).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(ledger, null, 2)}\n`);
}

/* ------------------------------------------------------------------ files */

/**
 * Wire every user-scope settings file. One `{ path, real, changes, error? }` per target.
 * With `configDir`, each script-less hook it adds is recorded in the ledger there, which
 * is what lets uninstall take it out again; without one nothing is recorded, and
 * uninstall leaves it.
 *
 * A ledger that cannot be written (bc-tnd4y.26.1) does not throw: by then the settings
 * are already written, so a throw would hide hooks that did land. Each row whose additions
 * went unrecorded carries `ledgerError` instead — those hooks are in place, but uninstall
 * will not know install added them.
 */
export function installHooks({ root, configDir, env, home, dryRun = false, onlyNew = false } = {}) {
  const out = [];
  const ledger = configDir ? readLedger(configDir) : null;
  const scriptless = new Set(hooksFor('/').filter((w) => !w.script).map((w) => w.hook.command));
  const recorded = new Set();
  for (const t of settingsTargets({ env, home })) {
    try {
      const { settings, changes } = planInstall(readSettings(t.real), root, { onlyNew });
      if (changes.length && !dryRun) {
        writeSettings(t.real, settings);
        const wrote = changes.filter((c) => c.action === 'add' && scriptless.has(c.command)).map((c) => c.command);
        if (ledger && wrote.length) {
          const prior = ledger.files[t.real] ?? [];
          ledger.files[t.real] = [...prior, ...wrote.filter((c) => !prior.includes(c))];
          recorded.add(t.real);
        }
      }
      out.push({ ...t, changes });
    } catch (e) {
      out.push({ ...t, changes: [], error: e.message });
    }
  }
  if (recorded.size) settleLedger(configDir, ledger, out, recorded);
  return out;
}

/**
 * Write the ledger after the settings files are already written; if it cannot be, mark
 * the rows of the files it was about (`touched`, by real path) with `ledgerError` rather
 * than throw past results that are true.
 */
function settleLedger(configDir, ledger, rows, touched) {
  try {
    writeLedger(configDir, ledger);
  } catch (e) {
    const msg = `could not record it in ${path.join(configDir, LEDGER_NAME)}: ${e.message}`;
    for (const r of rows) if (touched.has(r.real) && !r.error) r.ledgerError = msg;
  }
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
 * Returns one `{ path, real, command, ledgerError? }` per hook it added — empty when it
 * did nothing or was not allowed to — so a second promotion writes nothing and logs
 * nothing. `ledgerError` says the hook landed but went unrecorded (see `installHooks`).
 */
export function refreshHooks({ root, configDir, env = process.env, home } = {}) {
  try {
    if (env.BEADCAUSE_NO_LAUNCH || String(env.BEADCAUSE_HOOK_REFRESH || '').toLowerCase() === 'off') return [];
    if (!fs.statSync(path.join(root, '.git')).isDirectory()) return [];
    // Resolved here, not passed by the backend, so the module that owns the ledger is the
    // one that names where it lives (lib/evidence.js, NOT_EVIDENCE).
    configDir ??= CONFIG_DIR;
    return installHooks({ root, configDir, env, home, onlyNew: true }).flatMap((r) =>
      r.error
        ? []
        : r.changes.map((c) => ({ path: r.path, real: r.real, command: c.command, ...(r.ledgerError ? { ledgerError: r.ledgerError } : {}) }))
    );
  } catch {
    return [];
  }
}

/**
 * Take ours out of every user-scope settings file. One `{ path, real, removed, error? }`
 * per target. A script-less hook goes only where the ledger in `configDir` says install
 * added it, and that file's ledger entry is settled once the file is written. A ledger
 * that cannot be rewritten marks those rows `ledgerError`, as install does.
 */
export function uninstallHooks({ configDir, env, home, dryRun = false } = {}) {
  const out = [];
  const ledger = configDir ? readLedger(configDir) : { files: {} };
  const settled = new Set();
  for (const t of settingsTargets({ env, home })) {
    try {
      const { settings, removed } = planUninstall(readSettings(t.real), { added: ledger.files[t.real] ?? [] });
      if (removed && !dryRun) writeSettings(t.real, settings);
      if (!dryRun && t.real in ledger.files) {
        delete ledger.files[t.real];
        settled.add(t.real);
      }
      out.push({ ...t, removed });
    } catch (e) {
      out.push({ ...t, removed: 0, error: e.message });
    }
  }
  if (configDir && settled.size) settleLedger(configDir, ledger, out, settled);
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
