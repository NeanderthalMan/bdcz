/**
 * A workspace's toolset — the outside programs its work depends on (a CFD solver, a
 * render suite), declared by the repo, checked on this host, installed on demand, and
 * put in front of the advocate and every worker it dispatches. bc-xl7n.293.
 *
 * Adam: "each beadspace has tools that it uses, eg [one] is using openfoam … there should
 * be an easy button for each beadspace to install those tools for the space (on demand)
 * so it's easy to setup the workflows where ever the repo is checked out." Before this,
 * nothing recorded them: on the studio box OpenFOAM was an apt package someone had added a
 * third-party repo for, Blender an unpacked tarball under ~/opt, and a session on a fresh
 * machine found out which by failing.
 *
 * ## The declaration lives in the repo, next to `.beadcause/checks.json`
 *
 * `.beadcause/tools.json` at the checkout root — the convention `lib/checks.js`,
 * `lib/derived.js` and `lib/repoviews.js` already use, for the reason Adam gave: it has to
 * travel with the checkout, wherever that is. A repo with no file has no toolset, and
 * every surface below is silent about it rather than drawing an empty heading.
 *
 *     {
 *       "tools": [
 *         {
 *           "name": "OpenFOAM",
 *           "why": "the CFD solver every duct sweep runs",
 *           "check": { "linux": "test -x /opt/openfoam11/bin/foamRun", "mac": "command -v foamRun" },
 *           "install": {
 *             "linux": ["sudo sh -c 'wget -qO - https://dl.openfoam.org/gpg.key > /etc/apt/trusted.gpg.d/openfoam.asc'",
 *                       "sudo add-apt-repository -y http://dl.openfoam.org/ubuntu",
 *                       "sudo apt-get update", "sudo apt-get install -y openfoam11"],
 *             "mac": "brew install --cask openfoam"
 *           }
 *         }
 *       ]
 *     }
 *
 * `check` is a shell line that exits 0 when the tool is usable here. `install` is one line
 * or a list, run in order, stopping at the first failure. Either may be a plain value (the
 * same on both) or keyed by platform — `linux` and `mac`, because Adam runs both and a
 * recipe for one is not a recipe for the other. A tool with no recipe for this platform is
 * reported as such and never guessed at.
 *
 * ## Install is on demand, per tool, and in a real terminal
 *
 * Nothing here installs on its own. `bin/b7e-tools --install` asks before each missing
 * tool (Adam: "confirmation per tool" — OpenFOAM alone is a large download), and the
 * console's button opens it in a pty rather than running it inside the daemon, because an
 * apt or brew step may stop for a sudo password that only a person can type.
 *
 * Every function here is pure or takes its runner as an argument, so the tests never
 * spawn a shell and never touch a real package manager.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const MANIFEST_DIR = '.beadcause';
export const MANIFEST_FILE = 'tools.json';
export const MANIFEST_NAME = `${MANIFEST_DIR}/${MANIFEST_FILE}`;

/** A check is a `command -v` or a `--version`; ten seconds is generous for either. */
export const CHECK_TIMEOUT_MS = 10_000;

/** `linux` or `mac` — the two keys a recipe may use — or null on anything else. */
export function platformKey(platform = process.platform) {
  if (platform === 'darwin') return 'mac';
  if (platform === 'linux') return 'linux';
  return null;
}

const PLATFORMS = ['linux', 'mac'];
const isLine = (v) => typeof v === 'string' && v.trim() !== '';
const isLines = (v) => isLine(v) || (Array.isArray(v) && v.length > 0 && v.every(isLine));
const asLines = (v) => (Array.isArray(v) ? v.map((s) => s.trim()) : [v.trim()]);

/**
 * A `check` or `install` value, validated: a plain value (both platforms) or an object
 * keyed by platform. Returns `{ byPlatform }` or `{ problem }`.
 */
function perPlatform(v, { many }) {
  const ok = many ? isLines : isLine;
  const norm = many ? asLines : (s) => s.trim();
  if (ok(v)) return { byPlatform: { linux: norm(v), mac: norm(v) } };
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return { problem: many ? 'must be a command, a list of commands, or {linux, mac}' : 'must be a command or {linux, mac}' };
  }
  const extra = Object.keys(v).filter((k) => !PLATFORMS.includes(k));
  if (extra.length) return { problem: `has unknown platform ${extra.map((k) => `"${k}"`).join(', ')} — use "linux" and "mac"` };
  const byPlatform = {};
  for (const p of PLATFORMS) {
    if (v[p] === undefined) continue;
    if (!ok(v[p])) return { problem: `"${p}" ${many ? 'must be a command or a list of commands' : 'must be a command'}` };
    byPlatform[p] = norm(v[p]);
  }
  if (!Object.keys(byPlatform).length) return { problem: 'names no platform' };
  return { byPlatform };
}

/**
 * Parse a manifest's text. `{ tools, problems }` — one bad entry is a problem and is left
 * out; the rest still load, so a typo in one tool does not hide the other five.
 */
export function parseToolsManifest(raw, where = MANIFEST_NAME) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { tools: [], problems: [`${where} does not parse as JSON — ${err.message.split('\n')[0]}`] };
  }
  const list = Array.isArray(parsed?.tools) ? parsed.tools : null;
  if (!list) return { tools: [], problems: [`${where} has no "tools" array`] };
  const tools = [];
  const problems = [];
  const seen = new Set();
  list.forEach((t, i) => {
    const at = `${where} tools[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) return void problems.push(`${at} is not an object`);
    if (!isLine(t.name)) return void problems.push(`${at} has no "name"`);
    const name = t.name.trim();
    if (seen.has(name.toLowerCase())) return void problems.push(`${at} repeats the name "${name}"`);
    const check = perPlatform(t.check, { many: false });
    if (check.problem) return void problems.push(`${at} (${name}) "check" ${check.problem}`);
    let install = { byPlatform: {} };
    if (t.install !== undefined) {
      install = perPlatform(t.install, { many: true });
      if (install.problem) return void problems.push(`${at} (${name}) "install" ${install.problem}`);
    }
    seen.add(name.toLowerCase());
    tools.push({
      name,
      why: isLine(t.why) ? t.why.trim() : '',
      check: check.byPlatform,
      install: install.byPlatform,
    });
  });
  return { tools, problems };
}

/**
 * `.beadcause/tools.json` at `root`. `{ declared: false }` when there is no file — the one
 * state every surface is silent about — otherwise `{ declared: true, file, tools, problems }`.
 */
export function loadToolsManifest(root) {
  const file = path.join(root, MANIFEST_DIR, MANIFEST_FILE);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { declared: false, root, file, tools: [], problems: [] };
    return { declared: true, root, file, tools: [], problems: [`cannot read ${MANIFEST_NAME} — ${err.message.split('\n')[0]}`] };
  }
  return { declared: true, root, file, ...parseToolsManifest(raw) };
}

/**
 * The toolset across a workspace's checkouts — one for most, several for a workspace with
 * an approved repo list. A tool two repos both declare is listed once, the first repo's
 * declaration winning, with the others named in `repos`.
 */
export function loadToolset(roots = []) {
  const tools = [];
  const problems = [];
  const files = [];
  const byName = new Map();
  for (const root of [...new Set(roots.filter(Boolean))]) {
    const m = loadToolsManifest(root);
    if (!m.declared) continue;
    files.push(m.file);
    problems.push(...m.problems.map((p) => (roots.length > 1 ? `${root}: ${p}` : p)));
    for (const t of m.tools) {
      const key = t.name.toLowerCase();
      if (byName.has(key)) {
        byName.get(key).repos.push(root);
        continue;
      }
      const entry = { ...t, root, repos: [root] };
      byName.set(key, entry);
      tools.push(entry);
    }
  }
  return { declared: files.length > 0, files, tools, problems };
}

/* ----------------------------------------------------------------------- checking */

/**
 * Run one shell line and resolve `{ ok, code, timedOut }`. Login bash on both platforms,
 * so a PATH a profile sets up (Homebrew's, an OpenFOAM bashrc sourced from ~/.bashrc) is
 * the PATH the check sees. Output is discarded — a check answers yes or no.
 */
export function runCheck(line, { cwd, timeoutMs = CHECK_TIMEOUT_MS, shell = '/bin/bash' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawn(shell, ['-lc', line], { cwd, stdio: 'ignore' });
    } catch {
      return finish({ ok: false, code: null, timedOut: false });
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      finish({ ok: false, code: null, timedOut: true });
    }, timeoutMs);
    child.on('error', () => finish({ ok: false, code: null, timedOut: false }));
    child.on('exit', (code) => finish({ ok: code === 0, code, timedOut: false }));
  });
}

/**
 * Each tool's state on this host: `present`, `missing`, or `unsupported` (no check for
 * this platform, so nothing honest can be said). `installable` is whether there is a
 * recipe here for a missing one. Checks run in parallel; `run` is injectable for tests.
 */
export async function checkToolset(toolset, { platform = platformKey(), run = runCheck } = {}) {
  return Promise.all(
    toolset.tools.map(async (t) => {
      const check = platform ? t.check[platform] : null;
      const install = (platform && t.install[platform]) || [];
      const base = { name: t.name, why: t.why, root: t.root, check: check || null, install };
      if (!check) return { ...base, state: 'unsupported', installable: false };
      const r = await run(check, { cwd: t.root });
      return {
        ...base,
        state: r.ok ? 'present' : 'missing',
        installable: !r.ok && install.length > 0,
        ...(r.timedOut ? { timedOut: true } : {}),
      };
    })
  );
}

/** `{ present, missing, unsupported }` counts, for a one-line summary. */
export function tally(status = []) {
  const n = { present: 0, missing: 0, unsupported: 0 };
  for (const s of status) n[s.state] = (n[s.state] || 0) + 1;
  return n;
}

/* ---------------------------------------------------------------------- the briefs */

const PLATFORM_LABEL = { linux: 'Linux', mac: 'macOS' };

/**
 * The section an advocate's survey and a worker's brief both carry — or '' when the
 * workspace declares no toolset (lib/reqbrief.js's rule: no heading over nothing).
 *
 * It tells the agent which tools the work is built on, so it stops rediscovering that
 * the workspace's solver is OpenFOAM, and which are missing on this host, so it does not spend a
 * run finding that out. It does **not** tell it to install anything: an install can want
 * sudo and a large download, and Adam asked for those to be his, one tool at a time.
 */
export function toolsetBrief(status = [], { workspace = '', owner = 'the owner', platform = platformKey(), problems = [] } = {}) {
  if (!status.length && !problems.length) return '';
  const where = PLATFORM_LABEL[platform] || 'this platform';
  const lines = status.map((s) => {
    const why = s.why ? ` — ${s.why}` : '';
    if (s.state === 'present') return `- **${s.name}**${why}. Installed here.`;
    if (s.state === 'unsupported') return `- **${s.name}**${why}. The manifest has no check for ${where}, so whether it is here is unknown.`;
    return `- **${s.name}**${why}. **Missing on this host**${
      s.installable ? '' : ` (and the manifest has no ${where} install recipe for it)`
    }.`;
  });
  const missing = status.filter((s) => s.state === 'missing');
  const ws = workspace ? ` -w ${workspace}` : '';
  const tail = missing.length
    ? `\nIf the work needs a missing tool, do not install it yourself — an install can want sudo and a
large download, and ${owner} confirms those one tool at a time. Do what you can without it, then
say plainly which tool stopped you; \`b7e-tools${ws} --install\` is what ${owner} runs (or the
Install button on the workspace's row in /admin).\n`
    : '';
  const bad = problems.length
    ? `\n${MANIFEST_NAME} has problems, so the list above may be short:\n${problems.map((p) => `- ${p}`).join('\n')}\n`
    : '';
  return `
## This workspace's toolset

Declared in \`${MANIFEST_NAME}\` — the outside programs this repo's work runs on. Use them
rather than reaching for something else; \`b7e-tools${ws}\` re-checks them.

${lines.join('\n')}
${tail}${bad}`;
}

/* ------------------------------------------------------------------ the install plan */

/**
 * What `--install` will offer, in manifest order: every missing tool with a recipe for
 * this platform. The ones without a recipe come back separately, to be named rather than
 * silently skipped.
 */
export function installPlan(status = []) {
  const missing = status.filter((s) => s.state === 'missing');
  return {
    offer: missing.filter((s) => s.installable),
    noRecipe: missing.filter((s) => !s.installable),
  };
}

/** Is an answer to "Install X? [y/N]" a yes? Only an explicit one — Enter is no. */
export const isYes = (answer) => /^\s*y(es)?\s*$/i.test(String(answer || ''));

/**
 * Load, check and brief in one call, for the launchers: the advocate's survey and the
 * worker brief (lib/advocate.js, lib/session.js). '' when the checkouts declare nothing,
 * and '' rather than a throw on anything unexpected — a brief must never fail to launch
 * a session over a missing heading.
 */
export async function toolsetSection(roots, { workspace = '', owner = 'the owner', platform = platformKey(), run = runCheck } = {}) {
  try {
    const toolset = loadToolset(roots);
    if (!toolset.declared) return '';
    const status = await checkToolset(toolset, { platform, run });
    return toolsetBrief(status, { workspace, owner, platform, problems: toolset.problems });
  } catch {
    return '';
  }
}
