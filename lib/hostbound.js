/**
 * `host:<name>` — a bead only one kind of machine can do (bc-xl7n.244).
 *
 * The studio Linux box opens worker windows on beads whose deliverable needs the Mac
 * (Gemini in a signed-in Chrome, PIL/numpy, ffmpeg, the media vault) and can only hand
 * them back; the only way to stop that loop used to be a misused `human` or
 * `interactive-only`. A worker that finds its bead host-bound writes `host:mac`, and every
 * advocate whose machine is not that one stops queueing it.
 *
 * The name matches this machine if it is the platform alias (`mac` on darwin, `linux` on
 * linux), the short hostname (`studio` — lib/handsession.js `localHost`, which also honours
 * `BEADCAUSE_HOST_NAME`), or a name listed in `BEADCAUSE_HOST_TAGS` (comma-separated).
 * The label carries its value, so like `superseded-by:` it is a row check rather than an
 * `--exclude-label`. A bead with several `host:` labels runs on any of them. Not a fixed
 * string in `QUEUE_EXCLUDED`: that list is for labels that exclude it everywhere.
 */
import { localHost } from './handsession.js';

export const HOST_PREFIX = 'host:';

const norm = (s) => String(s || '').trim().toLowerCase();

/** The `host:` names a row asks for, lowercased. */
export function hostsOf(row) {
  return (row?.labels || [])
    .map((l) => String(l).trim())
    .filter((l) => l.toLowerCase().startsWith(HOST_PREFIX))
    .map((l) => norm(l.slice(HOST_PREFIX.length)))
    .filter(Boolean);
}

/** Every name this machine answers to. */
export function hostNames({ platform = process.platform, env = process.env, host = localHost() } = {}) {
  const names = new Set([norm(host)]);
  if (platform === 'darwin') names.add('mac').add('macos');
  if (platform === 'linux') names.add('linux');
  for (const t of String(env.BEADCAUSE_HOST_TAGS || '').split(',')) if (norm(t)) names.add(norm(t));
  return names;
}

/** True when the row names hosts and this machine is none of them. */
export function isHostBoundElsewhere(row, opts) {
  const wanted = hostsOf(row);
  if (!wanted.length) return false;
  const mine = hostNames(opts);
  return !wanted.some((h) => mine.has(h));
}
