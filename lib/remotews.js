/**
 * Workspaces another beadcause daemon serves — bc-obucr.24.
 *
 * bc-obucr.21 split the trackers by machine: the Globex `cl-` graph is served by the
 * laptop's daemon, every personal workspace by studio's, and **no workspace by both**.
 * This is the laptop half of "not by both":
 *
 *   "remoteWorkspaces": {
 *     "beadcause": { "url": "http://studio.tailnet.ts.net:4318", "tokenFile": "remote-studio.tailnet.ts.net-4318.key", "dir": "~/beads/beadcause" }
 *   }
 *
 * `url` is the daemon that serves it; `token` is *that* daemon's token (falls back to this
 * install's own when it is absent); `dir` is the local `.beads` directory a `bd` run on
 * this Mac reaches the live graph through (bc-obucr.23's cutover leaves
 * `~/beads/<name>/.beads` in place, pointed at studio's Dolt server), and defaults to
 * `<first workspaceRoot>/<name>/.beads`.
 *
 * Two consequences, and they are the whole of this module:
 *
 *  1. **Never discovered here.** A name in this block is excluded from discovery
 *     (`namedWorkspaces` adds it to `excluded`), so this daemon never sweeps, advocates or
 *     opens a session on it — except for the one kind of bead its primary cannot do: one
 *     labelled `host:<a name this machine answers to>` (bc-ue0c3, `hostOnlyWorkspaces`),
 *     which a host-only advocate queues and nothing else. `worked-by` markers are judged by a host-local `ps`
 *     (lib/handsession.js) and leases are keyed by person, not machine (lib/lease.js), so
 *     a second acting daemon on one graph strips markers and re-dispatches beads.
 *  2. **Clients still reach it.** `findWorkspace` resolves a name to a `{name, dir}` for the
 *     CLIs that run `bd` (file, ask, endorse, deliver) even though discovery dropped it, and
 *     `daemonFor` says which daemon's HTTP API a client's POST belongs to: the remote one
 *     for such a name, this one's loopback otherwise.
 *
 * No network (a directory existence check aside), no config writes and no import of lib/config.js — workspaceroots.js imports
 * this, so a cycle would be the price of reading `cfg` through that module.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const expand = (p) => (String(p).startsWith('~') ? path.join(os.homedir(), String(p).slice(1)) : String(p));

/**
 * `remoteWorkspaces` read into `{ remote: {name: {url, token, dir, ssh}}, problems }`.
 * An entry without an http(s) `url` is a problem and is dropped, not guessed at.
 *
 * `ssh` (bc-d2ope) is the ssh destination that reaches that daemon's host from here — an
 * alias from ~/.ssh/config such as `studio`. With it, lib/remotewait.js opens a local
 * window attached to a handoff of that workspace that has stopped to wait; without it,
 * nothing is attached and the phone ring is all there is.
 */
export function remoteWorkspaces(cfg) {
  const out = {};
  const problems = [];
  const block = cfg?.remoteWorkspaces;
  if (!block || typeof block !== 'object' || Array.isArray(block)) return { remote: out, problems };
  for (const [name, raw] of Object.entries(block)) {
    const url = typeof raw === 'string' ? raw : raw?.url;
    if (typeof url !== 'string' || !/^https?:\/\/[^/\s]+/i.test(url.trim())) {
      problems.push(`remoteWorkspaces.${name} has no http(s) url — ignoring it`);
      continue;
    }
    const entry = raw && typeof raw === 'object' ? raw : {};
    out[name] = {
      url: url.trim().replace(/\/+$/, ''),
      token: typeof entry.token === 'string' && entry.token ? entry.token : null,
      dir: typeof entry.dir === 'string' && entry.dir ? expand(entry.dir) : null,
      ssh: typeof entry.ssh === 'string' && /^[A-Za-z0-9_.@-]+$/.test(entry.ssh.trim()) ? entry.ssh.trim() : null,
      // Whether this machine still takes its own `host:` beads from it (bc-ue0c3,
      // `hostOnlyWorkspaces` in lib/advocateconfig.js). On unless it says `false`.
      hostBound: entry.hostBound !== false,
    };
  }
  return { remote: out, problems };
}

/** The names served elsewhere — what discovery must leave out. */
export const remoteNames = (cfg) => new Set(Object.keys(remoteWorkspaces(cfg).remote));

/**
 * A workspace by name for a *client*: the discovered one, else a remote one with its local
 * `.beads` dir, else `undefined`. Remote ones carry `remote: true`.
 */
export function findWorkspace(cfg, name) {
  const local = (cfg?.workspaces || []).find((w) => w.name === name);
  if (local) return local;
  const r = remoteWorkspaces(cfg).remote[name];
  if (!r) return undefined;
  const asBeads = (base) => (path.basename(base) === '.beads' ? base : path.join(base, '.beads'));
  if (r.dir) return { name, dir: asBeads(r.dir), remote: true };
  // No `dir`: the first root that actually holds `<root>/<name>/.beads`, else the first
  // root as before. A Mac whose only root is a work checkout (architecture) still keeps
  // its personal `~/beads/<name>` pointers, so `~/beads` is always a candidate — guessing
  // the first root alone sent `/bdcz` to `architecture/beadcause/.beads`, which never existed.
  const roots = [...(Array.isArray(cfg?.workspaceRoots) ? cfg.workspaceRoots : []), path.join(os.homedir(), 'beads')].map(expand);
  const found = roots.map((root) => asBeads(path.join(root, name))).find((d) => fs.existsSync(d));
  return { name, dir: found || asBeads(path.join(roots[0], name)), remote: true };
}

/** Every workspace a client may name: discovered plus remote. */
export function clientWorkspaces(cfg) {
  const have = new Set((cfg?.workspaces || []).map((w) => w.name));
  const extra = Object.keys(remoteWorkspaces(cfg).remote)
    .filter((n) => !have.has(n))
    .map((n) => findWorkspace(cfg, n));
  return [...(cfg?.workspaces || []), ...extra];
}

/**
 * The daemon a POST about `name` belongs to: `{ base, token, remote }`. `override` (a
 * `--url` / `BEADCAUSE_URL` the person typed) beats everything and keeps this install's
 * token, exactly as before.
 */
export function daemonFor(cfg, name, override) {
  if (override) return { base: String(override).replace(/\/+$/, ''), token: cfg.token, remote: false };
  const r = remoteWorkspaces(cfg).remote[name];
  if (r) return { base: r.url, token: r.token || cfg.token, remote: true };
  return { base: `http://127.0.0.1:${cfg.port || 4318}`, token: cfg.token, remote: false };
}
