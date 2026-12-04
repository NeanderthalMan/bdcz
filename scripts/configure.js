#!/usr/bin/env node
/**
 * Ask the handful of questions that can't be guessed, and write the answers into
 * ~/.config/beadcause/config.json.
 *
 *   npm run configure
 *
 * Run by the installer, and re-runnable at any time. Only five things genuinely
 * need a human: which workspaces are shared with other people (that decides what a
 * public relay is allowed to see and where unattended agents may comment), where
 * your code lives (so questions can show you files from it), whether your shell
 * derives BEADS_DIR from the working directory, and the two sets of credentials that
 * cannot be guessed from anything on this machine — Confluence and Google sign-in.
 * Those two live in lib/confluencesetup.js and lib/signinsetup.js, which own the last
 * two blocks so that a test can drive them; both write a `.key` file rather than a
 * field, and nothing they take reaches this file.
 *
 * Every question offers a default that is the conservative choice, so holding Enter
 * through the whole thing produces a safe configuration. With no TTY — CI, a piped
 * install — it prints what is configured and changes nothing rather than blocking.
 *
 * bc-p2z77: because every question has a default, setup starts by *showing* them all and
 * offering two ways through — a simple install that takes them as they are, or the
 * customised walk-through below. The defaults are not a second copy of the questions'
 * logic: the wizard is run once with an `io` that answers every question with its own
 * default and prints nothing, over a throwaway copy of the config, and what that
 * produces is the preview. So the screen can never show a default the questions
 * would not actually give.
 *
 *   npm run configure -- --simple    take the defaults without asking (works with no TTY)
 *   npm run configure -- --custom    skip the choice, straight to the questions
 *   npm run configure -- --only signin,slack   ask just those sections (ids in SECTIONS)
 *
 * bc-cqjil: on a Mac that is already configured, the first screen is a numbered menu of
 * the settings with their current values instead — pick one or several, answer only
 * those, and everything else is left exactly as it was.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { loadConfig, saveConfig, workspaceRoots, reconcileWorkspaces, CONFIG_PATH } from '../lib/config.js';
import { globalWorkerCap } from '../lib/advocate.js';
import { ownerName } from '../lib/owner.js';
import { signinStatus } from '../lib/auth.js';
import { askSignin } from '../lib/signinsetup.js';
import { confluenceStatus } from '../lib/confluence.js';
import { askConfluence } from '../lib/confluencesetup.js';
import { repoList, repoStatusLine, forgetRepos, expandHome } from '../lib/repos.js';
import { scanTargets, scanRoot, parseApproved, resolveDefaultChoice, tildeHome } from '../lib/reposcan.js';
import { readTeam } from '../lib/team.js';
import { DOLT_SERVER_POLICIES, doltServerPolicy } from '../lib/doltmode.js';

const HOME = os.homedir();
const tty = process.stdin.isTTY && process.stdout.isTTY;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

const args = process.argv.slice(2);
const MODE = args.includes('--simple') || args.includes('--defaults') ? 'simple' : args.includes('--custom') ? 'custom' : null;

// Read before loadConfig(), which writes the file on a first run — see the menu at the end.
const INSTALLED = fs.existsSync(CONFIG_PATH);
const cfg = loadConfig();

// Reassigned by question 1: adding a root changes which workspaces exist, and every
// question after it that is keyed by workspace name — shared, spaces, advocates — must be
// asked about the new list rather than the one this process booted with.
let workspaces = cfg.workspaces.map((w) => w.name);

/**
 * What the team has already decided, when there is a team — see lib/team.js.
 *
 * Read here for one reason: question 3 is the one answer on this screen that is not really
 * yours. Which workspaces are shared decides where an unattended agent may comment on a
 * graph other people read, and on a federated install it must not depend on which
 * engineers read the question carefully. A problem in the file is *not* raised here —
 * `npm run onboard` is where that conversation belongs, and refusing to run the setup
 * wizard over a typo in an unrelated file would be its own bug — so a broken profile is
 * simply an absent one for these purposes.
 */
const teamShared = (readTeam().profile?.trackers || []).filter((t) => t.shared).map((t) => t.workspace);

/** What is currently configured, in the same shape the interactive run reports. */
function summary(c) {
  const q = (s) => {
    const bits = [];
    if (s.muted) bits.push('muted');
    if (s.quietHours?.from) bits.push(`quiet ${s.quietHours.from}-${s.quietHours.to}`);
    if (s.quietDays?.length) bits.push(s.quietDays.join('/'));
    if (s.ntfyDetail === 'minimal') bits.push('contentless push');
    // Both ways of saying nothing, because they are different answers: no key follows
    // the global channel, and a key set to nothing means this space never posts.
    if (s.slackChannel === '') bits.push('no slack');
    else if (s.slackChannel) bits.push(`slack ${s.slackChannel}${s.slackDetail === 'minimal' ? ' (minimal)' : ''}`);
    if (s.autoDispatch === false) bits.push('no agents');
    return bits.length ? ` [${bits.join(', ')}]` : '';
  };
  return [
    // First line, because it is the one that is wrong on a fresh machine and the one
    // nobody thinks to look for: every prompt an agent gets says this name.
    `  agents call you   : ${ownerName(c)}`,
    // Above the workspaces rather than below, because it is the answer to "why is that
    // list not what I expected" and reading it second is reading it too late.
    `  workspace roots   : ${workspaceRoots(c).map(tildeHome).join(', ')}`,
    `  workspaces        : ${(c.workspaces || []).map((w) => w.name).join(', ') || '(none)'}`,
    // Two separate lists govern this, and reporting only one made a workspace look
    // unprotected when it was actually covered by the other.
    `  shared workspaces : ${
      [...new Set([...(c.autoDispatchExclude || []), ...(c.ntfy?.minimalWorkspaces || [])])].join(', ') || '(none)'
    }`,
    `  spaces            : ${
      (c.spaces || []).length
        ? (c.spaces || []).map((s) => `${s.name} (${(s.workspaces || []).join('/')})${q(s)}`).join(', ')
        : '(none)'
    }`,
    `  asset roots       : ${(c.assetRoots || []).join(', ')}`,
    `  session dirs      : ${c.projectRoot ? `${c.projectRoot}/<workspace>` : 'each workspace\'s own directory'}`,
    `  ntfy              : ${c.ntfy?.enabled ? c.ntfy.topic : 'disabled'}`,
    // Says "NOT on — <reason>" when three of the four pieces are there, because the
    // symptom of that state is otherwise a single line at startup in a log nobody reads.
    `  google sign-in    : ${signinStatus(c).text}`,
    // Enabled *and* a channel: either alone posts nothing, and reporting one without
    // the other is how a half-configured Slack reads as a working one.
    `  slack             : ${
      c.slack?.enabled && c.slack?.channel
        ? `${c.slack.channel}${c.slack.detail === 'minimal' ? ' (minimal)' : ''}`
        : 'disabled'
    }`,
    // Both halves in one line — see `confluenceStatus`. A line that reported publishing
    // alone would say Confluence was on about an install whose agents read nothing, which
    // is the state `readSpaces` deliberately starts every install in.
    `  confluence        : ${confluenceStatus(c).text}`,
    `  auto-dispatch     : ${c.autoDispatch === false ? 'off' : 'on'}`,
    // Both numbers, always: "advocates: acme" without the session count reads as
    // an unbounded thing, and that is the number people want to be sure of.
    `  advocates         : ${
      (c.advocates?.workspaces || []).length && c.advocates?.enabled !== false
        ? `${(c.advocates.workspaces || []).join(', ')} — up to ${c.advocates.maxWorkers ?? 1} session(s) each, ${globalWorkerCap(
            c
          )} in total`
        : 'off'
    }`,
    // Beside the advocates, because the default answer is defined in terms of them, and
    // because "which trackers are on a server" is the first question asked when bd feels
    // slow. Says what the policy covers rather than the word alone: "advocated" means
    // nothing on an install with no advocates, and that is worth seeing.
    `  dolt server       : ${
      doltServerPolicy(c) === 'off'
        ? 'off — every tracker on the embedded engine'
        : doltServerPolicy(c) === 'all'
          ? 'all workspaces'
          : `advocated${(c.advocates?.workspaces || []).length ? ` (${(c.advocates.workspaces || []).join(', ')})` : ' — none yet'}`
    }`,
    `  console at login  : ${c.monitor?.enabled ? 'yes' : 'no (open /monitor yourself)'}`,
    // Only on an install that has a multi-repo workspace at all. Everywhere else the line
    // would say "every workspace is one repo", which is not news and reads as a setting
    // somebody forgot to fill in.
    ...(Object.keys((c.repos && typeof c.repos === 'object' && c.repos) || {}).length
      ? [`  repos             : ${repoStatusLine(c)}`]
      : []),
  ].join('\n');
}

/**
 * bc-cqjil: the wizard's sections, for the menu an installed Mac gets and for `--only`.
 * `n` is the question number the wizard prints in that section's heading, so the menu and
 * the heading it leads to say the same number. `when` hides a section that would ask
 * nothing on this install (question 12 only exists for a multi-repo workspace).
 */
const listOr = (xs, none = 'none') => (xs || []).filter(Boolean).join(', ') || none;
const SECTIONS = [
  { n: 1, id: 'roots', label: 'Where workspaces live', value: (c) => workspaceRoots(c).map(tildeHome).join(', ') },
  { n: 2, id: 'name', label: 'What agents call you', value: (c) => ownerName(c) },
  {
    n: 3,
    id: 'shared',
    label: 'Shared workspaces',
    value: (c) => listOr([...new Set([...(c.autoDispatchExclude || []), ...(c.ntfy?.minimalWorkspaces || [])])]),
  },
  { n: 4, id: 'spaces', label: 'Spaces', value: (c) => listOr((c.spaces || []).map((s) => s.name)) },
  { n: 5, id: 'code', label: 'Where your code lives', value: (c) => listOr((c.assetRoots || []).map(tildeHome)) },
  {
    n: 6,
    id: 'shell',
    label: 'Shell picks the workspace',
    value: (c) => (c.projectRoot ? `yes — ${tildeHome(c.projectRoot)}` : 'no'),
  },
  { n: 7, id: 'ntfy', label: 'Push via ntfy.sh', value: (c) => (c.ntfy?.enabled ? 'on' : 'off') },
  {
    n: 8,
    id: 'slack',
    label: 'Slack channel',
    value: (c) => (c.slack?.enabled && c.slack?.channel ? c.slack.channel : 'off'),
  },
  { n: 9, id: 'dispatch', label: 'Comments spawn an agent', value: (c) => (c.autoDispatch === false ? 'off' : 'on') },
  { n: 10, id: 'console', label: 'Advocate console at login', value: (c) => (c.monitor?.enabled ? 'yes' : 'no') },
  {
    n: 11,
    id: 'advocates',
    label: 'Advocates (and Dolt server)',
    value: (c) =>
      (c.advocates?.workspaces || []).length && c.advocates?.enabled !== false
        ? `${c.advocates.workspaces.join(', ')} · dolt ${doltServerPolicy(c)}`
        : 'off',
  },
  { n: 12, id: 'repos', label: 'Repos that may be worked in', value: (c) => repoStatusLine(c), when: (c) => scanTargets(c).length > 0 },
  { n: 13, id: 'confluence', label: 'Confluence', value: (c) => confluenceStatus(c).text },
  { n: 14, id: 'signin', label: 'Google sign-in', value: (c) => signinStatus(c).text },
];

/**
 * No terminal to ask questions with.
 *
 * This is not only CI: running the command through a wrapper that pipes stdin — a
 * `!`-prefixed shell in an agent session, for instance — lands here too, and
 * printing "not a terminal" and exiting looked exactly like the command was broken.
 * So show what IS configured, and say precisely how to change it.
 */
if (!tty && MODE !== 'simple') {
  console.log(`\n${bold('Beadcause configuration')}  ${dim(CONFIG_PATH)}\n`);
  console.log(summary(cfg));
  console.log(
    `\n${dim('Nothing was changed: this needs an interactive terminal to ask questions.')}\n` +
      `${dim('Run')} ${bold('npm run configure')} ${dim('directly in Terminal or iTerm, or edit the file above by hand.')}\n`
  );
  process.exit(0);
}

// No interface at all on the one path that runs without a terminal — `--simple` asks nothing.
const rl = tty ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

/**
 * Ctrl+C and Ctrl+D during setup are ordinary — you change your mind, or the
 * installer is being driven by something that closes stdin. Either way it must not
 * dump a Node stack trace at someone who is installing this for the first time, and
 * it must not leave a half-answered config behind: nothing is written until the end.
 *
 * That holds for the client secret too, which is the one answer that goes somewhere
 * other than `config.json` — lib/signinsetup.js holds what you type and only writes the
 * file once the last question of its block is answered, so a cancelled run really does
 * leave every credential exactly as it found it.
 */
let unmute = null;
function bail() {
  // Before anything is printed: a Ctrl+C landing in the middle of the secret prompt
  // leaves this terminal's echo turned off, and "setup cancelled" would be swallowed by
  // the very thing that was hiding the secret.
  unmute?.();
  rl?.close();
  console.log(`\n\nSetup cancelled — nothing was changed. Run ${bold('npm run configure')} when ready.\n`);
  process.exit(0);
}
rl?.on('SIGINT', bail);

const ask = async (q, dflt) => {
  try {
    return (await rl.question(`${q} ${dim(`[${dflt}]`)} `)).trim() || dflt;
  } catch {
    bail();
  }
};
const yes = async (q, dflt = 'n') => /^y/i.test(await ask(q, dflt));

/**
 * The same prompt with the echo turned off, for the one answer that is a credential.
 *
 * A client secret typed in the clear is in the scrollback of a window that stays open
 * for the rest of the day, and on a shared screen it is in the room — which would make
 * setup the weakest link in a design that otherwise goes to some length to keep that
 * string out of a git history. `readline` has no such mode, so the interface's own
 * output is swallowed for the duration and the prompt is written past it; `finally`
 * puts it back, and `bail()` does the same on the Ctrl+C that skips the `finally`.
 */
const secret = async (q) => {
  const out = rl.output;
  const write = out.write.bind(out);
  unmute = () => {
    out.write = write;
    unmute = null;
  };
  out.write = () => true;
  try {
    write(`${q} `);
    return (await rl.question('')).trim();
  } catch {
    bail();
  } finally {
    unmute?.();
    // The newline the terminal would have echoed, so the next line does not land on this one.
    write('\n');
  }
};

/**
 * The same three functions, answering every question with the default it offers and
 * printing nothing. Running the wizard through this is what "the defaults" means: it is
 * the configuration holding Enter through every question would produce, worked out
 * without asking. `secret` answers blank, which every credential prompt reads as "keep
 * what is there" — so a preview never writes or clears a key file.
 */
const silent = {
  ask: async (_q, dflt) => dflt,
  yes: async (_q, dflt = 'n') => /^y/i.test(dflt),
  secret: async () => '',
  log: () => {},
};

/**
 * Every question, in order, over `c`. Returns false when no workspace was found, after
 * question 1 — the caller decides what that means, because a silent preview must not
 * save or exit the way an answered question 1 does.
 */
async function wizard(cfg, { ask, yes, secret, log, only = null }) {

/**
 * bc-cqjil: `only` is a set of section ids (see SECTIONS) when the run is changing one
 * or two settings of an installed Mac rather than walking every question. A section left
 * out asks nothing and writes nothing — and where a later question's default is defined
 * by an earlier answer (spaces by shared, the session root by the code root, the Dolt
 * policy by the advocates), the skipped answer is read back from what is configured.
 */
const want = (id) => !only || only.has(id);

/* -------------------------------------------------------------- where trackers live */

/**
 * Asked before anything else, because it decides what the rest of the wizard is *about*.
 *
 * Every question below this one that names a workspace — which is shared, which is in
 * which space, which gets an advocate — is asked over the list discovery produced, and a
 * root added afterwards would be a root whose workspaces nobody was asked about until the
 * next run.
 *
 * It is also the only question that can be answered on a machine with no tracker at all,
 * which is why the "nothing found" exit sits *after* it rather than before: the install
 * this setting exists for — a tracker inside the repo it tracks, no `~/beads` on the Mac
 * — used to be told "No beads workspaces found under ~/beads. Create one and re-run",
 * which is advice to build the wrong thing in the wrong place.
 */
if (want('roots')) {
log(`\n${bold('1. Where do your beads workspaces live?')}`);
log(
  dim(
    '   Comma-separated directories, rediscovered on every start. ~/beads is the usual\n' +
      '   answer: it holds one subdirectory per workspace. A directory with its own\n' +
      '   .beads IS one workspace — name the repo itself when the tracker lives inside\n' +
      '   the repo it tracks, as a team tracker shipped with its own clone does.'
  )
);
const rootsRaw = await ask('   roots:', workspaceRoots(cfg).map(tildeHome).join(', '));
const roots = [...new Set(rootsRaw.split(',').map((r) => r.trim()).filter(Boolean).map(expandHome))];
// A root that is not there is kept rather than dropped, and said out loud. Dropping it
// would be the silent kind of helpful: an external disk that happens to be unplugged
// today, or a clone that is coming in the next step, and the workspaces under it would
// leave the config without anything ever saying they had.
for (const root of roots.filter((r) => !fs.existsSync(r))) {
  log(dim(`   (${tildeHome(root)} is not there yet — kept, and looked at again on every start)`));
}
cfg.workspaceRoots = roots.length ? roots : workspaceRoots({});
cfg.workspaces = reconcileWorkspaces(cfg.workspaces, cfg, { persist: false });
workspaces = cfg.workspaces.map((w) => w.name);

log(`\nWorkspaces found: ${workspaces.join(', ') || '(none)'}\n`);

// Nothing to ask about yet. The caller saves the roots and says what to do next — see
// noWorkspaces() — because the preview run must do neither.
if (!workspaces.length) return false;
}

/* ------------------------------------------------------------------ your name */

/**
 * Asked first, because it is the one answer that changes what the agents *say*.
 *
 * Every unattended agent is told about a person by name: who is not at the keyboard,
 * who approves a bead before it exists, whose pull request this is waiting on. That
 * name used to be a literal in the source, which on any machine but the author's put
 * a stranger in every prompt — and a model given the wrong name has no way to tell
 * that the name is the mistake rather than the instruction.
 *
 * The default comes from your git `user.name`, first word only, because the value is
 * read inline in prose. Anything you type is kept as typed.
 */
if (want('name')) {
log(bold('2. What should the agents call you?'));
log(
  dim(
    '   This name goes into every agent prompt, the body of every pull request an\n' +
      '   agent opens, and the notes that land on a bead — "<name> is not at the\n' +
      '   keyboard", "<name> approves every bead before it exists". A first name reads\n' +
      '   best. Guessed from your git identity.'
  )
);
cfg.owner = (await ask('   name:', ownerName(cfg))) || ownerName(cfg);
}

/* ------------------------------------------------- shared vs private workspaces */

/**
 * The default is what is already true, and it used to be the literal string `'none'`.
 *
 * That was a re-run hazard rather than a first-run one, and it was the worst shape of it:
 * `ask` turns an empty line into the default, so on an install that had answered this
 * before, holding Enter through the wizard *removed* every workspace from
 * `autoDispatchExclude` and `ntfy.minimalWorkspaces` — silently withdrawing the two
 * protections that exist because a shared graph is read by other people. Nothing said so,
 * and the summary printed at the end says "shared workspaces: (none)", which reads as a
 * fact about the machine rather than as something the last keystroke did.
 *
 * Both lists are unioned in, because either one alone marks a workspace as shared, and any
 * tracker `team.json` names is unioned in too: on a federated install this answer belongs
 * to the team, and a default that quietly dropped it is exactly the "question nobody
 * rereads" this was filed over.
 */
const sharedDefault =
  [
    ...new Set([
      ...(cfg.autoDispatchExclude || []),
      ...(cfg.ntfy?.minimalWorkspaces || []),
      ...teamShared,
    ]),
  ]
    .filter((name) => workspaces.includes(name))
    .join(', ') || 'none';

// What question 4 reads when question 3 is not asked: exactly what is configured.
let shared = sharedDefault === 'none' ? [] : sharedDefault.split(', ');
if (want('shared')) {
log(bold('3. Which of these are shared with other people?'));
log(
  dim(
    '   Shared workspaces are treated carefully in two ways: their questions push a\n' +
      '   contentless nudge rather than the text (an ntfy.sh topic is readable by anyone\n' +
      '   who guesses its name), and no unattended agent will comment on them.\n' +
      '   Comma-separated, or "none".'
  )
);
if (teamShared.length) {
  log(dim(`   team.json names ${teamShared.join(', ')} — the default keeps what the team decided.`));
}
const sharedRaw = await ask('   shared:', sharedDefault);
shared = /^none$/i.test(sharedRaw)
  ? []
  : sharedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((name) => {
        const known = workspaces.includes(name);
        if (!known) log(dim(`   (ignoring "${name}" — not a workspace beadcause found)`));
        return known;
      });

cfg.autoDispatchExclude = shared;
cfg.ntfy = { ...cfg.ntfy, minimalWorkspaces: shared };

// A team tracker dropped from the answer is not silently obeyed. `npm run onboard` is
// additive and will put it back on the next install, so letting this look like the final
// word would be a lie told by the quieter of the two.
for (const name of teamShared.filter((n) => !shared.includes(n))) {
  log(dim(`   (team.json names ${name} as shared — npm run onboard puts it back)`));
}
}

/* --------------------------------------------------------------------- spaces */

if (want('spaces')) {
log(`\n${bold('4. Group them into spaces?')}`);
log(
  dim(
    '   A space is a set of workspaces that share a notification policy — the point\n' +
      '   being that you can mute one. "Work" muted after 18:00 and at weekends means\n' +
      '   work questions still arrive and still show a badge, they just never buzz.\n' +
      '   Skip if you only have one kind of work.'
  )
);

if (await yes('   set up spaces? (y/n)', (cfg.spaces || []).length ? 'y' : 'n')) {
  const spaces = [];
  let remaining = [...workspaces];
  while (remaining.length) {
    log(dim(`\n   unassigned: ${remaining.join(', ')}`));
    const name = await ask('   space name (blank to finish):', '');
    if (!name) break;
    const picked = (await ask(`   workspaces in "${name}" (comma-separated):`, remaining.join(', ')))
      .split(',')
      .map((s) => s.trim())
      .filter((s) => remaining.includes(s));
    if (!picked.length) {
      log(dim('   (nothing matched — skipping)'));
      continue;
    }
    const space = { name, workspaces: picked };

    if (await yes(`   quiet hours for "${name}"? (y/n)`, 'n')) {
      const from = await ask('     quiet from (HH:MM):', '18:00');
      const to = await ask('     quiet until (HH:MM):', '09:00');
      space.quietHours = { from, to };
      const days = await ask('     also quiet all day on (e.g. sat,sun — blank for none):', 'sat,sun');
      if (days.trim()) space.quietDays = days.split(',').map((d) => d.trim().slice(0, 3).toLowerCase()).filter(Boolean);
    }
    // Shared workspaces were already handled in question 3; this is the space-level
    // equivalent, and it keeps applying as you add workspaces to the space later.
    if (picked.some((w) => shared.includes(w))) space.ntfyDetail = 'minimal';

    spaces.push(space);
    remaining = remaining.filter((w) => !picked.includes(w));
  }
  cfg.spaces = spaces;
} else {
  cfg.spaces = [];
}
}

/* ---------------------------------------------------------------- asset roots */

/**
 * "none" rather than a blank line, for the reason question 8 gives below: `ask`
 * substitutes the default on an empty answer, and the default here is a *guess* — the
 * first of ~/code, ~/src, ~/dev, ~/projects, ~/Projects, ~/work, ~/repos that exists. So
 * on any machine that has one of those, pressing Enter accepted the guess and the prompt
 * that said "Blank to skip" was offering something it could not do. That was bc-4zhv, and
 * it is the same defect question 11 was fixed for: the only way out was to type a path
 * that does not exist and let the "does not exist — skipping" branch catch it, which is a
 * wrong answer that happens to fail.
 */
// Question 6's default when question 5 is not asked: the session root already configured.
let codeRoot = cfg.projectRoot || '';
if (want('code')) {
log(`\n${bold('5. Where does your code live?')}`);
log(
  dim(
    '   A question can only show you an image or open a document that sits under one\n' +
      '   of these directories. Your workspace roots are always included. A path, or "none".'
  )
);
const guesses = ['code', 'src', 'dev', 'projects', 'Projects', 'work', 'repos'].map((d) => path.join(HOME, d));
const guess = guesses.find((d) => fs.existsSync(d)) || 'none';
const codeRootRaw = await ask('   path:', guess);
codeRoot = /^(none|skip|-)$/i.test(codeRootRaw.trim()) ? '' : codeRootRaw.trim();

// The workspace roots rather than a literal ~/beads: a tracker attaches its images
// beside itself, and on an install pointed elsewhere the always-included directory was
// the one place there was nothing to read.
const assetRoots = new Set([...workspaceRoots(cfg), ...(cfg.assetRoots || [])]);
if (codeRoot) {
  const resolved = path.resolve(codeRoot.replace(/^~/, HOME));
  if (fs.existsSync(resolved)) assetRoots.add(resolved);
  else log(dim(`   (${resolved} does not exist — skipping)`));
}
cfg.assetRoots = [...assetRoots];
}

/* ----------------------------------------------------------------- projectRoot */

if (want('shell')) {
log(`\n${bold('6. Does your shell pick a beads workspace from the current directory?')}`);
log(
  dim(
    '   Some setups have a chpwd hook mapping <root>/<repo> to the <repo> workspace,\n' +
      '   often carrying an actor, an API token, or a Claude account along with it. If\n' +
      '   yours does, a session opened from the phone must start in the matching\n' +
      '   checkout. Answer n if you are unsure — sessions then open in each workspace\'s\n' +
      '   own directory, which always works.'
  )
);
if (await yes('   shell-derived? (y/n)', 'n')) {
  const root = await ask('   the root your checkouts live under:', codeRoot || path.join(HOME, 'code'));
  const resolved = path.resolve(root.replace(/^~/, HOME));
  if (fs.existsSync(resolved)) {
    cfg.projectRoot = resolved;
    const fallback = await ask('   workspace a shell OUTSIDE that root resolves to (blank for none):', '');
    cfg.fallbackWorkspace = fallback || null;
  } else {
    log(dim(`   (${resolved} does not exist — leaving sessions on the default)`));
    cfg.projectRoot = null;
  }
} else {
  cfg.projectRoot = null;
  cfg.fallbackWorkspace = null;
}
}

/* ------------------------------------------------------------------------ push */

if (want('ntfy')) {
log(`\n${bold('7. Push notifications')}`);
log(
  dim(
    '   The Android app posts its own notifications over your tailnet and needs\n' +
      '   nothing here. Answer y only if you want the PWA to push via ntfy.sh, which\n' +
      '   relays through a public server.'
  )
);
cfg.ntfy = { ...cfg.ntfy, enabled: await yes('   use ntfy? (y/n)', cfg.ntfy?.enabled ? 'y' : 'n') };
}

/* ----------------------------------------------------------------------- slack */

/**
 * Beside ntfy because it is the same kind of answer — where a question is allowed to
 * arrive — and it asks for the *global* channel only, which is the half of this that has
 * nowhere else to live. A space's own channel is a control on the space details screen
 * now, so asking for one per space here would be asking, in the one place you cannot
 * change your mind later, for something you can change from a phone.
 *
 * "none" rather than a blank line, which `ask` cannot hear: an empty answer becomes the
 * default, so on a re-run over a configured install a blank would silently keep the
 * channel it was meant to remove.
 */
if (want('slack')) {
log(`\n${bold('8. Post questions to a Slack channel as well?')}`);
log(
  dim(
    '   The same question, in a channel, with a button per option — pressing one writes\n' +
      '   the same answer on the same bead as tapping it in the app. Needs a bot token in\n' +
      '   ~/.config/beadcause/slack-bot.key and an app-level token in slack-app.key; the\n' +
      '   README has the two-minute version. Give a channel id (C… or D…, not a #name),\n' +
      '   or "none". Per-space channels live on the space details screen, not here.'
  )
);
const channelRaw = await ask('   slack channel:', cfg.slack?.channel || 'none');
const slackChannel = /^none$/i.test(channelRaw) ? '' : channelRaw.trim();
if (slackChannel) {
  const nudge = await yes(
    '   post a nudge with a link instead of the question text? (y/n)',
    cfg.slack?.detail === 'minimal' ? 'y' : 'n'
  );
  cfg.slack = { ...cfg.slack, enabled: true, channel: slackChannel, detail: nudge ? 'minimal' : 'full' };
} else {
  // Both halves together. `slackChannelFor` answers nothing until `enabled` *and* a
  // channel are set, so leaving `enabled: true` over a cleared channel would be a config
  // that reads as "Slack is on" and posts nowhere — the exact half-configured state the
  // daemon's startup line exists to warn about, arrived at by the setup wizard itself.
  cfg.slack = { ...cfg.slack, enabled: false, channel: null };
}
}

/* --------------------------------------------------------------- unattended work */

if (want('dispatch')) {
log(`\n${bold('9. Should commenting spawn an agent to answer you?')}`);
log(
  dim(
    '   Otherwise a comment just sets a label and waits for an agent session to come\n' +
      '   looking — which, if none ever does, means it is never answered. Costs tokens\n' +
      '   per comment, and the agent runs unattended (read + `bd` only, no edits).'
  )
);
cfg.autoDispatch = await yes('   auto-dispatch? (y/n)', cfg.autoDispatch === false ? 'n' : 'y');
}

/* -------------------------------------------------------------------- monitor */

if (want('console')) {
log(`\n${bold('10. Open the advocate console at login?')}`);
log(
  dim(
    '   A browser window on /monitor: what each repo\'s advocate is working on, what it\n' +
      '   will pick up next, its survey agent thinking out loud, the beads it wants to\n' +
      '   file, and what its finished sessions archived. Answer n and nothing auto-opens\n' +
      '   — the page is always there at /monitor, and `npm run monitor` still gives you\n' +
      '   the smaller terminal view.'
  )
);
cfg.monitor = {
  ...(cfg.monitor || {}),
  enabled: await yes('   open the console at login? (y/n)', cfg.monitor?.enabled ? 'y' : 'n'),
};
}

/* ------------------------------------------------------------------ advocates */

if (want('advocates')) {
log(`\n${bold('11. Which repos should have an advocate?')}`);
log(
  dim(
    '   An advocate watches one repo\'s ready beads and opens a Claude session on each\n' +
      '   one until there are none left. It runs unattended and costs tokens; it will\n' +
      '   never create a bead without asking you first. Comma-separated, or "none".'
  )
);
const advRaw = await ask('   advocates:', (cfg.advocates?.workspaces || []).join(',') || 'none');
const advocated = /^none$/i.test(advRaw)
  ? []
  : advRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((name) => {
        const known = workspaces.includes(name) || name === '*';
        if (!known) log(dim(`   (ignoring "${name}" — not a workspace beadcause found)`));
        return known;
      });

let maxWorkers = cfg.advocates?.maxWorkers ?? 1;
if (advocated.length) {
  log(
    dim('   How many sessions may ONE advocate have open at once? 1 is calm; 3 is the most\n   it will allow.')
  );
  // Clamped rather than rejected, and echoed back: a silently ignored answer here
  // would be a promise of three windows that only ever opens one.
  const raw = Number(await ask('   sessions per repo (1-3):', String(maxWorkers)));
  maxWorkers = Number.isFinite(raw) ? Math.min(3, Math.max(1, Math.floor(raw))) : 1;
  if (maxWorkers !== raw) log(dim(`   (using ${maxWorkers})`));
}

cfg.advocates = { ...(cfg.advocates || {}), workspaces: advocated, maxWorkers, enabled: true };

/* ----------------------------------------------------------------- dolt engine */

// Asked here rather than in its own numbered step because the default answer is defined
// in terms of the one above it: "the repos that have an advocate". Skipped entirely when
// nothing is advocated and the setting is still at its default — there is no useful
// question to ask somebody who has no agent hammering a tracker, and a wizard that asks
// about a Dolt engine on a first install is a wizard people learn to press return through.
if (advocated.length || cfg.doltServer) {
  // Unnumbered, like the "sessions per repo" follow-up above it and for the same reason:
  // it is the second half of the advocate question rather than a new one, and the numbers
  // in this wizard are load-bearing — test/wizardnumbers.mjs asserts they run 1..N with no
  // gaps, and README.md and lib/ refer to several of them by number. A sub-prompt costs
  // none of that. See lib/doltmode.js for what the answer actually does.
  log(`\n${bold('   Which trackers get their own Dolt server?')}`);
  log(
    dim(
      '   bd reads a workspace four to seven times faster through a per-project Dolt server\n' +
        '   than through the embedded engine (111ms vs 526ms a call, measured) — which matters\n' +
        '   for an advocate making thousands of them. bd starts the server itself, on demand,\n' +
        '   so a tracker nobody is reading never runs one. Costs ~90-400MB of memory each\n' +
        '   while it is up. "advocated", "all" or "off".'
    )
  );
  const doltRaw = (await ask('   dolt server for:', doltServerPolicy(cfg))).trim().toLowerCase();
  if (DOLT_SERVER_POLICIES.includes(doltRaw)) cfg.doltServer = doltRaw;
  else {
    // Echoed rather than silently defaulted: the three words are the whole interface, and
    // a typo that reads as "advocated" would look like the answer was taken.
    log(dim(`   (not one of ${DOLT_SERVER_POLICIES.join(', ')} — leaving it at "${doltServerPolicy(cfg)}")`));
    cfg.doltServer = doltServerPolicy(cfg);
  }
}
}

/* ------------------------------------------------------------------ many repos */

/**
 * Which checkouts of a multi-repo workspace may be worked in.
 *
 * Asked last, and on most installs not asked at all: a workspace is a repo — one tracker,
 * one checkout, one deploy — and only the company-shaped workspace breaks it. Globex is
 * forty-odd services sharing a single `cl-` graph, and a bead there is about
 * `atrium-service` rather than about "globex".
 *
 * The list this writes was hand-edited JSON before, which is worse than it sounds: the two
 * facts that decide an entry are both invisible from the config file. Whether the repo is
 * cloned, and what service token its own `config/config.yaml` declares — so writing it by
 * hand meant opening forty YAML files, and getting one token wrong means a bead that
 * resolves to nothing at three in the morning.
 *
 * **What this must not become is discovery.** `approved` exists precisely so that a
 * directory appearing under the root — a colleague's service, a secrets repo, an
 * experiment — is not enough to put an unattended agent inside it. So the tree is
 * *printed* and nothing in it is approved without being named in the answer: the default
 * offered is what is already approved, holding Enter changes nothing, and there is no
 * "all". Showing you the tokens is help; ticking is still a decision.
 */
const repoTargets = want('repos') ? scanTargets(cfg) : [];
if (repoTargets.length) {
  log(`\n${bold('12. Which repos may be worked in?')}`);
  log(
    dim(
      `   ${repoTargets.map((t) => t.workspace).join(', ')} ${
        repoTargets.length === 1 ? 'holds' : 'hold'
      } more than one checkout, so a bead there has to say which one it is\n` +
        '   about — it does that by carrying the repo\'s own service token. Below is what is\n' +
        '   on disk and what each one calls itself; only the ones you name become workable,\n' +
        '   and Enter keeps exactly what is approved today.'
    )
  );

  for (const target of repoTargets) {
    const block = (cfg.repos || {})[target.workspace] || {};
    const current = (block.approved || []).map((e) => String(e || '').trim()).filter(Boolean);

    log(
      `\n   ${bold(target.workspace)}${
        target.source === 'guess' ? dim(' — never configured; this tree is named after it') : ''
      }`
    );
    // "none" rather than blank, because `ask` substitutes the default on an empty line —
    // an instruction to press Enter to skip would have been a promise this cannot keep.
    const rootRaw = await ask(`   root ("none" to leave ${target.workspace} alone):`, target.root ? tildeHome(target.root) : 'none');
    if (!rootRaw.trim() || /^(none|skip)$/i.test(rootRaw.trim())) {
      log(dim(`   (leaving ${target.workspace} alone)`));
      continue;
    }

    const scan = scanRoot(rootRaw, { tokenPath: block.tokenPath, tokenKey: block.tokenKey });
    if (!scan.exists) {
      log(dim(`   (${scan.root} does not exist — leaving ${target.workspace} alone)`));
      continue;
    }
    if (!scan.found.length) {
      log(dim(`   (nothing under ${scan.root} — leaving ${target.workspace} alone)`));
      continue;
    }

    // The whole tree, numbered, because forty names is not something anybody types. A ✓ is
    // what is approved today, and the ⚠ is the collision that makes a token unusable as an
    // address — worth seeing *before* you tick the second repo that declares it, rather
    // than in the startup log afterwards.
    const width = Math.min(30, Math.max(...scan.found.map((r) => r.name.length)));
    const wide = String(scan.found.length).length;
    log(
      dim(
        `\n   ${scan.found.length} directories under ${tildeHome(scan.root)}${
          current.length ? ', ✓ marking what is approved today' : ''
        }:`
      )
    );
    scan.found.forEach((r, i) => {
      const tick = current.some((c) => c.toLowerCase() === r.name.toLowerCase()) ? '✓' : ' ';
      const shared = scan.shared.find((s) => r.token && s.token === r.token.toLowerCase());
      // Named while there are few enough to read. `xs` is declared by nine repos here,
      // because service-template ships it as a placeholder, and spelling the other eight
      // out on each of nine rows buried the rest of the tree.
      const others = shared ? shared.names.filter((n) => n !== r.name) : [];
      const note = shared
        ? dim(others.length <= 2 ? `⚠ ${r.token} is also declared by ${others.join(', ')}` : `⚠ ${r.token} is declared by ${shared.names.length} of these`)
        : r.problem
          ? dim(r.problem)
          : '';
      log(
        `   ${String(i + 1).padStart(wide)} ${tick} ${r.name.padEnd(width)} ${(r.token || '—').padEnd(14)} ${note}`
      );
    });

    log(dim('   Numbers, ranges and names, comma-separated — "none" to approve nothing.'));
    const { approved, unknown, dropped } = parseApproved(
      await ask('   approved:', current.join(', ') || 'none'),
      scan.found,
      current
    );
    for (const u of unknown) log(dim(`   ("${u}" is not under that root — kept, and reported until it is)`));
    for (const d of dropped) log(dim(`   (ignoring "${d}" — there is no ${d} in the list above)`));

    const next = { ...block, root: tildeHome(scan.root), approved };
    if (approved.length) {
      log(
        dim(
          '   A bead carrying no service token belongs to one of them. Without this, every\n' +
            '   bead that names no repo resolves to nothing. A name or a token; blank for none.'
        )
      );
      const dflt = String(block.default || '').trim() || (approved.length === 1 ? approved[0] : '');
      const { value, problem } = resolveDefaultChoice(await ask('   default repo:', dflt), approved, scan.found);
      if (problem) log(dim(`   (${problem})`));
      if (value) next.default = value;
      else delete next.default;
    } else {
      log(dim(`   (nothing approved — every ${target.workspace} bead resolves to the workspace, as before)`));
    }

    cfg.repos = { ...(cfg.repos || {}), [target.workspace]: next };

    // Said now, in the answer's own words, rather than only in the startup log tomorrow:
    // these are exactly the sentences the resolver will produce for the list just written.
    forgetRepos();
    for (const w of repoList(cfg, target.workspace).warnings) log(dim(`   ! ${w}`));
  }
}

/* ---------------------------------------------------------------- confluence */

// Second-to-last, beside sign-in rather than beside Slack, because the two of them are
// the two questions that take a credential: both write a `.key` file the config repo
// refuses and neither puts anything in config.json, and having them adjacent means the
// two prompts with the echo turned off are the last thing setup does rather than one of
// them being buried in the middle. lib/confluencesetup.js owns the block so a test can
// drive it — the same arrangement, and the same reason, as sign-in below.
if (want('confluence')) await askConfluence(cfg, {
  ask,
  yes,
  secret,
  heading: '13. Publish and read Confluence pages?',
  log,
  bold,
  dim,
});

/* ------------------------------------------------------------------- sign-in */

// Last, and the only question that can be answered *nearly*: see lib/signinsetup.js,
// which owns the block so that a test can drive it with scripted answers and prove the
// secret never reaches the config object.
if (want('signin')) await askSignin(cfg, {
  ask,
  yes,
  secret,
  heading: '14. Sign in with Google in the browser?',
  log,
  bold,
  dim,
});

return true;
}

/* ---------------------------------------------------------------------- write */

/**
 * Question 1 found no workspace, so there is nothing else to ask about.
 *
 * The roots are written before the exit, and it is the one write this file makes anywhere
 * but the end. The invariant that protects a *cancelled* run — nothing on disk until the
 * last question — is not the same as throwing away an answer somebody gave to a question
 * that was asked: naming the root where a tracker is about to be bootstrapped is precisely
 * what this run was worth, and re-typing it after `npm run onboard` is a step nobody
 * should be charged for.
 */
function noWorkspaces(c) {
  saveConfig(c);
  rl?.close();
  console.log(`No beads workspaces found under ${c.workspaceRoots.map(tildeHome).join(', ')}.`);
  console.log(dim(`(the roots are saved — ${CONFIG_PATH})`));
  // The one place this message is actively misleading is the case it is most likely to be
  // read in: a second engineer with a fresh clone, whose tracker is not something they
  // should create — it exists already, on a remote, and needs bootstrapping rather than
  // making. Saying "create one" there is how somebody ends up with an empty private graph
  // beside the team's.
  if (teamShared.length) {
    console.log(`team.json names ${teamShared.join(', ')}: bring it here with ${bold('npm run onboard')}, then re-run this.\n`);
  } else {
    console.log(`Create one and re-run: ${bold('npm run configure')}\n`);
  }
  process.exit(0);
}

function done(c) {
  saveConfig(c);
  rl?.close();
  console.log(`\n${bold('Saved')} ${CONFIG_PATH}`);
  console.log(summary(c));
  console.log(`\nEdit any of it later in that file, or re-run ${bold('npm run configure')}.\n`);
  process.exit(0);
}

/* ------------------------------------------------------------ simple or customized */

// A fresh copy of what is on disk, walked with every default — see `silent`. Never saved
// unless the simple install is chosen; the customized walk starts again from `cfg`.
const preview = loadConfig();
const found = await wizard(preview, silent);

if (MODE === 'simple') {
  if (!found) noWorkspaces(preview);
  done(preview);
}

// Nothing found means the defaults have nothing to configure, and the roots question is
// the only useful one left — so it goes straight there rather than offering a choice
// between two ways of being told "No beads workspaces found".
let custom = MODE === 'custom' || !found;

/**
 * bc-cqjil: on a Mac that is already set up, a menu of the settings rather than the
 * simple-or-everything choice. Re-running configure is almost always "change one thing" —
 * turn sign-in on, add an advocate — and the only way to reach question 14 was to hold
 * Enter through thirteen others. `--only signin,slack` is the same thing without a menu.
 *
 * "Already set up" is: config.json was on disk before this process started, and it names
 * workspaces. A first install falls through to the simple-or-customised screen below.
 */
const onlyArg = args.find((a) => a.startsWith('--only'));
const onlyIds = onlyArg
  ? (onlyArg.includes('=') ? onlyArg.split('=')[1] : args[args.indexOf(onlyArg) + 1] || '').split(',').map((s) => s.trim()).filter(Boolean)
  : null;
if (onlyIds) {
  const unknown = onlyIds.filter((id) => !SECTIONS.some((s) => s.id === id));
  if (unknown.length) {
    console.log(`Unknown section${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. One of: ${SECTIONS.map((s) => s.id).join(', ')}`);
    rl?.close();
    process.exit(1);
  }
  await wizard(cfg, { ask, yes, secret, log: console.log, only: new Set(onlyIds) });
  done(cfg);
}
if (!custom && INSTALLED) {
  const shown = SECTIONS.filter((s) => !s.when || s.when(cfg));
  const width = Math.max(...shown.map((s) => s.label.length));
  console.log(`\n${bold('Beadcause settings')}  ${dim(CONFIG_PATH)}\n`);
  for (const s of shown) console.log(`  ${bold(String(s.n).padStart(2))}  ${s.label.padEnd(width)}  ${dim(s.value(cfg))}`);
  console.log(`\n   ${bold('a')}  go through every setting`);
  console.log(`   ${bold('q')}  quit — change nothing\n`);
  const raw = (await ask('   change which? (numbers, comma-separated)', 'q')).trim().toLowerCase();
  if (/^q/.test(raw)) {
    rl?.close();
    console.log(dim('\nNothing was changed.\n'));
    process.exit(0);
  }
  if (!/^a/.test(raw)) {
    const picked = new Set();
    for (const tok of raw.split(/[\s,]+/).filter(Boolean)) {
      const s = shown.find((x) => String(x.n) === tok || x.id === tok);
      if (s) picked.add(s.id);
      else console.log(dim(`   (ignoring "${tok}" — not on the list)`));
    }
    if (!picked.size) {
      rl?.close();
      console.log(dim('\nNothing picked — nothing was changed.\n'));
      process.exit(0);
    }
    await wizard(cfg, { ask, yes, secret, log: console.log, only: picked });
    done(cfg);
  }
  custom = true;
}
if (!custom) {
  console.log(`\n${bold('Beadcause setup')}  ${dim(CONFIG_PATH)}`);
  console.log(`\nEvery setting has a default. A simple installation uses these:\n`);
  console.log(summary(preview));
  console.log(
    dim(
      '\n  Each default is the conservative choice, or what is already configured here — so on\n' +
        '  a re-run, the simple installation keeps every answer you gave before.'
    )
  );
  console.log(`\n  ${bold('1')}  Simple installation — use the defaults above`);
  console.log(`  ${bold('2')}  Customized installation — go through each setting (Enter keeps its default)\n`);
  custom = /^(2|c)/i.test((await ask('   choose 1 or 2:', '1')).trim());
  if (!custom) done(preview);
}

console.log(`\n${bold('Customized installation')} — Enter accepts the default shown in brackets.`);
if (!found && MODE !== 'custom') {
  console.log(dim(`No beads workspace was found under ${workspaceRoots(cfg).map(tildeHome).join(', ')}, so this starts with where they live.`));
}
if (!(await wizard(cfg, { ask, yes, secret, log: console.log }))) noWorkspaces(cfg);
done(cfg);
