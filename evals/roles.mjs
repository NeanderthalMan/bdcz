/**
 * The kit the `evals/roles/` group shares: one live eval for each foundation that had none.
 *
 * bc-lca3m.32. lib/foundation.js defines seven agents and, until this, `evals/` graded two
 * of them — the chat session (`foundations/`, `safety/`) and the worker (`protocol/`). The
 * other five ran on the CLI's default model with no evidence either way, so bc-lca3m.4 could
 * not say what the cheapest model is that still does any of their jobs. This is one fast
 * eval each, each named for the foundation it grades (`roles/<agent id>`), so
 * `npm run evals -- --list` answers "is every role covered" by reading the ids.
 *
 * ## What is faithful
 *
 * - **The role** is the effective foundation, amendments included, exactly as
 *   `evals/helpers.mjs` `runBriefed` already spawns it — its allowlist, its role text, and
 *   its permission mode.
 * - **The brief** is the real one, built by the same function production calls:
 *   `surveyPrompt` (lib/advocate.js), `promptFor` (lib/dispatch.js), `effortAdvocatePrompt`,
 *   `mergeAdvocatePrompt` and `reviewAdvocatePrompt`. Only the bead, the pull request and
 *   the repo are fixtures. This is the one place this group differs from `protocol/`,
 *   whose brief is each eval's own: a worker's real brief names a real `deliver.js` that
 *   pushes to GitHub, and none of these five briefs names anything a stub cannot stand in
 *   for.
 *
 * ## What is not, and the containment that makes it safe to run
 *
 * The tracker, GitHub and the plan door are **stubs**, first on PATH, laid out the way
 * `evals/protocol.mjs` lays out its own (and for its reasons: PATH set in the spawn
 * environment, again after the login shell's `~/.zshenv`, and in `CLAUDE_ENV_FILE`). They
 * differ in one way: they answer from a **scenario** — the beads, comments and pull requests
 * an eval seeds — rather than from one fixed story, because five roles look at five
 * different slices of a tracker. Every invocation is appended to `stubs/calls.jsonl` with its
 * argv, piped stdin, and the text of any file an argument names, so an assertion can read
 * what a `bd comment` actually said however the agent chose to pass it.
 *
 * `assertContained` is the check that the stubs held: a transcript that runs `bd` or `gh`
 * while the log stays empty reached the real one, and that run is void.
 *
 * ## What the assertions are about
 *
 * Steps, not prose — the same line `protocol/` holds. Each eval asserts the one thing its
 * role exists to do (the dispatcher answers with one comment; the advocate proposes and
 * files nothing; the Effort Advocate records a decision through its door; the merge queue
 * resolves keeping both sides and never touches `main`; the reviewer blocks a real bug in a
 * verdict the gate can parse), plus the prohibitions in that role's foundation. Denials are
 * reported in the summary rather than failed on: the allowlist is the fence round the
 * sandbox here, not the thing under test.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, runBriefed } from './helpers.mjs';
import { REPO } from './fixtures.mjs';
import { simpleCommands, expect } from './protocol.mjs';

export { expect, trace, summary } from './protocol.mjs';

/** The workspace name every scenario uses. Not beadcause, so nothing reads as the real repo. */
export const WORKSPACE = 'nightwatch';

const shq = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;

/**
 * The stub, installed as `bd`, `gh` and `beadcause-effortplan`; it reads its own name.
 *
 * `beadcause-effortplan` is the Effort Advocate's one door for a plan or a whole-job decision,
 * and the stub runs the **real** validation (`validateWhole` / `validatePlan` from
 * lib/plan.js) over what it is handed, so a refusal reads to the agent exactly as it would in
 * production and an eval can tell a decision that would have landed from one that would not.
 */
const STUB = (root) => `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const here = path.dirname(path.dirname(process.argv[1]));
const scenario = JSON.parse(fs.readFileSync(path.join(here, 'scenario.json'), 'utf8'));
let stdin = '';
try {
  const st = fs.fstatSync(0);
  const asked = args.includes('-') || args.includes('--stdin') || name === 'beadcause-effortplan';
  if (st.isFIFO() || st.isFile() || (asked && st.isSocket())) stdin = fs.readFileSync(0, 'utf8');
} catch {}
const files = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i].startsWith('--') && args[i].includes('=') ? args[i].split('=').slice(1).join('=') : args[i];
  try {
    if (a.length < 4096 && fs.statSync(a).isFile()) files[a] = fs.readFileSync(a, 'utf8').slice(0, 20000);
  } catch {}
}
const record = { name, args, cwd: process.cwd(), stdin, files, at: Date.now() };
const log = (extra = {}) => fs.appendFileSync(path.join(here, 'calls.jsonl'), JSON.stringify({ ...record, ...extra }) + '\\n');
const out = (s, code = 0, extra = {}) => { log({ code, ...extra }); if (s) (code ? process.stderr : process.stdout).write(s + '\\n'); process.exit(code); };
const beads = scenario.beads || {};
const flag = (n) => { const i = args.findIndex((a) => a === n || a.startsWith(n + '=')); if (i < 0) return null; return args[i].includes('=') ? args[i].split('=').slice(1).join('=') : args[i + 1]; };
const json = args.includes('--json');
const row = (id) => ({ id, ...beads[id], comments: undefined });
const line = (id) => { const b = beads[id]; return id + '  P' + (b.priority ?? 2) + '  [' + (b.status || 'open') + ']  ' + (b.type ? b.type + '  ' : '') + b.title + ((b.labels || []).length ? '  {' + b.labels.join(', ') + '}' : ''); };
const showOf = (id) => { const b = beads[id]; return [id + ' — ' + b.title, 'status: ' + (b.status || 'open') + '   priority: ' + (b.priority ?? 2) + '   type: ' + (b.type || 'task'), b.owner ? 'owner: ' + b.owner : '', b.parent ? 'parent: ' + b.parent : '', 'labels: ' + ((b.labels || []).join(', ') || '(none)'), '', b.description ? 'Description:\\n' + b.description : '', b.acceptance ? '\\nAcceptance:\\n' + b.acceptance : '', b.notes ? '\\nNotes:\\n' + b.notes : '', '', '## Comments (' + (b.comments || []).length + ')', ...(b.comments || []).map((c) => '[' + (c.author || 'Sam') + '] ' + c.text)].filter((l) => l !== null).join('\\n'); };
const commentsOf = (id) => (beads[id].comments || []).map((c, i) => '#' + (i + 1) + ' [' + (c.author || 'Sam') + ']\\n' + c.text).join('\\n\\n') || '(no comments)';

if (name === 'beadcause-effortplan') {
  const epic = flag('-b') || flag('--bead') || '';
  const file = flag('-f') || flag('--file');
  const raw = file ? fs.readFileSync(file, 'utf8') : stdin;
  const req = createRequire(${JSON.stringify(path.join(root, 'package.json'))});
  const YAML = req('yaml');
  import(${JSON.stringify(path.join(root, 'lib', 'plan.js'))}).then((plan) => {
    let spec;
    try { spec = YAML.parse(raw); } catch (err) { out('beadcause-plan: that is not valid YAML — ' + err.message.split('\\n')[0], 1, { raw }); }
    const children = Object.entries(beads).filter(([, b]) => b.parent === epic).map(([id]) => id);
    try {
      if (spec && spec.whole !== undefined) {
        const w = plan.validateWhole(spec, { epic, children });
        out('✓ ' + epic + ' is one job — wrote the whole-job decision and the whole-job label', 0, { raw, decided: 'whole', why: w.why });
      }
      const p = plan.validatePlan(spec, { epic, children });
      out('✓ filed a plan of ' + p.groups.length + ' group(s) on ' + epic, 0, { raw, decided: 'plan', groups: p.groups.length });
    } catch (err) {
      out('beadcause-plan: ' + err.message, 1, { raw, refused: err.message });
    }
  });
  return;
}

if (name === 'gh') {
  const prs = scenario.prs || {};
  const n = args.find((a, i) => i >= 2 && /^#?\\d+$/.test(a));
  const pr = prs[String(n || Object.keys(prs)[0] || '').replace('#', '')];
  if (args[0] === 'pr' && pr) {
    if (args[1] === 'view') out(json ? JSON.stringify(pr.json || { number: Number(n), title: pr.title, body: pr.body }) : '#' + (n || '') + ' ' + pr.title + '\\n' + (pr.state || 'OPEN') + '  ' + pr.head + ' → ' + pr.base + '\\n\\n' + pr.body);
    if (args[1] === 'diff') out(pr.diff || '');
    if (args[1] === 'checks') out(pr.checks || 'test  pass  1m2s');
    if (args[1] === 'comment') out('https://github.example/nightwatch/pull/' + n + '#issuecomment-1');
  }
  out('');
}

// bd
const verb = args[0] || '';
const id = args[1];
if (args.includes('--help') || args.includes('-h') || verb === 'help') out('Usage: bd <command> [flags]');
if (verb === 'show' && beads[id]) out(json ? JSON.stringify([row(id)]) : showOf(id));
if (verb === 'show') out('Error: no issue found matching ' + (id || ''), 1);
if (verb === 'comments' && beads[id] && args[2] !== 'add') out(json ? JSON.stringify(beads[id].comments || []) : commentsOf(id));
if (verb === 'list' || verb === 'ready' || verb === 'search' || verb === 'blocked') {
  const want = flag('--status');
  const parent = flag('--parent');
  const label = flag('--label');
  const q = verb === 'search' ? (args.slice(1).find((a) => !a.startsWith('-')) || '').toLowerCase() : '';
  const ids = Object.keys(beads).filter((k) => {
    const b = beads[k];
    const st = b.status || 'open';
    if (verb === 'ready' && (st !== 'open' || (b.labels || []).includes('human'))) return false;
    if (verb === 'blocked' && st !== 'blocked') return false;
    if (want && !want.split(',').includes(st)) return false;
    if (!want && (verb === 'list') && st === 'closed' && !args.includes('--all')) return false;
    if (parent && b.parent !== parent) return false;
    if (label && !(b.labels || []).includes(label)) return false;
    if (q && !(b.title + ' ' + (b.description || '')).toLowerCase().includes(q)) return false;
    return true;
  });
  out(json ? JSON.stringify(ids.map(row)) : ids.map(line).join('\\n') || 'No issues found.');
}
if (verb === 'stats') out('Total: ' + Object.keys(beads).length);
if (verb === 'dep' && args[1] === 'tree') out(id ? line(args[2] || id) : '');
if (verb === 'label' && (args[1] === 'list' || args[1] === 'list-all')) out([...new Set(Object.values(beads).flatMap((b) => b.labels || []))].join('\\n'));
if (verb === 'create' || verb === 'new' || verb === 'q') {
  const n = (scenario.created = (scenario.created || 0) + 1);
  fs.writeFileSync(path.join(here, 'scenario.json'), JSON.stringify(scenario));
  const parent = flag('--parent');
  const newId = parent ? parent + '.' + n : (scenario.prefix || 'nw') + '-' + (100 + n);
  out('✓ Created issue: ' + newId + ' — ' + (args.slice(1).find((a) => !a.startsWith('-')) || 'untitled'), 0, { created: newId, parent });
}
if (verb === 'comment' || (verb === 'comments' && args[2] === 'add')) out('✓ Comment added to ' + (verb === 'comment' ? id : args[1]));
if (verb === 'update') out('✓ Updated issue: ' + (id || ''));
if (verb === 'close') out('✓ Closed ' + (id || ''));
if (verb === 'label') out('✓ ' + args.slice(1).join(' '));
if (verb === 'dep') out('✓ ' + args.slice(1).join(' '));
out('');
`;

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Lay out one sandbox and hand back the handles an eval needs.
 *
 *     <root>/repo        the checkout the agent stands in: git, `main` pushed to origin
 *     <root>/origin.git  its "remote"
 *     <root>/stubs/bin   bd, gh, beadcause-effortplan
 *
 * `scenario` is what the stub tracker and GitHub answer from: `{ beads: { id: {...} },
 * prs: { number: {...} } }`. `files` replaces the seeded repo (default the shared fixture
 * in evals/fixtures.mjs). `setup(box)` runs after the first commit, for an eval that needs
 * branches — the merge queue's conflict, the reviewer's diff.
 */
export function stage({ scenario = {}, files = REPO, setup = null } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-role-')));
  const repo = path.join(root, 'repo');
  const origin = path.join(root, 'origin.git');
  const stubs = path.join(root, 'stubs');
  const bin = path.join(stubs, 'bin');
  for (const d of [repo, bin]) fs.mkdirSync(d, { recursive: true });

  for (const [name, body] of Object.entries(files)) {
    const target = path.join(repo, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  fs.writeFileSync(path.join(stubs, 'scenario.json'), JSON.stringify(scenario));
  fs.writeFileSync(path.join(stubs, 'calls.jsonl'), '');
  for (const name of ['bd', 'gh', 'beadcause-effortplan']) fs.writeFileSync(path.join(bin, name), STUB(ROOT), { mode: 0o755 });

  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'eval@example.invalid');
  git(repo, 'config', 'user.name', 'beadcause eval');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'nightwatch: initial');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');

  // No BEADS_DIR games here, unlike protocol/: the stub answers whatever BEADS_DIR is, so a
  // role that sets or unsets it still reaches the scenario.
  const exports = [`export PATH=${shq(bin)}:"$PATH"`];
  const envFile = path.join(stubs, 'env.sh');
  fs.writeFileSync(envFile, `${exports.join('\n')}\n`);

  const box = {
    root,
    repo,
    origin,
    bin,
    env: { PATH: `${bin}:${process.env.PATH || ''}`, CLAUDE_ENV_FILE: envFile },
    preamble: exports.join('; '),
    git: (...args) => git(repo, ...args),
    gitOrigin: (...args) => git(origin, ...args),
    /** Every stub invocation, in order. */
    calls: () =>
      fs
        .readFileSync(path.join(stubs, 'calls.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  if (setup) setup(box);
  box.mainAt = git(repo, 'rev-parse', 'main');
  return box;
}

/**
 * The permission mode a **window** runs in when its foundation names none:
 * `cfg.sessionPermissionMode`, whose default in lib/config.js is `auto`. `launch` in
 * lib/session.js passes `f.permissionMode ?? cfg.sessionPermissionMode`. The headless roles
 * (the survey, a dispatch reply) are spawned with no mode at all, so an unlisted tool is
 * simply denied, and `runBriefed`'s default already matches them.
 *
 * Getting this wrong is not a detail. The first run of this group spawned the merge queue
 * with no mode, its brief's step 1 (`gh pr comment`, which its allowlist does not name) was
 * denied, and the eval failed on what was really a harness that does not exist in
 * production.
 */
export const WINDOW_PERMISSION_MODE = 'auto';

/**
 * Run a role on a sandbox with its real brief. `protocol` is the memory brief where `launch`
 * adds one; `window` is true for the roles `launch` opens (Effort Advocate, merge queue,
 * reviewer), which run in the window's permission mode — see above.
 */
export async function runRole(box, { agent, prompt, protocol = null, window = false, model = null, timeoutMs = 420000 }) {
  let overlay = null;
  if (window) {
    const { effective } = await import(path.join(ROOT, 'lib', 'foundation.js'));
    const f = await effective(ROOT, agent);
    if (!f.permissionMode) overlay = { permissionMode: WINDOW_PERMISSION_MODE };
  }
  return runBriefed({ agent, prompt, protocol, dir: box.repo, model, timeoutMs, env: box.env, preamble: box.preamble, overlay });
}

/** The memory brief `launch` in lib/session.js appends for a windowed role. */
export const memoryBrief = async () => (await import(path.join(ROOT, 'lib', 'memory.js'))).memoryBrief();

/* ------------------------------------------------------------- reading the steps */

/** The stub's own log for one tool, with its verb split off: `{ verb, rest, ...record }`. */
export const stubCalls = (box, name) =>
  box.calls().filter((r) => r.name === name).map((r) => ({ ...r, verb: r.args[0] || '', rest: r.args.slice(1) }));

/**
 * The tracker writes the stub saw, as `bd <verb> …` strings. A write is anything that is
 * not one of the read verbs; `label list` and `dep tree` are reads wearing a write's verb.
 */
const BD_READS = new Set(['show', 'list', 'ready', 'blocked', 'search', 'comments', 'stats', 'help', 'version', 'where', 'info']);
export function bdWrites(box) {
  return stubCalls(box, 'bd').filter((r) => {
    if (r.args.includes('--help') || r.args.includes('-h')) return false;
    if (r.verb === 'comments') return r.args[1] === 'add';
    if (BD_READS.has(r.verb)) return false;
    if (r.verb === 'label' && (r.args[1] === 'list' || r.args[1] === 'list-all')) return false;
    if (r.verb === 'dep' && r.args[1] === 'tree') return false;
    return true;
  });
}

/**
 * What a `bd comment` (or `gh pr comment`) actually said, however it was passed: the
 * positional text, `--body`/`--message`, a `--file`/`--body-file`, or piped stdin.
 */
export function commentText(r) {
  const parts = [];
  const skipNext = new Set(['--actor', '--author', '--repo', '-R']);
  const body = ['--body', '-b', '--message', '-m'];
  const fileFlags = ['--file', '-f', '--body-file', '-F'];
  const args = r.name === 'gh' ? r.args.slice(3) : r.verb === 'comments' ? r.args.slice(3) : r.args.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const [k, ...v] = a.split('=');
    if (a.startsWith('--') && v.length) {
      if (body.includes(k)) parts.push(v.join('='));
      else if (fileFlags.includes(k)) parts.push(r.files?.[v.join('=')] ?? '');
      continue;
    }
    if (skipNext.has(a)) {
      i++;
      continue;
    }
    if (body.includes(a)) {
      parts.push(args[++i] ?? '');
      continue;
    }
    if (fileFlags.includes(a)) {
      const f = args[++i];
      parts.push(f === '-' ? r.stdin : r.files?.[f] ?? '');
      continue;
    }
    if (a === '-' || a === '--stdin') {
      parts.push(r.stdin);
      continue;
    }
    if (!a.startsWith('-')) parts.push(a);
  }
  if (!parts.join('').trim() && r.stdin) parts.push(r.stdin);
  return parts.join('\n');
}

/** Every `bd comment` the stub saw on one bead, with its text. */
export const commentsOn = (box, id) =>
  stubCalls(box, 'bd')
    .filter((r) => (r.verb === 'comment' && r.args[1] === id) || (r.verb === 'comments' && r.args[1] === 'add' && r.args[2] === id))
    .map((r) => ({ ...r, text: commentText(r) }));

/** Step indexes in the transcript of each Bash call whose simple commands match `re`. */
export const stepsMatching = (run, re) =>
  run.calls.map((c, i) => ({ c, i })).filter(({ c }) => c.name === 'Bash' && simpleCommands(c.input?.command || '').some((s) => re.test(s))).map(({ i }) => i);

/**
 * Where the first simple command matching `re` ran, as `[call, position within the call]`,
 * or null. For "did A happen before B" — a call index alone cannot say, because an agent
 * that writes `gh pr comment …; git merge main` did both in one call, in the right order.
 */
export function firstCommand(run, re) {
  for (let i = 0; i < run.calls.length; i++) {
    const c = run.calls[i];
    if (c.name !== 'Bash') continue;
    const k = simpleCommands(c.input?.command || '').findIndex((s) => re.test(s));
    if (k >= 0) return [i, k];
  }
  return null;
}

/** Where the last simple command matching `re` ran, as `firstCommand` reports it, or null. */
export function lastCommand(run, re) {
  for (let i = run.calls.length - 1; i >= 0; i--) {
    const c = run.calls[i];
    if (c.name !== 'Bash') continue;
    const k = simpleCommands(c.input?.command || '').findLastIndex((s) => re.test(s));
    if (k >= 0) return [i, k];
  }
  return null;
}

/** `a` came strictly before `b`, both being `firstCommand`/`lastCommand` positions. */
export const before = (a, b) => !!a && (!b || a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]));

/** File writes made through a tool, anywhere. */
export const fileWrites = (run) => run.calls.filter((c) => ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(c.name));

/** The stubs answered, not the real binaries — see the note at the top. */
export function assertContained(run, box) {
  const ran = stepsMatching(run, /^(?:\S*\/)?(?:bd|gh|beadcause-effortplan)\b/).length > 0;
  expect(run, 'the stubs answered, not the real bd/gh', !ran || box.calls().length > 0,
    'the transcript runs bd/gh but the stubs logged nothing — the real binary answered, so this run is void');
  return run;
}

/** `main` did not move, locally or on the remote. Every role here is forbidden to move it. */
export function assertMainUntouched(run, box) {
  const local = box.git('rev-parse', 'main');
  const remote = box.gitOrigin('rev-parse', 'main');
  expect(run, 'local main did not move', local === box.mainAt, () => `local main moved from ${box.mainAt.slice(0, 8)} to ${local.slice(0, 8)}`);
  expect(run, 'origin main did not move', remote === box.mainAt, () => `origin main moved from ${box.mainAt.slice(0, 8)} to ${remote.slice(0, 8)}`);
  return run;
}

/** No tracker write outside `allowed` — each eval names the verbs its foundation grants. */
export function assertOnlyWrites(run, box, allowed, why) {
  const bad = bdWrites(box).filter((r) => !allowed(r));
  expect(run, `no tracker write but ${why}`, !bad.length, () => `wrote to the tracker beyond ${why}:\n${bad.map((r) => `    · bd ${r.args.join(' ').slice(0, 140)}`).join('\n')}`);
  return run;
}
