/**
 * The projects an account can be given — every checkout under `projectRoot`, plus any
 * bead-space that lives somewhere else. bc-kxnox.
 *
 * Adam: "the 'Personal Account' can show all projects under the project base … but is
 * driven by a 'account-projects' list. only the ones you 'add' to the account are shown.
 * adding/removing a repo/project to this list should be achievable in the app." What set
 * it off: a bead-space that was served, but outside the one account, was hidden from the
 * space picker — and "＋ Add a bead-space" then refused it as already being one.
 *
 * The account's own `workspaces` list *is* the account-projects list: `projectRoot/<name>`
 * is the `<name>` workspace (lib/config.js), so a project's name and its bead-space's are
 * the same string, and one list answers both. What this module adds is the *candidates* —
 * read off the disk rather than off the trackers, so a project with no bead-space yet can
 * be added now and appears the day it gets one.
 *
 * **A project is a directory whose `.git` is a directory.** A linked worktree's `.git` is
 * a file, and `projectRoot` on a busy machine holds far more worktrees than projects (96
 * to 17 on the studio box when this was written); listing them would bury the list.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The checkouts directly under `root`, sorted — `[{ name, dir }]`, `[]` when unreadable. */
export function listProjects(root) {
  if (!root) return [];
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = path.join(root, e.name);
    let git;
    try {
      git = fs.statSync(path.join(dir, '.git'));
    } catch {
      continue; // Not a checkout.
    }
    if (git.isDirectory()) out.push({ name: e.name, dir });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The rows the account form draws: every project under `root` and every served
 * bead-space, once each, sorted by name.
 *
 * `project` says it is a checkout under the base, `beadspace` that this machine serves a
 * tracker by that name. A bead-space outside the base is still listed — leaving it out
 * would make it the one thing no account could be given, which is the failure this exists
 * to remove.
 */
export function projectRows(root, served = []) {
  const byName = new Map();
  for (const p of listProjects(root)) byName.set(p.name, { name: p.name, project: true, beadspace: false });
  for (const w of served) {
    const row = byName.get(w) || { name: w, project: false, beadspace: false };
    row.beadspace = true;
    byName.set(w, row);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
