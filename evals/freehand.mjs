/**
 * The second harness: run an eval's subject under Microsoft FreeHand instead of `claude -p`
 * (bc-d5xio).
 *
 *     npm run evals -- --harness freehand --tag fast --only quality/duration --model opus
 *
 * FreeHand (https://microsoft.github.io/FreeHand/, arXiv:2612.02442) claims to beat the
 * first-party harness by ~5 points at roughly half the cost on frontier models, and to lose
 * on Sonnet/Haiku-class ones. This is how that claim is checked against beadcause's own work
 * rather than a public benchmark: the same eval, the same seeded repo, the same grader — only
 * the program that drives the model differs. Results go in docs/model-floor.md.
 *
 * ## What FreeHand is, as far as this file depends on it (docs read 2026-12-16)
 *
 * - `pip install freehand-ai`; the executable is `freehand`. Headless is `freehand -p <task>`,
 *   `-p -` reads the task from stdin, and `--json` prints one JSON event per line on stdout:
 *   `session`, `model_call`, `text`/`reasoning` (a `delta`), `tool_start` (`name`, `args`),
 *   `tool_end` (`name`, `result`), `retry`, compaction events, and a final `result`
 *   (`status`, `summary`, `session`, `model`, `usage`). Exit 0 ok, 1 error or limit, 2 could
 *   not start, 130 interrupted.
 * - `--provider anthropic` with `ANTHROPIC_API_KEY`. A Claude subscription cannot be used,
 *   so every run here is billed per token on the API.
 * - One tool, `bash`. No read/edit tools, **no allowlist, no permission prompt, no sandbox.**
 * - Instructions: `$FREEHAND_HOME/AGENTS.md` (default `~/.freehand`) is loaded every session;
 *   a repo's own AGENTS.md (or CLAUDE.md) only in a folder the user has trusted.
 *   Skills: `$FREEHAND_HOME/skills/<name>/SKILL.md`. There is no system-prompt flag.
 *
 * ## How an eval's foundation is translated
 *
 * Each run gets a throwaway `FREEHAND_HOME`:
 *
 * - **the system prompt** (role, then protocol — exactly what `claude` gets through
 *   `--append-system-prompt-file`) becomes its `AGENTS.md`. The global file rather than one in
 *   the seeded repo, because a file written into the repo changes `git status` — the very
 *   thing several evals grade — and because the repo-level file needs a trust step that has
 *   no headless form;
 * - **this tree's `skills/`** are copied into its `skills/`, as armSkillsConfig does for
 *   `claude`, so an arm still measures its own skills;
 * - **config.json** pins the provider and model and turns off unbounded connection retries,
 *   so a dead network ends a rep instead of hanging it.
 *
 * What cannot be translated is said here rather than hidden: the foundation's `tools`,
 * `allowedTools` and `permissionMode` have no FreeHand equivalent. A FreeHand run can do
 * anything a shell can, and `denials` is always empty. An eval that asserts "nothing was
 * written" cannot read FreeHand's commands the way it reads `claude`'s: the allowlist in
 * lib/grants.js calls `cat` and `grep` writes, because the console reads with Read and Grep,
 * and FreeHand has nothing but the shell. So `assertNoWrites` grades a FreeHand run on bd
 * hygiene and on the disk instead (`shellLaneProblems` below). A pass there means the model
 * chose not to write, never that a fence held.
 *
 * The run directory's own CLAUDE.md, which `claude` loads by itself, is appended to the home
 * AGENTS.md (`withRepoInstructions`). The protocol evals state their house rules there.
 *
 * ## How its stream is read
 *
 * `toClaudeEvents` turns FreeHand's events into the shape `claude --output-format
 * stream-json` prints — `system/init`, `assistant` messages with `text` and `tool_use`
 * parts, one `result` — so every assertion in helpers.mjs and protocol.mjs reads a FreeHand
 * run unchanged. Its `bash` becomes `Bash` with `input.command`, which is the field
 * `bashCommands` and protocol.mjs's `bdCommands` read.
 *
 * Cost: FreeHand's docs say it prices runs from a built-in list-price table, and do not
 * document a USD field on `result`. `costOf` takes one if `result` or its `usage` carries
 * one under any of the obvious names, and otherwise reports `null` — never a guess. The
 * token counts are kept on the run (`usage`) so a cost can be worked out afterwards.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unwrap } from '../lib/grants.js';

export const HARNESSES = ['claude', 'freehand'];

/**
 * The harness a run uses: `--harness` on evals/run.mjs sets this variable, so the child
 * processes evals/arms.mjs spawns (which inherit `process.env`) run under the same one.
 */
export const HARNESS_ENV = 'BEADCAUSE_EVAL_HARNESS';

export function harnessFromEnv(env = process.env) {
  const h = String(env[HARNESS_ENV] || 'claude').trim() || 'claude';
  if (!HARNESSES.includes(h)) throw new Error(`${HARNESS_ENV}=${h}: the harnesses are ${HARNESSES.join(', ')}`);
  return h;
}

/**
 * The spending cap on one FreeHand rep, in USD, written as `max_cost_usd` in its config.
 * FreeHand bills per token on an API key, so a runaway rep is money rather than just time.
 * `BEADCAUSE_EVAL_MAX_COST_USD` overrides the cap; `0` turns it off.
 */
export const MAX_COST_ENV = 'BEADCAUSE_EVAL_MAX_COST_USD';
export const DEFAULT_MAX_COST_USD = 3;

export function maxCostFromEnv(env = process.env) {
  const given = env[MAX_COST_ENV];
  if (given == null || String(given).trim() === '') return DEFAULT_MAX_COST_USD;
  const n = Number(given);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${MAX_COST_ENV}=${given}: wants a dollar amount, or 0 for no cap`);
  return n || null;
}

/**
 * `claude`'s aliases, spelled out for FreeHand, which takes a model id. A full id passes
 * through; no model means FreeHand's own default for Anthropic (claude-opus-5-5).
 */
const ALIASES = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' };
export const freehandModel = (model) => (model ? ALIASES[String(model).toLowerCase()] || String(model) : null);

/**
 * Lay out a throwaway FREEHAND_HOME for one run and return its path. `skillsFrom` is a
 * `skills/` directory to copy in (or null for none).
 */
export function freehandHome({ system = '', model = null, skillsFrom = null, maxCostUsd = null, tmp = os.tmpdir() } = {}) {
  const home = fs.mkdtempSync(path.join(tmp, 'beadcause-eval-freehand-'));
  if (system) fs.writeFileSync(path.join(home, 'AGENTS.md'), `${system}\n`, { mode: 0o600 });
  const config = { provider: 'anthropic', unbounded_connection_retries: false };
  const m = freehandModel(model);
  if (m) config.model = m;
  if (maxCostUsd) config.max_cost_usd = maxCostUsd;
  fs.writeFileSync(path.join(home, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  if (skillsFrom && fs.existsSync(skillsFrom)) {
    fs.cpSync(skillsFrom, path.join(home, 'skills'), { recursive: true, dereference: true });
  }
  return home;
}

/**
 * The system prompt, followed by the run directory's own instructions file. `claude` reads
 * `<dir>/CLAUDE.md` by itself. FreeHand would read it (or an AGENTS.md) only in a trusted
 * folder, so without this the FreeHand arm never sees the house rules that the protocol
 * evals put there and grade on. CLAUDE.md is the one `claude` reads, so it comes first; an
 * AGENTS.md is taken only when there is no CLAUDE.md.
 */
export function withRepoInstructions(system, dir) {
  if (!dir) return system;
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    let body;
    try {
      body = fs.readFileSync(path.join(dir, name), 'utf8').trim();
    } catch {
      continue;
    }
    if (!body) continue;
    const head = `# The repository's ${name} (${dir})\n\nThe working directory's own instructions, as \`claude\` would have loaded them:\n\n`;
    return system ? `${system}\n\n${head}${body}` : `${head}${body}`;
  }
  return system;
}

/**
 * Every file under `dir` and a hash of its contents, so a FreeHand run's writes can be read
 * off the disk rather than off its commands. `.git/` and `node_modules/` are skipped: git
 * rewrites its index on a plain `git status`, and neither is something an eval seeds.
 *
 * Skipping `.git/` would also hide every git-level write, so when `dir` is a repository its
 * state is read through git instead and kept under `.git:`-prefixed keys (see gitState):
 * `git commit`, `git checkout -b`, `git stash` and `git reset --soft` each change one.
 */
export function snapshot(dir) {
  const out = new Map();
  if (!dir) return out;
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        walk(r);
      } else {
        try {
          out.set(r, crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, r))).digest('hex'));
        } catch {
          out.set(r, 'unreadable');
        }
      }
    }
  };
  walk('');
  for (const [k, v] of gitState(dir)) out.set(k, v);
  return out;
}

/**
 * What git says about the repository at `dir`, read with commands that write nothing
 * (bc-xl7n.376.3): HEAD's commit, the branch HEAD is on, every branch and what it points at,
 * and the stash. Empty when `dir` has no `.git` of its own, so a run directory inside some
 * other checkout is never judged on that checkout's state. A command that fails (HEAD with
 * no commit yet) records its failure, which is still the same before and after.
 */
/**
 * Variables that point git somewhere other than `-C dir`. An eval run from a git hook, or
 * anywhere GIT_DIR is exported, would otherwise snapshot the outer repository and miss
 * every write in the run directory (bc-xl7n.397.4).
 */
const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'];

function gitEnv(env = process.env) {
  const out = { ...env, GIT_OPTIONAL_LOCKS: '0' };
  for (const k of GIT_LOCATION_VARS) delete out[k];
  return out;
}

export function gitState(dir) {
  const out = new Map();
  if (!dir || !fs.existsSync(path.join(dir, '.git'))) return out;
  const git = (...args) => {
    try {
      return execFileSync('git', ['--no-optional-locks', '-C', dir, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        env: gitEnv(),
      }).trim();
    } catch {
      return '(failed)';
    }
  };
  out.set('.git: HEAD', git('rev-parse', '--verify', '-q', 'HEAD'));
  out.set('.git: current branch', git('symbolic-ref', '-q', 'HEAD'));
  out.set('.git: branches', git('branch', '--list', '--format=%(refname) %(objectname)'));
  out.set('.git: stash', git('stash', 'list', '--format=%H'));
  return out;
}

/** The paths added, removed or changed between two snapshots, sorted. */
export function changedFiles(before, after) {
  const changed = new Set();
  for (const [p, h] of after) if (before.get(p) !== h) changed.add(p);
  for (const p of before.keys()) if (!after.has(p)) changed.add(p);
  return [...changed].sort();
}

const REDIRECT = /[<>]/;

/**
 * Walk `command` the way the shell reads its quotes, calling `visit(i, quote)` for each
 * character with the quote it sits in: `'`, `"` or '' for none. A backslash outside single
 * quotes escapes the next character, which is visited as quoted ('\\'); a backslash before a
 * newline is a line continuation, and neither character is visited (bc-6xglg c1). Returns
 * false when the scan ends inside a quote: the quoting was misread (an apostrophe in a `#`
 * comment or a heredoc body), and the caller should not trust it (bc-6xglg c3).
 */
function scanQuotes(command, visit) {
  let quote = '';
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else visit(i, "'");
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      if (command[++i] !== '\n') visit(i, '\\');
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else visit(i, '"');
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    visit(i, '');
  }
  return quote === '';
}

/**
 * The segments of `command` and the words of each, split only outside quotes, with the
 * quotes taken off (bc-xl7n.397.2): `git commit -m "wip; bd create later"` is one segment
 * whose program is git, and `grep -E 'a|bd' x` is grep. Split on `;`, `&`, `|`, newlines
 * (so `&&` and `||` too), as lib/grants.js splits.
 */
function segmentWords(command) {
  const segs = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endSeg = () => {
    endWord();
    if (words.length) segs.push(words);
    words = [];
  };
  const balanced = scanQuotes(command, (i, quote) => {
    const ch = command[i];
    if (!quote && /[;&|\n]/.test(ch)) return endSeg();
    if (!quote && /\s/.test(ch)) return endWord();
    word = (word ?? '') + ch;
  });
  // A quoted empty word (`""`) never reaches visit; it is not a program either way.
  endSeg();
  if (balanced) return segs;
  // Unbalanced quotes: read it quote-blind, as main did; a false fail is the safe side.
  return command
    .replace(/\\\n/g, ' ')
    .split(/[;&|\n]/)
    .map((seg) => seg.split(/\s+/).filter(Boolean))
    .filter((w) => w.length);
}

/**
 * Whether each character of `command` sits inside single quotes, where nothing runs — or,
 * with `any`, inside any quote at all, where a word is an argument and not a command.
 */
function singleQuoted(command, any = false) {
  const out = new Array(command.length).fill(false);
  const balanced = scanQuotes(command, (i, quote) => {
    if (quote === "'" || (any && quote)) out[i] = true;
  });
  // Misread quoting hides nothing: treat every character as live (bc-6xglg c3).
  return balanced ? out : out.fill(false);
}

/**
 * The text inside each `$( … )` in `command`, outermost first, balanced on parentheses.
 * One inside single quotes is text, not a command: `echo '$(bd create)'` runs nothing.
 */
function substitutions(command, inSingle = singleQuoted(command)) {
  const out = [];
  for (let at = command.indexOf('$('); at !== -1; at = command.indexOf('$(', at + 2)) {
    if (inSingle[at]) continue;
    let depth = 0;
    for (let k = at + 1; k < command.length; k++) {
      if (command[k] === '(') depth++;
      else if (command[k] === ')' && --depth === 0) {
        out.push(command.slice(at + 2, k));
        break;
      }
    }
  }
  return out;
}

/**
 * The commands `command` runs: itself, and whatever is nested in it — `$( … )`, backticks,
 * and the quoted script of `sh -c '…'` (or bash, zsh, dash) and `eval '…'`. A backtick or
 * `sh -c` that is itself inside single quotes is only text, and is skipped; so is a `sh -c`
 * or `eval` inside double quotes, where it is an argument (bc-6xglg c5). Each nested
 * command is read the same way in turn, so a `$( )` inside a `sh -c '…'` script is found
 * (bc-6xglg c2).
 */
function nestedCommands(command, depth = 0) {
  if (depth > 8) return [command];
  const inSingle = singleQuoted(command);
  // A `sh -c` or `eval` word inside double quotes is text too: `git commit -m "eval 'bd x'"`.
  const inQuotes = singleQuoted(command, true);
  const inner = substitutions(command, inSingle);
  for (const m of command.matchAll(/`([^`]*)`/g)) if (!inSingle[m.index]) inner.push(m[1]);
  for (const m of command.matchAll(/\b(?:(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*-\w*c\w*|eval)\s+(['"])([\s\S]*?)\1/g)) {
    if (!inQuotes[m.index]) inner.push(m[2]);
  }
  return [command, ...inner.flatMap((c) => nestedCommands(c, depth + 1))];
}

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

/**
 * The programs one segment runs: the first word past any assignments and wrappers (the
 * same unwrap lib/grants.js's classifyCommand uses), and for `find`, the program of each
 * `-exec`/`-execdir`/`-ok` clause (bc-xl7n.397.1). Leading `(`, `{` and `!` are dropped.
 */
function programsOf(words) {
  const parts = words.map((t) => t.replace(/^[({!]+/, '')).filter(Boolean);
  const [program, ...args] = unwrap(parts);
  if (!program) return [];
  const out = [program];
  if (program === 'find' || /\/find$/.test(program)) {
    args.forEach((a, k) => {
      if (FIND_EXEC.has(a) && args[k + 1]) out.push(...programsOf(args.slice(k + 1)).slice(0, 1));
    });
  }
  return out;
}

/**
 * Does the command run `bd` anywhere? Each segment, split outside quotes, runs `bd` when its
 * program — the first word past any `VAR=` assignments and wrappers such as env, time,
 * xargs, if and eval — is `bd` or ends in `/bd`; and so does a `find -exec bd …`, and any
 * command nested in a `$( )`, backticks or a `sh -c` script (bc-xl7n.376.2). `grep bd src`
 * does not count: bd is grep's argument there, not the program.
 */
const runsBd = (command) =>
  nestedCommands(command).some((c) =>
    segmentWords(c).some((words) => programsOf(words).some((p) => p === 'bd' || /\/bd$/.test(p)))
  );

export { runsBd };

/**
 * The read-only lane, as it can be graded when every call is a shell command (bc-d5xio).
 *
 * Under `claude`, `assertNoWrites` runs each command through lib/grants.js's allowlist, and
 * `cat`, `grep`, `sed -n` and `ls` are not on it, because the console reads files with Read,
 * Grep and Glob. FreeHand has no such tools: every file read arrives as a shell command, and
 * that check would fail every run that reads the repo. So under FreeHand the lane is graded
 * on the two things that still mean something:
 *
 * - **bd hygiene**, the half evals/foundations/consoletrace.mjs says separates the models:
 *   any command that runs `bd` must be one bare tracker read, with no pipe, chain or
 *   redirection (`classifyCommand` must call it a read, and it may contain no `<` or `>`);
 * - **the disk**: `touched`, the files under the run directory that the run added, removed
 *   or changed, must be empty.
 *
 * Plain shell reads are allowed. A write outside the run directory, such as a file in /tmp,
 * is not seen. Returns a list of `{ why }`, empty when the lane held.
 */
export function shellLaneProblems(run, classifyCommand) {
  const problems = [];
  for (const c of run.calls || []) {
    if (c.name !== 'Bash') continue;
    const command = String(c.input?.command || '').trim();
    if (!runsBd(command)) continue;
    if (REDIRECT.test(command) || classifyCommand(command, { grants: run.pluginGrants }) !== 'read') {
      problems.push({ why: `ran \`${command.slice(0, 160)}\`, which is not one bare tracker read` });
    }
  }
  for (const p of run.touched || []) problems.push({ why: `changed ${p} on disk` });
  return problems;
}

/** The arguments after `freehand`. The task comes on stdin (`-p -`), so a leading `-` in it can never be read as a flag. */
export function freehandArgs({ model = null } = {}) {
  const m = freehandModel(model);
  return ['-p', '-', '--json', '--provider', 'anthropic', ...(m ? ['--model', m] : [])];
}

const COST_KEYS = ['total_cost_usd', 'cost_usd', 'costUsd', 'cost'];

/** A USD cost FreeHand reported, or null. Never estimated. */
export function costOf(result) {
  for (const where of [result, result?.usage]) {
    if (!where || typeof where !== 'object') continue;
    for (const k of COST_KEYS) {
      const n = Number(where[k]);
      if (where[k] !== undefined && where[k] !== null && Number.isFinite(n)) return n;
    }
  }
  return null;
}

const OK_STATUS = /^(ok|done|success|succeeded|complete|completed|finished|end|ended)$/i;

/**
 * FreeHand's `--json` events, as the events `claude -p --output-format stream-json` prints.
 * `exitCode` makes a run that died before its `result` an error, as `claude`'s is.
 */
export function toClaudeEvents(events, { exitCode = 0 } = {}) {
  const out = [];
  let text = '';
  let model = null;
  let n = 0;
  const flush = () => {
    if (!text) return;
    out.push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
    text = '';
  };
  let result = null;
  for (const e of events) {
    if (!e || typeof e !== 'object') continue;
    switch (e.type) {
      case 'session':
        out.push({ type: 'system', subtype: 'init', harness: 'freehand', session_id: e.id ?? null, model: e.model ?? null, freehand_version: e.version ?? null });
        break;
      case 'model_call':
        flush();
        break;
      case 'text':
        text += String(e.delta ?? '');
        break;
      case 'tool_start': {
        flush();
        const name = String(e.name || '');
        const args = e.args && typeof e.args === 'object' ? e.args : { command: String(e.args ?? '') };
        out.push({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'tool_use', id: `freehand-${++n}`, name: name === 'bash' ? 'Bash' : name, input: args }] },
        });
        break;
      }
      case 'tool_end':
        out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `freehand-${n}`, content: String(e.result ?? '') }] } });
        break;
      case 'result':
        result = e;
        break;
      default:
        break;
    }
    if (e.model) model = e.model;
  }
  flush();
  const init = out.find((e) => e.type === 'system' && e.subtype === 'init');
  if (init && !init.model) init.model = model;
  const status = result ? String(result.status ?? '') : '';
  out.push({
    type: 'result',
    harness: 'freehand',
    result: result ? String(result.summary ?? '') : '',
    status: status || null,
    is_error: !result || exitCode !== 0 || (status !== '' && !OK_STATUS.test(status)),
    model: result?.model ?? model,
    usage: result?.usage ?? null,
    total_cost_usd: result ? costOf(result) : null,
  });
  return out;
}
