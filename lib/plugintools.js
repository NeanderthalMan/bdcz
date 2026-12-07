/**
 * A bead-space's own tools — the commands a repo carries for itself, under a namespace of
 * its own, that beadcause discovers, puts on PATH and grants exactly as it does `b7e-*`.
 *
 * ## Why — bc-irzp7
 *
 * Two rulings had been left standing against each other. One said a tool whose subject is
 * a space's own domain belongs to that space's tracker. The other moved such beads back
 * here, for a reason that was also true: a `b7e-*` tool needs beadcause's `bin/`, its
 * allowlist and its test runner, and no other repo has any of them. Both were right —
 * one about who owns the work, the other about where it could be built — and what was
 * missing was a way for a space to carry its own tools. This is that way.
 *
 * ## The declaration
 *
 * A repo says it has tools in `.beadcause/tools.json` at its root — the same directory
 * `checks.json`, `derived.json` and `views.json` already live in:
 *
 *     { "namespace": "x3y", "dir": "tools/x3y/bin", "docs": "tools/x3y/README.md" }
 *
 * - **`namespace`** is the command prefix: every file in `dir` named `<namespace>-*` is a
 *   tool, and nothing else there is. By convention it is the space's numeronym, the rule
 *   `b7e` follows (first letter, the count of letters between, last letter), but nothing
 *   here enforces the convention — only that it is short, lowercase, and not one of the
 *   prefixes beadcause's own commands already use (`RESERVED`), so a space cannot shadow
 *   a core command by declaring its name.
 * - **`dir`** is where those tools are, relative to the repo root and inside it.
 * - **`docs`** (optional) is a markdown file, or a directory of them, whose `### ` headings
 *   name the tools — the space's own documentation, which a tool's section is owed to
 *   instead of beadcause's `docs/`.
 *
 * Each tool says what it is in its own header with the same `@grant read`,
 * `@grant write: <why>` or `@grant excluded` line a `b7e-*` tool carries, read by the same
 * parser (`readDeclarations` in lib/tooldecl.js) with the same refusals.
 *
 * ## What beadcause does with it, and what it never does
 *
 * It puts `dir` on the PATH of every agent and worker session that runs in that checkout
 * (lib/foundation.js), so a tool resolves by the name it is typed as — which is what makes
 * `Bash(<name>:*)` mean anything. It adds the declared grants to the dispatch agent's
 * allowlist when that agent answers from that checkout (lib/dispatch.js). And `b7e-which`
 * indexes them beside the core commands. It never reads what a tool does: no source in
 * beadcause names any space's namespace, and a space adding its fortieth tool edits
 * nothing here.
 *
 * ## Read from the checkout, not from config
 *
 * The declaration is read from the checkout a session is standing in, worktree included,
 * so a tool added on a branch is on that branch's PATH before it merges — the same
 * reasoning `b7e-which` gives for reading the caller's worktree rather than its own. And
 * because it is the repo that declares it, a tool moves with the repo: nothing in the
 * daemon's config has to be kept in step.
 *
 * ## Failing soft, in the safe direction
 *
 * A missing file is no tools, silently — most repos have none. A file that is present but
 * wrong is no tools *and* a problem said out loud (`problems`), so the space can see why
 * its commands did not appear; it never widens anything. Same rule as lib/tooldecl.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { readDeclarations, grantEntryFor } from './tooldecl.js';

export const MANIFEST_DIR = '.beadcause';
export const TOOLS_FILE = 'tools.json';

/**
 * Prefixes beadcause's own commands already use. A space declaring one of these would put
 * its tools on PATH under a name a core command answers to; refused rather than ordered.
 */
export const RESERVED = Object.freeze(['b7e', 'beadcause', 'bd']);

const NAMESPACE_RE = /^[a-z][a-z0-9]{1,15}$/;

/**
 * The repo root a directory belongs to — `git rev-parse --show-toplevel`, so a session in a
 * subdirectory or a worktree reads its own checkout's declaration. A directory outside any
 * git tree is taken as its own root.
 */
export function rootOf(dir) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return path.resolve(dir);
  }
}

/** Is `rel` a relative path that stays inside `root`? Returns the absolute path or null. */
function inside(root, rel) {
  if (typeof rel !== 'string' || !rel.trim() || path.isAbsolute(rel)) return null;
  const abs = path.resolve(root, rel.trim());
  const back = path.relative(root, abs);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return abs;
}

/**
 * `.beadcause/tools.json` at `root`, validated. `{ declared: false }` when there is no file —
 * the ordinary state. Present but wrong is `declared: true` with `problems` and no `bin`.
 */
export function loadToolsManifest(root) {
  const where = `${MANIFEST_DIR}/${TOOLS_FILE}`;
  const none = { declared: false, namespace: null, bin: null, docs: null, problems: [] };
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, MANIFEST_DIR, TOOLS_FILE), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return none;
    return { ...none, declared: true, problems: [`cannot read ${where} — ${err.message.split('\n')[0]}`] };
  }
  let m;
  try {
    m = JSON.parse(raw);
  } catch (err) {
    return { ...none, declared: true, problems: [`${where} does not parse as JSON — ${err.message.split('\n')[0]}`] };
  }
  const out = { ...none, declared: true };
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ...out, problems: [`${where} is not an object`] };
  const ns = typeof m.namespace === 'string' ? m.namespace.trim() : '';
  if (!NAMESPACE_RE.test(ns)) {
    out.problems.push(`${where} "namespace" must be 2-16 lowercase letters or digits, starting with a letter (got ${JSON.stringify(m.namespace)})`);
  } else if (RESERVED.includes(ns)) {
    out.problems.push(`${where} "namespace" ${ns} is one beadcause's own commands use — pick the space's own`);
  }
  const bin = inside(root, m.dir);
  if (!bin) out.problems.push(`${where} "dir" must be a relative path inside the repo (got ${JSON.stringify(m.dir)})`);
  else if (!isDir(bin)) out.problems.push(`${where} "dir" ${m.dir} is not a directory`);
  let docs = null;
  if (m.docs !== undefined) {
    docs = inside(root, m.docs);
    if (!docs) out.problems.push(`${where} "docs" must be a relative path inside the repo (got ${JSON.stringify(m.docs)})`);
    else if (!fs.existsSync(docs)) out.problems.push(`${where} "docs" ${m.docs} does not exist`);
  }
  if (out.problems.length) return out;
  return { ...out, namespace: ns, bin, docs };
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Everything one checkout's declaration amounts to: its namespace, where its tools are, each
 * tool's `@grant`, the allowlist entries those make, and every problem on the way.
 *
 * `dir` may be anywhere inside the checkout; `root` skips the git lookup when the caller
 * already knows it (and is how the suite drives this over a made-up tree).
 */
export function pluginTools(dir, { root = null } = {}) {
  const top = root ? path.resolve(root) : rootOf(dir);
  const m = loadToolsManifest(top);
  const base = { root: top, declared: m.declared, namespace: m.namespace, bin: m.bin, docs: m.docs, tools: [], grants: {}, excluded: [], problems: [...m.problems] };
  if (!m.bin) return base;
  const label = `${path.relative(top, m.bin)}/`;
  const read = readDeclarations(m.bin, { prefix: `${m.namespace}-`, label });
  base.tools = read.declared;
  base.problems.push(...read.problems);
  for (const d of read.declared) {
    if (d.kind === 'excluded') base.excluded.push(d.name);
    else base.grants[`Bash(${d.name}:*)`] = grantEntryFor(d);
  }
  return base;
}

/** The tool directory a checkout puts on PATH, or null — a declaration with problems puts nothing there. */
export function pluginBinFor(dir) {
  if (!dir) return null;
  try {
    const m = loadToolsManifest(rootOf(dir));
    return m.problems.length ? null : m.bin;
  } catch {
    return null;
  }
}

/**
 * `base` with the checkout's own granted tools appended, deduplicated. `base` is whatever
 * the agent was going to get — `DEFAULT_TOOL_LIST`, or a foundation's own `allowedTools`
 * — so a space's tools widen neither more nor less than the space declared.
 */
export function toolListFor(dir, base = []) {
  const extra = dir ? Object.keys(pluginTools(dir).grants) : [];
  return [...new Set([...base, ...extra])];
}
