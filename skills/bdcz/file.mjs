#!/usr/bin/env node
/**
 * The one command behind `/bdcz` — file a bead in the calling session's own workspace.
 *
 *   node ~/.claude/skills/bdcz/file.mjs --title '…' [--type task] [--priority 2]
 *        [--body-file desc.md] [--acceptance <line>] [--label x]… [--dep discovered-from:bc-x]… [--parent bc-y]
 *        [-w <workspace>] [--dry-run]
 *
 * bc-eszkl. The skill directory is a symlink into this checkout (install-service puts it
 * there, lib/claudeskills.js), and node resolves a symlinked entry point to its real path,
 * so the imports below land in this checkout's lib/ wherever the skill was called from.
 *
 * **Which workspace.** The session's own: `BEADS_DIR`, which `_bd_set_workspace` in
 * `~/.zshenv` sets per directory, matched against the workspaces beadcause knows on this
 * Mac (`resolveWorkspace`). A Northwind session files into `cl-`, a beadcause session into
 * `bc-`. `-w <name>` files anywhere else. No match is an error, never a silent default.
 *
 * Why `Bd.create` and not a bare `bd create`, and why not `beadcause-file`:
 *
 * - **Not bare `bd`.** `Bd.create` is where the owner label, the `effort` label below and
 *   the duplicate check are applied, and it runs `bd` against the matched workspace's own
 *   directory, so `-w` really files somewhere else.
 * - **Not `beadcause-file`.** That is the path for work *an agent* decided on: it stamps
 *   `unendorsed` and `agent-filed` and clamps the priority. `/bdcz` is the person asking,
 *   so the bead is ordinary work the moment it exists. `labels` is passed explicitly
 *   because `Bd.create` otherwise defaults it to `['human']`, which would make the bead a
 *   question addressed to you instead of work.
 *
 * Prints the new id on stdout and nothing else there; which workspace it went into goes to
 * stderr. Exit 1 on a usage error, 2 when no workspace could be resolved, 3 when bd refused
 * the create.
 */
import fs from 'node:fs';
import { loadConfig } from '../../lib/config.js';
import { Bd } from '../../lib/bd.js';
import path from 'node:path';
import { clientWorkspaces, findWorkspace, remoteWorkspaces } from '../../lib/remotews.js';
import { UNENDORSED } from '../../lib/endorse.js';
import { FILED_LABEL } from '../../lib/filing.js';
import { ownOwnerLabels, ownersOf } from '../../lib/ownership.js';
import { EFFORT_LABEL } from '../../lib/efforts.js';

const TYPES = ['task', 'bug', 'feature', 'epic', 'chore'];
const USAGE = `usage: file.mjs --title <title> [--type ${TYPES.join('|')}] [--priority 0-4]
                [--body-file <path> | --description <text>] [--acceptance <text>] [--label <l>]...
                [--dep <type:id>]... [--parent <id>] [-w <workspace>] [--dry-run]`;

export function parseArgs(argv) {
  const out = { workspace: '', type: 'task', priority: 2, labels: [], deps: [], body: '', acceptance: '', parent: '', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--title' || a === '-t') out.title = val();
    else if (a === '--type') out.type = val();
    else if (a === '--priority' || a === '-p') out.priority = Number(String(val()).replace(/^P/i, ''));
    else if (a === '--body-file') out.body = fs.readFileSync(val(), 'utf8').trim();
    else if (a === '--description' || a === '-d') out.body = val();
    // bc-ip8t0.74: the skill proposes one line of acceptance at filing, so a bead filed from
    // a phone is not held by the advocate's no-acceptance hold (lib/acceptancehold.js).
    else if (a === '--acceptance' || a === '-a') out.acceptance = val().trim();
    else if (a === '--label' || a === '-l') out.labels.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--dep') out.deps.push(val());
    else if (a === '--parent') out.parent = val();
    else if (a === '-w' || a === '--workspace') out.workspace = val();
    else if (a === '--dry-run' || a === '-n') out.dryRun = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.help) return out;
  if (!out.title || !out.title.trim()) throw new Error('--title is required');
  if (!TYPES.includes(out.type)) throw new Error(`--type must be one of ${TYPES.join(', ')}`);
  if (!Number.isInteger(out.priority) || out.priority < 0 || out.priority > 4) throw new Error('--priority must be 0-4');
  return out;
}

/**
 * The labels a `/bdcz` bead is filed with — the person's own, plus the three things that
 * make it an owned, endorsed effort.
 *
 * - **Endorsed.** `unendorsed` and `agent-filed` are dropped even if passed: they mark work
 *   an agent decided on, and here a person asked.
 * - **Owned by the invoking human.** This Mac's `owner:` label (scoped to the workspace,
 *   so a personal tracker gets the personal handle) on *every* bead, not only a root —
 *   an owner is an endorsement (lib/lapse.js), and an unowned bead has nobody answerable.
 *   An `owner:` the caller passed wins.
 * - **A root effort card.** `effort` (lib/efforts.js) when there is no `--parent`, so the
 *   bead has a card on Work even before it has children. Under a parent it lives in that
 *   parent's card, and a second card for it would be a lie about where it belongs.
 */
export function bdczLabels(opts, scopedCfg) {
  const drop = new Set([UNENDORSED, FILED_LABEL]);
  const labels = [...new Set(opts.labels.filter((l) => !drop.has(l)))];
  if (!ownersOf(labels).length) labels.push(...ownOwnerLabels(scopedCfg));
  if (!opts.parent && !labels.includes(EFFORT_LABEL)) labels.push(EFFORT_LABEL);
  return labels;
}

/**
 * What to say when this Mac cannot reach the workspace by name — where the tracker lives.
 *
 * Since the trackers were split by machine (lib/remotews.js), a Mac whose daemon no longer
 * serves `bc-` used to answer "no workspace named beadcause", which reads as if the
 * tracker were gone. It is not; it is served somewhere else, and the useful sentence says
 * where and how to reach it from here.
 */
export function whereItLives(cfg, name) {
  const local = (cfg.workspaces || []).map((w) => w.name);
  const remote = remoteWorkspaces(cfg).remote;
  const servedElsewhere = Object.entries(remote).map(([n, r]) => `${n} (${r.url})`);
  return (
    `bdcz: this Mac's beadcause daemon does not serve "${name}", and config.json has no ` +
    `remoteWorkspaces.${name} entry naming the daemon that does.\n` +
    `  served here: ${local.join(', ') || 'nothing'}\n` +
    (servedElsewhere.length ? `  served elsewhere: ${servedElsewhere.join(', ')}\n` : '') +
    `  Fix: add "remoteWorkspaces": { "${name}": { "url": "<that daemon's url>", "dir": "<local .beads dir>" } } ` +
    `to ~/.beadcause/config.json, or run /bdcz on the machine whose daemon serves ${name}.`
  );
}

/** A `.beads` path in one canonical spelling: absolute, no trailing slash, symlinks resolved. */
export function canonicalDir(dir) {
  if (!dir) return '';
  const abs = path.resolve(String(dir).replace(/\/+$/, '') || '/');
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Which workspace this bead goes into: `-w` if given, else the one this session resolves to.
 *
 * `BEADS_DIR` is what `_bd_set_workspace` in `~/.zshenv` sets per directory, so it *is* the
 * session's workspace: a Northwind session files into `cl-`, a beadcause session into
 * `bc-`. It is matched against every workspace a client can reach (`clientWorkspaces`:
 * this daemon's plus the ones another Mac serves) by canonical `.beads` dir. No match is
 * an error naming the dir and the choices. There is no default workspace to fall back to,
 * because a silent fallback files into a graph nobody meant.
 *
 * Returns `{ ws }` or `{ error }`; never exits, so the suite can drive it.
 */
export function resolveWorkspace(cfg, opts, env = process.env) {
  const all = clientWorkspaces(cfg);
  const names = all.map((w) => w.name).join(', ') || 'none';
  if (opts.workspace) {
    const ws = findWorkspace(cfg, opts.workspace);
    return ws ? { ws } : { error: whereItLives(cfg, opts.workspace) };
  }
  const raw = String(env?.BEADS_DIR || '').trim();
  if (!raw) {
    return {
      error:
        `bdcz: BEADS_DIR is not set, so this session has no beads workspace to file into.\n` +
        `  configured: ${names}\n  Pass -w <workspace> to choose one.`,
    };
  }
  const want = canonicalDir(raw);
  const ws = all.find((w) => canonicalDir(w.dir) === want);
  if (ws) return { ws };
  return {
    error:
      `bdcz: BEADS_DIR=${raw} matches no workspace beadcause knows on this Mac.\n` +
      `  configured: ${all.map((w) => `${w.name} (${w.dir})`).join(', ') || 'none'}\n` +
      `  Pass -w <workspace> to choose one.`,
  };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`bdcz: ${e.message}\n${USAGE}`);
    process.exit(1);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const cfg = loadConfig();
  const { ws, error } = resolveWorkspace(cfg, opts);
  if (!ws) {
    console.error(error);
    process.exit(2);
  }
  const bd = new Bd({ bin: cfg.bdBin, actor: cfg.actor, sharedServer: cfg.sharedServer, me: cfg.me, accounts: cfg.accounts });
  const labels = bdczLabels(opts, bd.scopeIn(ws));
  const bead = {
    title: opts.title.trim(),
    body: opts.body,
    acceptance: opts.acceptance,
    type: opts.type,
    priority: opts.priority,
    labels,
    deps: opts.deps,
    parent: opts.parent,
  };
  if (opts.dryRun) {
    console.error(`bdcz: would file in ${ws.name} (${ws.dir})${ws.remote ? ' — served by another daemon' : ''}:`);
    console.error(JSON.stringify(bead, null, 2));
    return;
  }
  try {
    const id = await bd.create(ws, bead);
    if (!id) throw new Error('bd returned no id');
    console.log(id);
    console.error(`bdcz: filed ${id} in ${ws.name} (${ws.dir})`);
  } catch (e) {
    const r = ws.remote ? remoteWorkspaces(cfg).remote[ws.name] : null;
    const where = r ? `\n  ${ws.name} is served by ${r.url}; this Mac reaches its tracker through ${ws.dir}. Is that machine up and on the tailnet?` : '';
    console.error(`bdcz: ${e.message}${where}`);
    process.exit(3);
  }
}

// Run only as a command, so the test can import parseArgs.
if (import.meta.url === `file://${fs.realpathSync(process.argv[1] || '')}`) await main();
