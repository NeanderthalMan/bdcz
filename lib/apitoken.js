/**
 * The daemon's API token, and every remote daemon's token, live in `*.key` files —
 * never in `config.json` (bc-edydr).
 *
 * `config.json` is committed to the common repo (lib/commonrepo.js) after every write,
 * by design, so a token kept inline there is not "on disk in the clear", it is in a
 * history a rotation cannot reach back into. Adam: "we can't have our tokens in git."
 * The other secrets already follow the pattern this module applies to the last two:
 * the secret sits in a file whose name ends `.key`, which the common repo's path rules
 * refuse, and the config holds at most the file's name.
 *
 * - **The API token** is `api-token.key` in the config directory. In memory it is still
 *   `cfg.token`, so the forty-odd readers of `cfg.token` are untouched; it is only
 *   never *written* to `config.json`.
 * - **A remote workspace's token** (`remoteWorkspaces.<name>.token`, another daemon's
 *   API token) goes to `remote-<host>-<port>.key`, named for the daemon it unlocks so
 *   the twenty entries that all point at one Mac share one file, and the entry carries
 *   that name as `tokenFile`. In memory `entry.token` is filled back in from it.
 *
 * An inline token left by an older version, or typed in by hand, is drained into its
 * file on load and the config is written back without it — the same inbox treatment
 * `absorbClientSecret` gives the Google client secret.
 *
 * **Which copy wins when the two disagree is different for the two kinds, on purpose.**
 * For the API token **the file wins**: once this ships, the one writer that can put a
 * *different* token back into `config.json` is an older checkout (a stale worktree's CLI
 * loads the config, finds no token, gets a fresh random one from `defaults()`, and its
 * `saveConfig` writes it inline). Honouring that would sign every phone out over a
 * token nobody chose. For a remote entry **the inline value wins**: nothing fabricates
 * one of those, so an inline remote token that differs is somebody pasting in the
 * other Mac's new token — the newest intent there is.
 *
 * Nothing here imports lib/config.js; the directory is passed in, which is what keeps
 * this out of the config ↔ auth import cycle.
 */
import fs from 'node:fs';
import path from 'node:path';

export const API_TOKEN_FILE = 'api-token.key';

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
};

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${value}\n`, { mode: 0o600 });
  // writeFileSync's mode only applies to a file it creates; a pre-existing one keeps its own.
  fs.chmodSync(file, 0o600);
};

/** Where the API token lives. */
export const apiTokenPath = (dir) => path.join(dir, API_TOKEN_FILE);

/**
 * The file name a remote entry's token goes to when the entry names none: one per
 * daemon (host and port), so entries for different workspaces on the same Mac share it.
 */
export function remoteTokenName(entry = {}, name = 'remote') {
  let slug = '';
  try {
    const u = new URL(String(entry.url || ''));
    slug = `${u.hostname}-${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
  } catch {
    slug = String(name);
  }
  return `remote-${slug.replace(/[^A-Za-z0-9.-]+/g, '_')}.key`;
}

/** A remote entry's token file, absolute. A bare `tokenFile` is relative to the config dir. */
export const remoteTokenPath = (dir, entry = {}, name) => {
  const f = typeof entry.tokenFile === 'string' && entry.tokenFile.trim() ? entry.tokenFile.trim() : remoteTokenName(entry, name);
  return path.isAbsolute(f) ? f : path.join(dir, f);
};

const remoteEntries = (cfg) =>
  cfg?.remoteWorkspaces && typeof cfg.remoteWorkspaces === 'object'
    ? Object.entries(cfg.remoteWorkspaces).filter(([, e]) => e && typeof e === 'object')
    : [];

/**
 * Settle every token after a load: drain inline ones into their files, then fill the
 * in-memory config from the files. `raw` is what `config.json` actually said (as
 * opposed to `cfg`, which has `defaults()` merged under it — including a freshly
 * generated `token` that must never be mistaken for one somebody saved).
 *
 * Mutates `cfg`. Returns `{ dirty, notes }`: `dirty` means `config.json` still carries a
 * token and should be written back (through `saveConfig`, which strips it).
 */
export function settleTokens(cfg, raw, dir) {
  const notes = [];
  let dirty = false;

  // --- this daemon's own API token
  const apiFile = apiTokenPath(dir);
  const inFile = read(apiFile);
  const inline = typeof raw?.token === 'string' ? raw.token.trim() : '';
  if (raw && 'token' in raw) dirty = true;
  if (inFile) {
    cfg.token = inFile;
    if (inline && inline !== inFile) {
      notes.push(`left ${apiFile} alone and dropped a DIFFERENT token from config.json — the file is the API token`);
    } else if (inline) {
      notes.push(`dropped the API token from config.json; it was a duplicate of ${apiFile}`);
    }
  } else {
    // No file yet: the inline token if there was one (an upgrade — keep every paired
    // phone working), else the one `defaults()` just generated (a config without one).
    const value = inline || cfg.token;
    write(apiFile, value);
    cfg.token = value;
    notes.push(inline ? `moved the API token out of config.json and into ${apiFile}` : `wrote a new API token to ${apiFile}`);
  }

  // --- the other daemons' tokens
  const rawRemotes = raw?.remoteWorkspaces && typeof raw.remoteWorkspaces === 'object' ? raw.remoteWorkspaces : {};
  for (const [name, entry] of remoteEntries(cfg)) {
    const rawEntry = rawRemotes[name] && typeof rawRemotes[name] === 'object' ? rawRemotes[name] : {};
    const value = typeof rawEntry.token === 'string' ? rawEntry.token.trim() : '';
    if ('token' in rawEntry) dirty = true;
    const file = remoteTokenPath(dir, entry, name);
    if (value) {
      if (read(file) !== value) write(file, value);
      if (!entry.tokenFile) entry.tokenFile = path.relative(dir, file).startsWith('..') ? file : path.relative(dir, file);
      notes.push(`moved remoteWorkspaces.${name}'s token out of config.json and into ${file}`);
    }
    const stored = read(file);
    if (stored) entry.token = stored;
    else delete entry.token;
  }
  return { dirty, notes };
}

/**
 * Write every in-memory token to its file, so a token set at runtime (the admin screen
 * editing `remoteWorkspaces`, say) survives the strip that follows. Called by
 * `saveConfig` before it writes `config.json`.
 */
export function persistTokens(cfg, dir) {
  if (typeof cfg?.token === 'string' && cfg.token && read(apiTokenPath(dir)) !== cfg.token) {
    write(apiTokenPath(dir), cfg.token);
  }
  for (const [name, entry] of remoteEntries(cfg)) {
    if (typeof entry.token !== 'string' || !entry.token) continue;
    const file = remoteTokenPath(dir, entry, name);
    if (read(file) !== entry.token) write(file, entry.token);
    if (!entry.tokenFile) entry.tokenFile = path.relative(dir, file).startsWith('..') ? file : path.relative(dir, file);
  }
}

/** A copy of the config with no token in it — the only shape `config.json` is written in. */
export function withoutTokens(cfg) {
  const out = { ...cfg };
  delete out.token;
  if (out.remoteWorkspaces && typeof out.remoteWorkspaces === 'object') {
    out.remoteWorkspaces = Object.fromEntries(
      Object.entries(out.remoteWorkspaces).map(([name, entry]) => {
        if (!entry || typeof entry !== 'object') return [name, entry];
        const { token, ...rest } = entry; // eslint-disable-line no-unused-vars
        return [name, rest];
      })
    );
  }
  return out;
}
