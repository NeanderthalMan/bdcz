// HOW TO EDIT THIS FILE (bc-xl7n.427). It is the busiest file in the repo and it was a
// merge-conflict hotspot, because every branch appended to the same two lists: this import
// block and the options of `launch()`. Both are now kept sorted so that independent
// additions land in different places:
// - Imports: `node:` modules first, then one statement per module sorted by path; named
//   bindings sorted, one per line when there are two or more. Add a new module at its
//   sorted place, never at the end, and a new binding on its own line.
// - `launch()` options: one per line, sorted by name, each with its comment above it.
// test/sessionshape.mjs checks both.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfgForWorkspace } from './accounts.js';
import { candidateSuites } from './affected.js';
import * as agentrepo from './agentrepo.js';
import {
  approvalHold,
  approvalPipeline,
  holdKind,
} from './approval.js';
import {
  attemptDigest,
  gatherAttempts,
} from './attemptdigest.js';
import {
  outcomeBrief,
  readOutcomes,
} from './attemptoutcome.js';
import { authorshipBrief } from './byline.js';
// A cycle (lib/claude.js imports `beadsDirFor` from here), and a safe one: both are only
// called at run time, long after either module has finished loading.
import { workspaceFor } from './claude.js';
// The routing half of bc-nc6o: how hard the bead is → which model the window comes up
// on. One call, in `openWorkSession` alone — see the note there for why a planner is not
// routed by the tier of the epic it is planning.
import {
  escalateForAttempt,
  modelForBead,
} from './complexity.js';
import {
  loadState,
  saveState,
} from './config.js';
import { assertNotContainer } from './container.js';
import { releaseDeadLocks } from './deadlocks.js';
import { askTemplate } from './decision.js';
import { editBriefFor } from './editwork.js';
import {
  EFFORT_ADVOCATE,
  effortAdvocatePrompt,
  isPaused,
  notAnEffortBecause,
  rowIndex,
  wantsAdvocate,
} from './effortadvocate.js';
import { assertEndorsed } from './endorse.js';
import {
  assertNotBlockedElsewhere,
  BLOCK_PREFIX,
} from './farblock.js';
import {
  agentExports,
  claudeArgs,
  effective,
  promptArgs,
  systemPrompt,
  withEffort,
  withModel,
} from './foundation.js';
import {
  mainCheckout,
  ok,
} from './gitref.js';
import { assertNotHandWorked } from './handsession.js';
import {
  assertJudgeHeldOut,
  heldOutJudge,
  JUDGE_AGENTS,
  judgeRefusal,
  recordWorker,
  workerModels,
  workingRefusal,
} from './heldoutjudge.js';
// The one thing standing in front of `launch`'s osascript call. Its own module for the
// same reason lib/shipbead.js is: scripts/test.mjs has to name the variable it sets, and
// reaching into this file to read one string would import the whole launcher to do it.
import { assertMayLaunch } from './launchguard.js';
import {
  debriefFamily,
  memoryBrief,
  notesFor,
} from './memory.js';
import {
  MERGE_ADVOCATE,
  mergeAdvocatePrompt,
} from './mergeadvocate.js';
// The fourth refusal, and the only one that is about this Mac rather than the tracker:
// a bead a live window already names may not get a second one. See lib/onewindow.js.
import { assertNoOtherWindow } from './onewindow.js';
import { ownerName } from './owner.js';
// The register of windows this daemon has open. Written here, at the one door every
// window comes through, because a registration written anywhere else is a registration
// some future opener will forget — and a window nothing registered is a window that can
// never be parked, which puts it straight back on the pile this feature empties.
import { registerOpen } from './parked.js';
import { PLANNED_LABEL } from './plan.js';
import * as github from './pr.js';
import { baseFor } from './prbase.js';
import { sessionKind } from './reap.js';
import { redFixPrompt } from './redfix.js';
import { rejectedBrief } from './rejectreasons.js';
import {
  chainIn,
  packetFor,
  profilePath,
} from './relay.js';
import { relayDefFor } from './relaydefs.js';
import {
  findWorkspace,
  remoteWorkspaces,
} from './remotews.js';
import {
  beadToken,
  expandHome,
  multiRepo,
  repoLabel,
  repoSummary,
  resolveRepo,
  whereLanded,
} from './repos.js';
import { requirementsFor } from './reqbrief.js';
import {
  GLEAN_LABEL,
  gleanRecord,
} from './reqglean.js';
import {
  corpusDir,
  loadCorpus,
} from './requirements.js';
import {
  REVIEW_ADVOCATE,
  reviewAdvocatePrompt,
} from './reviewadvocate.js';
import { reviewAnswerPrompt } from './reviewanswer.js';
import { assertAssessed } from './sessiongate.js';
// Tier 4's read half — the archive is what holds a debrief, so this is where it is read
// from. See `readDebriefs`; `debriefsFor` below is the one call this file makes of it.
import {
  debriefBeads,
  readDebriefs,
} from './sessionlog.js';
import { assertNotShipBead } from './shipbead.js';
import {
  autoEndorseAllowed,
  autoShipAllowed,
  prPolicyFor,
} from './spaces.js';
import { execFile } from './spawnhost.js';
import {
  assertNotBlocked,
  assertStillOpen,
} from './stillopen.js';
import {
  assertNotSuperseded,
  SUPERSEDE_PREFIX,
} from './superseded.js';
// Every window this file opens, speaks to or reads goes through the terminal backend —
// iTerm today, tmux once bc-obucr.2 lands. Nothing below names osascript any more.
import {
  can,
  terminal,
} from './termbackend.js';
import { toolsetSection } from './toolset.js';
import { assertUnderRoot } from './underroot.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The session-keyed claim a handoff successor runs, by absolute path (bc-3jzrd). */
export const CLAIM_BIN = path.join(ROOT, 'bin', 'claim.js');

/**
 * The main checkout, for the commands below — not `ROOT` above, and not by accident.
 *
 * `ROOT` says where *this running daemon* loaded from, which is exactly right for the
 * applescript paths above it: they are run by this process, right now, and if this
 * process is a worktree build under test (`npm run swap`, before it lands) that is the
 * copy it should be running. The commands below are different in kind — they are typed
 * as *text* into a worker's brief and then the daemon's own part is over; a worker
 * window is long-lived and independent once opened, and can still be reading that text
 * an hour later, long after the daemon that wrote it has been swapped out or restarted.
 * If `ROOT` was a worktree at the moment the brief was built, the path baked in is one
 * the ship/prune sweep can and does retire out from under a session still running
 * (bc-xl7n.61) — `beadcause-memory` on `PATH` is the same failure, see `BIN` in
 * lib/foundation.js, which this mirrors.
 *
 * `let`, corrected once `mainCheckout` (a `git` call, so not answerable synchronously
 * at import) resolves — awaited at the top level rather than left to correct itself on
 * whatever tick the `git` subprocess happens to land on. A fire-and-forget `.then()`
 * here shipped once and broke test/land.mjs: `workPromptFor` is called more than once
 * for the same bead a few `await`s apart, and if the calls straddle the moment `MAIN`
 * flips they produce two different strings for the same brief — worse, the exact
 * strings a worker is later told are byte-identical are the ones this raced. A
 * top-level `await` makes ESM's own module graph do the waiting instead: nothing that
 * imports this module runs past this line until `MAIN` has its final value, so every
 * `workPromptFor` call in the process sees the same answer. `MAIN` still starts equal
 * to `ROOT`, so nothing changes for an install with no worktrees at all.
 */
let MAIN = ROOT;
const resolvedMain = await ok(mainCheckout(ROOT));
if (resolvedMain) MAIN = resolvedMain;

/**
 * The commands a worker is told to run, as absolute paths.
 *
 * Not `beadcause-deliver` on its own: whether the package is linked onto PATH depends
 * on how it was installed, and a brief that names a command the session cannot run
 * fails at the very last step — after the work is done, in a window nobody is
 * watching. The daemon knows where it lives, so it says so.
 *
 * Functions, not the strings they used to be — see `MAIN` above: it can still be
 * correcting itself the moment this module is imported, and a plain `const` built from
 * `MAIN` right then would freeze in whichever answer had landed first.
 */
const DELIVER_CMD = () => `node ${path.join(MAIN, 'bin', 'deliver.js')}`;
const FILE_CMD = () => `node ${path.join(MAIN, 'bin', 'file.js')}`;
const PROPOSE_CMD = () => `node ${path.join(MAIN, 'bin', 'propose.js')}`;
const ASK_CMD = () => `node ${path.join(MAIN, 'bin', 'ask.js')}`;
const SUPERSEDE_CMD = () => `node ${path.join(MAIN, 'bin', 'supersede.js')}`;
const RECARD_CMD = () => `node ${path.join(MAIN, 'bin', 'b7e-recard')}`;
const BLOCK_CMD = () => `node ${path.join(MAIN, 'bin', 'block.js')}`;
const WORKING_CMD = () => `node ${path.join(MAIN, 'bin', 'working.js')}`;
const VERIFIED_DONE_CMD = () => `node ${path.join(MAIN, 'bin', 'verified-done.js')}`;
const CHECKIN_CMD =() => `node ${path.join(MAIN, 'bin', 'checkin.js')}`;
const PLAN_CMD = () => `node ${path.join(MAIN, 'bin', 'plan.js')}`;
const ANSWER_CMD = () => `node ${path.join(MAIN, 'bin', 'answer.js')}`;
const RELAY_CMD = () => `node ${path.join(MAIN, 'bin', 'relaystep.js')}`;

/**
 * The mark a dispatched group leaves on its epic, spelled out here rather than imported:
 * it is defined beside the dispatch that writes it, in lib/advocate.js, and lib/advocate.js
 * imports *this* file to open the windows — so importing it back is a cycle. The two are
 * pinned to each other in test/plandispatch.mjs, which imports the real `DISPATCHED_PREFIX`
 * and asserts the planner's brief names it, because a brief that told a planner to look for
 * a label nothing writes is worse than one that said nothing.
 */
const DISPATCHED_PREFIX = 'dispatched:';

const HOME = os.homedir();

/** Single-quote for /bin/sh. The only untrusted thing reaching a shell, so it is the only escaping. */
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** `claude --permission-mode` choices as of 2.1.223. */
const PERMISSION_MODES = new Set(['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan']);

/**
 * How much the opened session may do without asking.
 *
 * Defaults to `auto`, because the whole point of the button is that you're not at
 * the keyboard — a session that stops on the first permission prompt and waits is
 * useless when you tapped it from a phone in another room.
 *
 * Validated against a fixed set rather than passed through: an unrecognised value
 * makes `claude` exit immediately, and the failure would show up as an iTerm window
 * that opens and instantly dies, which is a miserable thing to debug.
 */
export function permissionFlag(mode, key = 'sessionPermissionMode') {
  if (!mode) return '';
  if (!PERMISSION_MODES.has(mode)) {
    console.warn(`[beadcause] ignoring unknown ${key} "${mode}" — expected one of ${[...PERMISSION_MODES].join(', ')}`);
    return '';
  }
  return ` --permission-mode ${shq(mode)}`;
}

/**
 * `--session-id` on the first turn, `--resume` on every one after — the two flags that
 * make a window closable.
 *
 * **Why the id is minted rather than discovered.** Claude Code writes the id it chose
 * into `~/.claude/sessions/<pid>.json`, and `reconcile` in lib/advocate.js reads it off
 * there thirty seconds at a time. That is fine for a window that lives for an hour and
 * useless for the thing this is for: a window that says its last word and is closed, whose
 * id has to be known *before* anything decides to close it. A park is only safe because
 * the conversation can be brought back, and a conversation whose id was never learnt
 * cannot be — so the id is chosen here, by the process that opens the window, and is a
 * fact from the moment the command line is written rather than an observation that may
 * not arrive in time.
 *
 * lib/console.js does exactly this for the chat session (`c.started ? '--resume' :
 * '--session-id'`) and lib/terminal.js for the in-app ptys. This is the third caller of a
 * pattern that was already the right one, pointed at the windows that had never had it.
 *
 * **The two flags are mutually exclusive and the caller must not decide by omission.**
 * `--session-id <uuid>` on a conversation that already exists is an error, and `--resume`
 * on one that does not is a different error. `resume` is therefore a boolean the caller
 * states outright rather than something inferred from whether the id looks familiar — the
 * inference would be wrong exactly once, on the resume of a park whose transcript had been
 * cleared, and the window would come up empty having reported success.
 *
 * Empty string for no id at all, which is every caller that has not been given one and is
 * `claude`'s own behaviour: it picks an id, writes a transcript, and nothing beadcause
 * owns can find it again.
 */
export function continuityFlag(sessionId, resume = false) {
  const id = String(sessionId || '').trim();
  if (!id) return '';
  return ` ${resume ? '--resume' : '--session-id'} ${shq(id)}`;
}

/**
 * `--name <name>` for a window beadcause names at launch (bc-tnd4y.6), or `''`.
 *
 * Claude Code's `-n/--name` sets the display name — prompt box, `/resume` picker, terminal
 * title — and, measured on studio with 2.1.326, writes it into `~/.claude/sessions/<pid>.json`
 * as `name` with `nameSource: "user"` in the very first record, before any turn runs. That
 * record is what `liveSessions` in lib/claude.js reads, so the window names its bead from
 * the moment it exists.
 *
 * **Never on a resume.** A resumed conversation already has a name, and very often one the
 * session chose since (a `QUEUED-` prefix, a sharper title); stamping the launch name back
 * over it would undo exactly the rename the brief asked for. Control characters are
 * dropped, because the name goes on a shell line and into a terminal title.
 */
export function nameFlag(name, resume = false) {
  const clean = String(name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!clean || resume) return '';
  return ` --name ${shq(clean)}`;
}

/**
 * The tracker directory beadcause itself knows for a workspace (`workspace.dir`), or null.
 * What a launched session's `BEADS_DIR` is set to — see `sessionCommand`.
 */
export function trackerDirFor(cfg, workspaceName) {
  const w = workspaceName && (cfg?.workspaces || []).find((x) => x?.name === workspaceName && x?.dir);
  return w ? path.resolve(w.dir) : null;
}

/**
 * What `BEADS_DIR` a login shell would resolve to in `dir`, for setups whose shell
 * derives it from the working directory.
 *
 * Only meaningful when `projectRoot` is configured. The convention it encodes is
 * "`<projectRoot>/<repo>` uses the workspace called `<repo>`, everything else uses the
 * fallback workspace" — which is what a `chpwd`-style hook in `.zshrc`/`.zshenv`
 * typically does. We reimplement it rather than shelling out because the answer decides
 * which issue tracker — and, where CLAUDE_CONFIG_DIR is scoped the same way, which
 * Claude account — the new session gets.
 *
 * **`workspaces` is what turns a name into a directory, and `~/beads/<name>/.beads` is
 * only the guess for a name nothing knows.** This used to be the rule outright, and on
 * an install whose tracker lives somewhere else it made every answer wrong: Globex's
 * graph moved into the repo it tracks, so the shell's `architecture` resolves to
 * `~/globex.dev/architecture/.beads` and this function insisted it was
 * `~/beads/architecture/.beads`. Nothing matched, `resolvePlainSessionDir` found no
 * directory that mapped back to the workspace, and every session opened on one of those
 * beads refused with a 409 until `sessionDirs.architecture` was pinned by hand. The
 * fallback survives for the case it is actually good at — a shell rule that names a
 * workspace beadcause has not discovered — where a guess is better than nothing to
 * compare.
 */
export function beadsDirFor(dir, projectRoot, fallbackWorkspace = 'default', workspaces = []) {
  const named = (name) => {
    const known = (workspaces || []).find((w) => w?.name === name && w?.dir);
    return known ? path.resolve(known.dir) : path.join(HOME, 'beads', name, '.beads');
  };
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(dir);
  const inRoot = resolved === root || resolved.startsWith(root + path.sep);
  if (!inRoot) return named(fallbackWorkspace);
  const rel = path.relative(root, resolved);
  return named(rel.split(path.sep)[0] || fallbackWorkspace);
}

/**
 * Where to start a session about a question in `workspace`, and which repo that is.
 *
 * Returns `{ dir, repo }`. `repo` is `{name, dir, token}` for a workspace that holds
 * several checkouts and **null** for every other workspace on every other install —
 * which is almost all of them, and is why `dir` is what nearly every caller wants.
 *
 * Three modes now, and the first is the only new one:
 *
 * - **A workspace with an approved repo list.** The bead says which checkout it is
 *   about, by carrying that repo's service token as a `repo:<token>` label, and
 *   lib/repos.js turns that token into a directory. A bead carrying none belongs to the
 *   list's `default` repo. This branch is reached only when `repos.<workspace>.approved`
 *   names something — see below for why it takes the whole answer when it is.
 *
 * - **Plain (default).** No `projectRoot` configured, so there is no shell rule to
 *   honour. The session opens in the workspace's own directory, `~/beads/<name>`,
 *   where `bd` finds `.beads` by walking up from the cwd. Always correct, needs no
 *   configuration, and is what someone installing this for the first time gets.
 *
 * - **projectRoot configured.** The shell derives BEADS_DIR (and possibly
 *   CLAUDE_CONFIG_DIR) from cwd, so the session must open in the matching checkout
 *   — `<projectRoot>/<name>` — and we *verify* that a shell there really would
 *   resolve back to this workspace. Opening a session that quietly writes to the
 *   wrong tracker, or bills the wrong account, is worse than refusing.
 *
 * `sessionDirs.<workspace>` overrides the second and third. It does **not** override the
 * first, and that is a decision rather than an oversight: it pins one directory, and a
 * multi-repo workspace has no one directory to pin. Honouring it would send every bead
 * in the workspace to the same checkout however it was labelled, silently — so a
 * workspace configured both ways gets a warning at load (`repoWarnings`) and the repo
 * the bead named.
 *
 * **Nothing that is one repo today changes answer.** `multiRepo` is false for every
 * workspace with no `repos` block, which is the whole of most single-repo workspaces
 * and `beadcause` itself, and the branch below returns before reading anything from
 * disk. That is asserted in `test/sessiondir.mjs` rather than argued here.
 */
export function resolveSessionRepo(cfg, workspace, bead = null) {
  if (!multiRepo(cfg, workspace.name)) return { dir: resolvePlainSessionDir(cfg, workspace), repo: null };
  const repo = repoFor(cfg, workspace, bead);
  return { dir: repo.dir, repo };
}

/**
 * The same question, answered with the directory alone.
 *
 * The name every one of the twenty-five call sites already uses, and the third argument
 * is optional at every one of them: a caller with no bead in hand — the advocate's
 * open-PR sweep, the deploy board — gets the workspace's `default` repo, which is the
 * right answer for a question that is about the workspace rather than about one bead.
 */
export const resolveSessionDir = (cfg, workspace, bead = null) => resolveSessionRepo(cfg, workspace, bead).dir;

/**
 * The checkout a bead in a multi-repo workspace belongs in, or a 409 saying why there
 * isn't one.
 *
 * It throws rather than falling back, and the sentence it throws is `resolveRepo`'s own.
 * "A bead with no service token belongs to `architecture`" is true and is what `default`
 * is for; "a bead whose token I could not resolve belongs to `architecture`" is how work
 * aimed at one service quietly lands in the repo that holds the workspace's Dolt remote,
 * hours before anybody looks. An unknown token, a token two approved repos both declare,
 * and a bead labelled `repo:` twice are all that second thing, and all three refuse.
 *
 * 409 because that is the status every other refusal here carries, and lib/server.js
 * already turns it into a sentence on the screen the tap came from.
 */
function repoFor(cfg, workspace, bead) {
  const { token, problem: labelProblem } = beadToken(bead);
  if (labelProblem) {
    throw Object.assign(new Error(`this bead ${labelProblem}, so it names no ${workspace.name} checkout`), { status: 409 });
  }
  const { repo, problem } = resolveRepo(cfg, workspace.name, token);
  if (repo) return repo;
  throw Object.assign(new Error(`no ${workspace.name} checkout for this bead — ${problem}`), { status: 409 });
}

/** Everything `resolveSessionDir` did before a workspace could hold more than one repo. */
function resolvePlainSessionDir(cfg, workspace) {
  // Expanded, because `~/…` is the form lib/newspace.js pinSessionDir writes and the form
  // docs/config.md shows. Read raw, a pin that names a real checkout answered "missing
  // directory" — found on the Ubuntu box in bc-obucr.9, where it refused every launch.
  const override = cfg.sessionDirs?.[workspace.name] ? expandHome(cfg.sessionDirs[workspace.name]) : '';
  if (override) {
    if (fs.existsSync(override)) return override;
    throw Object.assign(new Error(`sessionDirs.${workspace.name} points at a missing directory: ${override}`), {
      status: 409,
    });
  }

  // The parent of the workspace's own `.beads` — `~/beads/<name>` under a container
  // root, and the checkout itself for a tracker that lives inside the repo it tracks.
  const workspaceHome = path.dirname(path.resolve(workspace.dir));

  if (!cfg.projectRoot) {
    return fs.existsSync(workspaceHome) ? workspaceHome : HOME;
  }

  // `workspaceHome` is a candidate here too, and it is the one that makes an out-of-tree
  // workspace work without pinning `sessionDirs` by hand: a shell in `~/…/architecture`
  // is outside `projectRoot`, so it takes the fallback workspace, and where that is this
  // workspace the check below agrees and the session opens in the checkout rather than
  // in `$HOME`. It is still *checked* rather than assumed — where the fallback is some
  // other workspace, a shell there really would write to a different graph, and refusing
  // is the whole point of this loop.
  const fallback = cfg.fallbackWorkspace || 'default';
  for (const dir of [path.join(path.resolve(cfg.projectRoot), workspace.name), workspaceHome, HOME]) {
    if (!fs.existsSync(dir)) continue;
    if (path.resolve(beadsDirFor(dir, cfg.projectRoot, fallback, cfg.workspaces)) === path.resolve(workspace.dir)) return dir;
  }

  throw Object.assign(
    new Error(
      `no directory maps to the ${workspace.name} workspace — a shell there would use a different issue graph. ` +
        `Set sessionDirs.${workspace.name} in ~/.config/beadcause/config.json.`
    ),
    { status: 409 }
  );
}

/**
 * The first line of a work or plan brief's `Start:` block, and the paragraph under it
 * (bc-dgx7.4). `b7e-context` (bin/b7e-context, lib/context.js) prints everything a
 * session opening on a bead used to be handed inline or fetch by hand: the bead with its
 * description, notes and acceptance, its comment thread, its dependencies and what they
 * say, what waits on it, its family and plan group, the files it expects to touch and who
 * else has them, earlier branches and pull requests, the debriefs its family left, and this
 * repo's notes chosen for it.
 *
 * So the brief stopped carrying the last two of those as data — `notesBrief` and
 * `debriefBrief` used to be rendered into it by the daemon at launch — and stopped telling
 * the session to run `bd show` and `bd comments`, which the same call replaces. The brief
 * is now instructions, and the data arrives as the session's first tool call, from the
 * same code `b7e-context` gives any session that asks again later. One reader, so
 * improving what a session opens with improves every session at once.
 *
 * Two things stay in the brief on purpose. The batch, the plan group and the relay are
 * decisions the advocate made about *this launch*, which nothing on the bead records, so
 * `b7e-context` cannot return them. And the fallback names the four commands it composes:
 * a checkout whose bin/ lacks the command — an older main, or a PATH without it — must
 * still open with everything it had, not with nothing.
 */
/**
 * bc-ip8t0.86: a host-only session opened on a `remoteWorkspaces` bead runs on a machine
 * with no tracker for it, so `b7e-context`, `bd`, `b7e-onbead` and the rest find no
 * database there. The commands that read or write the tracker work over the host that
 * serves it; the brief says so instead of leaving the session to find out. '' otherwise.
 */
const remoteNote = (workspace, ssh, beadsDir) =>
  ssh
    ? `
**This is a remote workspace.** ${workspace}'s tracker lives on \`${ssh}\`, not on this machine, so
\`b7e-context\`, \`bd\`, \`b7e-onbead\`, \`b7e-sessions\` and \`beadcause-memory\` find no database here. Run
them over ssh through a login shell, e.g. \`ssh ${ssh} "bash -lc 'b7e-context -w ${workspace} -b <bead>'"\` —
a bare \`ssh ${ssh} '<command>'\` runs a non-interactive shell that never reaches the PATH line, so it
says command not found. \`beadcause-memory\` takes who you are and which bead from \`BEADCAUSE_AGENT\` and
\`BEADCAUSE_BEAD\`, which do not cross ssh, so pass them there:
\`ssh ${ssh} "bash -lc 'beadcause-memory debrief --agent=$BEADCAUSE_AGENT --bead=$BEADCAUSE_BEAD …'"\` (the
double quotes expand them here, before ssh). \`b7e-sessions\` and \`beadcause-memory\` also read the repo
they are run in, so from ${ssh}'s home they fail or answer empty: put \`cd <${workspace}'s checkout there> &&\`
inside the quotes first. \`bd\` over ssh starts in ${ssh}'s home, where it finds a stray
\`~/.beads\` that answers "not found" for every ${workspace} bead (and takes a \`bd create\`), so name the
tracker in front of it: \`${bdOverSsh(ssh, beadsDir || `~/beads/${workspace}/.beads`, 'bd show <bead>')}\`. \`b7e-onbead\` over ssh reads ${ssh}'s processes, so it
cannot see this window. \`ask.js\` and \`deliver.js\` already reach it through the daemon and run here
as written.
`
    : '';

/** A command line as the brief prints it: wrapped for the serving host when there is one. */
const overSsh = (ssh, cmd) => (ssh ? `ssh ${ssh} "bash -lc '${cmd}'"` : cmd);

/**
 * A `bd` line the same way, with the workspace's tracker named (review c5): an ssh login
 * shell starts in $HOME, where `bd` resolves the stray `~/.beads` rather than the
 * workspace, and `cd <checkout>` does not help — the checkout has no `.beads` either.
 */
const bdOverSsh = (ssh, beadsDir, cmd) => (ssh ? overSsh(ssh, `BEADS_DIR=${beadsDir} ${cmd}`) : cmd);

/**
 * bc-ip8t0.86: the ssh alias of the host that serves a workspace this machine has no
 * tracker for — a `remoteWorkspaces` entry that is not also a local workspace — or null.
 */
export function remoteSshFor(cfg, name) {
  if ((cfg?.workspaces || []).some((w) => w.name === name)) return null;
  return remoteWorkspaces(cfg).remote[name]?.ssh || null;
}

/**
 * bc-ip8t0.86 review c5: the workspace's `.beads` directory as the serving host spells it —
 * the remote entry's `dir` (lib/remotews.js), under `~` when it sits in this machine's home,
 * since the pointer here and the tracker there share that home-relative path. A path a
 * single-quoted \`bash -lc\` could not carry falls back to the default \`~/beads/<name>/.beads\`.
 */
export function remoteBeadsDirFor(cfg, name) {
  const fallback = `~/beads/${name}/.beads`;
  const dir = findWorkspace(cfg, name)?.dir;
  if (!dir) return fallback;
  const home = os.homedir();
  const spelled = dir === home || dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;
  return /^[~A-Za-z0-9_./-]+$/.test(spelled) ? spelled : fallback;
}

const contextStart = (workspace, id, ssh = null, beadsDir = null) => `    ${overSsh(ssh, `b7e-context -w ${workspace} -b ${id}`)}

That one call prints the bead's thread, its dependencies and family, the files it expects to
touch and any worktree already changing them, **the debriefs earlier runs at this bead and its siblings left**, and
**this repo's notes chosen for it**. Read all of it before you plan. (If \`b7e-context\` is not found:
\`bd show ${id}\`, \`bd comments ${id}\`, \`beadcause-memory debriefs ${id}\` and
\`beadcause-memory notes --search <words>\`.)

About to work out something an earlier session may already have worked out? \`b7e-sessions ${id}\` lists the
archived sessions of this bead, its parent and siblings;
\`b7e-sessions grep <words>\` searches every archived session log, bead ids first.
${remoteNote(workspace, ssh, beadsDir)}`;

/**
 * One sentence saying which checkout this is, for a brief opened in a workspace that
 * holds several.
 *
 * Empty everywhere else, and that is the point: `acme` is one repo and an agent told
 * "you are in the acme checkout of the acme workspace" has been given a fact it can
 * see from `pwd`. Where the workspace holds forty, the same sentence is the difference
 * between an agent that knows what it is looking at and one that reads `~/globex.dev`
 * off its prompt and starts guessing.
 */
function repoNote(workspaceName, repo) {
  if (!repo) return '';
  return `\n**This window is the \`${repo.name}\` checkout.** The ${workspaceName} workspace holds
several repos behind one tracker, and this bead names that one (\`${repoLabel(repo.token)}\`).
Work here belongs to that repo; if it turns out to belong to another, say so rather than
moving to it.\n`;
}

/** What the session opens with. Deliberately brief — it can read the bead itself. */
function promptFor(workspace, id, title, repo = null) {
  return `Discuss beadcause question **${workspace}/${id}** with me.

> ${title || '(untitled)'}
${repoNote(workspace, repo)}
I opened this from my phone because I want to talk it through, so **don't answer it
on my behalf** — read it, tell me what you think, and we'll decide together.

Read it with:

    bd show ${id}
    bd comments ${id}

Once we've settled on an answer, record it against the bead:

    bd comment ${id} "<the answer we agreed>"
    bd close ${id} --reason "Answered in a Claude session"

Do not use \`bd human respond\` — it is broken in bd 1.1.2 ("resolving issue ID:
storage is nil"). The two commands above are what beadcause itself does.

Name this session "${projectName(workspace)} - discuss ${id}".
`;
}

/**
 * The brief for a terminal opened on the phone — see lib/terminal.js.
 *
 * Same intent as the iTerm one above and deliberately not the same text, because
 * the screen is different in a way the agent has to know about. That window is on a
 * Mac; this one is roughly forty columns wide, and a reply written for a desk
 * monitor arrives as a wall of hard-wrapped fragments with an on-screen keyboard
 * over the bottom half of it. Everything here follows from that, plus one thing the
 * TUI cannot say for itself: on a phone keyboard, being asked to approve something
 * is genuinely expensive, so it is worth asking for fewer, larger permissions.
 */
export function terminalPrompt(workspace, id, title) {
  const opener = id
    ? `Let's talk through beadcause question **${workspace}/${id}**.

> ${title || '(untitled)'}

Read it first (\`bd show ${id}\`, and \`bd comments ${id}\` if it has a thread). Don't
answer it on my behalf — tell me what you think and we'll decide together.

Once we've settled on an answer, record it against the bead:

    bd comment ${id} "<the answer we agreed>"
    bd close ${id} --reason "Answered in a Claude session"

Do not use \`bd human respond\` — it is broken in bd 1.1.2 ("resolving issue ID:
storage is nil"). The two commands above are what beadcause itself does.`
    : `You're running in the **${workspace}** workspace, so a plain \`bd\` command already
points at the right tracker. I'll tell you what I want in a moment.`;

  return `${opener}

${PHONE_RULES}`;
}

/**
 * How to behave on a phone's terminal — the tail of every brief that opens on one, here
 * and in lib/contextsession.js (bc-6e2xt).
 */
export const PHONE_RULES = `**I am typing this on a phone**, in a terminal about forty columns wide, with a
soft keyboard over half the screen. So:

- Short paragraphs and short lines. No ASCII tables, no wide diagrams, no banner
  blocks, and don't rename your session.
- Say what you're doing in one line before a long tool run, or I'm watching a
  spinner with no idea whether you're stuck.
- Batch what you need approved. Every prompt costs me a tap on a keyboard I can
  barely hit, so ask once for the whole job rather than six times for its parts.
- Ask me short questions. I can answer "yes" or "option 2" easily; writing you a
  paragraph is hard here.
`;

/**
 * `beadcause` -> `beadcaus[e]`: a pattern that cannot match the command line that carries
 * it, which is the whole of why the check in the brief can be trusted.
 *
 * Without it the answer is always at least two — `grep` finds its own argv in the process
 * table, and so does the shell wrapper around the pipeline — and a window told to stop
 * when it sees two would stop every time. `grep -v grep` is the other idiom and it is
 * wrong *here* specifically: a worker's argv carries its whole memory store, and this
 * repo's store discusses `grep` at length, so filtering on the word drops the real
 * window and keeps nothing.
 *
 * The bracket goes on the *workspace*, never on the bead id: an id can be one character
 * long, and `[b]` alone is a pattern matching `b`.
 */
export const selfExcluding = (word) => {
  const w = String(word || '');
  return w.length > 1 ? `${w.slice(0, -1)}[${w.slice(-1)}]` : w;
};

/**
 * bc-xl7n.404: the line pointing a worker at `b7e-affected` while it plans an edit, in
 * place of `grep -ln <name> test/*.mjs`.
 *
 * **It carries `--dir <worktree>`, and that is the review's point (bc-68fsh c1).** A
 * `b7e-*` typed by name runs the main checkout's bin/, whose `REPO_ROOT` is the main
 * checkout; a bare file named from a worker's worktree is matched against *that* tree and
 * exits 0 with a fraction of the covering suites (lib/attemptdigest.js: 11 bare, 291 with
 * `--dir`). A short list that exits 0 cannot be told from a right one, so the bare form is
 * worse than no line at all. "never bare" is the short form of that: the line sits inside
 * test/leanbrief.mjs's word budget, which it nearly fills.
 */
export const AFFECTED_LINE = `To find a file's tests: \`b7e-affected --dir <worktree> <file>\`, never bare.
`;

/**
 * Whether `b7e-affected` can answer for this checkout at all — whether the suite inventory
 * it matches against (`candidateSuites`, the same one `npm test` runs) has anything in it.
 * In a repo with none it exits 1 for every file ("no suite matches"), so the line above
 * would send a worker to a command that only ever refuses. False on any error: a brief
 * missing one helpful line is a smaller cost than a session that fails to open.
 */
export function affectedReadable(dir) {
  if (!dir) return false;
  try {
    return candidateSuites(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * The brief an advocate's session opens with.
 *
 * Everything in it is there because the alternative is worse:
 *
 * - **Claim first — but read the status first of all.** `bd update --claim` is the only
 *   signal every other view in beadcause already reads, so claiming is what makes this
 *   window appear on the sessions page and stops a second advocate tick picking the same
 *   bead up. On a *closed* bead the same command reopens merged work, which is bc-uaxn:
 *   a window opened on a bead closed seventy-eight minutes earlier, where obeying the
 *   brief in order would have put it back in the queue for the next window to find. So
 *   the brief says outright what to do when `bd show` answers `CLOSED`, and
 *   lib/stillopen.js refuses the launch on the doors this daemon owns — the brief covers
 *   the windows it does not.
 * - **Read the repo's CLAUDE.md.** The daemon has no idea whether this repo wants
 *   a worktree, a test run or a particular deploy script, and hard-coding one
 *   repo's rules here would be wrong in every other one.
 * - **Two honest exits.** Closed, or handed back with the `human` label. A session
 *   left with neither invents a third — usually "close it and hope" — and that is
 *   the failure mode that makes an autonomous queue untrustworthy.
 * - **Name yourself after the bead.** It is the only string that lets the advocate
 *   match this window to the work; without it a running session and a claimed bead
 *   in the same repo are merely *probably* the same thing, which lib/claude.js is
 *   careful never to assert.
 * - **Say so, in fixed words, when the work is done — and say what is still owed.**
 *   A prefix on the session name, and a last line built from the fixed prefix
 *   `** BEAD WORK DONE **` and the steps the work has not been through yet. The prefix
 *   is `QUEUED-` wherever something else finishes the job — the merge queue, or a tap
 *   on a pull request — and `DONE-` only where this session is the last thing that
 *   happens to the work; see `finishedPrefix`, and lib/retitle.js for the upgrade from
 *   one to the other. Both are for a human scrolling a `/resume` list or a wall of
 *   windows hours later, and neither follows from the closed bead: a session that closed
 *   its bead and one that quietly stalled look identical there, and a session can close
 *   a bead and still have more to say. The wording is fixed rather than paraphrased so
 *   it can be searched for.
 * - **Hand it what the last session in this repo already paid for.** `LEARNED_STEP` at
 *   the bottom asks a session to write a note; this puts the notes it wrote in front of
 *   the next one, selected against the bead — see `notesBrief` in lib/memory.js for the
 *   rule and what it costs when the pile is large. Since bc-dgx7.4 the putting is done by
 *   `b7e-context`, the first line of `Start:` (`contextStart`), rather than by rendering
 *   the section into the brief at launch: same selection, read by the session itself. The system prompt already says to run
 *   `beadcause-memory notes`, and that line stays: the two are push and pull of the same
 *   store, and the pull is what still works for everything the selection did not pick.
 *   But a session that has to *remember* to read before it has read anything mostly does
 *   not, and this repo's store went from empty to twenty notes in a day — a store nobody
 *   opens is a store that was never worth writing to.
 * - **And what the last session at this bead actually hit.** The bullet above is tier 1,
 *   selected by similarity out of what this repo's workers know. `debriefBrief` is tier 4
 *   beside it: the reports earlier runs at this bead, its epic and its siblings left as
 *   they ended, narrowed by the graph rather than by vocabulary. The two are not
 *   redundant and the difference is what each is for — a note is a lesson that should
 *   still hold next month, a debrief is an account of an attempt, and it is the second
 *   that answers "has anybody tried this before, and what happened". This is the push
 *   half — delivered, like the notes, by `b7e-context` — and `beadcause-memory debriefs`
 *   is the pull.
 * - **And which of its files somebody else already has open.** `bead.filesBusy`, when the
 *   advocate set it: another session on this Mac is holding a file this bead's surface
 *   names, and the dispatcher opened the window anyway because the surface was a guess
 *   rather than a declaration (bc-hrno). Saying nothing was the old behaviour and it had a
 *   cost — the session learned it at its first `Write`, from scripts/claim-guard.sh's
 *   refusal, which is the same fact arriving after the tree has been read and the plan
 *   made. bc-b9vt is that sentence. It is deliberately a warning and not an instruction:
 *   the evidence is a resemblance, a guess may not withhold work, and a brief that read as
 *   a prohibition would put back in prose the hold `holdGuessedFiles` leaves off.
 * - **Leave something behind for the next agent, not only for Adam.** The ending used to
 *   be those two things and nothing else, and both are for a person reading a list of
 *   windows. `LEARNED_STEP` is the third, and it is the only one aimed at whoever opens
 *   these files next — written at the one moment the session knows the most and is about
 *   to lose all of it. It is foreshadowed up in the brief as well as carried in the
 *   ending, because a session told about it only at the end has to reconstruct the run
 *   from memory, and what it reconstructs is a summary of what it did rather than the
 *   thing that surprised it.
 *
 * That last line used to be `CAN BE CLOSED` and nothing else, which said only that the
 * *window* had nothing left to do. A session that committed to a worktree branch and
 * stopped there printed exactly what a session whose work was merged, pushed and
 * deployed printed. That is worse than uninformative, because an unmerged branch is
 * never swept — the worktree sweep retires a worktree only when its branch is an
 * ancestor of `main` — so the work sat in a worktree indefinitely while every list
 * Adam scans said it was finished. The line now names the state of the *work*:
 *
 *     ** BEAD WORK DONE ** CAN BE MERGED, PUSHED, DEPLOYED **
 *     ** BEAD WORK DONE ** CAN BE CLOSED **     nothing outstanding — the only line that means done
 *
 * Three things about that were decisions rather than obvious:
 *
 * - **It lists every outstanding step, not only the first.** Owing merge *and* push
 *   *and* deploy at once is the normal case, and a line naming only the merge
 *   understates it. Greppability survives: the fixed part is the `** BEAD WORK DONE **`
 *   prefix, and each verb after it is itself a fixed word.
 * - **The verbs are the `ship` skill's own stages** — merge and push are the repo,
 *   deploy is the daemon restart, rebuild is the app artefact — so one word means one
 *   thing in both places, rather than beadcause inventing a second vocabulary for the
 *   same four acts.
 * - **The session names them; it does not do them.** In this ending, the one for a
 *   workspace with no pull requests to open, all four stay Adam's — several sessions
 *   run at once, and when each merged its own work into a local `main` the merges raced
 *   and every conflict landed on him anyway, hours later and in a repo he had not been
 *   reading.
 *
 * Which of the four a session can *honestly* owe depends on the ending it was given,
 * so there are three marker steps and each one names only the verbs that can be true:
 *
 * - **No pull requests here** (`OWED_MARKER_STEP`) — all four apply, and the session
 *   does none of them. The ladder above.
 * - **It landed its own work** (`LAND_MARKER_STEP`) — merged and pushed are already
 *   done, by GitHub, so the line can only owe a deploy, a rebuild, or a review if the
 *   merge was refused. This is the ordinary ending.
 * - **The merge is Adam's tap** (`PR_MARKER_STEP`) — none of the four are the session's at
 *   all: it delivers a branch and a question, and the merge *is* him answering.
 *   `CAN BE REVIEWED`, and nothing else it could write is true. Two things reach it: a
 *   space with auto-merge off, and — whatever the space says — a bead that came out of
 *   edit mode, because an in-app edit is merged by the person who asked for it. See
 *   `editBriefFor` in lib/editwork.js, and `edit` in the options below: it is the
 *   section of brief that says so, and it doubles as the flag for this ending, so a
 *   window can never be told what an in-app edit is and then offered the landing ending
 *   underneath it.
 *
 * The point survives all three: a session says how far the work actually got, and it
 * never claims a step it did not take.
 *
 * Exported for test/land.mjs, and only for it. The brief is the whole interface between
 * this daemon and an unattended agent — everything beadcause can make a worker do, it
 * does by writing a sentence here — so a change that quietly tells a session to merge
 * `main` by hand, or to claim a merge it did not make, is worth catching in a test
 * rather than in a repo a fortnight later. `checkinMessage` and `terminalPrompt` are
 * asserted the same way.
 *
 * `bead.batch`, when the advocate set it, is the other beads under this epic that this
 * one window is briefed on — see `batchesFor` in lib/advocate.js. It arrives on the bead
 * rather than as a parameter so this stays a pure function of its arguments, which is
 * what lets test/land.mjs assert every ending without a repo.
 *
 * `bead.group` is the same idea one step up: the group of an epic's **plan** that this
 * window carries, written by an effort worker rather than computed (lib/plan.js). The two
 * are mutually exclusive by construction — a bead is dispatched by a plan or by the
 * mechanical batching that runs when there is no plan, never both — and the difference
 * they make to the brief is the same difference in kind: a batch says "you decide what
 * belongs together", a group says "somebody already decided, and here is what they said".
 *
 * **The group's `prompt` is the only text in any brief this daemon writes that another
 * agent authored.** Everything else here is a pure function asserted line by line, for the
 * reason above. So it is carried as a quoted section *inside* the generated brief and never
 * as a replacement for it — the claim, the endings, the marker step and the delivery
 * command are all still generated below it — it is blockquoted so a stray heading in it
 * cannot restructure the page around it, and lib/plan.js refuses at write time any prompt
 * that tries to write the parts of the brief that are not an effort worker's to write.
 *
 * `bead.filesBusy` is the third thing the advocate writes onto the row on its way past,
 * and the only one that is about contention rather than about scope: the entry
 * `withoutClaimedFiles` built when this bead's guessed surface met a claim somebody is
 * holding right now — `why`, `files`, `branch`. It arrives on the bead for the reason the
 * other two do, and it is read here rather than re-derived because re-reading the register
 * from the launcher would be a second answer to a question already answered, minutes
 * later, from a different process's view of a map that has moved on.
 */
export function workPromptFor(
  workspace,
  bead,
  attempt,
  pr = null,
  owner = ownerName(),
  {
    autoEndorse = false,
    repo = null,
    edit = '',
    requirements = '',
    toolset = '',
    affected = false,
    claim = '',
    relay = null,
    approval = null,
    lastOutcome = null,
    attempts = '',
    escalation = null,
    remoteSsh = null,
    remoteBeadsDir = null,
  } = {}
) {
  const id = bead.id;
  // The batch, if this is a batch head. Everything below reads `batch.length` rather than
  // the array so a bead the advocate never touched behaves exactly as it did before this
  // existed — the single-bead brief must not shift by a character.
  const batch = Array.isArray(bead.batch) ? bead.batch.filter((k) => k && k.id) : [];
  const plural = batch.length === 1 ? 'bead' : 'beads';
  // Why this is a section and not a list appended to the title: a worker handed five ids
  // with no framing works them in the order it read them, one at a time, which is what
  // the round-robin it replaced already did. What earns the batch is the sentence telling
  // it to look for the parts that belong together — so that sentence is the section.
  const batchBrief = batch.length
    ? `
**This window is the whole of ${id}, not one bead under it.** ${batch.length} ${plural} beneath it
came up ready together, and they were handed to one session on purpose: you can see all of
them at once, so you are the only thing in this system in a position to notice which parts
belong in the same change.

${batch.map((k) => `    bd show ${k.id}    # ${k.title || '(untitled)'}`).join('\n')}

Read all of them before you plan anything. Then **work them in phases you choose**: group
the ones that only make sense done together, do a phase completely — tests and all — and
close each bead as its own work lands. Do not do them strictly in the order listed above
unless that order is genuinely right; it is pick order, not a plan.

Claim each bead as you start it and close it when its work is done, so the board tracks
which of the ${batch.length} are finished.

**If you run out of room before the last one, that is fine and expected** — say so and hand
the rest back:

    bd comment ${id} "<where you stopped, and what you would do next>"
    bd update ${id} --status open --assignee ""

That last line matters more than it looks. You claimed \`${id}\` to start, and a claimed bead
is skipped by the advocate's queue — so an epic left claimed with children still open is one
nothing will ever pick up again, and the beads you did not reach would be handed out one
window at a time instead of together. Handing it back is what lets a later session get the
remainder as a batch, the way you got this one.

**Two things below are written for a single-bead window, and you are not one:**

- Every step below that names \`${id}\` means *the bead that step is about*. When you
  deliver or close a phase, name the bead that phase completed — not \`${id}\`.
- **Do not close \`${id}\` itself until every bead under it is closed.** An epic is its
  children; closing it early reports work as done that nobody has done, and it takes the
  remaining children out of the batch that would have carried them. If any are still open
  when you stop, leave \`${id}\` open too. That is the correct ending, not a failure.
`
    : '';

  // The plan's group, if an effort worker put this window in one. `siblings` is the rest of
  // the group; a group of one is a real and ordinary thing — an effort worker deciding a
  // bead is its own change — and gets the section without the sibling list, because the
  // prompt and the pull-request plan are the whole point of it either way.
  const group = bead.group && bead.group.name ? bead.group : null;
  const siblings = group ? (group.beads || []).filter((k) => k && k.id) : [];
  const gPlural = siblings.length === 1 ? 'bead' : 'beads';
  const prs = group ? group.prs || [] : [];
  // Named by the plan but not in this tick's queue at all — bc-ogicx.12. `dispatchable`
  // used to leave these off the brief with no trace, so a P4 member (invisible to the
  // queue on *every* tick, not one — lib/plan.js's `dispatchable` doc) never got told
  // about. `'priority'` is the one kind that is actionable — nothing is in its way, it is
  // only below the advocate's priority floor — so it earns the same "do it" treatment as a
  // sibling; everything else is a bead nobody has cleared, and is named so the window does
  // not go looking for why it is missing, without being told to touch it.
  const absent = group ? (group.absent || []).filter((k) => k && k.id) : [];
  const alsoDo = absent.filter((k) => k.reason === 'priority');
  // Held back only by other members of this same group — bc-tnd4y.45. This window's own
  // branch clears that dependency, so it is work for this window, after its blocker.
  const afterDo = absent.filter((k) => k.reason === 'group-blocked');
  const waiting = absent.filter((k) => k.reason !== 'priority' && k.reason !== 'group-blocked');
  const ABSENT_WHY = {
    unendorsed: 'not yet endorsed',
    human: 'waiting on a question only Adam can answer',
    closed: 'already closed',
    blocked: 'blocked behind a dependency nobody has cleared',
    ship: 'a ship bead',
    container: 'a container bead',
    unknown: 'the tracker has no row for it',
  };
  const groupBrief = group
    ? `
**This window is one group of ${group.epic}'s plan: "${group.name}".** ${group.epic} was
planned by an effort worker rather than worked by one — it read the whole subtree, decided
what belonged with what, and handed each group to its own session. ${siblings.length ? `Yours has ${siblings.length} more
${gPlural} in it beside \`${id}\`` : `Yours is \`${id}\` on its own`}, and that grouping is a judgement somebody made about
this code, not the order a queue happened to reach.
${
  siblings.length
    ? `
${siblings.map((k) => `    bd show ${k.id}    # ${k.title || '(untitled)'}`).join('\n')}

Read all of them before you change anything, and work them as **one change** unless you
find a reason they cannot be. Claim each bead as you start it and close each as its own
work lands, so the board tracks how far the group has got.
`
    : ''
}${
  alsoDo.length
    ? `
**The plan also names ${alsoDo.length} more ${alsoDo.length === 1 ? 'bead' : 'beads'} in this group that this tick's queue skipped over — not because anything
is blocking ${alsoDo.length === 1 ? 'it' : 'them'}, only because ${alsoDo.length === 1 ? 'it is' : 'they are'} below the priority floor the advocate dispatches from. Nothing is in
${alsoDo.length === 1 ? 'its' : 'their'} way, so do ${alsoDo.length === 1 ? 'it' : 'them'} too:**

${alsoDo.map((k) => `    bd show ${k.id}    # ${k.title || '(untitled)'}`).join('\n')}
`
    : ''
}${
  afterDo.length
    ? `
**The plan also names ${afterDo.length} more ${afterDo.length === 1 ? 'bead' : 'beads'} in this group that the queue withheld only because ${afterDo.length === 1 ? 'it is' : 'they are'} blocked by
another bead of this same group. This window's own branch clears that dependency, so do ${afterDo.length === 1 ? 'it' : 'them'}
too: in the same branch, after the bead ${afterDo.length === 1 ? 'it waits' : 'each waits'} on, and deliver ${afterDo.length === 1 ? 'it' : 'them'} with \`--also\`
(see the delivery note below):**

${afterDo.map((k) => `    bd show ${k.id}    # ${k.title || '(untitled)'} — after ${(k.after || []).join(', ') || 'its blocker'}`).join('\n')}
`
    : ''
}${
  waiting.length
    ? `
**The plan names ${waiting.length} more ${waiting.length === 1 ? 'bead' : 'beads'} in this group that ${waiting.length === 1 ? 'is' : 'are'} not currently ready. Nobody has
cleared ${waiting.length === 1 ? 'it' : 'them'} for you — leave ${waiting.length === 1 ? 'it' : 'them'} alone rather than working ${waiting.length === 1 ? 'it' : 'them'} anyway:**

${waiting.map((k) => `    ${k.id}    # ${k.title || '(untitled)'} — ${ABSENT_WHY[k.reason] || k.reason}`).join('\n')}
`
    : ''
}
**The plan expects ${prs.length} pull ${prs.length === 1 ? 'request' : 'requests'}:**

${prs.map((p) => `    ${p.repo}${p.title ? ` — ${p.title}` : ''}`).join('\n')}

That is what the effort worker intended, not a rule. If the change genuinely wants a
different number of pull requests, open the number it wants and **say so in a comment on
${group.epic}** — the plan is the record of a decision, and a decision nobody corrected is
one the next session will follow.

**What the effort worker wrote for this group.** Everything else in this brief is generated
by beadcause; the block below is another agent's words, quoted, and it is the only part of
this page that is:

${group.prompt
  .split('\n')
  .map((line) => `> ${line}`.trimEnd())
  .join('\n')}

**Where that block and this brief disagree, this brief wins.** It cannot tell you to skip
the tests, to close a bead nothing landed, or to merge anything by hand — the steps below
are the ones that are real, and the delivery command at the end of this page is the only
thing that merges. And where the block and the **code** disagree, the code wins: the plan
was written before anyone opened these files. Say so on ${group.epic} and work what is
actually there.

**If you run out of room before the group is done, hand the rest back:**

    bd comment ${id} "<where you stopped, and what you would do next>"
    bd update ${id} --status open --assignee ""

A claimed bead is skipped by the advocate's queue, so a group left claimed half-done is
one nothing picks up again. Handed back, the next tick opens a fresh window on whatever of
the group is still open — the group is recomputed from the plan every time, so nothing is
lost by stopping.

**Every step below that names \`${id}\` means the bead that step is about.** When you
deliver, name the bead whose work that delivery completes.${
  siblings.length || afterDo.length
    ? `

**A pull request declares one bead, and the delivery command speaks only for that one.** If
the group goes out as a single branch, put the lead in \`-b\` and name **every other bead
that branch carries** with a repeatable \`--also <bead>\` — \`-b ${id} --also <bead> --also
<bead>\`. The merge closes only the declared bead, on purpose, so without \`--also\` each of
the others stays open with no blocker, goes straight back to the queue, and buys a window
over work that is already in the pull request. \`--also\` marks each one as carried by the
lead's delivery, takes it out of every queue, sets a claimed one back to open and leaves a
comment on it naming the pull request — so there is nothing to unclaim by hand.`
    : ''
}
`
    : '';
  // The collision this window was opened *over*. bc-b9vt: `withoutClaimedFiles` in
  // lib/advocate.js reads lib/claims.js at dispatch and can decline to open a window, but
  // a surface it only guessed out of the bead's prose may not withhold work (bc-hrno) — so
  // it dispatches anyway and, before this, said nothing to the session it dispatched. That
  // session then found out at its first Write, from scripts/claim-guard.sh's refusal,
  // which is precisely the lateness the dispatch-time read exists to end: one step earlier
  // for the dispatcher, unchanged for the agent.
  //
  // A sentence, not a rule, and the wording has to keep it that way. The evidence is a
  // resemblance — this daemon read a description and found paths that exist — and the
  // whole of `withoutTwins`' rule is that such evidence errs toward doing the work twice
  // rather than not at all. A brief that read as a prohibition would re-impose, in prose,
  // the hold that `holdGuessedFiles` deliberately leaves off.
  //
  // It rides `bead.filesBusy` rather than arriving as a parameter, like `bead.batch` and
  // `bead.group` above and for the same reason: this stays a pure function of its
  // arguments, so test/land.mjs can assert every word of it without an advocate, a tick or
  // a register. The entry is the advocate's own — `why`, `files`, `branch` — and nothing
  // here re-reads anything.
  //
  // The prose says "a guess" outright rather than branching on `entry.source`, because
  // `filesBusy` cannot hold anything else: a *declared* surface that meets a claim is a
  // hold, and a held bead is never dispatched, so it never reaches a brief. If that ever
  // changes, the paragraph below is what has to change with it — and `why` would already
  // be saying "which this bead declares" one line above it, which is how you would notice.
  const busy = bead.filesBusy && Array.isArray(bead.filesBusy.files) && bead.filesBusy.files.length ? bead.filesBusy : null;
  const busyFiles = busy ? busy.files : [];
  const busyTree = busy && busy.branch ? busy.branch : null;
  // The advocate always writes one; the fallback is here because a brief is the whole of
  // what an unattended session is told, and `undefined.` in the middle of a paragraph is
  // the one failure mode that would make the whole section read as a bug rather than a
  // warning — the reader has no way to tell which of the two it is looking at.
  const busyWhy = busy && busy.why ? busy.why : `another session on this Mac is editing ${busyFiles.join(', ')}`;
  const busyBrief = busy
    ? `
**Another session on this Mac already has ${busyFiles.length === 1 ? 'one of these files' : 'some of these files'} open.** At the moment this
window was opened, ${busyWhy}.

${busyFiles.map((f) => `    ${f}`).join('\n')}

That is a warning and not a boundary. The claim is real — it comes from the register every
session on this Mac writes to as it edits, one file at a time (scripts/claim-guard.sh) —
but the surface above is beadcause having read this bead's own text and kept the paths
that really exist in the checkout, and a surface that is a guess may not withhold work. So
the window was opened regardless, and what that buys you is one thing: you know now,
rather than at your first \`Write\`, where the guard refuses once and names that session.

Three ways to spend it, cheapest first. **Start somewhere those files are not** — most
beads have a part that is elsewhere, and the claim may well have gone by the time you get
back to them, since it is released when that session ends or its worktree ships. **Go and
look at what ${busyTree ? `\`${busyTree}\`` : 'that tree'} is doing** before you touch them${busyTree ? ` (\`git log --oneline -20 ${busyTree}\`)` : ''},
because two branches editing one file is a conflict somebody resolves later, and you are
cheaper at it now than they will be then. **Or, if that turns out to be this work**,
ending 3 below is the marker for saying so.
`
    : '';
  // The department relay, when the bead's assignee named a relay role — see lib/relay.js.
  // Handed in rather than derived here for the reason `edit` and `requirements` are: it is
  // a function of the config as well as the bead, and this stays a pure function of its
  // arguments so test/land.mjs and test/relay.mjs can assert every word of it without a
  // tracker, a checkout or a window.
  //
  // It renders last of the three scope sections — after `batchBrief` and `groupBrief`,
  // still above `Start:` — and the order is a decision. A relay settles *who the agent is*,
  // which has to be read before any of the instructions below it; a batch or a group
  // settles *what the work is*, and a window that does not yet know its scope has nothing
  // to be five agents about. So scope first, authorship second, and both before the claim.
  const chain = relay && Array.isArray(relay.steps) && relay.steps.length ? relay : null;
  const relayBrief = chain
    ? `
**This window is a relay, and you are not one agent in it.** \`${id}\` is assigned to
**${chain.role}**, which is a role in the ${chain.department} department rather than a person, so this
session carries the work through that department's whole chain in one launch — you adopt
each role in turn, do that role's part, and hand on. Nobody is watching between the steps,
which is exactly why the chain exists: a draft nothing checked is not a deliverable.

${chain.steps
  .map((s, i) => {
    const where = profilePath(chain, s.role);
    return `    ${i + 1}. ${String(s.step).padEnd(6)} ${String(s.role).padEnd(8)}${where ? ` ${where}` : ''}`;
  })
  .join('\n')}
${
  chain.docs.length
    ? `
**Read these before you take the first role**, once, and not again per step. They are the
contract this chain is an execution of — who works here and what they may decide, and how
a draft reaches ${owner} and comes back ruled on:

${chain.docs.map((d) => `    ${d}`).join('\n')}
`
    : ''
}
**Taking a role means reading its profile and then answering as it.**${chain.steps.some((s) => profilePath(chain, s.role)) ? ` The paths above are
relative to this checkout; read the profile before the step, not after it.` : ''} A role is a
standing set of judgements about method and format, and a step done without reading them
is the generic session this mechanism exists to replace. **Do that role's part and only
that role's part** — a checker that rewrites the draft has removed the check.

**Record every step on the bead as you go.** One call per handoff, before you start the
next step — not at the end, when a window that ran out of room has already stopped:

    ${RELAY_CMD()} -w ${workspace} -b ${id} --role <the role that just ran> --step <draft|check|revise|file> \\
      --next <the role you are handing to> -m '<what you did, and what you are handing on>'

That trail is the whole mitigation for running unattended: from outside, a relay stalled at
step 2 and one quietly working step 4 look identical, and ${owner} should be able to tell
them apart without opening this window. It goes into the bead's notes as a marked block
that draws nothing on the bead itself, and **${owner} reads it on the epic card** — the step
and its age on the row, the whole trail when the bead is opened.

**Add \`--flag '<what a check found>'\` only when the next role has to answer it**, and leave
it off otherwise. It is the one thing on the row that reads as an alarm, so a flag on every
step is a trail with no flags in it.

**A check that finds something critical sends it back, once.**${chain.steps.some((s) => s.step === 'revise') ? ` The revise step above is
already there for the ordinary case — the notes a check leaves for the drafting role to
answer.` : ''} If a check finds something that makes the deliverable wrong rather than
improvable, go back to **${chain.role}**, fix it, and re-run the checks that had not run yet. If
the second pass still fails, stop and hand back: three passes unattended is how a bad early
choice becomes an hour of work nobody wanted.
${
  chain.filer
    ? `
**The chain ends at a review packet, not at a merge, and ${chain.filer} is what files it.** Deliver
the work first, with the command further down this page — the artifact has to exist on the
base branch rather than inside \`.claude/worktrees/\`, or the packet points at a path
${owner}'s phone cannot open. Then, as ${chain.filer}, file the packet as its **own** bead:

    ${ASK_CMD()} -w ${workspace} -t '<the one thing being ruled on, in one line>' <<'EOF'
    What this is, what changed, and what it costs to get wrong — two paragraphs, naming
    the artifact by absolute path.

    \`\`\`decision
    question: <the one thing being ruled on, as a question>
    options:
      - id: <short-slug>
        label: <the choice, in a few words>
        hint: <what it costs or buys — one clause>
        response: <the full sentence recorded as the answer>
        recommended: true
      - id: <short-slug>
        label: <the other choice>
        hint: <what it costs or buys>
        response: <the full sentence recorded as the answer>
    \`\`\`
    EOF
${
  chain.packet.length
    ? `
Then put the packet labels on the bead that printed, one call each — passing two at once
makes \`bd\` read all but the last as issue ids:

${chain.packet.map((l) => `    bd label add <the-new-id> ${l}`).join('\n')}
`
    : ''
}
**Its own bead and not \`${id}\`, on purpose.** \`${id}\` is closed by the merge queue when your
branch lands, and an approval that closes itself the moment the code merges is not an
approval — it is a merge wearing one. The packet is a bead nothing in this system closes:
${owner} taps it, and that tap is the only approval there is.

**So you do not close the packet${approval?.gate ? ', and you do not close a gate' : ''}.** Not after filing it, not
because it looks obviously right, not to tidy up. Agents draft; ${owner} approves.
`
    : ''
}
**If you run out of room part-way along the chain, hand it back at the step you reached:**

    ${RELAY_CMD()} -w ${workspace} -b ${id} --role <the role you stopped as> --step handback \\
      --next <the role that should run next> -m '<what is left, and what the last step handed on>'
    bd update ${id} --status open --assignee <the role that should run next>

**Both lines, and they are not the same fact twice.** The assignee is what the *next launch*
reads to rebuild the chain; the \`handback\` step is what says on the card that this relay has
stopped rather than gone quiet, and it is the only entry in the trail that says so.

**That last word is the whole of how a relay resumes.** The role is read off the assignee,
and \`--claim\` overwrote it with your own identity the moment you started — so a hand-back
that clears the assignee instead of naming the next role loses the chain, and the next
window opens as a generic session on a half-finished deliverable with nothing saying so.
`
    : '';

  /**
   * The one law, said to the session that is about to run into it.
   *
   * lm-vry decided this half and the code half together, and the reason it is *both* is the
   * reason this paragraph is worth its length: a session refused by a rule it was never told
   * about does not stop, it retries — it re-runs the delivery, files a bead about the
   * tracker being broken, or closes the bead by hand at a terminal, which is the one route
   * lib/approval.js cannot cover. Told first, the refusal reads as the work finishing
   * correctly, which is what it is.
   *
   * **This is the explanation and not the guarantee**, and the wording keeps that straight.
   * The rule holds whether or not this section is drawn — it is a refusal in lib/approval.js
   * asked by every path a merge can close a bead through — and a brief that promised
   * otherwise would be the "a promise a session can forget to keep is not a guarantee"
   * failure described in `bin/deliver.js`'s `editHold`, in reverse.
   *
   * Rides `bead.labels`, which the advocate's queue row already carries for the `repo:`
   * label (lib/advocate.js), and `approval` — the workspace's pipeline, handed in by the
   * caller that holds the config, so this stays a pure function of its arguments. A caller
   * that hands over a row with no labels, or no pipeline, simply gets no section: the code
   * refusal still holds, and a missing paragraph costs an explanation rather than the rule.
   */
  const lawLabel = approvalHold(bead, approval);
  const lawKind = lawLabel ? holdKind(lawLabel, approval) : '';
  const isGate = lawKind === 'gate';
  const isReview = lawKind === 'review';
  const lawBrief = lawLabel
    ? `
**${
  isGate
    ? `This bead is a gate, and no agent closes a gate`
    : isReview
      ? `This bead is waiting to be approved, and no agent closes a bead that is`
      : `This bead carries a human-only label, and no agent closes a bead that does`
} — including you.** It carries
the \`${lawLabel}\` label${
  isGate
    ? ''
    : isReview
      ? ', which is the approval pipeline saying a person has still to judge it'
      : ", which this workspace's approval pipeline names as one only a person closes"
}.
${
  isGate
    ? `A gate closes when the gate is *met*, and a merged pull request is no evidence about that.`
    : `An approval is a judgement somebody makes, and merging a pull request is not that judgement.`
}

Everything else about this session is normal: work it, gather the evidence, comment what you
found, deliver it the way this page says. The one thing you may not do is end it — the close
is ${owner}'s and nothing else's.

**So expect an ending you do not usually get.** beadcause holds this one back from both
halves of the ordinary ending in code, not only the close: the delivery does not put this
on the merge queue and does not merge it itself even with green checks — it opens the pull
request and asks ${owner}, the same ending \`--review\` produces for anything else.
**This bead stays open**, still claimed by you, with a comment on it saying why. That is
the work finishing correctly and there is nothing to retry — not the delivery, not a
\`bd close\` at a terminal, which is the one route that refusal cannot cover. Say in your
final message that the pull request is open and waiting on ${owner}, not that it merged.

**\`--review\` is redundant here, not required.** \`beadcause-deliver\` reads the same
\`${lawLabel}\` label you do and holds the merge whether or not you pass it — the same
guarantee \`editHold\` gives an in-app edit, and for the same reason the approval pipeline asks
for the habit at all: a brief that says "pass \`--review\`" is a promise a session can
forget to keep, and the code is what actually keeps it now.
${
  isGate
    ? `
Note the bare label. \`${lawLabel}\` means *I am a gate*; \`${approval?.gatePrefix || `${lawLabel}:`}G0\` means *I count towards G0* and is
ordinary work with an ordinary ending — if a bead you also touch carries that, closing it is
yours as usual.
`
    : ''
}`
    : '';
  // bc-ip8t0.14: a retry is told why the last attempt ended, when the advocate recorded it,
  // and what this one runs on — `outcomeBrief` in lib/attemptoutcome.js.
  const raised = escalation
    ? ` This window runs on ${escalation.model} at effort ${escalation.effort}${escalation.from && escalation.from !== escalation.model ? `, where the last ran on ${escalation.from}` : ''}.`
    : '';
  const retry =
    attempt > 1
      ? `\n**This is attempt ${attempt}.** A previous session was opened on this bead and ended without\nclosing it.${raised} Read the comments before you start — whatever stopped it is probably\nstill there, and if it is a question for ${owner}, hand it back rather than grinding.\n` +
        outcomeBrief(lastOutcome, { owner }) +
        // bc-jdmuj: and every earlier attempt, oldest first — what it tried, which gate it
        // failed, its verdict. Built out by the caller (`attemptDigest`), since it reads the
        // gate-run records and the repo, and this stays a pure function of its arguments.
        // The caller's `retryDigest` cuts the attempt `outcomeBrief` just told to one line
        // (bc-xl7n.386.5, .395.3): its error is quoted once, and its verdict still shown.
        (attempts || '')
      : '';
  // bc-ip8t0.12: what the last rejections were *for*, off the bead's `rejected:` labels.
  // Not only on a retry — a declined plan or a closed pull request reopens a bead whose
  // next window may count as a first attempt. Empty for a bead nobody rejected.
  const rejected = rejectedBrief(bead.labels, { owner });

  // Neither an in-app edit nor a bead held by a human-only approval label ever takes the landing ending,
  // whatever the space says. See lib/editwork.js for why the first is a rule about the
  // *bead* rather than about the repo: this one is a sentence said to a screen, and the
  // whole of its review is Adam looking at what came back. The second is `lawLabel`
  // above, and bc-bmry.8 is what put it here — before that only `edit` did. `hold` is
  // what puts `--review` in the printed command; the same decision is made a second
  // time, independently, inside `beadcause-deliver`, which holds the merge either way.
  const editHold = Boolean(edit);
  const hold = editHold || Boolean(lawLabel);
  const delivery = pr
    ? pr.autoMerge && !hold
      ? landSection(workspace, id, pr, owner)
      : deliverSection(workspace, id, pr, owner, { hold, edit: editHold })
    : closeSection(id);
  // Unconditional, and that is the fix. This used to be `pr ? propose : discovered`,
  // which tied whether a worker could *speak to Adam at all* to whether `gh` could see
  // the repo — so three of his four repos got the old "write it in a comment" ending
  // for a reason that has nothing to do with discovery, questions or contradictions.
  // None of the three needs GitHub: they are `bd` beads, filed through this daemon.
  const discovery = proposeSection(workspace, id, owner, autoEndorse);
  // In ask-first PR mode the session does not close the bead — merging does — so the
  // marker paragraph cannot go on saying "only when the bead really is closed". The
  // three strings say the same thing about three different facts.
  const doneWhen = !pr
    ? 'Write them only when the bead really is closed.'
    : pr.autoMerge && !hold
      ? 'Write them only when the delivery has run and told you what it did — merged, or handed over.'
      : 'Write them only when the pull request is open and the question is filed.';
  // The same distinction again, for the marker itself: what a session can still owe
  // depends entirely on which of the three endings it was given.
  const marker = pr ? (pr.autoMerge && !hold ? LAND_MARKER_STEP : PR_MARKER_STEP) : OWED_MARKER_STEP;
  /**
   * And once more for the prefix this session puts on its own name, which is the same
   * question a third time: is this session the last thing that happens to this work?
   *
   * In the mode with no pull request it is — it closes the bead itself — so `DONE-` is
   * a claim it can make. In both pull-request modes something else finishes the job: the
   * merge queue in lib/mergequeue.js, or Adam tapping merge. A session writing `DONE-`
   * there is claiming a merge it never saw, and that is precisely the failure the prefix
   * exists to make visible — a bead closed over a branch nobody merged. So it writes
   * `QUEUED-`, which is true when it is written, and `markMerged` in lib/retitle.js
   * upgrades the window to `DONE-` from the daemon at the moment the branch lands.
   */
  const finishedPrefix = pr ? 'QUEUED-' : 'DONE-';
  const prefixWhy = pr
    ? ` \`QUEUED-\` rather than \`DONE-\`, because the merge is
   not yours — beadcause renames this window \`DONE-\` itself when the branch lands.`
    : '';
  const opening = batch.length
    ? `epic **${workspace}/${id}** and the ${batch.length} ${plural} under it`
    : siblings.length
      ? `bead **${workspace}/${id}** and the ${siblings.length} ${gPlural} grouped with it`
      : `bead **${workspace}/${id}**`;

  return `You are working ${opening}, opened automatically by the ${workspace}
advocate in beadcause because it came up ready. **${owner} is not at the keyboard** — treat
this as unattended work that they will read the results of later.

> ${bead.title || '(untitled)'}
${beadText(bead)}${repoNote(workspace, repo)}${retry}${rejected}${batchBrief}${groupBrief}${relayBrief}
Start:

${contextStart(workspace, id, remoteSsh, remoteBeadsDir)}
    ${bdOverSsh(remoteSsh, remoteBeadsDir || `~/beads/${workspace}/.beads`, `bd update ${id} --claim`)}

**Unless \`b7e-context\` says it is CLOSED — then do not claim it, and stop.** \`--claim\` sets \`in_progress\`
and would reopen work that already merged. Say in one line what the close reason says
landed, and end the session.

**Then check that no other window is on this bead** — every window claims as the same \`bd\`
actor, so the claim cannot tell one from three. This lists each live window on it,
yours marked \`(you)\`, then every other live window:

    b7e-onbead -w ${workspace} -b ${id} --others

A row with \`no live process\` is a dead tree, not a window. **Another live pid on the bead
means another window is on it now**: say so in a comment, leave your claim on, and stop —
its worktree is not yours. If the live writer is one of the *other* windows (usually
${owner} by hand in a worktree), take its pid and mark the bead as that session's — out of every queue until it exits — then stop:

    ${WORKING_CMD()} -w ${workspace} -b ${id} --pid <its pid>

**If it has one, read this repo's own CLAUDE.md before the first edit and follow it** —
\`b7e-context\` says whether it does. It is where worktrees, the real test command and any deploy are
defined. Without one, the README and docs are the spec, and you still work on a branch,
never on \`main\`.
${lawBrief}${busyBrief}${requirements}${toolset}${edit}${uiBrief(bead)}${affected ? AFFECTED_LINE : ''}
Run whatever this repo calls its tests before you call the work done, and gate on the
exit code rather than on what scrolled past. Where the repo has a gate, run
\`b7e-shipgate --dir <worktree>\` after your last commit: delivery refuses (exit 7) a
code change with no green gate record for HEAD. And notice the surprises as you hit them:
they go in the debrief, before they read as obvious.
${pr ? DEBRIEF_FIRST : ''}${noDiffBrief(id, owner, pr, workspace)}${claim}${delivery}
Then end the session, in this order:

${LEARNED_STEP}

2. **Rename this session with \`${finishedPrefix}\` in front** — \`${projectName(workspace)} - ${id} …\`
   becomes \`${finishedPrefix}${projectName(workspace)} - ${id} …\`, everything after the prefix
   unchanged.${prefixWhy}
${marker}

${doneWhen} None of the endings below earns the rename or the marker — but step 1 is owed
whichever way this session ends.

**If you cannot finish it, do not force it.** There are exactly four honest endings,
and none of them is a failure:

1. **It needs a decision from ${owner}.** Put the question on the bead and hand it to
   them. The \`decision\` block is what makes it answerable from a phone — **write it
   last, with nothing after it, and mark one option \`recommended: true\`**:

       bd update ${id} --append-notes "$(cat <<'EOF'
       What has to be decided, and what each way costs — briefly.

       <a \`\`\`decision block, shaped exactly like the one in the ask further down>
       EOF
       )"
       bd comment ${id} "Blocked on which way to go. See the decision block."
       bd label add ${id} human

   Then stop; do not guess at their intent to keep moving. When they answer, **this same
   session is resumed** in this worktree with the answer as its next turn — so write the
   question, not a handover for a successor.
2. **It is bigger than it looked.** Say so in a comment, with what you learned, and
   leave the bead open. The advocate will bring it back to them.
3. **It is the same job as a bead that already exists.** Record it with the command,
   not with \`bd\` writes of your own — by hand, \`bd dep add\` is
   refused when the original is an epic, and \`bd label add ${id} human\` prevents the close card — then stop:

       ${SUPERSEDE_CMD()} -w ${workspace} -b ${id} --original <the-original> <<'EOF'
       Why these are the same job, and what you checked to be sure.
       EOF

   It writes the \`${SUPERSEDE_PREFIX}<the-original>\` label, the edge and your reason;
   when the original closes, ${owner} gets a one-tap close card.
4. **It is blocked on a bead in a *different* tracker**, which \`bd dep add\` cannot reach.
   Record it with the command (\`--on\` must be workspace-qualified; a bare id is refused),
   then stop:

       ${BLOCK_CMD()} -w ${workspace} -b ${id} --on <other-workspace>/<the-blocker> <<'EOF'
       Why this is blocked, and what you checked to be sure it is really in that tracker.
       EOF

   It writes the \`${BLOCK_PREFIX}<other-workspace>/<the-blocker>\` label, and the sweep
   clears it by itself when the far bead closes.

${discovery}
Name this session "${workSessionName(workspace, id, bead.title)}" and keep the bead id
in the name as you rename it. That id is the only thing that lets the advocate match
this window to the bead it opened it for.
`;
}

/**
 * The bead's own words, in the brief — bc-ip8t0.13.
 *
 * Before this the brief carried only the title, and a worker had to fetch what it was
 * being asked to do. The description and the acceptance are the two parts of the bead
 * that say *what done is*, so they lead the page rather than arriving one tool call in.
 * Quoted, like a plan group's prompt, so a heading in somebody's description cannot
 * restructure the brief around it; capped, because `b7e-context` prints the whole thing
 * anyway and a ten-page description is no reason for a ten-page brief.
 */
const BEAD_TEXT_CAP = 3000;
function quoted(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const cut = t.length > BEAD_TEXT_CAP ? `${t.slice(0, BEAD_TEXT_CAP).trimEnd()}\n… (cut here; \`b7e-context\` prints the rest)` : t;
  return cut
    .split('\n')
    .map((line) => `> ${line}`.trimEnd())
    .join('\n');
}
export function beadText(bead) {
  const what = quoted(bead && bead.description);
  const done = quoted(bead && bead.acceptance_criteria);
  if (!what && !done) return '';
  return `${what ? `\n**What the bead asks:**\n\n${what}\n` : ''}${
    done ? `\n**Done means — its acceptance criteria:**\n\n${done}\n` : `\n**It states no acceptance criteria**, so say in your delivery what you took done to mean.\n`
  }`;
}

/**
 * The digest of earlier attempts a retry brief carries. When `outcomeBrief` already tells
 * the last attempt (bc-xl7n.386.5) — `previous` is the last recorded outcome, and
 * `attemptsFrom` keeps exactly the outcomes `outcomeBrief` can draw, so when that one is
 * drawn it is the digest's final record — the digest cuts it to one line rather than a
 * whole block (bc-xl7n.395.3): `outcomeBrief` has the full last error and the advice, and
 * the line keeps what that lacks — the "do not repeat" mark, the gate's failed suites, the
 * debrief. With that one attempt alone there is nothing earlier, and `outcomeBrief` stands
 * alone; it marks an `approach-wrong` verdict itself.
 */
export function retryDigest(attempts, previous) {
  const all = (attempts || []).filter(Boolean);
  if (!outcomeBrief(previous)) return attemptDigest(all);
  return all.length > 1 ? attemptDigest(all, { lastTold: true }) : '';
}

/**
 * The ui-check pointer, for a bead whose text names `public/` — bc-ip8t0.13 acceptance 5.
 * A guess off the bead's prose, like the claimed-files surface: the cost of a wrong yes is
 * one sentence, and the cost of a wrong no is a UI change shipped without anyone looking.
 */
export function uiBrief(bead) {
  const text = [bead?.title, bead?.description, bead?.acceptance_criteria, bead?.design, ...(bead?.filesBusy?.files || [])]
    .filter(Boolean)
    .join('\n');
  if (!/(^|[^\w/])public\//.test(text)) return '';
  return `
**This bead touches \`public/\`, so look at what you changed before you deliver it.** The
\`ui-check\` skill serves this worktree and measures a page at phone widths in both themes;
a change to a page that nobody looked at is a guess about what it shows.
`;
}

/**
 * The one step in the ending that is for the *next* agent rather than for a person.
 *
 * Everything else a session does on its way out — the `QUEUED-`/`DONE-` prefix, the
 * marker line — is written for Adam scrolling a wall of windows hours later. Nothing was
 * written for whoever opens these files next, and this is the last moment anything could
 * be: the
 * doneFile is written, the shell exits, iTerm closes the window, and every surprise this
 * session paid for goes with it. lib/memory.js is the store that outlives it; this is
 * the only sentence that tells a worker to use it at the one moment it knows the most.
 *
 * Five things in here are decisions rather than wording:
 *
 * - **It is step 1, not step 3.** Not because it matters most, but because the marker
 *   has to be the last line of the *final message* with nothing after it, and a write
 *   is a tool call. A session obeying "write notes" and "put the marker last" in the
 *   other order puts its marker in the middle and the whole point of a greppable line
 *   is gone. The step says so outright rather than relying on the numbering.
 * - **Silence is the expected answer for two of the three stores**, phrased the way
 *   `amendment.reflectionPrompt` phrases the same problem, and for the same reason: the
 *   failure mode is a paragraph of "worked on lib/foo.js" every single run, at which
 *   point the store is noise and nobody opens it. So the bar is stated as a bar — would
 *   it have saved *you* an hour when you started — and "nothing" is given as the ordinary
 *   outcome, not a cop-out.
 * - **And it is emphatically not the expected answer for the third.** A debrief is a
 *   report on this run rather than a lesson for every run, so the argument above does not
 *   reach it: there is no store to fill with noise, because a bead's archive holds one
 *   file per session and a session that says nothing simply has none. Left under the same
 *   "most runs write nothing" sentence the new store would have inherited a bar written
 *   for the other two and been used by nobody — which is the shape of bc-sgu4, where the
 *   chat session read the store constantly and in three days wrote to it not once. So the two
 *   halves are split into two paragraphs with opposite instructions, and the debrief goes
 *   first.
 * - **All three stores are named, with the questions that choose between them.** Named,
 *   not explained: the full text is `memoryBrief` in lib/memory.js, and `launch` puts it
 *   in this session's system prompt. There is one copy of that on purpose, and a brief
 *   that restated it would be the copy that drifts.
 * - **It is owed on every ending, including the ones that hand the work back.** A run
 *   that discovered the bead was bigger than it looked is often the run that learned the
 *   most, and gating this on a closed bead would lose exactly those. For the debrief that
 *   is stronger still: an unfinished bead is the case where the next session is a
 *   certainty rather than a possibility, and the report is the only account of why the
 *   work is still open.
 *
 * The existing line holds and is restated: anything with a work item attached is a bead,
 * not a note. This is not a second tracker — and a debrief is not one either, which is
 * worth saying because it is the one of the three that could be mistaken for one. It
 * records what a run *did*; what a run decided somebody should *do* is a bead, filed.
 */
/**
 * The debrief, asked for *before* the delivery rather than after it — bc-u1ltu.7.
 *
 * `LEARNED_STEP` below sits after `${delivery}` because it has to precede the marker, and
 * for the notes and memories that is harmless. For the debrief it was not. The delivery
 * opens the pull request, the merge queue picks it up within the minute, and the merge
 * advocate's first move is `beadcause-memory debriefs <bead>` — so it read the report
 * before the worker had written it. Measured on 2026-09-30 over this repo's merge-advocate
 * reads: 75 misses, and 59 of them are beads whose debrief exists, stamped minutes after
 * the read that missed it. The handoff that filed this guessed `archiveSession` was
 * consuming the staged ref first; it was not — `readDebriefs` reads the staging ref too,
 * and only one miss had a report written before the read.
 *
 * Only in the two pull-request modes. With no pull request the session closes the bead
 * itself and nothing is waiting to read the report, so the closing step alone is right.
 */
const DEBRIEF_FIRST = `
**Write your debrief before you run the delivery command, not after it.** Whatever picks
the pull request up reads this bead's debriefs first. So run
\`beadcause-memory debrief "<what happened>"\` first; step 1 at the end says what belongs
in it.
`;

const LEARNED_STEP = `1. **Leave a report on this run** — as tool calls, **before** your final message: the
   marker is its last line and nothing can follow it. Owed whichever way this session
   ends; a run that hands the work back is the one whose report matters most.

   - **\`beadcause-memory debrief "<what happened>"\` — this one you should almost always
     write.** What you hit, what you ruled out and why, which file was the real one, what
     already passes, where you stopped. It is what the next session at this bead reads
     first. It does not have to still be true next week. If you wrote it before
     delivering, it is done.
   - **\`beadcause-memory note\` (true of this codebase) or \`beadcause-memory remember\`
     (would still be true in another repo next week) — most runs should write
     neither, which is the expected answer.** Only for what would have saved you an hour had it
     been there when you started.

   Anything with a work item attached is a bead, not any of the three.`;

/**
 * The last line, when the session is the one that could have landed its own work.
 *
 * Four verbs, and the session works out which of them still apply — it is the only
 * party that can. The daemon knows the repo but not what this session touched, and it
 * would have to guess at the deploy: whether a repo has one at all, and what it is,
 * lives in that repo's CLAUDE.md and nowhere beadcause can read.
 *
 * The checks are deliberately three git commands and one question about the diff,
 * rather than anything beadcause defines. Nothing parses this line — one grep across
 * `lib bin public scripts test README.md docs` finds the phrase in this file only — so it
 * is prose for a human reading a wall of windows, and the cost of a session getting a
 * verb wrong is that he reads a slightly wrong sentence, not that a tool misfires.
 */
const OWED_MARKER_STEP = `3. **Make the last line of your final message a marker naming what is still owed**,
   on its own, with nothing after it. You are the only one who can work that out —
   you are the one who knows what you touched:

       ** BEAD WORK DONE ** CAN BE MERGED, PUSHED, DEPLOYED **

   \`** BEAD WORK DONE **\` never changes. After it comes \`CAN BE \` and every step the
   work has not been through yet, in this order, comma-separated:

   - **MERGED** — \`git log main..HEAD\` is not empty: your commits are on a branch and
     not in \`main\`.
   - **PUSHED** — what is here is not on \`origin\`: \`git log origin/main..main\` is not
     empty, or would not be once that merge happens.
   - **DEPLOYED** — the repo (its CLAUDE.md or docs) describes a deploy — a daemon restart, a
     \`fly deploy\`, a script — and you did not run it.
   - **REBUILT** — this repo builds an artefact from source you changed (an APK, an
     installer, a bundle) and your diff touched that source, so what is installed is
     now stale.

   Only when none of them apply — everything committed, merged, pushed, deployed —
   write the one line that means there is nothing left at all:

       ** BEAD WORK DONE ** CAN BE CLOSED **

   **Name them; do not do them.** Merging, pushing and deploying are Adam's. Several
   sessions run on this laptop at once, and one that merges its own work races the
   others and hands him the conflict hours later, in a repo he had not been reading.
   Saying what is owed is the whole of the job here.`;

/**
 * The same line for a session that landed its own work: two verbs, not four.
 *
 * MERGED and PUSHED are gone from the ladder because the delivery did both, and a
 * session claiming to owe them would be describing work that is already on `origin`.
 * What survives is the half of the ship that beadcause deliberately did not take on —
 * the deploy and the rebuild — plus one verb the four never had:
 *
 * **REVIEWED**, for the delivery that did not merge. That is the one case where the
 * work is pushed and open and *not* in main, and it needs a word of its own: the two
 * verbs above it would both be false, and `CAN BE CLOSED` would be a session telling a
 * `/resume` list that finished work is live when it is sitting in a pull request.
 */
const LAND_MARKER_STEP = `3. **Make the last line of your final message a marker naming what is still owed**,
   on its own, with nothing after it:

       ** BEAD WORK DONE ** CAN BE DEPLOYED, REBUILT **

   \`** BEAD WORK DONE **\` never changes; after \`CAN BE \` comes every step the work has
   not been through. **MERGED and PUSHED are never on this list** — delivering did both:

   - **DEPLOYED** — the repo describes a deploy (a daemon restart, a \`fly deploy\`, a
     script) and you did not run it. Deploying is not yours.
   - **REBUILT** — your diff touched the source of a built artefact (an APK, an
     installer, a bundle), so what is installed is now stale.
   - **REVIEWED** — the delivery did *not* merge: it printed a question id rather than
     \`queued\`. Then it is the only word that applies.

   Pass the same words to the delivery as \`--owed\`. When none apply:

       ** BEAD WORK DONE ** CAN BE CLOSED **`;

/**
 * The same line in ask-first PR mode, where there is exactly one thing a session can owe.
 *
 * It cannot owe a merge, a push or a deploy: `deliverSection` forbids all three, the
 * delivery command has already pushed the branch, and the merge is Adam answering the
 * question. So the ladder above would have nothing true to say here, and its first
 * three words would each describe something he has not agreed to.
 */
const PR_MARKER_STEP = `3. **Make the last line of your final message this, on its own, with nothing after
   it:**

       ** BEAD WORK DONE ** CAN BE REVIEWED **

   Not MERGED, not PUSHED, not DEPLOYED — none of those are yours here. Delivering
   pushed the branch, opened the pull request and filed the question that carries it
   to Adam; what is outstanding after all of that is his answer, and a line claiming
   any of the other three would be describing work he has not agreed to yet.`;

/**
 * How a session finishes when the repo has no GitHub remote: the old ending, kept.
 *
 * Not every workspace is a repo, and not every repo has a remote — the personal
 * scratch trackers under `~/beads/` mostly don't. Making the PR ending mandatory
 * would mean one unremoted repo breaks the advocate for all of them, so this is
 * what a session is told when there is nowhere to open a pull request.
 */
const closeSection = (id) => `
**When it is done:**

    bd close ${id} --reason "<one line: what you actually did>"
`;

/**
 * The gap bc-khoe.30.8 is about: a bead whose whole deliverable already happened as a
 * tracker write, in a repo where the ordinary ending goes through a pull request.
 *
 * bc-khoe.30.1 is the worked example. Its entire fix was one \`bd update --description\`,
 * finished in about ten minutes — and the rest of that session's window went on working
 * out how it was allowed to *end*, because none of the wording below fit: the work was
 * not blocked, not bigger than it looked, and not a duplicate, and \`bin/deliver.js\`
 * refuses a branch with no commits (its own doc comment says so), so there was no pull
 * request and nothing to park the bead behind. \`lib/owed.js\` is explicit that an
 * unblocked, open work bead is one the advocate opens a second session onto — so
 * commenting "done" and stopping would have bought a second window on work already
 * finished.
 *
 * The session found its own way there: ending 1 below already covers this, because "does
 * this bead need a decision from Adam" is true here too — the decision is just "close
 * it" rather than "which way should I go". What was missing was not a mechanism, it was
 * this paragraph, naming the case *before* a session spends its own time re-deriving that
 * ending 1 applies. Closing the bead outright was considered and rejected: this repo's
 * whole ending ladder rests on "closing a bead is not a worker's call" (see
 * \`deliverSection\`, \`landSection\`, and every comment in lib/superseded.js), and a
 * no-diff session is not a principled exception to that — \`closeSection\` right above
 * already *is* the exception, for the one case where it is warranted: a repo with no
 * GitHub remote, where there was never a pull request for anything to wait on.
 *
 * Gated on \`pr\` — only rendered in the two modes where \`bin/deliver.js\` is the ordinary
 * ending and its no-commits refusal is a real thing a session could run into. A session in
 * \`closeSection\`'s mode already has a same-length ending for a no-diff finish (the exact
 * command above, whatever it did), so adding this there would be a paragraph solving a
 * problem that mode does not have.
 *
 * The decision block is written out in full, not just referenced, because a template
 * localized to this exact question is the whole point: bc-khoe.30.1 also came within one
 * write of shipping an option that *closed the bead while asking for another pass* on it —
 * \`lib/decision.js\` defaults an option with no \`closes:\` to \`closes: true\`, and the
 * general \`askTemplate\` a session would otherwise reach for does not show the field at
 * all. So the non-closing option below sets \`closes: false\` explicitly, in place, rather
 * than leaving a session to discover that rule the same way bc-khoe.30.1 nearly didn't.
 */
function noDiffBrief(id, owner, pr, workspace) {
  if (!pr) return '';
  return `
**If the whole of what you did was a tracker write — a \`bd update\`, a comment, a label —
and there is no code to commit, skip the delivery below.** \`bin/deliver.js\` refuses a
branch with no commits, and inventing one would be work done for the tool. Ask ${owner} to
agree it is finished instead (ending 1, ready-made):

    ${RECARD_CMD()} -w ${workspace} -b ${id} --reason "tracker write was the whole fix" <<'DECISION'
    The change this bead asked for is already made, as a tracker write; there is no code to commit.

    \`\`\`decision
    question: Close ${id} — is the tracker write above the whole of the fix?
    options:
      - id: close
        label: Close it
        hint: Nothing else is coming from this bead
        response: "Confirmed — closing ${id}."
        recommended: true
      - id: reopen
        label: Not finished — send it back
        hint: Leaves the bead open for another session, with what is still missing
        response: "Not finished — <say what is still missing>."
        closes: false
    \`\`\`
    DECISION
    bd comment ${id} "Whole deliverable was a tracker write; nothing for deliver.js to push. Decision card asks to close."
    bd label add ${id} human

Do not close it yourself: the close is ${owner}'s, and the \`human\` label keeps it out of
every queue while the card waits.

**If you wrote nothing at all — the deliverable was already true when you arrived — mark
it verified instead**, with the evidence; the advocate closes it from that:

    ${VERIFIED_DONE_CMD()} -w ${workspace} -b ${id} <<'EOF'
    The command you ran and what it printed — enough that someone who was not here can see the
    deliverable is already true.
    EOF

Then stop: do not file a bead to give yourself something to push.

**If the work needs a machine this is not** — the Mac's signed-in Chrome/Gemini profile,
PIL or numpy, ffmpeg, the media vault — do not attempt it, and do not use \`human\` or
\`interactive-only\`. Label the host that can do it, and stop:

    bd label add ${id} host:mac
    bd comment ${id} "Host-bound: needs <what> which this machine lacks. Labelled host:mac."

**If the permission classifier refuses the edit this bead asks for twice, do not work
around it** — the same refusal waits for every unattended window after yours:

    bd label add ${id} interactive-only
    bd comment ${id} "Classifier refused <the edit>. Needs an interactive session to apply it."
    bd label add ${id} human
`;
}

/**
 * How to write the thing on stdin — said once, used by both endings.
 *
 * The two `deliverSection`s below are the same instruction under two different merge
 * policies, and the description is the half that is identical in both: whoever merges it,
 * a human reads this before they do. It was one parenthesis — *"two or three paragraphs:
 * what changed, why, and anything you are unsure of"* — which is the right shape and says
 * nothing about the two ways these come out badly.
 *
 * **The first sentence gets spent on the title.** A session writes the bead's title as
 * its opening line out of habit, and the pull request's own title is already that
 * sentence, so the paragraph that should have said what this does says it twice.
 * lib/prtext.js takes the repeat back off, which fixes the rendering and cannot recover
 * the sentence that was not written.
 *
 * **And a summary is written from memory.** It is composed by an agent that has been
 * editing for an hour, describing what it believes it did — which is exactly the
 * reconciliation the create-pr skill in `agent-context` asks for and the reason it asks:
 * the failure it is aimed at is a description claiming a file that never got committed,
 * and no amount of care about the prose finds that one. `git diff --name-only` does, in
 * one command, before anything is pushed.
 */
const SUMMARY_ASK = (base, owner) => `
**Write the description for somebody who was not here:** its first sentence is what
${owner} sees on a card, so lead with what changed and why, not the title again. \`--tests\` is what you ran and what
it said, not a promise that you ran it (where the gate ran, \`--tests\` is built from its record). **Check the prose against the diff** —
\`git diff ${base}...HEAD --name-only\` — because the commonest mistake is naming a file
that never got committed.`;

/**
 * How a session finishes when its work goes on the merge queue — the ordinary ending.
 *
 * This brief has said three different things, and the differences are the history of who
 * is allowed to merge. It said *merge into main yourself*, until five sessions a day
 * raced each other into a local `main`. It said *open a pull request and wait for Adam*,
 * until every bead finished at three in the morning sat unmerged until breakfast. Then it
 * said *land it yourself, through the pull request* — which fixed the waiting and left the
 * agent that wrote the code as the thing deciding the code was done.
 *
 * bc-r941 is the fourth, and it takes the merge away without giving the wait back. The
 * work goes to a queue in the daemon (lib/mergequeue.js) that downmerges, judges the
 * checks against what `main` is already failing, merges, and closes both beads. The
 * session's last act is `beadcause-deliver`, exactly as before; what changed is what the
 * command does after it has pushed.
 *
 * Four things the brief has to get across, and the last two are the ones a session gets
 * wrong if they are left out:
 *
 * - **The command still does everything.** Push, pull request, merge-bead, dependency.
 *   A session that also files something, or waits, has done nothing slowly.
 * - **It prints `queued`, not `landed`.** A session told to expect a merge reads `queued`
 *   as something having gone wrong and starts investigating a queue that is working.
 * - **Not merging is not a failure to fix.** The queue is between it and `main` on
 *   purpose. Re-running CI, rebasing, or "just merging this one because it is trivial"
 *   are all the same mistake, and the last one is the one that sounds reasonable at 3am.
 * - **It cannot close its own bead, and should not try.** The dependency makes the close
 *   gate refuse it. A session that tries and reports the refusal as an error has spent a
 *   turn discovering a guarantee.
 *
 * The downmerge instruction that used to be here is **gone**, and its removal is
 * deliberate rather than an omission: it asked the session to `git merge origin/main`
 * before delivering, which was unverifiable after the fact and stale again by the time
 * GitHub saw it. The queue does it against the base as it stands at the moment of the
 * merge, which is the only moment the answer is true.
 */
function landSection(workspace, id, pr, owner) {
  // The one sentence in the brief that is a promise about what happens after the command
  // returns, and it only exists where the answer is "nothing you need to do". `--owed` is
  // free text and its example names a deploy, so in a repo whose merges ship themselves a
  // session fills it in dutifully and sends Adam a notification about a tap that is not
  // his to make.
  const ships = pr.autoShip
    ? `

**And the merge ships itself here** — this repo's merges run its own deploy, so there is
usually nothing to put in \`--owed\`: drop the flag rather than declaring a deploy that is
not ${owner}'s to run.`
    : '';
  // Where a space asks for an approving review, the queue reaches the same wall the
  // worker used to and files the same card. Said here so that a session in such a repo
  // does not read a card in the inbox as its own delivery having gone wrong.
  const approval = pr.requireApproval
    ? `

**This repo waits for an approving review before anything merges**, so the queue stops at
green checks and hands ${owner} a card where **Merge** *is* the approval. That is the
ordinary ending, not a fault, and not yours to chase.`
    : '';
  // bc-ip8t0.2. This paragraph used to be unconditional, and in every workspace with
  // `reviewRequired` off it was a promise nothing kept: the queue's review gate
  // (`reviewGated`, lib/reviewgate.js) does not apply there, no ReviewAdvocate window is
  // ever opened (lib/server.js `openReview` is only reached from a gated pull request),
  // and green checks alone merge the branch. A worker told a reviewer will read its diff
  // writes for that reviewer and leans on it; one told the truth knows its own tests are
  // the last look the change gets. The other two conditions of `reviewGated` are about
  // the pull request rather than the workspace — a worker delivery always has a bead, and
  // Adam admitting it with /merge happens after this brief — so the workspace switch is
  // the whole of what a brief can know.
  const review = pr.reviewRequired
    ? `

**Something reads the diff before the queue merges it.** The ReviewAdvocate — another agent, not ${owner} — reads what you delivered, the description before the diff, and if it leaves comments
a window is opened again on ${id}, on this same branch, with them in its brief. Each
comment is answered \`changed\`, \`clarify\` or \`declined\`; whether it is settled is the
reviewer's finding, never the worker's claim. None of that is this session's problem:
\`queued\` is still the end of it.`
    : `

**Nothing reviews the diff here before it merges.** Review is switched off for this
workspace. ${
        pr.requireApproval
          ? `The queue waits for ${owner}'s approval, and the description is what it is
given from, so write it as the review nobody else will do.`
          : `The queue merges it on green checks
alone, so your tests and your \`--tests\` line are the last look this change
gets before it is on \`${pr.base}\`. Say plainly anything you are not sure of.`
      }`;
  return `
**When it is done, you deliver it — and something else merges it.** Commit everything on
your branch with \`b7e-commit\`, the message in a quoted heredoc (never \`echo\` or \`-m\`):

    b7e-commit -w ${workspace} -b ${id} <<'EOF'
    <subject, no bead id (b7e-commit adds it), then what and why>
    EOF

Then:

    ${pr.deliver} -w ${workspace} -b ${id} \\
        --tests "<how you ran them and what happened>" \\
        --owed "<what is still owed after the merge — or drop the flag>" <<'EOF'
    <two or three paragraphs: what changed, why, and anything you are unsure of>
    EOF

That pushes the branch, opens (or reuses) the pull request and puts it on the
**merge queue** — a bead of its own, which ${id} is then made to depend on.
It prints \`queued #<n> <url> <merge-bead>\`. \`--risk "…"\` and \`--left "…"\` go on the pull request
too. **\`--review\`** skips the queue and asks ${owner} instead — for a migration, a
permissions change, or a wide diff you are genuinely unsure of; it costs them a decision.
${SUMMARY_ASK(pr.base, owner)}${approval}${ships}${review}

**The queue is what merges, and it is not you.** It brings \`${pr.base}\` in, waits for the
checks, merges, and closes ${id} and the merge-bead together — it sees every open branch,
and you see one. **Never merge or push \`${pr.base}\` yourself** — not \`git merge\`, not a
push to \`${pr.base}\`, not \`gh pr merge\`, not once. Local merges race each other. The queue does not race.
**Do not close ${id} yourself** either: the close gate refuses a bead with an open blocker,
by design.

**\`queued\` is the good ending. There is nothing after it.** Do not wait for the merge,
do not re-run CI, do not rebase, do not check back. If the queue cannot merge it, it
says so on ${id} and in ${owner}'s inbox.
`;
}

/**
 * How a session finishes when there *is* somewhere to open a pull request and the
 * merge is Adam's — auto-merge off for this workspace's space.
 *
 * Three rules, and the first is the one that matters:
 *
 * 1. **You do not merge.** Not into main, not locally, not "just this once because
 *    it is trivial". Several sessions run at once on this laptop; when each of them
 *    merged its own work the merges raced, and every conflict that came of it landed
 *    on Adam anyway — in the worst possible form, hours later, in a repo he had not
 *    been reading. The branch is the deliverable and the merge is his tap.
 * 2. **Deliver with the command, not by hand.** `beadcause-deliver` pushes, opens or
 *    reuses the PR, files the question carrying its link, and parks this bead behind
 *    that question so nothing opens a second session on work already in review. A
 *    session doing those four things by hand will get three of them right.
 * 3. **The bead is not yours to close.** Merging closes it, because merging is what
 *    makes the work true. A session that closes its own bead here has told the
 *    tracker something that has not happened yet.
 *
 * `hold` is the second way a session arrives here: not because the space asks for a tap
 * on everything, but because *this bead* may not be landed by the thing that wrote it —
 * an in-app edit (lib/editwork.js), or a human-only approval label (lib/approval.js,
 * bc-bmry.8). It changes the opening sentence, because a bead-shaped reason and a
 * repo-shaped reason want different sentences, and it puts `--review` in the printed
 * command, which is the session agreeing with a decision `beadcause-deliver` makes
 * again on its own — redundantly for a law-held bead, which holds either way, but
 * harmlessly so.
 *
 * `edit` narrows which bead-shaped sentence: an in-app edit gets its own, because the
 * lawBrief paragraph above already explained the human-only-label case in full and
 * repeating "this one is an in-app edit" over a bead that is not one would flatly
 * contradict what the session just read.
 */
function deliverSection(workspace, id, pr, owner, { hold = false, edit = false } = {}) {
  // Three different reasons for the same ending, and the session should know which it is
  // in. Auto-merge off is a fact about the repo — every delivery here is a question, and
  // this one is not special. The hold is a fact about *this bead*: the space would have
  // let the session land its own work, and it may not land this. A session told the first
  // when the second is true reads a whole class of work as ordinary.
  const why = edit
    ? `This one is an **in-app edit**, and an in-app edit is merged by the person who asked for
it. ${owner} said it to a screen; the whole of the review is him looking at what came back.
Nothing filed from inside the app reaches \`${pr.base}\` without him approving it, whatever
the rest of this page says about landing your own work. You`
    : hold
      ? `The paragraph above already said why this one is held. It is not merged until ${owner}
answers the question in their inbox. You`
      : `This repo lands work through pull requests that ${owner} approves from their phone. You`;
  return `
**When it is done, you do not merge it — you deliver it.**

${why}
have no business merging into \`${pr.base}\`. Commit everything on your branch with \`b7e-commit\`,
the message on stdin as a quoted heredoc — never through \`echo\` or \`-m\`:

    b7e-commit -w ${workspace} -b ${id} <<'EOF'
    <subject, no bead id (b7e-commit adds it), then what and why>
    EOF

Then run exactly this:

    ${pr.deliver} -w ${workspace} -b ${id} \\
        --tests "<how you ran them and what happened>"${hold ? ' --review' : ''} <<'EOF'
    <two or three paragraphs: what changed, why, and anything you are unsure of>
    EOF

That pushes the branch, opens (or updates) the pull request, and files the question that
carries it to ${owner}; it prints the question id and the PR url. \`--risk "…"\` and
\`--left "…"\` go on the pull request too.
${SUMMARY_ASK(pr.base, owner)}

**Do not close ${id}.** Merging closes it, and merging is theirs. What can come back:

- **Changes requested** — the next session pushes to **the same branch** and delivers
  again. If that branch is checked out in an older worktree, merge it into your own
  branch and deliver with \`--branch <that branch>\`.
- **Declined** — the branch is abandoned and the bead returns for a fresh start; read
  *This approach was declined* on the bead before writing anything.
- **Nothing yet** — not yours to chase; this session is finished either way.
`;
}

/**
 * The three things a worker can owe a human, and the three different acts they are.
 *
 * The ending this replaced said "write it in a comment under `## Discovered`", and that
 * comment was invisible until the repo's advocate ran out of ready work and surveyed
 * the comments, which on a repo with a queue is never — so a discovery arrived a
 * fortnight after the context that made it obvious had gone, or it arrived not at all.
 *
 * It is now every worker's ending, not just the ones on a repo `gh` happened to be
 * able to see. This used to be reached only when `prMode` resolved, which coupled it
 * to a GitHub login it has nothing to do with: on three of Adam's four repos the
 * active `gh` account could not see the repo, so every worker there was told to write
 * a comment instead. All three channels below are `bd` beads filed through this
 * daemon; none of them touches GitHub.
 *
 * - **Discovery** — "there is more work here". The worker **creates the bead**, with
 *   `beadcause-file`, and carries on. This is the half that inverted: the bead used to
 *   be a proposal that existed only once a button was pressed, so a session that found
 *   a bug at 02:00 had to choose between dropping it and parking on a tap. It now
 *   exists immediately and arrives `unendorsed`, which means *nothing may be worked on
 *   it* — not queued by an advocate, not launchable by anything (lib/endorse.js). The
 *   review did not go away; it moved to the other side of the filing, where it costs
 *   Adam a tap rather than costing the finder its context. Say all three of those
 *   things to the worker, because a session told "file it yourself" and nothing else
 *   will either not dare or file P0s.
 * - **A question** — "I need a fact only you have". `beadcause-ask` with `--blocks`,
 *   so the bead goes blocked rather than open, and comes back to `bd ready` by itself
 *   the moment it is answered. Without this a session had two moves, and both were
 *   bad: guess, or fail quietly and let the next attempt guess. The bead that proved
 *   it was `sp-b5r` — the real blocker of a go-live, refused twice by two sessions,
 *   carrying no `human` label, so nothing ever put it in front of anyone.
 * - **A contradiction** — "two things disagree and it is not mine to settle". This one
 *   is still a *proposal*, deliberately: `--kind conflict` files a question and parks
 *   the work bead behind it, because the thing owed is an answer rather than a bead,
 *   and the session is stopped until it arrives. A session that picks one is how an
 *   unattended queue quietly does the wrong thing for a week.
 *
 * The command is named rather than the act described, and it is `beadcause-file` and
 * not `bd create`: the marker, the provenance label and the `discovered-from` edge are
 * what make an agent-filed bead safe to have created, and only that command stamps all
 * three (lib/filing.js).
 *
 * **`autoEndorse` rewrites the discovery paragraph, and it has to.** A space may file
 * without the hold (lib/spaces.js), and in that space every clause here about a tap is
 * false: the bead is ready work the moment it exists and an advocate may open a window on
 * it within the minute. This is the same trap `prMode` documents for `autoMerge` — the
 * brief is a promise about what a command will do, and a worker told "nothing will be
 * worked on it" that then watches a session start on what it filed has been lied to by
 * this file. So both versions are written here, from the same resolver `bin/file.js`
 * calls, and the one sentence that survives either way is the one that matters most to
 * the session reading it: it is not yours, carry on with the bead you have.
 */
function proposeSection(workspace, id, owner, autoEndorse = false) {
  const filed = autoEndorse
    ? `That creates the bead for real and prints its id. **It arrives endorsed** (auto-endorsement
is on here), so it is ready work at once and what you write is the whole case for it.`
    : `That creates the bead for real and prints its id. It arrives marked \`unendorsed\`, with an edge back to ${id}:
nothing works it until ${owner} endorses it from their phone, so it costs them a tap.`;
  return `
**Found more work while doing this? File the bead the moment you find it**, then
**carry straight on with ${id}** — do not wait for an answer, and do not work the bead you just filed:

    ${FILE_CMD()} -w ${workspace} --from ${id} <<'EOF'
    - title: <one line>
      type: task
      priority: 2
      complexity: medium    # low | medium | high — how hard it is, not how much it matters
      description: |
        What needs doing and why.
      acceptance: How we would know it is done.
      rationale: How you found it, while working ${id}.
    EOF

${filed} Priority is capped at P2; say in \`rationale\` if you think it is worse.
\`complexity\` picks the model — \`low\`/\`medium\` cheap, \`high\` or none expensive; rate
it higher if it looks like a bead that ran out of room (\`bd list --label ctx:over\`).

**Need a fact or a choice only ${owner} has? Ask for it — do not guess or give up:**

    ${ASK_CMD()} -w ${workspace} -t '<the question, in one line>' --blocks ${id} <<'EOF'
    What you need, and why you cannot proceed without it.

    What you already tried or looked at, so they are not asked to repeat your work.

${askTemplate('    ')}
    EOF

**End it with that block, every time** — it becomes buttons on their phone, so nothing
goes after it. **One option carries \`recommended: true\`**; each \`response\` is a full
sentence, because the next session acts on it. **One question per bead.** For a pure fact (a password, a
number) pass \`--no-options\` instead of inventing choices. \`--blocks ${id}\` parks this bead
until they answer; then say in a comment on ${id} what you did get done, and stop.

**If two things genuinely disagree, stop and ask — do not pick one.** Your brief against
this repo's docs, a bead against what the code does, two beads that cannot both be right:

    ${PROPOSE_CMD()} -w ${workspace} --from ${id} --kind conflict <<'EOF'
    - title: <the decision that has to be made>
      type: decision
      priority: 1
      description: |
        What disagrees with what, and what each way would cost.
      rationale: Hit while working ${id}; it is stopped until this is settled.
    EOF

That parks ${id} behind the question. Then stop.
`;
}

const projectName = (workspace) => workspace.charAt(0).toUpperCase() + workspace.slice(1);

/**
 * The name a work window carries from its first instant — bc-tnd4y.6.
 *
 * One function for both places that say it: the brief's "Name this session …" line, and
 * the `--name` flag `openWorkSession` puts on `claude`'s own command line. Before the flag,
 * a worker kept Claude Code's directory-derived default (`beadcause-ee`) until the model
 * got round to running rename-session.sh, if it ever did, so `/api/live-sessions` read
 * `bead: null` and the tray showed the default — and lib/claude.js `liveProcessLines` had
 * to fall back to reading the brief off argv to see the window at all (bc-xl7n.114).
 * `--name` writes the session record with this name and `nameSource: "user"` before the
 * first turn, so the name is a fact of the launch rather than something the session does.
 *
 * Kept byte-for-byte what the brief always said, so the model's own rename (which the
 * brief still asks for, and which a resumed or older window still depends on) lands on
 * the same string rather than a near-miss of it.
 */
export const workSessionName = (workspace, id, title) =>
  `${projectName(workspace)} - ${id} ${String(title || '').slice(0, 40)}`;

/** Tab titles go through AppleScript and a window title bar; keep them boring. */
const safeTitle = (s) =>
  String(s || '')
    .replace(/[^\w .,:/'()&-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

/**
 * What the iTerm tab is called — and the one place the repo goes into it.
 *
 * The order is the argument. The bead id first, because that is what a person scanning
 * a workspace's window full of tabs is looking for; **the repo second, ahead of the bead's own title**, because the title is
 * what `safeTitle`'s sixty-character clamp eats first — and a window opened in
 * `atrium-service` has to still say so when the bead is called "Paging drops the last
 * page of results under sustained load". With N checkouts behind one workspace name,
 * that word is the only thing on the title bar that says where the session landed.
 *
 * `repo` is null for every single-repo workspace and the title is then exactly what it
 * was. Note `safeTitle` strips ` · ` and the marks to spaces — they are here for the
 * shape of the string, and the words are what survives.
 */
export function windowTitle(mark, id, repo, title, fallback = '') {
  const bits = [id, repo?.name, title || fallback].filter(Boolean);
  return safeTitle(`${mark ? `${mark} ` : ''}${bits.join(' · ')}`);
}

/**
 * Open an iTerm2 window running `claude` on this question.
 *
 * The prompt goes via a temp file the shell reads and deletes, so a multi-line
 * markdown brief never has to survive being typed through AppleScript into a shell
 * as a quoted argument.
 *
 * `bead` is the row `POST /api/session` has already read, and it is here for one
 * reason: in a workspace with an approved repo list it is what decides which checkout
 * this window comes up in. Given none — an older caller, a bead the tracker no longer
 * has — the workspace's default repo answers, exactly as it did before.
 */
export async function openSession(cfg, workspace, id, title, bead = null) {
  const { dir, repo } = resolveSessionRepo(cfg, workspace, bead);
  const opened = await launch(
    cfg,
    dir,
    promptFor(workspace.name, id, title, repo),
    windowTitle('', id, repo, title, workspace.name),
    // `chat`: the *Open a session* button. Adam tapped it because he intends to be in that
    // window, and it has no done file for the same reason: the brief tells it to discuss
    // the bead with him rather than work it unattended. It used to be exempt from closing
    // altogether. Now it closes once it has been quiet for `parkHandIdleMinutes`, because
    // he resumes these by session id rather than reading them in place (bc-pszow).
    { kind: 'chat', bead: id, workspace: workspace.name }
  );
  return { ...opened, repo: repoSummary(repo) };
}

/**
 * The brief for the successor a **handoff** opens.
 *
 * A handoff is not a question and it is not an epic, and that is the whole reason this
 * exists rather than reusing one of the two briefs already here:
 *
 *   - `promptFor` — what `POST /api/session` sends — says *"don't answer it on my behalf,
 *     tell me what you think and we'll decide together"*, and ends by telling the session
 *     to `bd close` the bead with `--reason "Answered in a Claude session"`. A successor
 *     briefed that way discusses the handoff and closes it as answered instead of doing
 *     the work it describes. That is worse than a refusal, because it looks like it
 *     worked.
 *   - `effortAdvocatePrompt` — what `POST /api/bead/advocate` sends — is about shepherding a
 *     epic and its children, and its door refuses a handoff outright anyway: `/handoff`
 *     files them `--type=task --priority=1` and never claims them, and `wantsAdvocate`
 *     needs a root carrying an `owner:` label. Every handoff there has ever been would 409.
 *
 * So the words here are the ones `bin/open-handoff` has been putting on the
 * command line all along, which is the point: this door and the iTerm fallback behind it
 * have to brief a successor identically, or which path opened it changes what it does.
 * The one difference is shape — this arrives through a markdown file `launch` writes, so
 * it can be indented command blocks rather than one quoted argument.
 *
 * The `--json | jq` form is spelled out for the same reason the skill spells it out: bare
 * `bd show` pretty-prints the description, stripping backticks, unwrapping fenced blocks
 * and hard-wrapping at ~76 columns. A handoff exists to hand over exact paths and exact
 * commands, and that is precisely what the pretty printer eats.
 *
 * A pure function of its arguments, like `workPromptFor` and `effortAdvocatePrompt`, so a
 * test can assert every branch of it with no tracker, no checkout and no window.
 */
export function handoffPromptFor(workspace, id, repo = null) {
  return `Read handoff **${workspace}/${id}** and continue it. Run:

    bd show ${id} --json | jq -r '.[0].description'

Then claim it — for this session, not just for your user:

    node ${CLAIM_BIN} ${id}

If that exits 3, another live session is already working this handoff: **stop**. Do not
do the work here as well; say which session has it, and end the turn. (A bare
\`bd update --claim\` cannot tell two of Adam's sessions apart, which is how one handoff
was once built twice. bc-3jzrd.)
${repoNote(workspace, repo)}
Then continue from that handoff's "## Next action". Do not re-derive context that
the handoff already states; if something it claims is UNVERIFIED, verify it before
relying on it.

Read the body with \`--json | jq\` and never with a bare \`bd show\`: bare \`bd show\`
pretty-prints the description, which strips backticks, unwraps fenced code blocks and
hard-wraps at about 76 columns — so the paths and commands the handoff exists to hand
over arrive mangled and unsafe to copy.

Before you stop — at the end of any turn that leaves something for Adam — put it on
the tracker, not only in this window. Adam does not read terminals, and this window is
closed once it has been quiet for a while. Record where things stand on the handoff:

    bd comments add ${id} "<done, committed where, what is next>"

and file every question, contradiction or decision you need from him as its **own**
bead, one per question, never a bundle:

    bd create --type=decision --priority=1 --assignee=adam --labels=human,author-decision --parent=<effort> --title="<the question, with its options>" --design="<one '- **Label** — cost' bullet per option, then RECOMMEND <Label> — why>" --silent

and \`bd dep add ${id} <question-id>\` when it blocks the handoff. A question that exists
only in your last message is a question nobody answers.

\`--parent\` is required — a question with none lands under "Unhomed questions" in the Inbox,
away from the effort it is about, and a guard refuses the create without it. \`<effort>\` is
the epic or P0 this work belongs to: \`bd show ${id} --json | jq -r '.[0].parent'\`, or the
one above that, or one of \`bd list --type=epic --status=open\`. Never ${id} itself when you
will \`bd dep add\` it: bd refuses a bead blocked by its own child.

Name this session "${projectName(workspace)} - handoff ${id}".
`;
}

/**
 * Open an iTerm window on a handoff, for `POST /api/handoff`.
 *
 * Shaped after `openSession` and not after the two agent doors, because what comes up is
 * an ordinary interactive worker session: same `worker` foundation, same permission mode,
 * same repo resolution off the bead's `repo:` label — a handoff written in a workspace
 * with several checkouts has to land in the one its work is in, and the label is what
 * says which.
 *
 * `bead` is the row the route has already read, passed whole for that resolution. There
 * are no refusals in front of this the way there are in front of `openEffortAdvocateSession`:
 * a handoff is answerable to nobody, has no children to take stock of, and the one thing
 * it must not do is fail to open — a handoff whose successor never came up is the failure
 * this whole door exists to avoid. What keeps it from opening *twice* is the caller's
 * check, next to the one the advocate door makes and for the same reason.
 */
export async function openHandoffSession(cfg, workspace, bead) {
  const id = bead?.id || '';
  const { dir, repo } = resolveSessionRepo(cfg, workspace, bead);
  const opened = await launch(
    cfg,
    dir,
    handoffPromptFor(workspace.name, id, repo),
    windowTitle('↪', id, repo, bead?.title || '', workspace.name),
    // `handoff`, one of Adam's windows like `chat` above: it is opened to be picked up, so
    // it gets the longer quiet before it counts as finished.
    { kind: 'handoff', bead: id, workspace: workspace.name }
  );
  return { ...opened, repo: repoSummary(repo) };
}

/**
 * The brief for a conversation with a workspace's advocate, in a terminal (bc-su2xm).
 *
 * The menu bar icon's **Talk to the advocate ▸ <workspace>**. The agents screen already
 * has a chat with the advocate (lib/console.js `chatProtocol`), one `claude -p` per message
 * from a phone. This is the same conversation in a real window: an interactive `claude`
 * under the advocate's own foundation, in the workspace's tmux session, so it can be
 * watched, left and come back to like every other session there.
 *
 * What it is told is the part of `chatProtocol` that is about the job rather than the
 * phone: nobody filed anything, it is not mid-survey, and the person is here. The opening
 * ask is the one thing worth having on screen before they type, which is where the
 * workspace stands. Pure, so a suite can read every line of it.
 */
export function advocateChatPromptFor(workspace, owner = ownerName()) {
  return `${owner} opened this window from the beadcause menu bar to talk to you, the advocate for
the **${workspace}** workspace.

- **You are not doing your job right now.** No survey is running and no queue ran dry
  for this. Do not produce a proposal unless ${owner} asks for one.
- **You are running with your real foundation**: the same role and allowlist you have at
  work. If a tool call is refused, say so plainly rather than working around it.
- **${owner} is at the keyboard**, so ask when something is theirs to decide.

To start: in three or four lines, say where ${workspace} stands — what is ready, what is in
progress, anything that looks stuck (\`bd ready\`, \`bd list --status=in_progress\`). Then wait
for ${owner}.

If the conversation settles something about how you work that would still be true next
month, \`beadcause-memory remember\` it; if it is only true of this repo, \`note\` it.`;
}

/**
 * Open a conversation with `workspace`'s advocate in a window of its own (bc-su2xm).
 *
 * Through `launch`, like every other window, so it gets the advocate's effective
 * foundation, the memory brief, the workspace's BEADS_DIR and a place in the open register.
 * Two choices differ from a working advocate's run:
 *
 *   - **`kind: 'chat'`**: one of Adam's windows, given the longer quiet before it counts as
 *     finished, and parked rather than read when it goes idle.
 *   - **`permissionMode: 'manual'`**: a person is in this window, so anything outside the
 *     advocate's allowlist is asked about there rather than allowed by whatever
 *     `sessionPermissionMode` unattended sessions run under. The allowlist is what makes
 *     this the advocate and not a worker with an advocate's name on the tab.
 */
export async function openAdvocateChat(cfg, workspace) {
  const { dir, repo } = resolveSessionRepo(cfg, workspace);
  const opened = await launch(
    cfg,
    dir,
    advocateChatPromptFor(workspace.name, ownerName(cfg)),
    windowTitle('📣', '', repo, 'advocate', workspace.name),
    { kind: 'chat', agent: 'advocate', workspace: workspace.name, permissionMode: 'manual' }
  );
  return { ...opened, repo: repoSummary(repo) };
}

/**
 * Open a session from the in-view terminal button, on the desktop (bc-6e2xt).
 *
 * The brief is lib/contextsession.js's, already written by the caller. `bead` is the row
 * the route read back when the view named one. In a multi-repo workspace its `repo:` label
 * decides the checkout, as it does for `openSession`. `kind: 'chat'` and
 * `permissionMode: 'manual'` because a person opened it to sit in it: it is parked when it
 * goes quiet, never read as finished work, and anything outside the allowlist is asked
 * about in the window rather than allowed.
 */
export async function openContextSession(cfg, workspace, { prompt, title, bead = null }) {
  const { dir, repo } = resolveSessionRepo(cfg, workspace, bead);
  const opened = await launch(cfg, dir, prompt, windowTitle('🖥', bead?.id || '', repo, title, workspace.name), {
    kind: 'chat',
    bead: bead?.id || null,
    workspace: workspace.name,
    permissionMode: 'manual',
  });
  return { ...opened, dir, repo: repoSummary(repo) };
}

/**
 * The brief for a session opened to *land* a merged pull request.
 *
 * What Ship does in a repo that has **not** written its deploy down. Where there is a
 * `deploys.<workspace>` entry the daemon runs it directly and this is never reached
 * (`POST /api/pr/ship`); where there is not, there is nothing to run — what a deploy
 * *is* lives in that repo's CLAUDE.md (a launchd kickstart here, `fly deploy` there, an
 * APK rebuild when `android/` moved), beadcause cannot read it and must not guess it
 * from a phone in another room, so it asks for the one thing that can: a session in the
 * checkout with the repo's own rules in front of it.
 *
 * So the brief says what is already true and asks for the rest. It deliberately does
 * not restate the steps: this Mac has a `ship` skill that is the authority on them,
 * it is kept current, and a second copy here would be wrong within a fortnight. What
 * it *does* pin down is the scope — this is a deploy-only run, the branch work is
 * over — because "ship it" to a session that has just read the ship skill could
 * otherwise mean sweeping worktrees and retiring things nobody asked it to touch.
 */
function shipPromptFor(workspace, row, owner = ownerName()) {
  const beads = (row.beads || []).map((b) => b.id).join(', ');
  const state = [
    row.pushed === true ? `it is on origin/${row.base}` : `it may not be on origin/${row.base} yet`,
    row.local === true ? `local ${row.base} has it` : `local ${row.base} does not have it yet`,
    row.deployTracked
      ? row.deployed === true
        ? 'and it is already in the running build'
        : 'and it is **not** in the build that is running'
      : 'and this repo has no deploy beadcause can see',
  ].join(', ');

  return `Ship **#${row.number}** in \`${row.repo || workspace}\` — ${row.title}

${owner} pressed Ship on the beadcause PR board. The pull request is **already merged**${
    beads ? ` and it carried ${beads}` : ''
  }: ${state}.

**This is a deploy-only run.** There is no branch to merge and no worktree of yours to
retire — the work landed through GitHub. What is left is everything after the merge:

1. Bring this checkout's \`${row.base}\` up to date with \`origin/${row.base}\`, and stop
   and say so if there is uncommitted work in the way rather than merging over it.
2. Run this repo's own gate before anything is restarted. What that is, is in its
   CLAUDE.md — use it, not a guess.
3. Deploy the way *this repo* deploys, and rebuild whatever it builds from source that
   moved. Use the \`ship\` skill for the how; it is the authority on both, and only the
   steps after the merge apply here.

Then tell me, in one short message, what you actually ran and what is now live. If any
of it failed, say which step and stop — a half-deploy reported as done is worse than a
deploy that did not happen.
`;
}

/**
 * Open an iTerm window to land a merged pull request.
 *
 * `row` is one entry from lib/prboard.js, passed whole: the prompt needs the number,
 * the base, and the three facts about where the merge commit has and has not reached,
 * and a session told "ship it" without them starts by working out what beadcause
 * already knew.
 *
 * `dir` is the caller's, and it is not optional politeness. A workspace that holds many
 * repos has no one directory a ship session belongs in — the pull request decides, and only
 * the caller knows which card it came from — so a window opened by `resolveSessionDir` alone
 * would ask an unattended session to ship `atrium-service` from inside `architecture`. It
 * falls back to the workspace's own checkout, which is the answer for every workspace that
 * is one repo, and it is what this did before there was any other kind.
 */
export function openShipSession(cfg, workspace, row, { dir = null } = {}) {
  const where = dir || resolveSessionDir(cfg, workspace);
  const name = row?.repoName ? `${workspace.name} · ${row.repoName}` : workspace.name;
  return launch(cfg, where, shipPromptFor(name, row, ownerName(cfg)), safeTitle(`⇪ ship #${row.number} · ${name}`), {
    kind: 'ship',
    workspace: workspace.name,
    pr: row?.number ?? null,
  });
}

/**
 * The prefix a resolver puts on the one thing it says that has to outlive its window.
 *
 * A resolver runs unattended and reports in the window it was opened in; that window
 * closes when it stops, and nobody was watching it. So the *one* case where its own words
 * are load-bearing — it could not resolve the conflict, and only Adam can say which side
 * wins — has to be written somewhere durable, and the pull request is the only such place
 * that is also where he would go to act on it. The prefix is what lets lib/sweepcard.js
 * find that sentence among a thread of review comments and put it on his card, next to
 * the pull request number, which is the difference between a card that says a branch
 * still conflicts and one that says why.
 *
 * A literal rather than a pattern, because both ends have to agree on it exactly: it is
 * interpolated into the brief below and matched in lib/sweepcard.js, and a resolver
 * cannot be asked to guess a regex.
 */
export const RESOLVER_SAYS = 'beadcause-resolver:';

/**
 * The brief for a session opened to get a **conflicting** pull request mergeable again.
 *
 * What the full-screen PR view's *Resolve conflicts* runs (bc-l8jp.7). Until it existed,
 * GitHub's refusal was the end of the road from a phone: `lib/pr.js` reports "#42
 * conflicts with main — the branch needs a rebase before it can merge", which names the
 * problem exactly and leaves the next step to whoever next sits at the Mac. A conflict is
 * the one merge failure that is *work* rather than a decision — nobody has to choose
 * anything, somebody has to merge `main` into a branch and re-run the tests — so it gets
 * the same treatment every other piece of work here gets: a session, on the branch, with
 * the reasons in front of it.
 *
 * It is deliberately the same shape as **Request changes** on a delivery card, which
 * sends a note back to a session on the same branch (see `resolveDeliveryFor`). The
 * difference is only who wrote the note: there it is Adam's sentence about the code, here
 * it is GitHub's about the merge base.
 *
 * Five things the brief pins down, because an unattended session with a vague scope
 * invents one:
 *
 * - **The branch, not `main`.** `main` is already right; the branch is behind it. This
 *   says so in the first line, because "resolve the conflict" read the other way round is
 *   a session merging a branch into main by hand — the one act nothing here may do.
 * - **Where to stand.** Six sessions share these checkouts and the main one is the
 *   daemon's own; the branch's worktree usually still exists, and the session is told to
 *   find it rather than check the branch out over whatever is in the shared tree.
 * - **It stops at a push.** The merge stays a tap on the phone (or the worker's own
 *   `beadcause-deliver`). A session that resolved a conflict and then merged its own
 *   result would have turned "this needs a rebase" into "this is merged", which is a
 *   different answer to a question nobody asked it.
 * - **A tree that is already mid-merge is somebody else's**, and the brief says so before
 *   it says how to merge. lib/resolvers.js is what stops a second window being *opened*;
 *   this is the second layer, for the two that are already up — a resolver arriving on a
 *   `MERGE_HEAD` it did not write must leave rather than tidy up, because `git merge
 *   --abort` between another session's resolution and its commit is what wrote conflict
 *   markers into a commit with two parents and nothing to distinguish it from a clean
 *   merge. See bc-utyr.
 * - **It takes the tree's lock, and reads a refusal as an answer.** The two bullets above
 *   only work if "somebody is in here" is *visible*, and until this it was not: a resolver
 *   sent to reuse an existing worktree entered it by path and locked nothing, so
 *   `git worktree list` and the `SessionStart` hook both showed an occupied tree exactly
 *   as they show an idle one. The harness locks the worktrees it **creates** and only
 *   those — measured on 2026-08-11, `EnterWorktree` with a `path` into an existing
 *   worktree leaves it unlocked — and reuse is the whole point of step 1, so the lock has
 *   to be taken by hand. `git worktree lock` is the right primitive for a reason beyond
 *   convention: it **refuses** a tree that is already locked and prints the existing
 *   reason, so the attempt *is* the occupancy check, with no window between reading and
 *   taking for a second resolver to arrive in. The reason carries the window's own pid
 *   because `~/.claude/hooks/worktree-guard.sh` already resolves one against `ps` and
 *   labels a dead one prunable — which is what keeps a crashed resolver's lock from
 *   reading like a live one for ever. Finding that pid is the awkward part, and the brief
 *   spells it out rather than leaving it to the session: a worktree-isolated session's Bash
 *   calls refuse `$$`, `$PPID` and shell loops as "too complex to verify that it stays
 *   inside the worktree", so the walk up to the `claude` process has to go through
 *   `zsh -c '…'`. See bc-7uie, and note what it does not fix: the
 *   daemon cannot take the lock on the session's behalf (it knows neither the pid nor how
 *   long the window will outlive the launch call), and a lock nobody releases holds its
 *   worktree out of the retirement sweep, which is why releasing it is a step rather than
 *   a suggestion.
 *
 * ## Why this window exists, which is not always a thumb
 *
 * `sweptAfter` is the number of the pull request whose merge set the sweep off (bc-9d37),
 * and it changes exactly one paragraph: the reason line. Every other word — the six steps,
 * the lock protocol, the ending that says to stand down rather than pick a winner — is the
 * same string either way, which is the whole reason this is a parameter and not a second
 * brief. Two briefs drift, and the one that drifts is the one nobody presses a button to
 * read.
 *
 * `instruction` is the third reason and the one that closes the loop (bc-9d37.8): a
 * resolver already stopped on this pull request saying only Adam could pick a winner, the
 * sweep card said so, and he answered it. His sentence replaces the same paragraph and
 * nothing else. It is deliberately *above* the six steps rather than beside step 4 — an
 * unattended session reads the reason for its own existence first and reasons the rest out
 * from it, which is exactly what made a wrong reason expensive enough to be worth two
 * beads. Note what it does not change: step 5's gate, the refusal to merge into the base,
 * and the ending that says an unmergeable branch beats a resolution nobody can check. An
 * answer is a decision about a conflict, not permission to skip the tests.
 *
 * The paragraph matters more than its length suggests. Without it the swept session opens
 * on "Adam pressed **Resolve conflicts** in beadcause", which for a window nothing human
 * touched is simply false, and it is the *first* thing the session reads — an unattended
 * agent handed a wrong reason for its own existence reasons the rest out to match it, and
 * what it reasons out is that somebody is at the Mac waiting for an answer. So the swept
 * variant says the mechanism instead: that pull request merged into the base, every branch
 * still open behind it is now measured against a base it has never seen, and this one is
 * among those that no longer fit. That is a reason a session can act on without inventing
 * an audience for it.
 *
 * Exported for the same reason `workPromptFor` is: a brief is the whole of what an
 * unattended session is told, and `test/prfull.mjs` reads this one rather than opening a
 * window to find out what it said. Nothing in the repo's tests may launch iTerm.
 */
/**
 * The line step 2 gains when the daemon released a dead session's lock before opening
 * this window (bc-i6wmp). Empty when it released none, so the brief is unchanged.
 */
function releasedNote(released = []) {
  if (!released.length) return '';
  const trees = released.map((r) => `\`${r.path}\` (it said "${r.reason}")`).join(', ');
  return `
   **Before this window opened, beadcause released the lock on ${trees}: the pid in it
   was already gone.** That tree is free; lock it as yours and carry on. A lock you find
   now was taken since, by something alive.
`;
}

export function conflictPromptFor(workspace, row, owner = ownerName(), { sweptAfter = null, instruction = '', released = [] } = {}) {
  const beads = (row.beads || []).map((b) => b.id).join(', ');
  const carries = beads ? ` — it carries ${beads}` : '';
  // A boolean is not a pull request number — `Number(true)` is `1`, and "#1 merged into main"
  // is precisely the confident falsehood this parameter exists to stop. A sweep that cannot
  // name the merge still gets the swept sentence; it just does not invent a number for it.
  const landed = typeof sweptAfter === 'boolean' ? NaN : Number(sweptAfter);
  const merged = Number.isInteger(landed) && landed > 0 ? `#${landed}` : 'A pull request';
  // Adam's own sentence, typed into a phone. Quoted as a block rather than inlined, so a
  // line break in it stays a line break rather than breaking the paragraph around it —
  // and every line carries the marker, because a blockquote that stops half way reads as
  // the brief resuming in his voice.
  const said = String(instruction || '').trim();
  const quoted = said
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
  const why = said
    ? `**${owner} answered the card about this one, and his answer is below.** ${merged} merged into
\`${row.base}\`, so every branch still open behind it is now measured against a base it has never
seen, and GitHub says \`${row.branch}\` is one of the ones that conflict with \`${row.base}\` as a
result${carries}. Nothing has got it mergeable yet — what is different this time is that the
decision it needs has been made, and it is this:

${quoted}

**Take that as the decision on the conflict, not as a suggestion.** It is the answer to the
question a resolver stopped on, given by the only person who could give it. Where it settles a
hunk, apply it; where the tree turns out to hold something it does not cover, resolve that part
as the person who wrote the branch would and say so at the end.`
    : sweptAfter
      ? `**Nobody pressed anything — a merge landed and this is the sweep.** ${merged} merged into
\`${row.base}\`, so every branch still open behind it is now measured against a base it has
never seen. GitHub says \`${row.branch}\` is one of the ones that conflict with \`${row.base}\` as a
result, so the pull request cannot merge as it stands${carries}.`
      : `${owner} pressed **Resolve conflicts** in beadcause. GitHub says \`${row.branch}\` conflicts with
\`${row.base}\`, so the pull request cannot merge as it stands${carries}.`;
  return `Get **#${row.number}** mergeable again in \`${row.repo || workspace}\` — ${row.title}

${why}

**The branch is what is behind, not \`${row.base}\`.** Nothing here merges into \`${row.base}\`:
that is a tap on the phone, and it is not yours to make.

1. Work **on the branch**, not in the shared checkout. \`git worktree list\` — if
   \`${row.branch}\` is already checked out somewhere, use that; if it is not, add a worktree
   for it rather than checking it out over whatever this tree is holding.
2. **Take that tree's lock before you touch it, and read a refusal as an answer.** An
   occupied worktree looks exactly like an idle one in \`git worktree list\`, so this is the
   only thing that tells the next reader — or the next resolver — that you are in there.

   This window's pid first, because the lock reason has to carry it:

   \`\`\`sh
   zsh -c 'pid=$$; while [ "$pid" -gt 1 ] && ! ps -o comm= -p $pid | grep -q claude; do pid=$(ps -o ppid= -p $pid | tr -d " "); done; echo $pid'
   \`\`\`

   Then, standing in that tree:

   \`\`\`sh
   git worktree lock . --reason "resolver pid <that pid> #${row.number}"
   \`\`\`

   The walk is what finds *this window* rather than a shell: \`$$\` is a shell that dies with
   the command it ran in, and \`~/.claude/hooks/worktree-guard.sh\` resolves the pid in a lock
   reason against \`ps\` and prints a dead one as prunable — so a shell's pid would read as a
   stale lock within seconds of being taken. **And the wrapping in \`zsh -c '…'\` is load
   bearing:** once a session is worktree-isolated, its own Bash calls refuse \`$$\`, \`$PPID\`
   and every shell loop outright ("too complex to verify that it stays inside the
   worktree"), and a quoted \`-c\` string is the way through. If the walk prints \`1\` or
   nothing it found no \`claude\` ancestor — then lock with no pid at all rather than a wrong
   one, and say so, because a wrong pid is worse than none.

   \`git worktree lock\` **refuses** a tree that is already locked and prints the reason, so
   the attempt is the check. Four answers, and they are different:

   - **It succeeds.** The tree is yours. Release it in step 6.
   - **It fails naming a pid \`ps\` still knows.** Somebody is working in there. Say which
     pid, and leave — do not touch that tree, and do not unlock it.
   - **It fails naming a pid \`ps\` does not know.** A session crashed and left it. Take it
     over — \`git worktree unlock\`, then lock it again as yours — and say so in your report.
   - **It fails naming your own pid.** That is the lock the harness took when you *created*
     the tree; it locks the ones it creates and only those. Carry on, and leave it alone at
     the end: it goes when this window does.
${releasedNote(released)}3. **If that tree is already mid-merge, stop.** \`git status\` says so, and so does a
   \`MERGE_HEAD\` you did not write. Somebody else is resolving this one — say so and leave,
   and do **not** run \`git merge --abort\`. Aborting somebody else's merge between their
   resolution and their commit is what put unresolved conflict markers into a commit with
   two parents and an ordinary merge shape (bc-utyr); nobody would have caught it from the
   log.
4. \`git fetch origin ${row.base}\`, then **give the branch the base's merge rules before you
   merge** — git reads \`.gitattributes\` from the tree doing the merge, so a branch's stale
   copy applies \`union\` to files the base took off it and silently keeps what the base
   deleted (bc-wxdro):

   \`\`\`sh
   git diff --quiet origin/${row.base}...HEAD -- .gitattributes && git checkout origin/${row.base} -- .gitattributes
   git diff --cached --quiet -- .gitattributes || git commit -m "seed .gitattributes from origin/${row.base} before the downmerge (bc-wxdro)" -- .gitattributes
   \`\`\`

   The first line only takes the base's copy when the branch never edited the file itself; an
   edit of its own is the branch's to keep. Then merge \`origin/${row.base}\` into
   \`${row.branch}\`. Resolve every conflict as the person who wrote the branch would — the
   reasons for both sides are in the two histories, so read them rather than picking a side
   by hand.
5. **Push the branch, and let its own checks be the gate.** A clean merge of two working
   branches is not a working tree — the merge is a third thing neither side tested — so the
   suite has to run over it. That is not the same as *you* having to be the one sitting on
   it. Where the pull request has checks, the push starts them on the merge commit itself,
   and the merge advocate refuses to merge over a red rollup, a pending one, or a head
   commit nothing ran on at all (bc-ysqd.1) — so an unverified push cannot land by being
   ignored, and the verdict reaches ${owner} whether this window is still open or not. Push,
   read \`gh pr checks ${row.number}\` once, and say what it said.

   **Do not queue a local gate behind a verdict something else is already going to catch.**
   Beadcause's own gate serialises across every worktree on this Mac, so a resolver that
   starts one can watch \`3 gates ahead of you\` for an hour while GitHub answers the same
   question in a minute — and running both is the doubled load that message exists to warn
   about. Run the local gate where nothing else will: a workspace with **no** CI wired up is
   a real configuration, and there what the repo's CLAUDE.md names is the only gate there
   is, so run it before you push. Same when a check comes back red on something the diff
   does not explain — the local run is how you find out which suite, and it is worth the
   wait then.
6. **Release the lock** you took in step 2 — \`git worktree unlock .\`, standing in the tree
   — and stop.

Release it whichever way you stop, including the ways that leave the branch unmerged: a
lock nobody released says "somebody is in here" for ever, and it holds that worktree out of
the retirement sweep as well.

Then tell me, in one short message: what conflicted, how you resolved it, and what the
checks said — and if you ran the local gate instead of them, which and why. If you could
not resolve it — a conflict where both sides are load-bearing and only ${owner} can say
which wins — say that instead and leave the branch alone. An unmergeable
branch is a much better outcome than a resolution nobody can check. And if you stood down at
step 2 or step 3 because the tree was somebody else's, say that, with the pid or the
\`MERGE_HEAD\` you found — it is the same message either way, and it is not a failure.

**And whenever you stop with the branch still unmergeable, say why on the pull request as
well** — one line, beginning \`${RESOLVER_SAYS}\`:

\`\`\`sh
gh pr comment ${row.number} --body '${RESOLVER_SAYS} <one line: what you could not decide, or whose tree you stood down from>'
\`\`\`

This window closes when you stop and nobody is watching it, so the message above reaches
nobody at all. The pull request is the only place your reason survives, and it is what
beadcause puts in front of ${owner} beside #${row.number} — without it the card can only say
that the window closed and the branch still conflicts, which is the fact with the reason
taken out. Nothing else on the pull request is yours to write: do not close it, do not
approve it, and do not merge it.
`;
}

/**
 * Open an iTerm window to un-conflict a pull request.
 *
 * `row` is one entry from lib/prboard.js, passed whole for the same reason
 * `openShipSession` takes one: the brief needs the number, the branch, the base and the
 * beads, and a session told "fix the conflict" without them starts by working out what
 * beadcause already knew.
 *
 * `sweptAfter` and `instruction` are passed straight through to the brief and are the two
 * things a caller other than the button has to say: the number of the pull request whose
 * merge caused this, and the sentence Adam answered the sweep card with. A caller that
 * omits both gets the brief that names the press, so the tap path is unchanged by having
 * more callers than one — see `conflictPromptFor`.
 */
export function openConflictSession(cfg, workspace, row, { dir = null, sweptAfter = null, instruction = '' } = {}) {
  const where = dir || resolveSessionDir(cfg, workspace);
  const name = row?.repoName ? `${workspace.name} · ${row.repoName}` : workspace.name;
  // bc-i6wmp: a lock whose holder is dead is released here, before the window opens, so
  // the resolver finds a tree it can lock — rather than reading a dead pid's reason
  // string, believing it, and handing the pull request back as a standoff.
  const { released } = releaseDeadLocks(where, row?.branch);
  for (const r of released) console.log(`[resolvers] released a dead session's lock on ${r.path} (${r.reason}) for #${row?.number}`);
  return launch(
    cfg,
    where,
    conflictPromptFor(name, row, ownerName(cfg), { sweptAfter, instruction, released }),
    safeTitle(`⚠ rebase #${row.number} · ${name}`),
    // `pr` and no bead, which is what this door has: a resolver is opened on a pull
    // request board row, and the request number is the only thing about it a later sweep
    // could ever find it by. Four of these were sitting idle on this Mac when the park
    // sweep was written, which is what it was written for.
    { kind: 'conflict', workspace: workspace.name, pr: row?.number ?? null }
  );
}

/**
 * Open a window as the **merge advocate**, on a merge-bead the queue could not merge.
 *
 * bc-r941.4. `openConflictSession` above is the older, adjacent door and this is
 * deliberately not it: that one opens a window with the *worker's* reach, on the strength
 * of a pull request board row, to fix a conflict some other merge left behind. This one is
 * opened on a **bead**, by the queue, as a named agent kind — which is the whole argument
 * for the kind existing at all.
 *
 * The difference is permissions, and it is not cosmetic. lib/foundation.js gives
 * `merge-advocate` an allowlist with no `bd close` and no `gh pr merge` in it: this agent
 * may resolve, test, push and say what it concluded, and it may not declare the work
 * finished or put it into `main`. A window opened as anything else would have both, over
 * somebody else's branch, with the reasons for the code gone — which is precisely the
 * position bc-r941 exists to take the merge out of.
 *
 * `bead` alongside `agent` for bc-nib3.9's reason: it is what stamps `BEADCAUSE_BEAD`, and
 * without it `beadcause-memory debrief` refuses in a window that is opened, closed and
 * re-opened on the same merge-bead across an afternoon of failing checks. This agent is
 * re-entrant in exactly the way the Effort Advocate is, so its own store is the only thing
 * that carries between its runs at all.
 */
export async function openMergeAdvocateSession(cfg, workspace, issue, spec, state, { dir = null, reason = '', policy = {} } = {}) {
  const where = dir || resolveSessionDir(cfg, workspace);
  return launch(
    cfg,
    where,
    mergeAdvocatePrompt(workspace.name, issue, spec, state, { reason, owner: ownerName(cfg), policy }),
    // The kind's own mark (lib/foundation.js), so a screen of iTerm tabs answers "which
    // agent is standing at the door into main" without opening anything.
    safeTitle(`\u{1F6A6} merge #${spec.number} \u00b7 ${workspace.name}`),
    { kind: MERGE_ADVOCATE, agent: MERGE_ADVOCATE, bead: issue.id, workspace: workspace.name }
  );
}

/**
 * Open a window as the **worker again**, on a pull request its reviewer has commented on.
 *
 * bc-36xx.6, and it is deliberately a *worker* and not a seventh kind. What this window
 * does is what the delivering session did — change the branch, run the gate, push — and the
 * only thing that has moved is why. A kind of its own would need its own foundation and its
 * own permissions to say exactly what `worker` already says, and the reach it needs is
 * identical: it may edit and push its own branch, and it may not merge, close, or approve
 * anything. See lib/reviewanswer.js for the round it sits in.
 *
 * **`issue` is the merge-bead and `spec.bead` is the work.** The review lives on the first
 * and the window is about the second, which is why the launch is stamped with the work
 * bead: `BEADCAUSE_BEAD` is what `beadcause-memory debrief` writes against, and a review
 * that runs to two rounds is two windows whose only memory of each other is that store.
 *
 * **Nothing here reopens the bead in the tracker, and that is not an oversight.** The work
 * bead is parked behind this merge-bead by the delivery (the dependency is what stops the
 * worker closing its own work), so it is not in `bd ready` and no advocate tick can pick it
 * up while the review is running — the window is opened directly, the way a resolver is.
 * The path that *does* have to reopen is the one where Adam answers a delivery card with
 * "changes requested" (lib/server.js, bc-36xx.17), and it must go through
 * `bd.reopenAbandoned`: a delivered worker's claim is still on the bead, its window is long
 * gone, and plain `reopen` is refused by bd — which is how bc-36xx.10 sat frozen and
 * unqueueable for two hours. Do not add a `reopen` here on the strength of that name.
 *
 * `notes` and `debriefs` come off the checkout for `openWorkSession`'s reason: the brief
 * stays a pure function of its arguments, and the two things it wants that live on a disk
 * are read at the one point that knows which disk.
 */
export async function openReviewAnswerSession(cfg, workspace, issue, spec, state, { dir = null, reason = '', maxRounds = 0, veto = '' } = {}) {
  const where = dir || resolveSessionDir(cfg, workspace);
  const bead = spec?.bead || issue.id;
  return launch(
    cfg,
    where,
    reviewAnswerPrompt(workspace.name, issue, spec, state, {
      owner: ownerName(cfg),
      reason,
      maxRounds,
      // The veto door (bc-36xx.35) is this same window — the author, on its own branch,
      // with the answer command — briefed that the loop is over and the card is the owner's.
      veto,
      // The absolute path, for the reason every other command in every other brief here is
      // named that way (see `DELIVER_CMD`): whether `beadcause-answer` is on PATH depends on
      // how the package was installed, and a brief naming a command the window cannot run
      // fails at the last step, after the work is done, with nobody watching.
      answer: ANSWER_CMD(),
      notes: await notesFor(where, 'worker', issue),
      debriefs: await debriefsFor(where, { id: bead }),
    }),
    safeTitle(`${veto ? '⛔ veto' : '↩ answer'} #${spec.number} · ${workspace.name}`),
    // `pr` beside the bead, which the merge advocate's door does not carry: this window is
    // one of possibly several open about one pull request, and the park sweep keys on the
    // request rather than on the bead when it asks whether anything is already on it.
    { kind: 'review-answer', bead, workspace: workspace.name, pr: spec.number ?? null }
  );
}

/**
 * Open a window as the **worker again**, on a pull request the merge queue could not merge
 * because a check stayed red — bc-ip8t0.14. The same kind as the review-answer window, for
 * that window's reason: the author, on its own branch, with a worker's reach. The brief is
 * lib/redfix.js's; the failing log comes from the merge-bead's queue block.
 */
export async function openRedFixSession(cfg, workspace, issue, spec, state, { dir = null, maxAttempts = 3 } = {}) {
  const where = dir || resolveSessionDir(cfg, workspace);
  const bead = spec?.bead || issue.id;
  return launch(
    cfg,
    where,
    redFixPrompt(workspace.name, issue, spec, state, { owner: ownerName(cfg), maxAttempts }),
    safeTitle(`\u{1F534} fix #${spec.number} · ${workspace.name}`),
    { kind: 'review-answer', bead, workspace: workspace.name, pr: spec.number ?? null }
  );
}

/**
 * Open a window as the **ReviewAdvocate**, on a delivered pull request nothing has judged.
 *
 * bc-36xx.5, and it is the door the rest of this epic was built in front of: the kind was
 * registered by bc-36xx.1, the verdict block by bc-36xx.2, the gate that reads one by
 * bc-36xx.4 — and until this existed nothing anywhere imported lib/reviewadvocate.js, so
 * the brief was written and never handed to anybody. The worker's own brief already
 * promises every delivery that a ReviewAdvocate will read it; this is what keeps that
 * promise.
 *
 * **As `review-advocate`, and the kind is the point rather than a label.** lib/foundation.js
 * gives it a narrower allowlist than any other agent that touches a pull request: no
 * `gh pr merge`, no `gh pr review`, no `bd close`, no `bd update`. It reads a diff, and the
 * only write it has is the `bd comment` its verdict is. A window opened without `agent`
 * runs with the worker's reach — `bd close` and `gh pr merge` both in it, over somebody
 * else's branch — which is the self-certification bc-r941 took away from the worker and
 * would be handing straight back from the other end. `openReviewAnswerSession` above is the
 * adjacent door and is deliberately *not* this one: that opens the author again, on its own
 * branch, to answer what this window said.
 *
 * **`issue` is the merge-bead and it is what the window is stamped with**, which is the one
 * place this differs from the answer door beside it. That door stamps the *work* bead
 * because the worker's memory is about the work; this agent's memory is about the review,
 * the verdict is a comment on the merge-bead, and the merge-bead is the one id that is the
 * same in round one and round two. `BEADCAUSE_BEAD` is what `beadcause-memory debrief`
 * writes against, so stamping the work bead would file round two's report where round one's
 * window would never look for it.
 *
 * **Nothing here decides whether a review is wanted.** That is `reviewGated` and
 * `reviewOutcome` in lib/reviewgate.js, one layer up, and this door is reached only for the
 * `review` act. Keeping the question there rather than here is what lets the whole decision
 * be driven in a test with no window, no `gh` and no tracker.
 */
export async function openReviewAdvocateSession(cfg, workspace, issue, spec, state, { dir = null, reason = '', maxRounds = 0, bd = null } = {}) {
  // The held-out judge (bc-tqhtr, lib/heldoutjudge.js), before anything is resolved or
  // written: this window is the acceptance judgement, so it runs on `heldOutJudge.model` —
  // and it is refused outright on a bead any of whose workers ran on that model, because a
  // judge the work was produced by over-scores it. The work bead is `spec.bead`, not the
  // merge-bead this window is stamped with. Its `ran:` labels are read when the caller hands
  // a tracker; an unreadable row is no evidence rather than a refusal, since the ledger
  // `launch` writes for every worker window is read either way.
  //
  // Compared with the model the window will *actually* launch on (bc-xl7n.403.1), not with
  // `heldOutJudge.model` as configured: an approved amendment to the reviewer's `model` wins
  // over the one handed in (`withModel`), so an amendment moving the reviewer onto a worker's
  // model would otherwise slip past. This is the same resolution `launch` does below, on the
  // same directory and agent; `launch` checks it again on the model it puts on the command
  // line, which is what the `heldOut` option carries the evidence for.
  const judge = heldOutJudge(cfg);
  const workBead = spec?.bead || issue.id;
  const row = bd && spec?.bead ? await bd.show(workspace, spec.bead).catch(() => null) : null;
  const workers = workerModels(workspace.name, workBead, { row, outcomes: readOutcomes(workspace.name, workBead) });
  const where = dir || resolveSessionDir(cfg, workspace);
  const judgeModel = withModel(await effective(where, REVIEW_ADVOCATE), judge.model).model;
  assertJudgeHeldOut({ bead: workBead, judgeModel, workers });
  return launch(
    cfg,
    where,
    reviewAdvocatePrompt(workspace.name, issue, spec, state, {
      owner: ownerName(cfg),
      reason,
      maxRounds,
      // Off the checkout, at the one point that knows which checkout — `openWorkSession`'s
      // reason — and under `REVIEW_ADVOCATE` rather than `'worker'`, because these two
      // agents learn opposite things about the same repo and a reviewer handed the worker's
      // notes would be reading the defendant's own file on the case.
      notes: await notesFor(where, REVIEW_ADVOCATE, issue),
      debriefs: await debriefsFor(where, { id: issue.id }),
    }),
    // The kind's own mark (lib/foundation.js), so a screen of iTerm tabs answers which
    // window is arguing with a diff and which one is answering it.
    safeTitle(`\u{1F50D} review #${spec.number} · ${workspace.name}`),
    // `pr` beside the bead, as the answer door carries it: this window is one of possibly
    // several open about one pull request, and the park sweep keys on the request rather
    // than on the bead when it asks whether anything is already on it.
    // `model`: the held-out judge's, from config (bc-tqhtr).
    {
      kind: REVIEW_ADVOCATE,
      agent: REVIEW_ADVOCATE, bead: issue.id,
      workspace: workspace.name,
      pr: spec.number ?? null,
      model: judge.model,
      heldOut: { bead: workBead, workers },
    }
  );
}

/**
 * Open a session to *work* a bead, on an advocate's initiative rather than yours.
 *
 * Same window, same permission mode, deliberately different brief. The discuss
 * prompt above exists because you tapped a question and want to talk; this one is
 * opened by lib/advocate.js when a bead comes ready and you are, as often as not,
 * asleep. So it says the thing the other prompt never has to: nobody is watching,
 * the repo's own rules are the rules, and the two ways to stop — done, or handed
 * back to you — are both spelled out, because an unattended session with no honest
 * exit invents one. "You" is named in the brief itself, from `owner` in the config
 * — see lib/owner.js.
 *
 * **It refuses an unendorsed bead**, before it resolves a directory or writes a
 * prompt, and that refusal — not the advocate's queue filter — is what actually makes
 * endorsement mean something: this is the only door into an unattended session, so a
 * held bead that reached it by any other route still cannot be worked. It needs `bd`
 * to ask, and a caller that passes none gets the refusal too, because "I could not
 * check" and "it is fine" are not the same answer. See lib/endorse.js.
 *
 * **And it refuses a bead marked `superseded-by:` another**, off the row that check has
 * just read — a duplicate somebody parked behind its original is that original's work
 * rather than its own, and the moment the original lands is precisely when it looks like
 * ready work to everything that has not read its labels. See lib/superseded.js, and note
 * that this refusal carries more weight than the endorsement one: the marker's id makes
 * it un-excludable on bd's own command line, so the queue filter behind it is a row
 * check in one function rather than a flag the tracker itself honours.
 *
 * **And it refuses a bead marked `blocked-by:` a bead in another tracker**, off the same
 * row, and for the same reason as the marker above: `bd dep add` cannot draw an edge
 * across two Dolt databases, so the block exists only as this label, and it carries the
 * same un-excludable id problem — the queue filter behind it is a row check and nothing
 * else. See lib/farblock.js and bc-bmry.7.
 *
 * **And it refuses a bead that is already closed**, off the same row — the fourth gate, and
 * the one whose evidence goes stale fastest. `bd ready` cannot return a closed bead, so
 * every refusal here is a bead that closed in the seconds or minutes between the survey
 * and the window; bc-uaxn is the incident, where the gap was seventy-eight minutes and the
 * brief's first instruction, `bd update --claim`, would have *reopened* merged work and
 * handed it back to the next tick. See lib/stillopen.js.
 *
 * **And a fifth: it refuses a bead with nothing decided above it** — the one refusal here that is
 * not about the bead's own state but about where it sits. A bead nothing has decided is
 * not work, and an advocate that opened a window on one would be spending an unattended
 * hour on something nobody put on the board. Last of the positional refusals because it is
 * the only one that costs a read this door has not already paid for, and the only one that
 * fails *open* when it cannot check: an unreadable graph is the whole workspace rather than
 * one bead, so refusing on it would stop every session on the Mac. See lib/underroot.js.
 *
 * **And a sixth: it refuses a ship bead**, whatever its endorsement state. lib/release.js
 * files one per merged-but-undeployed pull request and only a deploy closes one, so there
 * is nothing an agent could do in the window — and the promise that none would be opened
 * used to be the `unendorsed` marker, which one press of "Endorse all" took off twenty-five
 * of them. Three unattended windows were opened on the results before this refusal existed.
 * It keys on the `ship` label, which nothing on a phone removes. See lib/shipbead.js.
 *
 * **And a seventh: it refuses a container.** A standing root — bc-w156, bc-xl7n — is the
 * shelf other beads are filed under and not a piece of work, and the one ending a worker
 * window has is `bin/deliver.js -b <bead>`, which closes it. So an advocate tick that
 * found a childless root ready opened a session whose *success* deleted the root. The
 * marker is a label the queue filter and this door both read; the Effort Advocate door is
 * deliberately left open to them, because looking after a standing root is that agent's
 * whole job. See lib/container.js.
 *
 * **Which checkout it opens in comes off the row those two checks just read**, not off
 * the queue row the advocate handed in. Same reasoning as the endorsement gate one line
 * above: `assertEndorsed` has already paid for a `bd show` precisely because a
 * caller-supplied object proves nothing about the bead, and a `repo:` label added or
 * corrected since the survey ran is the difference between a repo and the wrong one.
 * This is unattended — an hour of agent in a checkout nobody meant it to touch is the
 * failure the whole epic exists to stop.
 *
 * **And which model it comes up on comes off that same row** (bc-nc6o.2). `low` and
 * `medium` open on Sonnet, `high` on Opus, and a bead naming no tier — which is most of
 * the tracker — on Opus as well; the mapping is `modelForBead` in lib/complexity.js and
 * this is its only caller. Routing here rather than in `launch` is the point: `launch`
 * opens five kinds of window and only this one is about a bead somebody rated. **A
 * planner is deliberately not routed** — `openPlanSession` handles an epic, and an epic's
 * tier is a claim about the *work underneath it*, not about the hour spent deciding how
 * to cut that work up. Planning a subtree of five easy beads is not an easy job, and it
 * is the one window whose output every other window then depends on.
 */
/**
 * The reports earlier runs at this bead left, ready to be pushed at the next one.
 *
 * The tier-4 counterpart of `notesIn`, and it names a directory for the same reason: the
 * daemon opens sessions in four repos from one process and is standing in none of them.
 * A handful of git calls — every bead that has a report at all, archived or still staged,
 * then the debriefs of the few that are in this one's family — rather than a walk of the
 * tracker; `debriefFamily` is where that narrowing is decided and why, and `debriefBeads`
 * is why a pending report reaches the next run rather than waiting on an archive.
 *
 * Tolerant to the point of silence, because nothing downstream can act on a failure here:
 * a repo with no archive, a bead nobody has worked, a git that would not answer all mean
 * the same thing to the brief, which is that this section does not appear. A session must
 * never fail to open over the absence of something that is optional by design.
 */
async function debriefsFor(dir, bead) {
  try {
    const family = debriefFamily(await debriefBeads(dir), bead);
    if (!family.length) return [];
    return await readDebriefs(dir, family);
  } catch {
    return [];
  }
}

/**
 * A resumed work session — the same window as below, opened as a continuation.
 *
 * Split out rather than folded into `openWorkSession` as a branch, because almost
 * everything that function does is *building the brief*: the endorsement gate, the tier
 * routing, the memory notes, the debriefs, the requirement index, the file claims. None
 * of it applies to a conversation that already has all of it in context, and a resume
 * that ran through it would spend a second and a half rebuilding a brief it then does not
 * send. What is left is the part that is genuinely shared — the refusals — and those are
 * kept, in the same order, for the reason they exist: a bead that has been superseded,
 * blocked on a bead in another tracker, closed or unendorsed while the conversation was
 * parked must not get a window, and "there is a parked session for it" is not an
 * exemption from any of them.
 *
 * The directory is the parked one and not `resolveSessionRepo`'s answer, and that is not a
 * shortcut. `--resume` would find the conversation from anywhere — measured — but the
 * conversation is not the whole of what is being brought back: the agent's branch, its
 * uncommitted edits and every file path in its context belong to the worktree it was
 * standing in. `resolveSessionRepo` answers "where should a session on this bead go",
 * which is the right question for a new window and the wrong one for this. The parked
 * record is the only directory this may run in.
 */
export async function resumeWorkSession(cfg, workspace, bead, resume, { bd = null, doneFile = null, ps = null } = {}) {
  const row = assertNotContainer(
    assertNotShipBead(assertNotBlocked(assertStillOpen(assertNotHandWorked(assertNotBlockedElsewhere(assertNotSuperseded(await assertEndorsed(bd, workspace, bead)))))))
  );
  await assertUnderRoot(bd, workspace, row);
  // Last of the refusals and after the tracker's four on purpose: it costs a `ps` and the
  // four above it cost a `bd show` that has already been paid for. A parked conversation
  // whose window somebody re-opened by hand is exactly the case here — the park record
  // says nothing about what is on the Mac now. See lib/onewindow.js.
  await assertNoOtherWindow(workspace.name, row.id, { ps });
  const repo = resolveSessionRepo(cfg, workspace, row).repo;
  const opened = await launch(
    cfg,
    resume.rec.dir,
    resume.prompt,
    windowTitle('▶', row.id, repo, row.title, workspace.name),
    { kind: 'work', doneFile, bead: row.id, workspace: workspace.name, resume: resume.rec.sessionId, bd }
  );
  return { ...opened, tier: null, repo: repoSummary(repo) };
}

export async function openWorkSession(cfg, workspace, bead, { attempt = 1, doneFile = null, bd = null, resume = null, ps = null } = {}) {
  // A parked conversation short-circuits the whole of the brief below — see
  // `resumeWorkSession`, and lib/resume.js for what a resumed agent is actually told.
  // The caller has already checked that the conversation can be brought back; this is
  // only where the two paths meet, so that every dispatch still comes through one door.
  if (resume) return await resumeWorkSession(cfg, workspace, bead, resume, { bd, doneFile, ps });
  const row = assertNotContainer(
    assertNotShipBead(assertNotBlocked(assertStillOpen(assertNotHandWorked(assertNotBlockedElsewhere(assertNotSuperseded(await assertEndorsed(bd, workspace, bead)))))))
  );
  await assertUnderRoot(bd, workspace, row);
  await assertNoOtherWindow(workspace.name, row.id, { ps });
  const { dir, repo } = resolveSessionRepo(cfg, workspace, row);
  // How hard the bead says it is → which model the window comes up on. Off `row` and not
  // off `bead`, for the same reason the checkout below is: the queue row the advocate
  // handed in proves nothing about the bead, and the labels on the `bd show` the
  // endorsement gate has already paid for are the only ones this has any business
  // routing on. A tier corrected since the survey ran is exactly the case that matters.
  //
  // A `problem` is said once, here, and never thrown: the window still opens, on the
  // expensive fallback, because a bead nothing will work is a worse outcome than a bead
  // worked expensively. Nothing at all is logged for an untiered bead — that is most of
  // the tracker, and a line per launch saying so would be a warning nobody could act on
  // and everybody would learn to scroll past.
  // And a retry is always stronger than the attempt before it (bc-ip8t0.14): a stronger
  // model where the tier picked a cheaper one, and a higher effort either way. See
  // `escalateForAttempt` in lib/complexity.js.
  //
  // The attempt number counts the outcomes recorded against this bead as well as the
  // advocate's counter, because re-arming a retired bead (lib/retiredcard.js) clears the
  // counter, and a bead that has already failed twice is not on its first try.
  const failed = readOutcomes(workspace.name, row.id);
  attempt = Math.max(Number(attempt) || 1, failed.length + 1);
  const { model, tier, problem, effort, escalated, from } = escalateForAttempt(modelForBead(row), attempt);
  if (problem) console.warn(`[beadcause] ${row.id}: ${problem} — opening on ${model}`);
  if (escalated) console.log(`[beadcause] ${row.id}: attempt ${attempt} — opening on ${model} at effort ${effort} (the tier said ${from || 'nothing'})`);
  // Why the last attempt ended, for the brief (bc-ip8t0.14, lib/attemptoutcome.js).
  const previous = attempt > 1 ? failed.at(-1) || null : null;
  // **What the brief is written about**, and it is `row` wearing the caller's decorations.
  //
  // The identity — id, title, parent, labels — comes off the `bd show` the endorsement
  // gate has already paid for, for the third time in this function and for the reason the
  // two comments above give: a caller-supplied object proves nothing about the bead. It
  // is not only staleness. `bead` may be a bare id *string*, which every gate on the path
  // tolerates because they all go through `bd show`, and `bead.id` on a string is
  // `undefined` — that is a brief that says "bd show undefined" over the title
  // "(untitled)", and a window that cannot start. One was opened on 2026-08-14 (bc-xl7n.43).
  //
  // `batch`, `group` and `filesBusy` are the other half and they cannot come off the row:
  // they are decisions the advocate made about *this launch* — which beads to hand this
  // window together, which group it belongs to, which files a sibling session is holding —
  // and there is nowhere on the bead for any of them to live. `workPromptFor` reads them
  // off its argument (it stays a pure function of it), so they are carried across here.
  const subject = { ...row, batch: bead?.batch, group: bead?.group, filesBusy: bead?.filesBusy };
  // The department relay, off `row` and not off `bead` — see lib/relay.js. It belongs with
  // the identity rather than with the three decorations above it: `batch`, `group` and
  // `filesBusy` are decisions the advocate made about this launch and have nowhere on the
  // bead to live, where a relay is read from the bead's own `assignee` and `labels`, which
  // is exactly what the `bd show` two comments up is for. Resolved here and not in the
  // survey because this is the last moment the assignee still names a role: the window's
  // first act is `bd update --claim`, which overwrites it.
  //
  // **Off `dir` and not off the workspace**, which is the whole of bc-ogicx.5: the
  // definition is read from the checkout this bead is about (`resolveSessionRepo`, forty
  // lines up), so a multi-repo workspace gets several relays out of it for free — each
  // checkout answers for itself, and neither this function nor lib/relaydefs.js has to
  // know that a workspace can hold more than one. `cfg.relays[<ws>]` is still the answer
  // where a checkout defines nothing, wrapped as the one unnamed relay it has always been,
  // so every workspace on this Mac dispatches to the character it did before.
  //
  // A definition that would not parse or would not validate falls back to exactly that and
  // says so in `problem`. It is never a hold and never a throw: a bead nothing will work is
  // a worse outcome than a bead worked without a relay, and the sentence is the whole
  // repair. Where it is *said* is lib/advocate.js (bc-ogicx.6); all this owes is that the
  // fall-through happens and that the sentence survives on what the launch returns.
  //
  // `packetFor` stays off `cfg` deliberately — lib/relay.js says why at PACKET: a repo file
  // naming `packet:` is refused rather than honoured, so the pair that makes a review
  // answerable from a lock screen cannot be dropped by a branch.
  const { def: relayDef, problem: relayProblem } = relayDefFor(cfg, workspace.name, dir, row);
  const relay = chainIn(relayDef, workspace.name, row, { packet: packetFor(cfg, workspace.name) });
  // The workspace's approval pipeline, for the one-law section of the brief — null where
  // it declares none, and then the brief has no such section.
  const approval = approvalPipeline(cfg, workspace.name);
  const opened = await launch(
    cfg,
    dir,
    // `autoEndorse` is resolved here rather than inside `prMode`, deliberately: `prMode`
    // is null on a repo with no GitHub remote, and what happens to a bead this session
    // files has nothing to do with GitHub. Coupling the two is the bug this file already
    // fixed once, when a repo `gh` could not see got no discovery ending at all.
    workPromptFor(workspace.name, subject, attempt, await prMode(cfg, dir, workspace.name), ownerName(cfg), {
      autoEndorse: autoEndorseAllowed(cfg, workspace.name),
      remoteSsh: remoteSshFor(cfg, workspace.name),
      remoteBeadsDir: remoteBeadsDirFor(cfg, workspace.name),
      // No `notes` and no `debriefs` any more (bc-dgx7.4): the session's first call is
      // `b7e-context`, which reads both — the same `notesFor` and the same
      // `debriefFamily` this used to run at launch — so the brief carries instructions
      // and not data. See `contextStart`.
      repo,
      // Off `row` rather than `bead`, and that is the whole reason this is resolved here:
      // the caller's queue row carries an id and a title, where the description and the
      // labels this reads come from the `bd show` the endorsement gate has already paid
      // for. A brief is a pure function of its arguments (see `workPromptFor`), so the
      // section is built out here and handed in as text.
      edit: editBriefFor(row, { owner: ownerName(cfg) }),
      // bc-fvmx: what the files this bead will touch have carried before, and which specs
      // cover it. Built out here for the same reason `edit` and `notes` are — it reads the
      // corpus off a disk and the requirement index out of the common repo, and the brief
      // stays a pure function. '' on every install without a corpus, which is all of them
      // but the one.
      requirements: await requirementsForBead(cfg, row, dir),
      // bc-xl7n.293: the outside tools this checkout's `.beadcause/tools.json` declares, and
      // which are missing on this host — built out here because it runs each tool's check.
      // '' for every repo that declares none.
      toolset: await toolsetSection([dir], { workspace: workspace.name, owner: ownerName(cfg) }),
      // bc-xl7n.404: only where `b7e-affected` has suites to name. See `affectedReadable`.
      affected: affectedReadable(dir),
      // bc-eqn1.8.5: the claim step, only while management is on. Built out here because
      // `isOn` reads the management record off disk and the brief stays a pure function.
      claim: await claimStepFor(workspace.name, row),
      // Built out here for the same reason `edit` is: it reads the config as well as the
      // bead, and the brief stays a pure function of its arguments. `null` on every
      // workspace with no relay declared, and on every bead whose assignee is a person
      // rather than a role — which is most of every tracker.
      relay,
      // And the approval pipeline, for the same reason — null where none is declared.
      approval,
      // Why the last attempt ended, and what this one runs on (bc-ip8t0.14).
      lastOutcome: previous,
      // bc-jdmuj: every recorded attempt, not only the last — lib/attemptdigest.js.
      attempts: attempt > 1 && failed.length ? retryDigest(await gatherAttempts({ workspace: workspace.name, bead: row.id, dir, outcomes: failed }), previous) : '',
      escalation: escalated ? { model, effort, from } : null,
    }),
    windowTitle('▶', row.id, repo, row.title, workspace.name),
    {
      kind: 'work',
      doneFile,
      bead: row.id,
      model,
      effort,
      workspace: workspace.name,
      bd,
      // The same name the brief asks for, on the command line, so it holds from the first
      // instant rather than from whenever the model runs rename-session.sh (bc-tnd4y.6).
      name: workSessionName(workspace.name, row.id, row.title),
    }
  );
  // `tier` travels back beside the model the launch actually used, because a model with
  // no tier beside it cannot be read: "opus" is the answer for a hard bead and the answer
  // for a bead nobody rated, and those are the two things a card most needs to tell
  // apart. `''` for the unrated bead and `null` where the labels contradicted each other.
  //
  // `relayProblem` travels the same way and for the same reason the tier does: it is a fact
  // about *this launch* that nothing downstream can recompute. The definition is read off a
  // checkout that a branch may rewrite a minute later, and re-reading it from the card
  // would be showing what the file says now rather than what this window was opened under.
  // `null` on every launch — which is every launch today, since no checkout ships a
  // `.beadcause/relays.yaml`. A sentence here is never a hold: the window is already open by
  // the time it is returned, and saying it is lib/advocate.js's (bc-ogicx.6).
  //
  // And `dept` beside it, for the sharpest version of the same argument (bc-ogicx.6). The
  // department is derived from the **assignee**, and this window's first act is
  // `bd update --claim`, which overwrites it — so a caller that re-derived the department a
  // minute from now would get `null` for every window that had started work, which is every
  // window a capacity would have to count. It is written down here or it cannot be known at
  // all. `relay.dept` and not `departmentOf` directly: a bead whose only claim on a
  // department is a label, with a person for an assignee, gets no chain and therefore no
  // department, and must not be counted against a ceiling it is not under.
  return {
    ...opened,
    tier,
    effort: effort || null,
    repo: repoSummary(repo),
    relayProblem: relayProblem || null,
    dept: relay?.dept || null,
  };
}

/**
 * The brief for an **effort worker**: a window that plans an epic and does none of its work.
 *
 * This is the other half of lib/plan.js, and the sentence it exists to say is the first
 * one in it — *do not implement anything*. Every other brief this file writes ends in a
 * delivery, so an agent handed an epic and a list of ready children has every prior and
 * every habit pointing at writing the code; being told what to do is not enough on its
 * own, and the brief has to say what **not** to do, early, and say why it is not a
 * demotion. The why is real: one window doing five beads is bounded by one context and one
 * two-hour timeout, and five windows doing one bead each are not.
 *
 * Four things it pins down, and each is a way an unattended planner goes wrong:
 *
 * - **One group is one window, and one window is one checkout.** Since bc-l853.4 a bead
 *   names its repo and `resolveSessionRepo` opens exactly one, so a group spanning two
 *   repos is a plan that cannot be carried out. `validatePlan` refuses it, but the brief
 *   says it first — a refusal at the end of an hour of planning is a worse way to learn it.
 * - **Filing is allowed; endorsing is not.** An effort worker deciding a bead should exist is
 *   exactly what bin/file.js is for, and what comes back is `unendorsed` and therefore not
 *   workable by anything. That is the gate doing its job, not an obstacle to route around:
 *   lib/endorse.js is two layers precisely so that no agent — including this one, planning
 *   its own subtree — can put an unattended hour onto work nobody has looked at. A group
 *   may name an unendorsed bead; it simply will not dispatch until Adam has tapped it.
 * - **The plan is a document, not this window.** It writes the plan and exits. Nothing is
 *   held open, nothing is waited for, and a later tick re-opens a planner against the same
 *   epic when there is something new to plan — which is why the state has to be on the
 *   bead and why this session may not treat itself as a supervisor that stays up.
 * - **It does not close the epic.** An epic is its children; the promotion bead and the
 *   close come later, off evidence this window cannot have yet.
 *
 * `kids` is the epic's ready children as the survey saw them — the beads there are to
 * group. `revising` is true when the epic already carries a plan and is being re-entered
 * because something appeared that no group names; the brief then says so, because a
 * planner that does not know it is revising writes a plan that silently drops the groups
 * already under way.
 *
 * Exported for the reason `workPromptFor` and `conflictPromptFor` are: a brief is the
 * whole of what an unattended session is told, and test/planbrief.mjs reads this one
 * rather than opening a window to find out what it said.
 */
export function planPromptFor(
  workspace,
  epic,
  kids = [],
  owner = ownerName(),
  { repo = null, revising = false, autoEndorse = false, asked = [] } = {}
) {
  const id = epic.id;
  // bc-ar647.4: what a person asked for in the plan view — a decline's reason, or "change
  // group X's prompt to say…". Quoted whole, because it is the reason this window exists.
  const asks = (asked || []).filter((x) => x && String(x.ask || '').trim());
  const asksText = asks
    .map((x) => {
      const what = x.kind === 'decline' ? 'declined the plan' : x.group ? `asked about "${x.group}"` : 'asked about the plan';
      const quoted = String(x.ask).trim().split('\n').map((l) => `> ${l}`).join('\n');
      return `${x.by || owner} ${what}:\n\n${quoted}`;
    })
    .join('\n\n');
  const n = kids.length;
  const list = kids.length
    ? kids.map((k) => `    bd show ${k.id}    # ${k.title || '(untitled)'}`).join('\n')
    : '    (none are ready yet — see below)';
  // The notes and the debriefs this used to render inline now come from `b7e-context`,
  // the first line of `Start:` (bc-dgx7.4; see `contextStart`). A planner is still the
  // reader tier 4 serves best — the reports its children's runs left are the only
  // first-hand account of which parts of this epic turned out to be entangled — and
  // `b7e-context` reads the same `debriefFamily`, so it gets exactly those reports.
  const filed = autoEndorse
    ? `They are workable as soon as they exist, because this workspace's space has \`autoEndorse\`
on — so a bead you file can be dispatched by the very next tick. That is a reason to be
careful about what you file, not a reason to file less.`
    : `They arrive **unendorsed**, which means nothing will open a session on one until ${owner}
endorses it from their phone. That is the gate working. You may name an unendorsed bead in
a group — the group simply will not dispatch that bead until it has been looked at — and
you may **not** try to endorse it. There is no path here by which an agent endorses its own
subtree, and there is not meant to be.`;

  return `You are the **effort worker** for **${workspace}/${id}**, opened automatically by the
${workspace} advocate in beadcause. **${owner} is not at the keyboard.**

> ${epic.title || '(untitled)'}
${repoNote(workspace, repo)}
**Do not implement any of this epic.** That is the whole of what makes this window
different from every other one beadcause opens, so it is worth a sentence on why: an epic
worked by one session is bounded by one context window and one two-hour timeout, and it
either runs out of room halfway or holds a worker slot for a day. Your job is to turn this
epic into **groups of beads that other windows will each do**, and then to stop. You will
usually write no code at all.
${revising && asks.length
    ? `
**${id} already has a plan, and you are revising it because ${owner} asked you to.** They
read it in the plan view and said this about the revision that is on the bead now:

${asksText}

That is the change to make. Read the existing plan first:

    bd comments ${id}

The last comment carrying a \`beadcause:plan\` block is the live plan. Rewrite it so it answers
what was asked — and only that, where the ask is narrow: a group nobody asked about is a
group ${owner} may already have endorsed, and changing it makes them endorse it again.
**Keep the groups that are already under way as they are** — windows may be open on them
right now. If what they asked for cannot be done (it breaks a rule the plan tool enforces,
or it is wrong for a reason you can see and they could not), file the closest plan that
does what they meant, and say why in its \`why:\`. This is the planner's revising mode, not
a fresh plan: do not fall back to grouping the beads from scratch.
`
    : revising
    ? `
**${id} already has a plan, and you are revising it.** Something is ready under this epic
that no group names — most likely a bead a child-worker filed and ${owner} has since
endorsed. Read the existing plan first:

    bd comments ${id}

The last comment carrying a \`beadcause:plan\` block is the live plan. **Keep the groups that
are already under way as they are** — windows may be open on them right now, and a group
you rename or re-cut is a window briefed on a plan that no longer exists. Add what is new,
adjust what has not started, and leave the rest alone.
`
    : ''}
Start:

${contextStart(workspace, id)}
    bd update ${id} --claim

${n === 1 ? 'One bead is' : `${n} beads are`} ready under it right now:

${list}

Read every one of them, and read the epic's own description properly — it is the only
statement of what the whole thing is for, and the children are usually a partial account
of it.

**Some of those may sit a level or more below ${id}** — a sub-epic's children, or a bead a
child-worker filed under its own bead rather than under the epic. Group them exactly as you
would a direct child: a group may name anything under ${id} **at any depth**, and the plan
tool checks membership against the tracker's parent edges rather than against the shape of
an id. It is worth knowing why that matters, because it used to be the other way round: a
bead ready under this epic that no group names is what re-opens a planner here, so a
grandchild you cannot group is a bead the plan is required to cover and forbidden to
name — which is two wasted planner windows and then one window per bead.

## What you produce

**1. The beads that should exist.** If the epic implies work nobody has filed, file it:

    ${FILE_CMD()} -w ${workspace} --from ${id} <<'EOF'
    - title: <one line>
      type: task
      priority: 2
      complexity: medium    # low | medium | high — how hard it is, not how much it matters
      description: |
        What needs doing and why.
      acceptance: How we would know it is done.
      rationale: Filed while planning ${id}.
    EOF

${filed}

File nothing where the children are already right. A plan that invents work to look
thorough costs somebody a window each.

**2. The groups.** Each group is **one session, in one checkout, doing those beads as one
change.** That is the judgement this window exists to make, and the two rules around it are
hard:

- **A group may not span repos.** A bead names its checkout (its \`repo:\` label) and one
  window opens in exactly one of them. Two repos means two groups, always — an epic
  touching three repos needs at least three child-workers, and the plan has to say so
  rather than have it discovered at launch.
- **A bead belongs to exactly one group.** Two windows on one bead is two sessions writing
  the same file with no way to see each other.
- **Two groups may not expect to touch the same file.** Say what each group will touch, in
  \`files:\` — paths or globs, and it is fine to leave it off a group you cannot forecast.
  Where two groups do declare a file in common the plan is **refused**, because you are the
  only person who will ever be in a position to split them: everywhere else in beadcause a
  file collision is arbitrated after two windows are already in it, and a plan is the one
  document where it can simply not be created. Decide which group owns the file and say so
  in the other group's prompt — merging two groups that are not one change is the wrong way
  out of that refusal, and \`files:\` is optional precisely so a group can leave off a file
  it is not claiming.

**What a group is for.** A group is not a folder and it is not a way of keeping related
work together. It is the claim that these beads **cannot sensibly be done apart**, and a
group wants at least one of these two things to be true of it — both are from real plans in
this repo:

- **A later bead cannot be written until an earlier one's *decision* exists**, not merely
  until its code does. One bead has to choose the shape of a thing and the other has to
  describe that shape or assert it; the second window cannot start until the first has
  decided, and no dependency edge says "until it is decided".
- **Splitting them would put half a mechanism in each pull request** and leave main
  coherent in neither — a field written by one bead and read by the other, a rule stated in
  one and enforced in the other.

**Shared files are not a reason to group, and neither is "same subsystem" or "same
author".** Grouping to avoid a file collision buys protection you already have: the merge
queue downmerges the base into each branch before it merges it, so two pull requests over
one file are serialised, not conflicted. Measured on bc-y3qk — four beads went in one group
because they all lived in \`lib/sync.js\` and one block of \`lib/server.js\`; they ran as four
windows anyway and merged as four pull requests seven minutes apart, three of them touching
the same three files, with no collision at all.

**And over-grouping costs something you will never be shown.** A four-bead group is one
window, so it is three windows that did not run — three unattended hours spent one after
another instead of at once, and nothing anywhere reports that. Under-grouping is loud: a
window arrives, finds it cannot do its bead alone, and says so. Over-grouping is silent. So
where neither test above clearly says yes, split.

Group the beads that only make sense done together, and split the ones that do not. Beads
you left in no group are not lost — they are dispatched on their own, one window each, the
way they would have been without you.

**3. Each group's prompt.** This is what the planning was *for*: a paragraph or two saying
what the group is, what it has to end up doing, what order the parts go in, and anything
you worked out reading the code that the beads themselves do not say. It is injected into
the child-worker's standard brief as a quoted section — it does not replace it, so do not
write the endings, the delivery command, or anything about what the session owes at the
end. beadcause writes those, and the plan tool will refuse a prompt that tries to.

**4. File the plan:**

    ${PLAN_CMD()} -w ${workspace} -b ${id} <<'EOF'
    why: <one or two sentences: why the work is cut into these groups, in this order>
    groups:
      - name: <short name for the group>
        beads: [${kids[0]?.id || `${id}.1`}${kids[1] ? `, ${kids[1].id}` : ''}]
        files: [<the files or globs this group expects to touch, or leave it out>]
        prs:
          - repo: <the checkout the pull request opens in>
            title: <what that pull request will be called>
        prompt: |
          What this group is, and what the session doing it needs to know.
    EOF

It validates the whole plan before it writes anything — every bead is under ${id}, no bead
is in two groups, no two groups expect to touch one file, no group spans repos, every group
says how many pull requests it opens and where. A refusal names the one thing that is
wrong; fix it and run it again. When it
writes, it marks ${id} planned, hands it back to the queue, and prints the groups.

**From then on this window is done.** The plan waits for ${owner} to endorse it — in most
spaces no group dispatches until a person has said yes to it, and a plan you revise waits
again only for the groups you changed — and then a tick opens one session per group. That
endorsement is ${owner}'s, never yours, and nothing you write on the bead stands in for it.
You do not wait for them, you do not watch them, and you do not hold this
window open: the plan is on the bead, so a later tick can re-open a planner against it when
there is something new to plan — and that is what happens if a child-worker files work and
${owner} endorses it.

**How anyone tells afterwards whether the plan dispatched.** Not you — you will have exited
by then — but you may be the planner re-opened on this epic later, and then this is the
first thing to check. When a group takes a window, the advocate stamps the epic
\`${DISPATCHED_PREFIX}<the group's name, slugged>\`, one label per group:

    bd show ${id}    # its labels

\`${PLANNED_LABEL}\` with a \`${DISPATCHED_PREFIX}\` label per group is a plan that ran.
\`${PLANNED_LABEL}\` with none of them and nothing under it started is most often a plan still
waiting for that endorsement, which the epic's card says in as many words. \`${PLANNED_LABEL}\`
with none of them, over children that are in progress or closed, is a plan
that was passed over and children that went out one window each — which has happened
(bc-y3qk: two groups planned, five windows opened) and is invisible from every other
surface, because the label, the plan comment, the epic's status and the children's statuses
all look identical either way. If the marks are missing and you can read the daemon's log,
the fallback is the wording of the launch line: \`opened a session on <bead> for "<group>"
in ${id}'s plan\` is a group, and a bare \`opened a session on <bead>\` is not.

**Do not close ${id}.** An epic is its children. When every bead in the plan has closed,
beadcause files a promotion bead for the epic by itself — the unit that goes through UAT
and production — and there is nothing for this window to do about that either.

## If you cannot plan it

- **It needs a decision from ${owner}** — a question they can answer from a phone, and the
  epic waits behind it:

      ${ASK_CMD()} -w ${workspace} -t '<the question, in one line>' --blocks ${id} <<'EOF'
      What you need, and why the epic cannot be planned without it.

${askTemplate('      ')}
      EOF

  The block goes last and nothing follows it: it is what turns the ask into buttons on a
  phone, and the prose above it is only the context for it. One option carries
  \`recommended: true\` — you have read the epic and they have not. One question per bead;
  two things to decide is two of these. If it is a fact rather than a choice there is
  nothing to offer, and \`--no-options\` says so.

- **The epic is not really one** — it is a single change wearing an epic's type, or its
  children are three unrelated things. Say so in a comment, hand it back, and stop:

      bd comment ${id} "<what you found, and what you would do instead>"
      bd update ${id} --status open --assignee ""

  Handing it back matters: a claimed bead is out of the advocate's queue, so an epic left
  claimed is one nothing picks up again.

Then rename this session to its own current name with \`DONE-\` in front, and make the last
line of your final message this marker, on its own with nothing after it:

    ** BEAD WORK DONE ** CAN BE CLOSED **

A plan is not a deploy and not a rebuild — nothing you did here changes what is running, so
that is the only marker an effort worker ever writes.
`;
}

/**
 * Open the planning window for an epic.
 *
 * Same door as `openWorkSession` and deliberately the same four refusals in front of it: an
 * unendorsed epic may not be planned any more than it may be worked, a superseded one
 * is somebody else's work either way, one blocked on a bead in another tracker is waiting
 * on that tracker rather than on a plan, and a closed one has nothing left to plan. A
 * planner is cheaper than a worker but it still files beads, still claims the epic, and
 * still costs an unattended window — there is no version of "it is only planning" that
 * earns a weaker gate. The closed one bites hardest here: bin/plan.js ends by *reopening*
 * its epic so the plan is visible to the queue, so a planner opened on an epic that closed
 * while the survey ran would reopen it as its last act. See lib/stillopen.js.
 *
 * **And a fifth refusal with them**: an epic with nothing decided above it may not be planned
 * either, and planning is where it would matter most — a planner's whole job is filing
 * children, so one opened under nothing would grow a subtree nobody had decided to have.
 * See lib/underroot.js.
 *
 * **And a sixth, which lands hardest here of the three doors**: a container may not be
 * planned. A planner's job is to cut an epic into the children that finish it, and a
 * standing root is never finished — bc-w156's own acceptance is that it must exist and
 * not be closed. Decomposing a shelf produces work nobody asked for, filed under a bead
 * whose whole purpose is that other people's work arrives there. See lib/container.js.
 *
 * The window is marked `✎` rather than `▶` so a screen full of iTerm tabs says which one is
 * thinking and which ones are typing.
 */
export async function openPlanSession(cfg, workspace, bead, { kids = [], revising = false, asked = [], doneFile = null, bd = null, ps = null } = {}) {
  const row = assertNotContainer(
    assertNotShipBead(assertStillOpen(assertNotHandWorked(assertNotBlockedElsewhere(assertNotSuperseded(await assertEndorsed(bd, workspace, bead))))))
  );
  await assertUnderRoot(bd, workspace, row);
  await assertNoOtherWindow(workspace.name, row.id, { ps });
  const { dir, repo } = resolveSessionRepo(cfg, workspace, row);
  const opened = await launch(
    cfg,
    dir,
    // `row` throughout, for `openWorkSession`'s reason and with none of its complication:
    // a planner's extras arrive as `kids`, so there is nothing on the caller's object that
    // the `bd show` above does not already have. `bead` may be a bare id string, and
    // `bead.id` on one is `undefined`. See bc-xl7n.43.
    planPromptFor(workspace.name, row, kids, ownerName(cfg), {
      repo,
      revising,
      asked,
      autoEndorse: autoEndorseAllowed(cfg, workspace.name),
    }),
    windowTitle('✎', row.id, repo, row.title, workspace.name),
    { kind: 'plan', doneFile, bead: row.id, workspace: workspace.name, bd }
  );
  return { ...opened, repo: repoSummary(repo) };
}

/**
 * Open the Effort Advocate on one owned root.
 *
 * The third door into an unattended session, and deliberately behind the same four
 * refusals as the other two: an unendorsed epic may not be advocated any more than it may
 * be worked, a superseded one is somebody else's work either way, one blocked on a bead
 * in another tracker is waiting on that tracker rather than on this agent, and a closed
 * one has nothing left to plan — that last one bites here exactly as it does for the
 * planner, because this agent's job includes filing children and a window opened on an
 * epic that closed while the request was in flight would file them under finished work.
 *
 * **And a fifth, which is this door's own.** `wantsAdvocate` (lib/effortadvocate.js) says
 * no to a bead that is not a root, and no to a root nobody owns — there is nobody for it
 * to report to. Not to a crash the app filed on itself, since bc-xtxbp: who filed a root
 * is not a reason it cannot be planned. Refused rather than filtered, and loudly, for lib/endorse.js's reason:
 * a button that does nothing reads exactly like a button that is broken.
 *
 * **And one refusal that is deliberately *not* here, which is the only asymmetry between
 * the three doors.** `assertNotContainer` guards `openWorkSession` and `openPlanSession`
 * and must never be added to this one. A container is a standing root (bc-w156, bc-xl7n),
 * and this agent is exactly what a standing root is meant to have: it is re-entrant, it
 * belongs to its epic for as long as the epic is open, it files children *under* the
 * root, and it never closes it. Guarding this door too would point the one agent that
 * looks after standing roots at everything except standing roots. See lib/container.js.
 *
 * Opened as `effort-advocate`, which is what gets it the right allowlist — `bd create`,
 * which no other unattended agent here has — and the right role in front of it. The
 * window is marked 🧭 so a screen of iTerm tabs says which one is planning an epic, where ▶
 * is typing and ✎ is thinking about an epic.
 */
export async function openEffortAdvocateSession(
  cfg,
  workspace,
  bead,
  { kids = [], tree = [], plan = null, reason = '', doneFile = null, bd = null, deliveryCard = () => null } = {}
) {
  const row = assertNotShipBead(
    assertStillOpen(assertNotHandWorked(assertNotBlockedElsewhere(assertNotSuperseded(await assertEndorsed(bd, workspace, bead)))))
  );
  // `rowIndex` with the children the caller already read: a `bd show` row carries its
  // `parent`, so a nested epic is refused here (bc-gjuje.4), and `kids` lets a top-level
  // task with children in (bc-gjuje.2). Both doors that reach this pass `kids`.
  const index = rowIndex(row, kids);
  if (!wantsAdvocate(row, index)) throw advocateRefusal(row, index);
  // A sentence of its own rather than a fourth branch of `advocateRefusal`, because it is
  // a different kind of no: those say this bead may *never* have an advocate — not a
  // root, nobody owns it — and this one says it has one and somebody switched it
  // off. Refused here rather than only in the daemon so the two doors agree:
  // lib/advocate.js's `reenter` already skips a paused epic, and a button that opened one
  // anyway would be the one way round the pause.
  if (isPaused(row)) {
    throw Object.assign(
      new Error(
        `${row.id}'s advocate is paused — nothing is being dispatched under it. Resume it from its card on the console first.`
      ),
      { status: 409, paused: true }
    );
  }
  const { dir, repo } = resolveSessionRepo(cfg, workspace, row);
  const opened = await launch(
    cfg,
    dir,
    // `EFFORT_ADVOCATE` and not `'worker'`, which is the copy-paste this line exists to
    // not be: the other two doors read the worker's store because a worker is what they
    // open, and an Effort Advocate handed those notes would be reading somebody else's
    // memory while the brief told it they were its own. It is re-entrant, so its own
    // store is the only thing that carries between its runs at all — see
    // `effortAdvocatePrompt`.
    effortAdvocatePrompt(workspace.name, row, kids, plan, ownerName(cfg), {
      reason,
      deliveryCard,
      // bc-khoe.33: what `kids` cannot show. A plan may name a bead under this epic at any
      // depth, so the brief has to be able to show one; `advocatedRoots` already built this
      // beside `kids` off one index, and the door that has no index passes nothing.
      tree,
      notes: await notesFor(dir, EFFORT_ADVOCATE, row),
      // Tier 4's read half, and for a root `debriefFamily` narrows to the root itself:
      // no parent, so no siblings, so this is *previous runs at this bead* and nothing
      // else. That is exactly what a re-entrant supervisor wants and it is why this is
      // not the dilution `notesBrief` refuses two paragraphs above — a debrief is picked
      // by the graph, not by vocabulary, so the children cannot flood it.
      debriefs: await debriefsFor(dir, row),
      ...(await requirementsExtras(cfg, workspace, row, dir, bd)),
    }),
    windowTitle('\u{1F9ED}', row.id, repo, row.title, workspace.name),
    // **`bead` alongside `agent`, which was the one bead-shaped door that passed neither**
    // (bc-nib3.9). It is what stamps `BEADCAUSE_BEAD`, and without it `beadcause-memory
    // debrief` refuses in the one window that is opened, closed and re-opened on the same
    // bead for weeks — the refusal is right for a ship or rebase window, which is about a
    // pull request rather than a bead, and wrong here. Not an oversight in tier 4: this
    // agent landed after tier 4 was written and the merge took the union of the two
    // signatures without deciding this. The decision is now made, and its two halves are
    // this argument and the closing step in `effortAdvocatePrompt`.
    //
    // **One honest delay, and it is the store's own documented failure mode rather than a
    // new one.** A debrief is staged at `refs/beadcause/debrief/<bead>` and folded into the
    // archive by `archiveSession`, which runs over the advocate's *worker* records — and an
    // advocate window is not one of those, so nothing archives it when it closes. What this
    // agent writes therefore waits for the next archived session on the same epic, which is a
    // planner or a worker window, and arrives stamped with a time plainly older than the
    // session it rides in with. That is exactly the case lib/memory.js describes for a
    // daemon that was down at the wrong minute, and the alternative — refusing the write —
    // is what this bead was filed to stop. Archiving the advocate window itself is bc-nib3.13.
    { kind: EFFORT_ADVOCATE, doneFile, agent: EFFORT_ADVOCATE, bead: row.id, workspace: workspace.name }
  );
  return { ...opened, repo: repoSummary(repo) };
}

/**
 * The step that says what the bead exercises, ahead of the delivery command — bc-eqn1.8.5.
 *
 * lib/claimgate.js refuses a delivery while management is on unless the work bead declares
 * controls, requirements or `exercises:none`, so a brief that does not say how to declare
 * would turn every ordinary delivery into a refusal and a card. '' while management is off
 * (the brief is then byte-identical to what it was: beadcause runs with the layer absent,
 * bc-7r4l, so both modules are imported only once it is on) and '' when the bead already
 * declares a claim. Self-contained so the compliance plugin (bc-pcbu2) can lift it out.
 */
export async function claimStepFor(workspace, row) {
  try {
    const { isOn } = await import('./management.js');
    if (!(await isOn())) return '';
    const { declaredClaim, NO_CLAIM_LABEL } = await import('./claimgate.js');
    if (declaredClaim(row).declared) return '';
    return `
**Before you deliver, declare what this bead exercises.** Management is on, and the merge
queue refuses a delivery whose bead declares no control, no requirement and not that it
exercises none. Either name the controls it bears on:

    beadcause-controls declare ${workspace} ${row.id} <control-id...>

or, if it bears on none, say so (this sets the \`${NO_CLAIM_LABEL}\` label):

    beadcause-controls none ${workspace} ${row.id}
`;
  } catch {
    return '';
  }
}

/**
 * The requirements section for a worker's brief — bc-fvmx's read half.
 *
 * Here rather than in lib/reqbrief.js because this is the part that knows where a session
 * is being opened, and there is exactly one caller. Silent and non-throwing on every path:
 * no corpus, no surface, no edges and a failed lookup all produce '', which is the same
 * brief that shipped before this existed.
 */
async function requirementsForBead(cfg, row, dir) {
  const dirs = [dir].filter(Boolean);
  const where = corpusDir(cfg, dirs);
  if (!where) return '';
  return requirementsFor(row, dirs, loadCorpus(where));
}

/**
 * What the Effort Advocate is handed about requirements — the corpus, and its glean backlog.
 *
 * Assembled here rather than inside the brief for the reason every other prompt in this
 * file states: `effortAdvocatePrompt` is a pure function of its arguments so a test can
 * assert every branch of it without a tracker, a corpus or a window. Anything that needs
 * a disk read or a `bd` call is done on this side of that line.
 *
 * Both halves fail soft and independently. No corpus on this machine — which is every
 * personal install — means no requirements section at all, not a broken one; a `bd list`
 * that fails costs the glean paragraph and nothing else. A brief is what an unattended
 * session gets *instead of* a conversation, so it must never be the thing that stops one
 * opening.
 *
 * The backlog is narrowed to this epic's own subtree by the dotted id convention beads
 * already uses (`bc-fvmx.4` is under `bc-fvmx`) plus an explicit parent match, because a
 * Effort Advocate is answerable for its own tree and being handed another epic's landed work
 * would be an invitation to write on beads that are not its business.
 */
async function requirementsExtras(cfg, workspace, row, dir, bd) {
  const dirs = [dir].filter(Boolean);
  const where = corpusDir(cfg, dirs);
  const corpus = where ? loadCorpus(where) : null;
  if (!corpus?.ids?.size) return { corpus: null, gleaning: [] };

  let gleaning = [];
  try {
    // `listLabelAny`, not `listLabel`: the label is applied when a bead lands, which is
    // when it closes, so the ordinary live-issues filter would answer nothing forever.
    const owed = (await bd?.listLabelAny?.(workspace.name, GLEAN_LABEL)) || [];
    gleaning = owed
      .filter((k) => k?.id && (k.parent === row.id || String(k.id).startsWith(`${row.id}.`)))
      .map((k) => ({ bead: k.id, title: k.title || '', ...(gleanRecord(k) || { commit: '', files: [] }) }))
      .filter((k) => k.commit);
  } catch {
    // A tracker that cannot answer costs this paragraph, not the window.
  }
  return { corpus, gleaning };
}

/**
 * Why this bead may not have an advocate — a 409 with the reason in it, matching
 * lib/endorse.js, lib/superseded.js and lib/stillopen.js field for field.
 *
 * The sentence names which of the two it is, because both are things you can fix from the
 * phone. There used to be a third — "it is a crash the app filed on itself" — and it went
 * with the gate it explained (bc-xtxbp); a refusal no code can produce is a sentence
 * that only misleads whoever reads it here.
 *
 * The first sentence changed with bc-htoy and the fix it names changed with it: it used
 * to say "it is not a P0", whose only remedy was to raise the priority of a bead nobody
 * thought was urgent. Making it an epic is now the honest fix, and it is the one the
 * message points at.
 */
function advocateRefusal(row, index = rowIndex(row)) {
  // bc-gjuje.2/.4: the first no is now lib/effortadvocate.js's own sentence, because "not
  // an effort" has two fixes — label it `effort` (or make it an epic), or, for a nested
  // bead, nothing: its parent's advocate already plans it.
  const notEffort = notAnEffortBecause(index, row?.id);
  const why = notEffort
    ? `${notEffort}${/under |closed/.test(notEffort) ? '' : ' — label it `effort` or make it an epic and it can have one, at any priority'}`
    : 'nobody owns it, so there is nobody for an advocate to report to — set an owner first';
  return Object.assign(new Error(`${row?.id || 'that bead'} may not have an Effort Advocate — ${why}`), {
    status: 409,
    unadvocatable: true,
  });
}

/**
 * Can this session deliver through a pull request, and against what?
 *
 * `null` means no, and every "no" here is a state rather than a failure: PR delivery
 * switched off in config, no `gh` on the Mac, or a checkout with no GitHub remote —
 * a scratch tracker under `~/beads/` has none, and there is nothing wrong with that.
 * The session then gets the older brief, closes its own bead, and the repos that *do*
 * have remotes are unaffected. One unremoted workspace must never be able to stop the
 * advocate opening sessions on the others.
 *
 * Asked per launch rather than cached with the config, because the answer is per
 * repo. `available()` inside it is cached, so this costs one `gh repo view` per
 * session opened, which against the twenty seconds an iTerm window takes to come up
 * is nothing.
 */
export async function prMode(cfg, dir, workspaceName = null) {
  if (cfg.pr?.enabled === false) return null;
  if (!(await github.available()).ok) return null;
  const repo = await github.slugFor(dir);
  if (!repo) return null;
  // Both PR answers come from one place, resolved for this workspace's space — the
  // same call `bin/deliver.js` makes, so the brief and the command cannot disagree
  // about which ending this session is heading for.
  const policy = prPolicyFor(cfg, workspaceName);
  return {
    repo,
    // And through the same helper, for the same reason. The brief tells the session to
    // merge `origin/<base>` into its branch before delivering; in a multi-repo workspace
    // `pr.base` is the fallback rather than the answer, so a brief that read it directly
    // would send a session working a `develop` repo to merge `origin/main` — a branch it
    // has no business in, or none at all. See lib/prbase.js.
    base: await baseFor(cfg, workspaceName, dir),
    // The same fallback `bin/deliver.js` uses, because this is the sentence that
    // promises what that command will do and the two must not disagree.
    method: cfg.pr?.mergeMethod || 'merge',
    // Does the delivery end in a merge, or in a question? It decides which of two
    // endings the brief describes and which marker line the session is asked to write,
    // and those have to agree with what `beadcause-deliver` will actually do — a brief
    // promising a merge to a session whose delivery then files a question is how you
    // get a window that reports work as landed and a bead that says otherwise.
    autoMerge: policy.autoMerge,
    // Whether the merge waits on an approving review. Only ever true alongside
    // `autoMerge`, and it changes two sentences rather than the ending: the brief must
    // not promise a merge "once the checks report" in a space where green checks are
    // explicitly not enough, and the reason a delivery hands over is one item longer.
    requireApproval: policy.autoMerge && policy.requireApproval,
    // And whether the merge then deploys itself, which is the other end of the same
    // promise. It changes no ending and one sentence: the printed command asks for
    // `--owed "…deploy, rebuild…"`, and in a repo whose merges ship themselves the honest
    // answer to that is usually nothing at all. A session that declares a deploy owed
    // there sends Adam a notification about a tap that is not his to make, over work the
    // release queue is about to put live on its own.
    //
    // Resolved without the epic layer on purpose. lib/autoship.js walks up from the bead
    // *the merge delivered*, which is a walk this brief could make and should not: the
    // answer is read again at merge time, from a tracker that may have moved in the hour
    // between, and a brief is better saying what the repo does than guessing what one
    // label above this bead will still say by then.
    autoShip: policy.autoMerge && autoShipAllowed(cfg, workspaceName),
    // Whether anything reads the diff before the queue merges it — bc-ip8t0.2. It decides
    // whether the brief promises a ReviewAdvocate, and that promise has to be the same
    // answer the queue's gate reads (`prPolicyFor` → `reviewGated`), or a worker is told
    // a safety net exists in exactly the workspaces where it does not.
    reviewRequired: policy.autoMerge && policy.reviewRequired === true,
    deliver: DELIVER_CMD(),
    // `propose` used to be handed out here too, which is the shape of the bug this
    // file just lost: the propose command was only reachable through a PR mode, so a
    // repo `gh` could not see had no way to propose anything. It is a constant in this
    // module and the brief now names it directly, whatever GitHub says.
  };
}

/**
 * The send-off: a geyser of beads bursts up from the bottom, bounces, and rolls off.
 *
 * A worker window used to vanish the instant `claude` stopped, and that is the one
 * thing a finished run and a crash look identical doing. Nobody is reading that
 * window's scrollback and it has no status line, so the only moment it can ever say
 * "this ended on purpose" is the moment it closes. So it erupts: beads shoot up from a
 * vent in the middle of the bottom row, spray outwards, fall back, bounce, and roll
 * sideways off the screen, and the window closes once the last one is gone — a couple
 * of seconds in which anyone at the Mac can watch a window *finish* rather than merely
 * stop. Nothing about it is uniform: each bead leaves the vent at its own moment
 * (`t0`, front-loaded by `rand() * rand()` — a big first gush thinning to a trickle),
 * climbs to its own height (30–100% of the window: with `g` at 0.005·R, a launch of
 * 0.1·R·u peaks at R·u² — no `sqrt`, which some busybox builds leave out), sprays at
 * its own sideways speed,
 * and has its own bounciness (`e`, 0.3–0.8), so the bounces land at different heights.
 * Each touch of the floor speeds a bead up sideways, so they leave by rolling.
 *
 * The physics is a small awk program. awk is on every machine this runs on (BWK awk on
 * the Mac, mawk or gawk on Linux) and does fractional arithmetic, which the shell does
 * not, and it draws by moving the cursor (`ESC[row;colH`) to each bead's cell and
 * blanking the cell it left — no screen clear, so no flicker. Gravity and roll speed
 * scale with the window's size, so a big window takes about as long as a small one, and
 * a frame cap closes the window even if something keeps a bead on screen. Each frame
 * advances the physics by `D` steps: what a frame costs is mostly the `sleep` it spawns,
 * which is ~50ms on macOS, so fewer, bigger frames keep the Mac near the ~2–3s Linux
 * gets rather than twice that.
 *
 * Three things about its shape are load-bearing:
 *
 * - **It runs after `$?` is captured, never before.** awk and `sleep` both overwrite the
 *   status. The done file is the daemon's only fact about how a session ended (see
 *   `sessionEnding`), so the send-off has to come second — put it first and every
 *   session reports success.
 * - **One line, no newlines.** This is spliced into the middle of a single `&&` chain,
 *   so a newline is a command boundary rather than a character: half of this would run
 *   on its own, immediately, ahead of everything it is supposed to follow. The awk
 *   program is written as statements joined by spaces for that reason.
 * - **No single quote anywhere in the program.** It reaches awk inside `'…'`. ESC is
 *   built with `sprintf("%c", 27)` rather than spelled as an escape, so nothing in here
 *   depends on which awk reads a backslash how. Both rules are checked below at load.
 *
 * The size comes from zsh's own `$LINES`/`$COLUMNS` (set in the interactive shell the
 * window runs), then `tput`, then 24×80.
 */
const BEAD_RAIN = [
  'BEGIN {',
  'srand(); if (R < 5) R = 24; if (C < 10) C = 80; E = sprintf("%c", 27);',
  'n = int(R * C / 4); if (n < 150) n = 150; if (n > 500) n = 500;',
  'g = 0.12 * R / 24; s = C / 80; D = 2;',
  'for (i = 1; i <= n; i++) {',
  'x[i] = C / 2 + (rand() - 0.5) * C * 0.06; y[i] = R;',
  'vy[i] = -0.1 * R * (0.55 + 0.45 * rand());',
  'vx[i] = (rand() < 0.5 ? -1 : 1) * s * (0.12 + rand() * 0.6);',
  'e[i] = 0.3 + rand() * 0.5; t0[i] = int(rand() * rand() * 70);',
  'k[i] = 31 + int(rand() * 6) + (rand() < 0.5 ? 0 : 60)',
  '}',
  'printf "%s[?25l", E; live = n;',
  'for (f = 0; live > 0 && f < 150; f++) {',
  'out = ""; for (j = 1; j <= m; j++) out = out E "[" pr[j] ";" pc[j] "H" E "[0m ";',
  'm = 0; live = 0;',
  'for (i = 1; i <= n; i++) {',
  'if (x[i] < 0.5 || x[i] >= C + 0.5) continue; live++; if (f * D < t0[i]) continue;',
  'vy[i] += g * D; y[i] += vy[i] * D; x[i] += vx[i] * D;',
  'if (y[i] >= R) { y[i] = R; if (vy[i] > 2 * g * D) vy[i] = -vy[i] * e[i]; else vy[i] = 0; if (vx[i] * vx[i] < 4 * s * s) vx[i] *= 1.35 }',
  'r = int(y[i] + 0.5); c = int(x[i] + 0.5);',
  'if (r >= 1 && r <= R && c >= 1 && c <= C) { m++; pr[m] = r; pc[m] = c; out = out E "[" r ";" c "H" E "[" k[i] "m●" }',
  '}',
  'printf "%s", out; fflush(); system("sleep 0.03")',
  '}',
  'printf "%s[0m%s[?25h", E, E',
  '}',
].join(' ');

if (/['\n]/.test(BEAD_RAIN)) throw new Error('BEAD_RAIN must hold no single quote and no newline');

const SENDOFF = `awk -v R="\${LINES:-$(tput lines 2>/dev/null)}" -v C="\${COLUMNS:-$(tput cols 2>/dev/null)}" '${BEAD_RAIN}' </dev/null`;

/**
 * What a launched session runs once `claude` has exited: the status, the send-off, `exit`.
 *
 * **Every session ends its shell, with or without a done file** (bc-2uj4.16.1). This used
 * to return an empty string for `null` — the chat session — on the argument that a window
 * opened to talk in "must come back to a prompt and stay there". What that left was a
 * shell at a bare prompt in a tab nothing would ever close. The ship, conflict, merge and
 * review windows have no done file either, so every one of them ended the same way, and a
 * day's running left a screen of them. Quitting `claude` is how a person says they are
 * finished with that tab; a fresh shell is one keystroke away if they wanted one.
 *
 * So the done file now decides only one thing: whether the status is *captured*. That is
 * the daemon's fact about how an unattended session ended, and it stays exactly where it
 * was — first, before anything that could overwrite `$?`. The send-off and `exit` are
 * unconditional and hang off nothing, so no opener can grow a way to skip them.
 *
 * Exported because the order inside it is the whole of its correctness and nothing
 * downstream can see it: `launch` hands the string to AppleScript, and by the time it
 * is observable it is a window on a screen. test/sendoff.mjs runs this very string in
 * a real zsh and reads the done file back out.
 *
 * `cleanup` is the temp files the *session* owns rather than the daemon — the system
 * prompt, today. The daemon cannot delete them itself: it hands the command to
 * AppleScript and returns, with `claude` yet to read the file, and it never learns when
 * the window closed. So the shell that outlives it does it. Note where they go: after
 * the status capture, never before it. Every `rm` sets `$?` too, and the done file is
 * the daemon's only fact about how a session ended.
 */
export const sessionEnding = (doneFile, cleanup = []) => {
  const parts = [];
  if (doneFile) parts.push(`printf '%s' "$?" > ${shq(doneFile)}`);
  if (cleanup.length) parts.push(`rm -f ${cleanup.map(shq).join(' ')}`);
  parts.push(SENDOFF, 'exit');
  return `; ${parts.join('; ')}`;
};

/**
 * The line a reboot-resumed window runs: `cd`, `claude --resume`, and the same ending
 * every other tab gets.
 *
 * Pure and exported so test/sendoff.mjs can run it in a real zsh, for the reason
 * `sessionEnding` is: once `openResumedWindow` hands it to AppleScript it is a window on a
 * screen. No done file — nothing is waiting to hear how a hand-opened conversation ended —
 * so the command file is the only cleanup, and it goes whether the resume came up or not.
 */
export const resumeCommand = (dir, sessionId, commandFile, { configDir = null, beadsDir = null } = {}) =>
  `cd ${shq(dir)} && ${beadsDir ? `export BEADS_DIR=${shq(path.resolve(beadsDir))} && ` : ''}${configDirClause(configDir)}claude --resume ${shq(sessionId)}${sessionEnding(null, [commandFile])}`;

/** Where Claude Code keeps its config when nothing says otherwise. */
const DEFAULT_CLAUDE_DIR = path.join(HOME, '.claude');

/**
 * The `CLAUDE_CONFIG_DIR` a resumed conversation must run under, as a shell fragment that
 * ends in `&& ` — or `''` when nothing is known, which leaves the decision to the `chpwd`
 * hook exactly as before (bc-4olsx.2).
 *
 * **Why the directory has to be carried at all.** The config dir is the *login*: Adam
 * runs `~/.claude-personal` under `~/projects/` and the default `~/.claude`
 * everywhere else (`_bd_set_workspace` in `~/.zshenv`), and a conversation resumed under
 * the other one bills the other subscription. The hook usually lands on the right one,
 * because it keys off the same directory the conversation ran in — but a session started
 * by hand somewhere the rule does not cover, or with the variable set by hand, would come
 * back under the wrong account with nothing saying so. lib/tabpark.js reads the dir off
 * the live process (`configDirForPid` in lib/claude.js) before it closes a tab, and this
 * is where that fact is spent.
 *
 * **After the `cd`, never before it.** The `cd` fires the interactive `chpwd` hook, which
 * re-exports CLAUDE_CONFIG_DIR from the directory rule; an export ahead of it would be
 * overwritten one statement later. **In the command string, never in an env object** —
 * the tab is a fresh login shell that inherits nothing from the daemon; see the note
 * above `agentExports` in lib/foundation.js for the long version.
 *
 * The default dir is said as `unset` rather than as an explicit path: "absent" is what
 * the session had, and a set CLAUDE_CONFIG_DIR is not guaranteed to be the same thing to
 * Claude Code as an absent one even when it names `~/.claude` — so the conservative
 * reading is to reproduce absence exactly.
 */
export function configDirClause(configDir) {
  const dir = typeof configDir === 'string' ? configDir.trim() : '';
  if (!dir) return '';
  if (path.resolve(dir) === DEFAULT_CLAUDE_DIR) return 'unset CLAUDE_CONFIG_DIR && ';
  return `export CLAUDE_CONFIG_DIR=${shq(path.resolve(dir))} && `;
}

/**
 * The whole line a work session runs, from `cd` to the send-off.
 *
 * Exported and pure for the same reason `sessionEnding` is: everything below is
 * invisible from Node the moment `launch` hands it to AppleScript, and three of the
 * things it has to get right are things nothing downstream would ever complain about.
 *
 * - **The exports are in the string, not in the spawn.** iTerm runs this in a fresh
 *   login shell that inherits nothing from the daemon, so an env object handed to
 *   `osascript` reaches osascript and dies there. `agentEnv` is therefore the wrong
 *   tool here and `agentExports` is the right one — see the note beside it. Without it
 *   `beadcause-memory` is not on PATH, and if it were, every write would fail for want
 *   of a `BEADCAUSE_AGENT` to write as.
 * - **The prompt comes last, behind a `--`.** It used to come *first*, because `--tools`
 *   and `--allowedTools` are variadic and would otherwise swallow a trailing `"$P"` as
 *   one more tool name — the session coming up having been asked nothing at all. `--`
 *   ends option parsing, which terminates a variadic option as well, so last is safe and
 *   a brief beginning with a dash is no longer read as a flag. See `promptArgs`, which
 *   is where the whole reason lives; the ordering here is not this file's to choose.
 * - **`cd` is first**, because the interactive `chpwd` hook re-runs `_bd_set_workspace`
 *   there, and that is what points BEADS_DIR and CLAUDE_CONFIG_DIR at the right tree
 *   before `claude` starts.
 * - **`BEADCAUSE_BEAD` rides in the same exports, when this session is about a bead.**
 *   It is what lets `beadcause-memory debrief` file a report without the agent naming the
 *   work — the same argument as `BEADCAUSE_AGENT` beside it, one level down: an agent that
 *   could pass its own bead could file against somebody else's, and afterwards that is
 *   indistinguishable from their having written it. It goes in as `extra`, which
 *   `agentExports` emits *after* the foundation's own `env`, so an amendment cannot
 *   repoint it. A session with no bead — a ship window, a rebase window — is stamped with
 *   nothing and `debrief` refuses rather than guessing, which is correct: those windows
 *   are about a pull request, and a report from one filed against the bead would read as
 *   the report of the run that wrote the code.
 * - **`env` is the tier 3 grant**, for an agent whose foundation says it owns a repo —
 *   empty for every other agent and on every install with `advocates.agentRepo: off`.
 *   Same `extra`, same ordering, same argument as the line above it.
 */
export function sessionCommand(f, {
  dir,
  // The workspace's tracker directory (`workspace.dir`, the same answer `beadsDirFor` gives
  // under a `projectRoot`). Exported right after the `cd`, so it lands after `~/.zshenv`
  // and the `chpwd` hook and wins over both — and so a host with no such hook (studio, tmux
  // backend) still gets it, in `claude`'s own environment where the Bash tool's `bd` reads it.
  beadsDir = null,
  promptFile,
  systemFile = null,
  mode = null,
  doneFile = null,
  commandFile = null,
  bead = null,
  env = {},
  sessionId = null,
  resume = false,
  // The window's display name (`workSessionName`), set at launch so it never waits on the
  // model renaming itself — see `nameFlag`. Null for every door that names nothing.
  name = null,
  // Only for the byline the session's own `bd` writes under — see `agentExports`. A
  // worker is the one agent whose shell fights back for `BEADS_ACTOR`, so this is the
  // one place omitting it is visible: the session signs `agent` rather than
  // `agent (carol@example.com)`, which is still nobody's address.
  cfg = null,
}) {
  const flags = [permissionFlag(mode), continuityFlag(sessionId, resume), nameFlag(name, resume), ...claudeArgs(f, { systemFile }).map((a) => ` ${a}`)].join('');
  const cleanup = [systemFile, commandFile].filter(Boolean);
  return [
    `cd ${shq(dir)}`,
    ...(beadsDir ? [`export BEADS_DIR=${shq(path.resolve(beadsDir))}`] : []),
    // `env` is the tier 3 grant, when this agent owns a repo — the concrete directory,
    // the arm and the run id (lib/agentrepo.js). It rides in the same `extra` as
    // `BEADCAUSE_BEAD` and for the same reason: `agentExports` emits it *after* the
    // foundation's own `env`, so an amendment cannot repoint the wrapper at another
    // agent's directory. Per run rather than per foundation, because the path contains
    // the workspace and a foundation is what the agent is on every run.
    agentExports(f, { ...(bead ? { BEADCAUSE_BEAD: String(bead) } : {}), ...env }, cfg, { dir }),
    `P="$(cat ${shq(promptFile)})"`,
    `rm -f ${shq(promptFile)}`,
    `claude${flags} ${promptArgs().join(' ')}${sessionEnding(doneFile, cleanup)}`,
  ].join(' && ');
}

/**
 * What iTerm runs as the window's command, and why nothing is typed into it any more.
 *
 * Until bc-txh7w, `scripts/open-session.applescript` opened a window on a login shell
 * and **typed** the launch line into it with `write text`. Everything wrong with that
 * came from the same place: typing puts the launch line into the terminal's input queue,
 * and so does everybody else.
 *
 * - **Adam's keystrokes.** iTerm brings itself to the front whenever it opens a window
 *   (see the focus notes in the AppleScript), and `restoreApp` only gives focus back a
 *   beat later. Whatever was typed in that beat landed ahead of or in the middle of the
 *   launch line and broke it.
 * - **Readers in the rc files** (bc-xl7n.113.1). oh-my-zsh's update prompt is
 *   `read -r -k 1`, and it took the `s` off `source`, leaving `command not found: ource`.
 *   The fix was eight spaces of padding for such readers to eat.
 * - **`MAX_CANON`** (bc-3lkv). A tty in canonical mode holds 1024 bytes of unread input
 *   and drops the rest, newline included, so a long command was never submitted. That is
 *   why the command is written to a file and sourced rather than sent whole.
 *
 * Now iTerm starts the window *on* this command. The launch line is an argv, never
 * input, so nothing typed can change what runs. Keystrokes that arrive early wait in the
 * tty's input queue until something reads them, and the first thing that reads them is
 * `claude`. The rc files still run; they just no longer race a typed line.
 *
 * The shape is `/usr/bin/env DISABLE_AUTO_UPDATE=true /bin/zsh -lic 'source <file>; exec
 * /bin/zsh -il'`. Most of it rebuilds what the typed version got for free from iTerm's
 * login shell. Each part is there on purpose:
 *
 * - **`DISABLE_AUTO_UPDATE=true`**, because nothing is typed any more, so nothing feeds
 *   a reader. omz's update question (the default `prompt` mode, every 13 days) runs
 *   `read -r -k 1` while `~/.zshrc` loads, not from a precmd hook, so it runs under
 *   `-c` too. With an empty input queue that read **blocks**, and an unattended window
 *   would sit at the question until somebody pressed a key. Before, the typed line fed
 *   it (the `TTY_PAD` spaces were there for it to eat). This is the env var omz reads
 *   when no `:omz:update` zstyle is set, and `~/.zshrc` sets none. It is inherited by
 *   the closing prompt shell too, so that one never asks either.
 *   A different rc file that blocks on the tty at startup would hang the same way.
 *   Nothing else in these rc files does.
 * - **`-l`**, because iTerm does not start a command as a login shell, so without it
 *   `path_helper` and `~/.zprofile` never run and `claude` is not on PATH.
 * - **`-i`**, because the command file's first step is `cd`, and the interactive `chpwd`
 *   hook in `~/.zshrc` is what points BEADS_DIR at the right tree. Measured in a real
 *   iTerm window: after the `cd`, BEADS_DIR had moved from the globex default to
 *   `~/beads/beadcause/.beads`.
 * - **`source` and not `zsh <file>`**, for the same reason as `-i`, and because the
 *   file's final `exit` has to end *this* shell.
 * - **`exec /bin/zsh -il` afterwards**, as a fallback only. Every command file beadcause
 *   writes ends in `exit` (see `sessionEnding`, bc-2uj4.16.1), which ends the shell
 *   before the `exec` is reached, and iTerm closes the tab. The `exec` is reached only
 *   when that line never got to run at all, such as a command file that was already
 *   gone. Then the person gets a prompt to read the error at instead of a tab that
 *   vanishes. It is a new shell in the same tty, so it starts wherever the command had
 *   `cd`'d to.
 *
 * iTerm splits this string into words itself, respecting quotes, so the path goes inside
 * the single-quoted `-c` script bare. There are no nested quotes to get wrong, so the
 * path has to be one that needs no quoting. Both callers build it from `os.tmpdir()` and
 * a hex stamp, so it always is. A path that is not is refused here, not quoted, so it
 * can never reach a window half-quoted.
 */
const LAUNCH_SAFE_PATH = /^[A-Za-z0-9_./+@%-]+$/;

export const launchArgs = (commandFile) => {
  const file = String(commandFile || '');
  if (!path.isAbsolute(file) || !LAUNCH_SAFE_PATH.test(file)) {
    throw new Error(`${JSON.stringify(file)} cannot be handed to iTerm unquoted — the launch command file must be a plain absolute path`);
  }
  return ['/usr/bin/env', 'DISABLE_AUTO_UPDATE=true', '/bin/zsh', '-lic', `source ${file}; exec /bin/zsh -il`];
};

export const launchCommand = (commandFile) => {
  const args = launchArgs(commandFile);
  return [...args.slice(0, -1), `'${args.at(-1)}'`].join(' ');
};

/**
 * The AppleScript half, shared by both: write the brief, hand iTerm the command.
 *
 * Three temp files go out of here and none of them is the same kind of thing: the
 * *prompt* is what the session is asked, the *system prompt* is what it is, and the
 * *command file* is the line the shell runs. It is in a file so that what iTerm is
 * handed stays short and needs no quoting. `launchArgs` is where that argument lives.
 *
 * `doneFile` is what lets the daemon *hear* how an unattended session ended.
 * The command runs in an interactive shell, so when `claude` exits you would get a
 * prompt back and the tab would sit there forever. Every session therefore appends the
 * send-off above and `exit`, which ends the shell and lets iTerm close the tab behind
 * it (see `sessionEnding`); one with a done file writes its exit status there first.
 *
 * The file is the valuable half. Without it the daemon can only *infer* that a
 * session finished, by watching the bead and waiting out a grace period; with it,
 * the moment the process exits is a fact, and "exited having closed the bead" and
 * "exited leaving it open" stop looking the same. It is written with `;` rather
 * than `&&` on purpose — a session that failed is exactly the one worth hearing
 * about.
 */
async function launch(
  cfg,
  dir,
  prompt,
  tabTitle,
  {
    agent = 'worker',
    // The caller's tracker, where it has one — the impact gate below writes its refusal on
    // the bead with it. A door with none gets one built from `cfg`, on the refusal path only.
    bd = null,
    bead = null,
    doneFile = null,
    // A retry's raised effort (bc-ip8t0.14). Null for every other window.
    effort = null,
    // For a judge window (`JUDGE_AGENTS`): the work bead it grades and the models that bead's
    // workers ran on, so the held-out check below runs on the model this window really gets.
    // Absent, the ledger of `bead` is read instead.
    heldOut = null,
    // What kind of window this is, from `SESSION_KINDS` in lib/reap.js, which says when
    // each kind is finished. Required: a window with no declared kind is one nothing would
    // ever close (bc-pszow). Separate from `agent`, which picks the foundation. A ship
    // window and a worker share a foundation but finish in different places.
    kind = null,
    model = null,
    // The session's display name, set with `--name` (bc-tnd4y.6). Null for doors that
    // leave naming to the session; `sessionCommand` drops it on a resume.
    name = null,
    // A permission mode that wins over the foundation's and the config's — for a window a
    // person sits in, whose allowlist has to mean what it says (bc-su2xm).
    permissionMode = null,
    // The pull request a window with no bead is about, so a resolver can be keyed by
    // something a later dispatch could actually find it by.
    pr = null,
    resume = null,
    workspace = null,
  } = {}
) {
  // An agent kind with no current impact assessment opens nothing on a bead (bc-eqn1.8.1,
  // lib/sessiongate.js). Here, at the door every bead window passes, and not in any one
  // opener or in the dispatcher alone: an opener-only gate misses the next opener, and a
  // dispatcher-only one misses the phone. Ahead of the suite guard on purpose — it opens
  // nothing and writes no temp file, its one write is the refusal on the bead, and it is
  // the only way a suite can see that refusal rather than the guard's. Inert, with no read
  // at all past `isOn`, while the management system is off.
  await assertAssessed(cfg, { agent, bead, workspace, bd });
  // First, before a byte is written or a subprocess is spawned: a test process may not
  // open a window, whatever the gates above it did or failed to do. It throws carrying
  // the brief and the tab title, which is what lets a suite assert on a launch that did
  // not happen. lib/launchguard.js is the whole argument.
  assertMayLaunch(tabTitle, prompt);
  // Straight after the suite guard, before anything is written: an undeclared kind is a
  // programming error in the opener, and it must fail the same way in a test as it would
  // live.
  if (!sessionKind(kind)) throw new Error(`launch: ${kind} is not a declared session kind — add it to SESSION_KINDS in lib/reap.js`);
  // bc-xl7n.62: a workspace naming nothing gets nothing spent on it — not a temp file,
  // not a Tier-3 `git init`, not an AppleScript. `startedByASuite` only catches a caller
  // running as `node test/*.mjs`; it says nothing about a live session that reaches for
  // the real launcher directly (a `node -e` one-liner, a scratch script) while working on
  // this exact door, handing it fixture-shaped values that name no real workspace. That is
  // exactly how this bug was found: a worker developing lib/container.js's test fixture
  // (workspace `zz`, bead `zz-root.1`) ended up driving the real `openWorkSession`, which
  // reached this point, resolved a checkout in the fixture's own `mkdtemp` directory, and
  // opened a real, unattended window on a bead that could not be worked, claimed, or even
  // commented — nothing above this line reads `cfg.workspaces` at all.
  //
  // Checked only when the caller actually set `cfg.workspaces` — every real `cfg` this
  // daemon loads does, and the advocate loop that is the one caller in production only
  // ever hands this a `workspace` it just read out of that same array, so the check can
  // never fire there. A bare test fixture that never populated `cfg.workspaces` (most of
  // this suite) is trusted the way every other caller here is trusted with what it hands
  // in — this is not the door that starts requiring a `cfg.workspaces` nobody has to have.
  //
  // bc-5kcap.1: a `remoteWorkspaces` entry is provisioned too. Since bc-ue0c3 a Mac runs a
  // host-only advocate on each of them (`hostOnlyWorkspaces`, lib/advocateconfig.js — which
  // this module cannot import) and hands this door the beads whose `host:` names it; before
  // this line every one of those launches was refused here. `hostBound: false` is the entry
  // saying this machine takes nothing from it, so that one stays refused.
  if (
    workspace &&
    cfg?.workspaces &&
    !cfg.workspaces.some((w) => w.name === workspace) &&
    !remoteWorkspaces(cfg).remote[workspace]?.hostBound
  ) {
    throw Object.assign(
      new Error(
        `${workspace} is not a provisioned workspace — nothing in cfg.workspaces names it, so nothing may ` +
          'open a session against it'
      ),
      { status: 409, unknownWorkspace: true }
    );
  }
  /**
   * The conversation this window is, decided here and now.
   *
   * A resume names the conversation it is bringing back; everything else mints a fresh
   * one. Either way the id exists *before* the window does, which is the property the
   * whole park-and-resume loop rests on — see `continuityFlag`, and lib/parked.js for why
   * a window may not be closed until its id is written down.
   *
   * `crypto.randomUUID` rather than the six random bytes the temp files use: this is not
   * a filename, it is an identifier Claude Code will accept as a session id and store a
   * transcript under, and the format it recognises is a UUID.
   */
  const sessionId = resume ? String(resume) : crypto.randomUUID();
  const stamp = crypto.randomBytes(6).toString('hex');
  const promptFile = path.join(os.tmpdir(), `beadcause-${stamp}.md`);
  const systemFile = path.join(os.tmpdir(), `beadcause-sys-${stamp}.md`);
  const commandFile = path.join(os.tmpdir(), `beadcause-cmd-${stamp}.zsh`);
  fs.writeFileSync(promptFile, prompt, { mode: 0o600 });

  // An approved amendment wins over config, because it was approved for this agent
  // specifically; config is the deployment-wide default underneath it. Same order as
  // `withConfig` applies for the chat session.
  // Which agent's foundation this window comes up under. `worker` is the default and
  // every existing caller means it — but an Effort Advocate is a different kind with a
  // different role, a different allowlist and a different mark, and hardcoding the
  // worker here would have opened it with a work session's permissions and a work
  // session's identity while calling it something else. See lib/foundation.js.
  // And the model this run was routed to, which is the one field of a foundation with a
  // per-run source under it. `withModel` is where the precedence is written down and why
  // an approved amendment still wins; `model` is null for every window that is not a
  // worker on a bead, and then this changes nothing at all.
  const f = withEffort(withModel(await effective(dir, agent), model), effort);
  // The held-out judge is reserved (bc-tqhtr, bc-u2fa6): no working window — worker, relay,
  // planner, advocate — comes up on its model, whatever routed or amended it there. Here,
  // on the model that would actually go on the command line, so an amendment is caught too.
  const reserved = workingRefusal({ agent, model: f.model, judge: heldOutJudge(cfg) });
  if (reserved) {
    fs.rmSync(promptFile, { force: true });
    throw Object.assign(new Error(reserved), { status: 409, reserved: true });
  }
  // And the other direction (bc-xl7n.403.1): a judge window may not come up on a model any
  // worker on the bead it grades ran on — checked on `f.model`, after `withModel`, so an
  // amendment that moves the judge onto a worker's model is refused here and not only by
  // the opener's own check.
  if (JUDGE_AGENTS.includes(String(agent))) {
    const gradedBead = heldOut?.bead || bead;
    const why = judgeRefusal({
      bead: gradedBead,
      judgeModel: f.model,
      workers: heldOut?.workers ?? workerModels(workspace, gradedBead),
    });
    if (why) {
      fs.rmSync(promptFile, { force: true });
      throw Object.assign(new Error(why), { status: 409, heldOut: false });
    }
  }
  const mode = permissionMode ?? f.permissionMode ?? cfg.sessionPermissionMode;

  // Tier 3 (lib/agentrepo.js): the directory this agent owns, the arm this run is in, and
  // the line that puts the run in the denominator whether or not it ever looks in there.
  //
  // Here rather than in the two prompt builders, which is not where bc-goo.12 expected it:
  // `workPromptFor` and `effortAdvocatePrompt` are pure functions of their arguments on
  // purpose — it is what lets test/land.mjs and test/effortadvocate.mjs assert every branch
  // of a brief with no tracker, no checkout and no disk — and provisioning a repo, writing
  // a usage line and reading an index are three disk reads apiece. So the *grant* is
  // composed at the one door both agents come through, and what the agent is told rides in
  // the system prompt beside the memory brief, which is the other thing it is handed about
  // where it may keep what it knows.
  //
  // Wrapped, and the run goes ahead without it: this experiment rides along with the real
  // job, and a work session that did not open because its diary would not initialise would
  // be the silliest outcome available. `workspace` is null for a caller that has none, and
  // an agent whose foundation does not own a repo gets null back and pays nothing.
  let repo = null;
  try {
    if (workspace) {
      repo = await agentrepo.startRun(f, workspace, {
        setting: agentrepo.armSetting(cfg),
        owner: ownerName(cfg),
      });
    }
  } catch (err) {
    console.error(`[beadcause] ${agent}: no agent repo this session — ${err.message.split('\n')[0]}`);
  }
  // Added to the effective foundation rather than baked into the baseline, for the reason
  // `grantsFor` gives: the concrete path is per run and a foundation is what the agent is
  // on every run. It widens the allowlist by one entry and never narrows it — the worker
  // carries no allowlist at all (it is interactive), and one entry there is one command it
  // need not be asked about rather than the only command it may run.
  if (repo) f.allowedTools = [...(f.allowedTools || []), ...repo.grant.allowedTools];

  // The amendable half of what this agent is, then the one copy of the memory brief —
  // the same order and the same reasoning as lib/console.js. A system prompt and not a
  // preamble to the brief: a work session runs for as long as the work takes, and what
  // it *is* has to still be in front of it on the fortieth turn, not buried under
  // forty turns of a task. `role` is amendable and the brief below it is not, which is
  // the line the whole of lib/foundation.js draws.
  //
  // The tier 3 brief goes after the memory brief and for the same reason lib/advocate.js
  // puts it there: an agent should have read what it *knows* before being handed somewhere
  // with nothing decided about it. It is absent entirely for an agent that owns no repo —
  // an unset affordance has to read as one that does not exist, not as an empty heading.
  fs.writeFileSync(
    systemFile,
    systemPrompt(f, [memoryBrief(ownerName(cfg)), authorshipBrief(), repo?.brief].filter(Boolean).join('\n\n')),
    { mode: 0o600 }
  );

  // What runs lives in a file; what iTerm is handed is the short command that sources
  // it. See `launchArgs`.
  const script = sessionCommand(f, {
    dir,
    promptFile,
    systemFile,
    mode,
    doneFile,
    commandFile,
    bead,
    beadsDir: trackerDirFor(cfg, workspace),
    env: repo?.grant.env || {},
    sessionId,
    resume: Boolean(resume),
    name,
    // Scoped, so the agent in a Initech window signs as the Initech address (bc-va3pi).
    cfg: cfgForWorkspace(cfg, workspace),
  });
  fs.writeFileSync(commandFile, script + '\n', { mode: 0o600 });
  const command = launchCommand(commandFile);

  // Into the workspace's window, as a tab of its own. See `openTab`.
  const { err, term, stderr, window } = await openTab(cfg, command, tabTitle, workspace);
  // Report the mode back so it lands in the log. A session that silently came
  // up in the wrong permission mode is invisible otherwise — you'd only notice
  // when it stopped to ask you something from the other room.
  //
  // `term` is the iTerm session id the script printed: the handle `messageSession`
  // needs to talk to this tab later. Null rather than absent on an older iTerm
  // that returns nothing — the caller must treat "no handle" as a state, because
  // every worker launched before this existed is in it.
  //
  // `model` is reported back for the same reason, one step further on: the card has
  // to be able to say what this window came up on *before* it ends, and the only
  // process that ever knew is this one. It is `f.model` and not the routed argument
  // — what actually went on the command line, so a worker running an amended model
  // says so rather than reporting the tier's answer and being wrong about it. Null
  // where nothing set one, which is `claude`'s own default and not a fact beadcause
  // has; what the session *really* ran with is bc-nc6o.3, off the finished run.
  //
  // `sessionId` is reported back because it is the one thing here that outlives the
  // window: `term` addresses a rectangle that closes, `pid` addresses a process that
  // exits, and this addresses the conversation, which survives both. Every caller that
  // may one day want its window parked has to record it — see lib/parked.js.
  if (!err) {
    // Registered here and nowhere else: after the window is real, before anything
    // downstream is told about it. Registering *before* the osascript call would
    // leave a row describing a window that never opened, and the park sweep would
    // spend the rest of the week deciding what to do about a session id that has
    // never existed. Wrapped, because a state file that will not write is not a
    // reason to fail a launch that has already succeeded — it costs this window its
    // place in the register, which is the pile, not the work.
    // What this worker came up on, for the held-out judge's refusal later — the one record
    // of it that delivery does not clear (lib/heldoutjudge.js says why the others cannot).
    if (agent === 'worker' && bead && f.model) recordWorker(workspace, bead, f.model);
    if (workspace) {
      try {
        const state = loadState();
        saveState({
          opened: registerOpen(state.opened, {
            sessionId,
            dir,
            workspace,
            bead,
            pr,
            kind,
            title: tabTitle,
          }),
        });
      } catch (e) {
        console.error(`[beadcause] could not register the window for ${bead || tabTitle}: ${e.message}`);
      }
    }
    return {
      dir,
      mode: mode || 'default',
      model: f.model || null,
      term,
      // The backend's window: the tmux window id (`@N`) on a tmux host, which is what a Mac
      // needs to show it as a tab of the workspace's watch (bc-su2xm).
      window: window || null,
      sessionId,
      resumed: Boolean(resume),
      // The three paths this function has always minted and, until bc-xl7n.113.2,
      // always forgot the moment `osascript` returned. They are what `launchProgress`
      // reads a minute later to answer the one question nothing else here can — did
      // the shell in that window ever get as far as line 3 — and the caller that
      // wants the answer has to write them down, because nothing on this side of the
      // Apple event is still running by then.
      launchFiles: { prompt: promptFile, system: systemFile, command: commandFile },
    };
  }
  // No tab means no shell to run the cleanup at the end of the command, unless the call
  // only timed out and the tab is still on its way. See `abandonLaunchFiles`.
  abandonLaunchFiles(err, { prompt: promptFile, system: systemFile, command: commandFile });
  const detail = `${stderr || ''}${err.message}`;
  throw terminal(cfg).blocked(detail) || new Error(detail.split('\n')[0] || 'could not open a session');
}

/**
 * Hand the terminal a command to run as a new tab in the workspace's window — the call
 * every door shares. Since bc-obucr.1 the body is the terminal backend's `open`
 * (lib/termbackend.js); what follows is how the iTerm one (lib/termbackend-iterm.js)
 * behaves, which is the one place the window record is read and written.
 *
 * Until bc-2uj4.16.2 every session got a window of its own, dealt onto a card table
 * (bc-gi8u). Now a workspace has one window and each session is a tab in it. Which window
 * that is lives in state as `itermWindows`, by window id; the script re-checks that the
 * window is still there and still this workspace's before it uses it, and prints the id
 * of whichever window the tab went into, which is recorded for next time. A window Adam
 * closed, or an id iTerm has since given to another window, therefore costs one new
 * window and nothing else.
 *
 * One open at a time per workspace (`inTurn`): two opened in the same tick would both
 * find nothing recorded and make a window each.
 *
 * Never rejects. `err` is the osascript failure for the caller to translate, exactly as
 * it was when each door called `execFile` itself. Focus is borrowed in both halves: the
 * script gives it back to the iTerm tab that had it, and `restoreApp` gives it back to
 * any other app. Deliberately not awaited, that second half — the session is open
 * either way, and nothing downstream should wait on a courtesy.
 */
function openTab(cfg, command, tabTitle, workspace) {
  // Both doors have already asked, with the brief in hand. Asked again here because this
  // is the last function on this side of the terminal backend, and a third door written
  // later must not be able to get a window out of a test run by forgetting to ask. The
  // backend asks a third time, at the script itself — test/launchseam.mjs checks both.
  assertMayLaunch(tabTitle, '');
  return terminal(cfg).open({ cfg, command, tabTitle, workspace });
}

/**
 * A window holding nothing but a conversation brought back — bc-5to5r.
 *
 * `launch` above is the door for a window with a **job**: it composes a foundation,
 * routes a model, writes a system prompt, provisions an agent repo, mints a session id and
 * hands the agent a brief. This one is for the opposite case — a conversation that already
 * has all of those and lost only its rectangle, which is every window a reboot killed. See
 * lib/rebootresume.js for when that happens and how those conversations are found.
 *
 * **Everything `launch` composes is deliberately absent, and the absences are the
 * feature.** A resumed conversation is holding its own system prompt, its own foundation
 * and its own brief from the first turn; sending any of them again is not neutral — the
 * note on `resumePrompt` in lib/resume.js is the long version — and for a window Adam
 * opened himself there was never a beadcause foundation to send. Above all there is **no
 * prompt**: `claude --resume <id>` restores the transcript and waits at it. That is what
 * makes it safe for the daemon to do this unasked at boot, where lib/terminal.js refuses
 * to respawn a pty for the same reason stated the other way round. Nothing runs until
 * somebody types.
 *
 * No `doneFile` either — nothing is waiting to hear how it ended — but it does `exit` when
 * `claude` does, like every other tab beadcause opens (bc-2uj4.16.1), so the
 * `exec /bin/zsh -il` that `launchArgs` puts after it is never reached. Quitting the TUI
 * is how the person says they are done with it, and a shell left at a bare prompt is the
 * clutter that bead removed. See `resumeCommand`.
 *
 * The rest is `launch`'s ending, kept identical on purpose: `assertMayLaunch` first so a
 * suite can never open one, the command in a file and iTerm started on it (`launchArgs`
 * carries the argument), the same tab in the workspace's window (`openTab`) and the same
 * borrowed focus. `workspace` is the window it joins; a conversation with none recorded
 * joins the shared one `homeKey` files it under.
 */
export async function openResumedWindow(cfg, { dir, sessionId, title = null, workspace = null, configDir = null }) {
  const id = String(sessionId || '');
  if (!/^[0-9a-fA-F-]{8,64}$/.test(id)) throw new Error(`${sessionId} is not a session id`);
  if (!dir || !fs.existsSync(dir)) throw new Error(`${dir} is not a directory to resume in`);
  const tabTitle = title || `resumed ${path.basename(dir)}`;
  assertMayLaunch(tabTitle, '');

  const commandFile = path.join(os.tmpdir(), `beadcause-cmd-${crypto.randomBytes(6).toString('hex')}.zsh`);
  // `cd` first and in this shell — it is what fires the interactive `chpwd` hook that
  // points BEADS_DIR at the right tree, the same reason `launchArgs` sources rather than
  // spawning. The `rm` is `;` rather than `&&` so the temp file goes whether the resume
  // came up or failed; it runs after `claude` exits, which is after the shell has read
  // this line, so removing the file being sourced takes nothing away from it.
  // `configDir` is lib/tabpark.js's (bc-4olsx.2): the login the conversation was running
  // under when its tab was closed. Absent for a reboot resume, which leaves it to `chpwd`.
  fs.writeFileSync(
    commandFile,
    `${resumeCommand(dir, id, commandFile, { configDir, beadsDir: trackerDirFor(cfg, workspace || workspaceFor(cfg, dir)) })}\n`,
    { mode: 0o600 }
  );

  const { err, stderr, term } = await openTab(cfg, launchCommand(commandFile), tabTitle, workspace);
  if (!err) {
    // Registered as `resumed`, one of Adam's kinds, so the park sweep closes it once
    // it has been quiet for `parkHandIdleMinutes`, like the chat it usually was. It used
    // to be the one window beadcause opened that nothing could ever close (bc-pszow).
    // Only when there is a workspace to file it under — the one it was recorded with, or
    // failing that the one its directory maps to — because the sweep is per workspace
    // and a row filed under none would never be read. Wrapped for the reason `launch`
    // wraps its own: a state file that will not write must not fail an open window.
    const home = workspace || workspaceFor(cfg, dir);
    if (home) {
      try {
        const state = loadState();
        saveState({
          opened: registerOpen(state.opened, { sessionId: id, dir, workspace: home, kind: 'resumed', title: tabTitle }),
        });
      } catch (e) {
        console.error(`[beadcause] could not register the resumed window ${id.slice(0, 8)}: ${e.message}`);
      }
    }
    return { dir, sessionId: id, term, title: tabTitle };
  }
  abandonLaunchFiles(err, { command: commandFile });
  const detail = `${stderr || ''}${err.message}`;
  throw terminal(cfg).blocked(detail) || new Error(detail.split('\n')[0] || 'could not open a window');
}

/**
 * The line a status window runs: the command, then the command file taken away — and
 * **no `exit`**, which is the one place in this file a tab is meant to come back to a
 * prompt. Pure and exported so test/sendoff.mjs can run it in a real zsh and assert that
 * property the way it asserts the opposite of every other opener. See `openCommandWindow`.
 */
export const commandWindowLine = (command, commandFile) => `${command}; rm -f ${shq(commandFile)}`;

/**
 * A window that runs one command and stays — bc-5to5r.3.
 *
 * The third door, and the smallest: no `claude` in it at all. `openResumedWindow` brings a
 * conversation back; this puts a *report* on the screen — after a boot, the table of every
 * session and what the reboot pass did with each (`b7e-sessions`). The shell is left at a
 * prompt afterwards on purpose, which is the opposite of every other tab beadcause opens
 * (`sessionEnding` ends them): a status window that closed the moment it had printed would
 * have been read by nobody, and the whole point of it is to be read.
 *
 * `command` is a shell line, already quoted by the caller; the command file carries it so
 * what iTerm is handed stays short (`launchArgs`), and the `rm` runs after it whether or
 * not it succeeded. The same `assertMayLaunch` as the other two doors, first, so a suite
 * can never get a window out of this one either.
 */
export async function openCommandWindow(cfg, { command, title, workspace = null }) {
  const line = String(command || '').trim();
  if (!line) throw new Error('nothing to run in the window');
  const tabTitle = title || 'beadcause';
  assertMayLaunch(tabTitle, '');

  const commandFile = path.join(os.tmpdir(), `beadcause-cmd-${crypto.randomBytes(6).toString('hex')}.zsh`);
  fs.writeFileSync(commandFile, `${commandWindowLine(line, commandFile)}\n`, { mode: 0o600 });

  const { err, stderr, term } = await openTab(cfg, launchCommand(commandFile), tabTitle, workspace);
  if (!err) return { term, title: tabTitle };
  abandonLaunchFiles(err, { command: commandFile });
  const detail = `${stderr || ''}${err.message}`;
  throw terminal(cfg).blocked(detail) || new Error(detail.split('\n')[0] || 'could not open a window');
}

/* ------------------------------------------------ did the window ever start? */

/**
 * The three files a launch minted, read a moment later as the one exact fact about
 * whether the window ever ran a line of its command.
 *
 * There is no process to watch — the window belongs to iTerm — so until this existed the
 * daemon's first evidence that a dispatch had gone nowhere was `workerTimeoutMinutes`,
 * two hours later. Which is a long time to wait for something already written on the
 * disk. `sessionCommand` emits, in order, `P="$(cat <prompt>)" && rm -f <prompt> &&
 * claude … && rm -f <system> <command>` — so the prompt file is gone *before* `claude`
 * starts and the command file is gone *after* it exits. Two files, four states, and the
 * one that matters is exact rather than inferred:
 *
 * | prompt  | command | what happened                                          |
 * |---------|---------|--------------------------------------------------------|
 * | present | present | **the shell never reached line 3** — nothing ran        |
 * | gone    | present | the session is running now                              |
 * | gone    | gone    | it ran and exited                                      |
 * | present | gone    | something else took a file; say nothing                 |
 *
 * The last row is why this is two `existsSync` calls rather than the obvious one. A
 * prompt file with no command file beside it is not a state this daemon can produce, so
 * it is somebody else's — a TMPDIR sweeper, a suite tidying up after a fixture — and the
 * safe answer to a state you cannot explain is `unknown`, which every caller reads as
 * *leave it alone*. Asking only about the prompt file would call that never-started and
 * take a live window's slot away from it.
 *
 * **What it cannot mistake is the two endings a session reaches without exiting.**
 * `delivered` and `handback` both leave the bead open and the TUI on screen, which from
 * every other angle is exactly what a stalled window looks like — and both consumed
 * their prompt file at line 2, an hour before they got there. Nothing here has to know
 * either of them exists, which is the property that makes this safe to run ahead of the
 * inference branches in lib/advocate.js rather than behind them.
 *
 * `null`, `undefined`, and a worker record written before any of this existed all come
 * back `unknown` for one reason: an absent measurement must not read as a failed one. A
 * worker adopted across a daemon restart has no paths on it and is left to the timeout,
 * exactly as it was.
 */
export function launchProgress(launchFiles) {
  const prompt = launchFiles?.prompt;
  const command = launchFiles?.command;
  if (typeof prompt !== 'string' || !prompt || typeof command !== 'string' || !command) return 'unknown';
  const hasPrompt = fs.existsSync(prompt);
  const hasCommand = fs.existsSync(command);
  if (hasPrompt) return hasCommand ? 'never-started' : 'unknown';
  return hasCommand ? 'running' : 'finished';
}

/**
 * Take the three files back, for a launch that will never clean up after itself.
 *
 * Every file here is normally removed by the shell that read it: the prompt at line 2,
 * the other two by the command file's own last line. A window that never ran a line has
 * no such shell, and the three then sit in TMPDIR for as long as the operating system
 * leaves them — 82 of them had accumulated in eighteen hours when this was measured, and
 * counting the ones with their prompt still beside them is how the defect was found at
 * all (bc-xl7n.113.2).
 *
 * The count it returns is for the log line and nothing else. `force` means a file already
 * gone is not an error, and there is nothing for a caller to decide either way.
 */
export function discardLaunchFiles(launchFiles) {
  let taken = 0;
  for (const f of [launchFiles?.prompt, launchFiles?.system, launchFiles?.command]) {
    if (typeof f !== 'string' || !f) continue;
    try {
      if (fs.existsSync(f)) taken += 1;
      fs.rmSync(f, { force: true });
    } catch {
      // A temp file that will not delete is no reason to fail anything: what this sweep is
      // for is the slot and the attempt, and this is the tidying up after them.
    }
  }
  return taken;
}

/**
 * Did the terminal call fail by running out of time, rather than by being refused?
 *
 * `execFile` with a `timeout` kills the child and hands back an error with `killed` set.
 * That is the one failure that says nothing about whether the tab exists: iTerm under
 * load can create it seconds after `osascript` was killed (bc-0urr6).
 */
export const launchTimedOut = (err) => Boolean(err && (err.killed || err.signal === 'SIGTERM'));

/**
 * The whole of a command file once its launch has been given up on: take itself away and
 * end the shell. `exit` closes the tab, exactly as `sessionEnding` does for a finished one.
 */
export const abandonedLaunchLine = (commandFile) => `rm -f ${shq(commandFile)}; exit`;

/**
 * Clean up after a launch that `osascript` reported as failed — bc-0urr6.
 *
 * Every opener used to delete all its files here, on the reasoning that "no tab means
 * no shell to run the cleanup". That holds for a refusal. It does not hold for a
 * timeout: the tab can still turn up, and its shell then sources a file that is gone,
 * prints `zsh:source:1: no such file or directory: …/beadcause-cmd-….zsh`, falls through
 * to `launchArgs`'s `exec /bin/zsh -il`, and sits at a prompt that nothing will ever
 * close. 123 of those failures were in the log when this was written.
 *
 * So on a timeout the command file is not deleted but **replaced**, with a line that
 * removes itself and exits. A late tab closes itself and runs none of the real command,
 * so the launch's caller can still retry it without two agents ending up on one bead.
 * If no tab ever turns up, a forty-byte file stays in TMPDIR, which costs much less than a
 * stray window. The prompt and system files go either way: only the real command reads
 * them.
 */
export function abandonLaunchFiles(err, { prompt = null, system = null, command = null } = {}) {
  for (const f of [prompt, system]) if (f) fs.rmSync(f, { force: true });
  if (!command) return;
  if (launchTimedOut(err)) {
    try {
      fs.writeFileSync(command, `${abandonedLaunchLine(command)}\n`, { mode: 0o600 });
      return;
    } catch {
      // Could not rewrite it; deleting is the old behaviour, and still better than leaving
      // the real command where a late shell would run it.
    }
  }
  fs.rmSync(command, { force: true });
}
/* ------------------------------------------------------- talking to a session */

/*
 * macOS refusing the Apple event used to be translated here (`itermBlocked`). It is the
 * terminal backend's `blocked` now — each terminal has its own way of refusing, and its
 * own sentence for what to approve. See lib/termbackend-iterm.js.
 */

/**
 * Can this session be spoken to at all, and if not, why not?
 *
 * Everything above this line talks to windows *this daemon opened*: the advocate keeps
 * the iTerm session id it got back from `open-session.applescript`, and that id is an
 * exact handle. Most sessions on the Mac are not those. A session you started at the
 * keyboard was never opened here, has no id recorded anywhere, and until now was a row
 * you could watch and not answer.
 *
 * What every process has instead is a **controlling terminal**, and iTerm exposes the
 * same value on its side as `tty of session`. So the join is `pid → /dev/ttysNNN →
 * the window showing it`, and it needs nothing remembered at launch — which is the
 * only reason this reaches sessions that predate the feature.
 *
 * Three answers, and the point of the whole function is that they are different:
 *
 *   - **`can: true`** — a tty, hosted by iTerm. Typing will land.
 *   - **no controlling terminal** — `ps` says `??`. A session run headless, over the
 *     SDK, or from a launchd job. There is no input to type into, not merely no window.
 *   - **a terminal iTerm is not showing** — Terminal.app, tmux, a VS Code panel, ssh.
 *     The session is running fine and is simply out of reach of the one channel there
 *     is, and saying "finished" or staying silent about it would both be lies.
 *
 * `why` is written to be shown to a person as-is, because the page has nothing else to
 * go on and a code it had to translate would be a second place to keep this list.
 */
export async function sessionReach(pid) {
  const tty = await ttyForPid(pid);
  if (!tty) {
    return {
      can: false,
      tty: null,
      why: 'It has no terminal — nothing on this Mac has an input line for it.',
    };
  }
  const ttys = await hostedTtys(tty);
  if (!ttys.has(tty)) {
    return {
      can: false,
      tty,
      why: terminal().notHosting(tty),
    };
  }
  return { can: true, tty, why: null };
}

/**
 * The controlling terminal of a process, as the absolute path iTerm reports.
 *
 * `ps -o tty=` prints the device without its directory (`ttys004`), and `??` — or on
 * some releases a bare `?` — for a process that has none. Both become null: "no
 * terminal" is a state this has to be able to return, not an error, because it is the
 * honest answer for every session that is not in a window.
 */
function ttyForPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-o', 'tty=', '-p', String(pid)], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null); // the process went away between the list and here
      const t = String(stdout || '').trim();
      resolve(!t || t.startsWith('?') ? null : `/dev/${t}`);
    });
  });
}

/** A hit is good for this long: a session's tty never changes while it lives. */
const ITERM_TTY_TTL = 10_000;
/** …but a *miss* re-asks this often, because a miss is the answer worth being right about. */
const ITERM_TTY_MIN = 1_500;

let ttyCache = { at: 0, set: new Set() };
let ttyInFlight = null;

/**
 * Which terminals iTerm is hosting — cached, because `/api/session-log` polls.
 *
 * The probe costs about half a second of `osascript`, which is far too much to spend
 * twice a second per open page, and far too little to be worth a watcher. So it is
 * cached, with the asymmetry that makes a cache safe here: **`wanted` is the tty the
 * caller is asking about, and a cached set that does not contain it is refreshed
 * early.** A stale "yes" is harmless — the send is the real authority and reports
 * `missing` if the window has gone — while a stale "no" tells you a session you are
 * looking at cannot be spoken to when it can, which is the one wrong answer that
 * stops you using the feature. `ITERM_TTY_MIN` is what keeps that from becoming an
 * `osascript` per poll for a session that genuinely is out of reach.
 *
 * A failure resolves to the last known set rather than throwing. iTerm not running is
 * already an empty answer from the script itself, so the only things left here are a
 * TCC refusal or a timeout, and neither is a reason for the page to break — the send
 * will say so properly, with the wording that tells you what to approve.
 */
async function hostedTtys(wanted = null) {
  const age = Date.now() - ttyCache.at;
  const fresh = wanted && !ttyCache.set.has(wanted) ? age < ITERM_TTY_MIN : age < ITERM_TTY_TTL;
  if (fresh) return ttyCache.set;
  // One probe serves every caller that arrives while it is running. Without this, four
  // pages polling in step would each start their own `osascript`. A failed probe (null)
  // keeps the last known set, as it always has.
  if (!ttyInFlight) {
    ttyInFlight = terminal()
      .ttys()
      .then((set) => {
        if (set) ttyCache = { at: Date.now(), set };
        ttyInFlight = null;
        return ttyCache.set;
      });
  }
  return ttyInFlight;
}

/**
 * Close a message up to one line, newlines and all.
 *
 * This used to be mandatory on the way out — `write text` pressed return at the end of
 * a line, so anything with a second line in it submitted twice. It is not any more:
 * `message-session.applescript` sends the text as a bracketed paste with no newline and
 * a bare Return after it, so what you type is what arrives.
 *
 * It stays because the *templates* still want it. A check-in written as one line is one
 * line by construction rather than by a rule enforced somewhere else, and reads that way
 * in the window it lands in. So this is now a choice a caller makes about its own text,
 * not a toll every message pays.
 */
export const oneLine = (text) => String(text).replace(/\s*\n+\s*/g, ' ').trim();

/**
 * What the pty must not carry: a bare carriage return.
 *
 * Inside a bracketed paste, Claude Code takes CR (`0x0d`) as submit and LF (`0x0a`) as a
 * line break — so a `\r\n` that survived from somewhere would send half the message and
 * type the rest into the next turn. Browsers normalise a textarea to LF already, which
 * is why nothing has ever hit this; it is here because the one thing this channel must
 * never do is submit a message in the middle, and a normalise is cheaper than trusting
 * every future caller to have come from a textarea.
 */
export const pasteSafe = (text) => String(text).replace(/\r\n?/g, '\n');

/**
 * Say something to a session, and find out if it is still there.
 *
 * Resolves `'sent'` or `'missing'`. Missing means no iTerm session carries that handle
 * any more, which is the one fact the daemon could never establish before: a window
 * closed by hand kills the shell with a SIGHUP, so nothing is written, nothing is
 * observed, and the slot it held stayed held until it timed out hours later.
 *
 * `handle` is either an iTerm session id — what the advocate kept when it opened a
 * worker — or a `/dev/ttysNNN` path from `sessionReach`, which is how a session nobody
 * here launched is addressed. The AppleScript matches either; see its header for why
 * they cannot be confused for one another.
 *
 * **Multi-line, as typed.** Two paragraphs arrive as two paragraphs and submit as a
 * single turn: the AppleScript wraps the text in bracketed paste, sends it with no
 * newline, and presses Return once afterwards. Nothing is flattened on the way out any
 * more, and nothing downstream should say it was. The only thing done to the text here
 * is `pasteSafe`, because a stray CR would submit the message halfway through.
 *
 * A refusal from macOS is *not* turned into `missing`: "iTerm would not talk to us"
 * and "that window is gone" would then be indistinguishable, and the second one frees
 * a slot out from under a session that is still working in it.
 */
export function messageSession(handle, text) {
  const body = pasteSafe(text);
  return terminal().message(handle, body);
}

/**
 * Point the Mac at a session's window — and say where that window was.
 *
 * The other direction of the channel `messageSession` opened. That one puts words into
 * a window from a phone in another room; this one is for when you are about to walk
 * over to the Mac and cannot find which of a dozen worktree windows you have been
 * reading about. `scripts/focus-session.applescript` has the detail.
 *
 * Resolves the window's bounds **as they were before this call changed anything**, or
 * `null` when no iTerm session carries the handle — the same `missing` that
 * `messageSession` reports, and the same meaning: the window has gone, which is a fact
 * nothing else on this machine can establish.
 *
 * The reading and the set happen in one call on purpose. Split into two, the second
 * would read the rectangle the first had already enlarged and save *that* as the thing
 * to put the window back to — so a double tap would leave a window nothing could
 * restore. See `lib/focus.js`, which is the only caller and holds what comes back.
 *
 * `bounds` is a rectangle or null; null leaves the window's geometry alone, which is
 * how you ask only for the reading. `front` raises iTerm and selects the window.
 */
export function focusSession(handle, { bounds = null, front = false } = {}) {
  // Optional: a headless terminal has no window to raise. Rejected rather than resolved
  // null, because null means "the window has gone" and this one may well be running.
  const t = terminal();
  if (!can(t, 'focus')) return Promise.reject(new Error(`the ${t.name} terminal cannot raise a window`));
  return t.focus(handle, { bounds, front });
}

/**
 * Is that window still there? — asked without typing anything into it.
 *
 * `messageSession` already answers this, and until lib/resolvers.js grew a queue that
 * was enough: every question about a resolver arrived with a sentence to deliver, so
 * the liveness came free with the nudge. A queue asks the question with nothing to say.
 * Repeating the nudge to find out whether a slot has freed would put a line into a
 * window an agent is working in every time the drain ran, which is a worse answer than
 * no queue at all.
 *
 * So it is the *focus* script, in the mode that touches nothing: no bounds to set and
 * `quiet` rather than `front`, which makes it a pure reading of a window it does not
 * move, raise or select. It prints the literal `missing` when no session carries the
 * handle — the fact its own header calls "the only honest way to learn it" — and four
 * integers when one does. `focusSession` collapses those two into `null` because both
 * mean there is no rectangle to restore; here they must stay apart, because one of them
 * frees a slot.
 *
 * Resolves `true` (the window is there) or `false` (proven gone), and **rejects** when
 * macOS will not talk to iTerm — the rule `messageSession` states and `reclaim` keeps:
 * a refusal is not evidence about the session, and turning it into `false` would hand
 * a slot away from an agent that is still working in it. Anything the script prints
 * that is not `missing` counts as there, for the same reason: only the word means gone.
 *
 * It never launches iTerm — `is running` is a question, not a use — so a Mac with no
 * terminal open answers `missing` for every handle, which is exactly right.
 */
export function sessionAlive(handle) {
  return terminal().alive(handle);
}

/**
 * The text a session's window is showing, or null — null for a window that is gone and
 * for a terminal that cannot be read (iTerm here: the Mac's checkouts are trusted by hand,
 * and the only caller, lib/trustprompt.js, is about a fresh Linux install). Rejects when
 * the terminal refused. Read-only. (bc-obucr.17)
 */
export async function sessionScreen(handle) {
  const t = terminal();
  return typeof t.capture === 'function' ? t.capture(handle) : null;
}

/**
 * What a worker is asked when you press Reclaim sessions.
 *
 * Two endings, both already defined elsewhere in the brief, and no third: check in
 * and carry on, or finish the way the brief says to finish. Deliberately *not* "reply
 * and tell me" — a prose answer typed into a window nobody is watching reaches
 * nothing. The check-in is a command because a command is the only kind of answer the
 * daemon can hear.
 *
 * One line by choice, not because the channel demands it any more — a check-in is one
 * sentence of instruction and a command to run, and six lines of it in a window someone
 * is working in is six lines to scroll past. `oneLine` is what makes that a property of
 * this template rather than a rule enforced two layers down. It names the deadline so
 * the choice is informed: a session that decides to keep working knows what silence
 * costs.
 */
export function checkinMessage(workspaceName, id, minutes) {
  return oneLine([
    `** BEADCAUSE CHECK-IN ** Are you still working on ${id}?`,
    `If yes, run this now and carry straight on:`,
    `${CHECKIN_CMD()} -w ${workspaceName} -i ${id} -m "<what you are doing>".`,
    `If the work is finished, do the ** BEAD WORK DONE ** steps from your brief and exit.`,
    `Answer with the command, not with prose — nobody is reading this window.`,
    `Unanswered for ${minutes} minutes and your slot goes to another bead.`,
  ].join(' '));
}

/**
 * What a window is told when the epic above it is paused.
 *
 * **Not a reclaim, and the first line has to say so.** `checkinMessage` above is the
 * daemon asking for a slot back, and a session that reads this as that one will hand
 * its work over half-done. A pause takes nothing: the slot stays held, the bead stays
 * claimed, and the window is expected to reach an ending of its own. What stops is the
 * *next* window — no more sessions open anywhere under this epic until somebody unpauses
 * it — so this session is the last one that will see this work for a while, and that is
 * the only reason it is being told at all.
 *
 * **The ask is the debrief, and it is the whole point of the message.** A pause is
 * exactly the moment the cost of an unwritten one comes due: the thing that ordinarily
 * carries an unfinished bead forward is the next window on it half an hour later, and a
 * pause is a promise that there will not be one. So what this window knows — which file
 * turned out to be the real one, what it had ruled out, where it stopped — has nowhere
 * to go but the store, and `beadcause-memory debrief` is what the window opened after
 * the unpause is handed before it plans anything (`debriefBrief` in lib/memory.js, which
 * every worker, planner and Effort-Advocate brief already reads). Named as a command rather
 * than as an intention for `checkinMessage`'s reason: nobody is reading this window, so
 * an answer that is prose reaches nothing.
 *
 * Multi-line, unlike the check-in, and deliberately: this one is not a question with a
 * deadline attached, it is a change to what the session is for, and flattening a change
 * of plan into one line is how it gets skimmed. `messageSession` sends it as typed and
 * submits it as a single turn.
 */
/**
 * What a window is told when the nightly maintenance window has started.
 *
 * **A third message rather than reusing either of the two around it**, and the reason is
 * the whole value of the drain. `checkinMessage` is the daemon asking for a slot back, and
 * it tells a session that is still working to *carry straight on* — which is precisely
 * wrong here: forty-five minutes later that session is signalled, and it will have spent
 * the grace period doing more work rather than landing what it had. A drain whose message
 * says "carry on" is a drain that buys nothing and then kills a window mid-thought.
 * `pauseMessage` asks for the right thing but for the wrong reason: it promises the slot is
 * safe and that nothing is being taken, and here something is — the window itself, at a
 * known time.
 *
 * So this one says the two things only it can: **there is a deadline, and it is real.** The
 * minutes are named because a session that knows it has forty minutes will deliver, and one
 * that thinks it has all night will not. And the debrief is asked for in the same breath as
 * the deadline, because the store is the only place anything survives a window that gets
 * closed — see lib/maintenance.js for what happens when this notice is not taken.
 *
 * No `CHECKIN_CMD`: checking in is what you do to keep a slot, and this is not a contest
 * for one. Everything in this repo is going quiet, so there is nothing to hold onto.
 */
export function maintenanceMessage(id, minutes, { title = '' } = {}) {
  return [
    `** BEADCAUSE CLOSING DOWN ** The nightly maintenance window has started.`,
    '',
    `This Mac stops opening sessions now, and in **${minutes} minutes** any window still open`,
    'is closed — including this one, mid-turn if that is where it is. That is a deadline, not',
    'a suggestion, and it is the only warning you get.',
    '',
    `So land ${id}${title ? ` — ${title}` : ''} rather than advancing it. Reach whichever ending is`,
    'honest — close the bead, deliver the branch, or hand it back with the question — and',
    'deliver it the way your brief says to. Half-finished and written down beats nearly-done',
    'and lost.',
    '',
    'Then, before you exit, write the report — as a tool call, not as prose in this window:',
    '',
    `    beadcause-memory debrief "<where you got to, what you ruled out, what you would do next>"`,
    '',
    'Nobody is reading this window, and after tonight nobody can: the conversation is parked',
    'when the window closes, but what you have not written down does not survive being',
    'signalled. This is the last moment it is cheap.',
  ].join('\n');
}

export function pauseMessage(id, epic, { title = '' } = {}) {
  return [
    `** BEADCAUSE PAUSED ** ${epic}${title ? ` — ${title}` : ''} has been paused.`,
    '',
    `Nothing is being taken from you: your slot is still yours, ${id} is still claimed, and`,
    'this is not a check-in. Finish what you are on, or stop at a point somebody else could',
    'pick up from — whichever is the honest ending — and deliver it the way your brief says to.',
    '',
    `What has changed is what happens next: **no further sessions will be opened anywhere under`,
    `${epic} until it is unpaused**, so there is no window an hour from now to carry on where you`,
    'stop. You are the last one on this for a while.',
    '',
    'So before you exit, write the report — as a tool call, not as prose in this window:',
    '',
    `    beadcause-memory debrief "<where you got to, what you ruled out, what you would do next>"`,
    '',
    'That is what the window opened after the unpause is handed before it plans anything. It is',
    'the same step your brief already asks for; it just matters more than usual today, because',
    'this time there is no next session to work it out again.',
  ].join('\n');
}
