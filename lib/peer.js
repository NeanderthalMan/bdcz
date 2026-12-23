/**
 * `lib/peer.js` — read files, Claude settings and the pmset log off the other machine over
 * ssh, read-only, into a scratch directory. What `bin/b7e-peer` does, minus its argv
 * parsing and printing, so a test can drive it with a fake ssh.
 *
 * Five sessions of bc-tnd4y each built their own way into the Mac's `~/.claude` (four
 * transports, four option sets, one with no BatchMode and no timeout). Everything here goes
 * through ONE function, `ssh()`, which owns the options and sorts a failure into a name.
 * The binary is `ssh` unless `B7E_PEER_SSH` names another — that is the test's seam.
 *
 * Read-only by construction: the only remote commands are `find`, `readlink`, `wc`, `stat`,
 * `tar -c`, `pmset -g log` and a loop that tests for config dirs. Nothing here writes on
 * the peer.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

/** Named failures. Each is its own exit-3 line in the command. */
export class PeerError extends Error {
  constructor(kind, detail) {
    super(`${kind}: ${detail}`);
    this.kind = kind;
    this.detail = detail;
  }
}

const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes'];

/** A host is an ssh alias, never an address (a raw tailnet IP failed host-key checks before). */
export function validHost(h) {
  return typeof h === 'string' && /^[A-Za-z][A-Za-z0-9._-]*$/.test(h);
}

/** Single-quote a string for a POSIX shell. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Sort ssh's stderr into a named failure. */
export function classify(stderr, timedOut) {
  const e = String(stderr || '').trim();
  const first = e.split('\n').filter(Boolean).pop() || 'no output';
  if (timedOut || /timed out/i.test(e)) return new PeerError('timeout', timedOut ? 'ssh did not finish in time' : first);
  if (/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|no .* host key is known/i.test(e)) return new PeerError('host-key', first);
  if (/permission denied/i.test(e)) return new PeerError('auth', first);
  if (/could not resolve|no route to host|connection refused|network is unreachable|connection closed|connect to host/i.test(e)) return new PeerError('unreachable', first);
  return new PeerError('ssh-failed', first);
}

/**
 * Run `command` (one string, parsed by the peer's shell) on `host`. Resolves
 * `{ stdout: Buffer }`; rejects with a PeerError on ssh's own failure (255), a timeout, or a
 * remote command that exits non-zero.
 */
export function ssh(host, command, { timeoutMs = 90000, env = process.env } = {}) {
  const bin = env.B7E_PEER_SSH || 'ssh';
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [...SSH_OPTS, host, command], { stdio: ['ignore', 'pipe', 'pipe'], env });
    const out = [];
    let err = '';
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(t);
      reject(new PeerError('ssh-failed', `cannot run ${bin}: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(t);
      if (timedOut) return reject(classify(err, true));
      if (code === 255) return reject(classify(err, false));
      if (code !== 0) return reject(new PeerError('remote-failed', `exit ${code}: ${err.trim().split('\n').pop() || 'no output'}`));
      resolve({ stdout: Buffer.concat(out) });
    });
  });
}

/** `~/x` typed locally is already expanded by the local shell; hand the peer `~/x` back. */
export function peerPath(p, home = os.homedir()) {
  if (p === home) return '~';
  if (p.startsWith(home + '/')) return '~/' + p.slice(home.length + 1);
  return p;
}

const LIST_SCRIPT = `
emit() { f="$1"
  if [ -L "$f" ]; then t=$(readlink "$f"); k=l; else t=; k=f; fi
  if [ -e "$f" ]; then ok=1; else ok=0; fi
  s=$(wc -c <"$f" 2>/dev/null | tr -d ' ')
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null)
  printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$k" "\${s:-0}" "\${m:-0}" "$ok" "$f" "$t"
}
for p in "$@"; do
  case "$p" in "~") p="$HOME";; "~/"*) p="$HOME/\${p#"~/"}";; esac
  if [ ! -e "$p" ] && [ ! -L "$p" ]; then printf 'M\\t0\\t0\\t0\\t%s\\t\\n' "$p"; continue; fi
  if [ -L "$p" ] && [ ! -d "$p" ]; then emit "$p"; continue; fi
  if [ -L "$p" ]; then emit "$p"; fi
  find -H "$p" \\( -type f -o -type l \\) | while IFS= read -r f; do emit "$f"; done
done
`;

/** List files (size, mtime, symlink target) under each peer path. */
export async function listFiles(host, paths, opts) {
  const args = paths.map((p) => shq(peerPath(p))).join(' ');
  const { stdout } = await ssh(host, `sh -c ${shq(LIST_SCRIPT)} sh ${args}`, opts);
  const rows = [];
  for (const line of stdout.toString('utf8').split('\n')) {
    if (!line) continue;
    const [k, size, mtime, ok, file, target] = line.split('\t');
    rows.push({
      path: file,
      kind: k === 'M' ? 'missing' : k === 'l' ? 'symlink' : 'file',
      size: Number(size),
      mtime: Number(mtime) ? new Date(Number(mtime) * 1000).toISOString() : null,
      target: target || null,
      readable: ok === '1',
    });
  }
  return rows;
}

/** Where a peer path lands locally. */
export function localPath(scratch, host, remote) {
  return path.join(scratch, host, remote.replace(/^\/+/, ''));
}

/** Copy every readable listed file into scratch (symlinks are followed: you get the content). */
export async function copyFiles(host, rows, scratch, opts) {
  const names = [...new Set(rows.filter((r) => r.kind !== 'missing' && r.readable).map((r) => r.path.replace(/^\/+/, '')))];
  if (!names.length) return;
  const dest = path.join(scratch, host);
  fs.mkdirSync(dest, { recursive: true });
  const { stdout } = await ssh(host, `tar -chf - -C / ${names.map(shq).join(' ')} 2>/dev/null`, opts);
  await new Promise((resolve, reject) => {
    const t = spawn('tar', ['-xf', '-', '-C', dest], { stdio: ['pipe', 'ignore', 'pipe'] });
    let e = '';
    t.stderr.on('data', (d) => (e += d));
    t.on('close', (c) => (c === 0 ? resolve() : reject(new PeerError('copy-failed', e.trim() || `tar exit ${c}`))));
    t.stdin.end(stdout);
  });
}

/** Claude config dirs on the peer that hold a settings.json. */
export async function configDirs(host, opts) {
  const { stdout } = await ssh(host, `for d in ~/.claude ~/.claude-*; do [ -e "$d/settings.json" ] && echo "$d"; done; true`, opts);
  return stdout.toString('utf8').split('\n').filter(Boolean);
}

/** One row per statusLine and per hook command in a settings.json object. */
export function settingsRows(dir, settings, linkTarget = null) {
  const rows = [];
  const base = { dir, linkedTo: linkTarget };
  if (settings && settings.statusLine) {
    rows.push({ ...base, kind: 'statusLine', event: '-', matcher: '-', command: settings.statusLine.command ?? JSON.stringify(settings.statusLine) });
  }
  const hooks = (settings && settings.hooks) || {};
  for (const event of Object.keys(hooks)) {
    for (const group of hooks[event] || []) {
      for (const h of group.hooks || []) {
        rows.push({ ...base, kind: 'hook', event, matcher: group.matcher ?? '-', command: h.command ?? JSON.stringify(h) });
      }
    }
  }
  return rows;
}

/** Read the settings of every Claude config dir on the peer. Returns { rows, files }. */
export async function readSettings(host, scratch, opts) {
  const dirs = await configDirs(host, opts);
  if (!dirs.length) return { rows: [], files: [] };
  const files = (await listFiles(host, dirs.map((d) => `${d}/settings.json`), opts)).filter((f) => f.kind !== 'missing');
  await copyFiles(host, files, scratch, opts);
  const rows = [];
  for (const f of files) {
    let json = null;
    try {
      json = JSON.parse(fs.readFileSync(localPath(scratch, host, f.path), 'utf8'));
    } catch {
      continue;
    }
    rows.push(...settingsRows(path.dirname(f.path), json, f.kind === 'symlink' ? f.target : null));
  }
  return { rows, files };
}

// By the event column, not the whole line: Assertions lines mention PrevSleep and are noise.
const PMSET_EVENT = /^(Sleep|Wake|DarkWake|Clamshell)\b|^Notification\s+Display is turned (on|off)/;

/** `2026-12-10 14:03:22 -0500` → ISO UTC, or null. */
export function toUtc(stamp) {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(stamp);
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3]}:${m[4]}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Parse pmset log text into events inside [since, until] (Date or null), UTC-stamped. */
export function parsePmset(text, since = null, until = null) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4})\s+(.*)$/.exec(line);
    if (!m || !PMSET_EVENT.test(m[2])) continue;
    const utc = toUtc(m[1]);
    if (!utc) continue;
    const t = new Date(utc);
    if (since && t < since) continue;
    if (until && t > until) continue;
    out.push({ utc, local: m[1], text: m[2].replace(/\s+/g, ' ').trim() });
  }
  return out;
}

export async function readPmset(host, since, until, opts) {
  const { stdout } = await ssh(host, `pmset -g log | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9:]+ [+-][0-9]{4} +(Sleep|Wake|DarkWake|Clamshell|Notification)'; true`, { timeoutMs: 120000, ...opts });
  return parsePmset(stdout.toString('utf8'), since, until);
}

/** Per-session scratch dir. */
export function scratchDir(env = process.env) {
  const id = env.CLAUDE_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || `ppid${process.ppid}`;
  return path.join(env.B7E_PEER_SCRATCH || os.tmpdir(), `b7e-peer-${id}`);
}
