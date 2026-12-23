#!/usr/bin/env node
/**
 * Link the shell scripts sessions call by their `~/.claude/` path — rename-session.sh and
 * session-title.sh — from this checkout's scripts/ into Claude Code's config dir.
 *
 *     node scripts/claude-scripts.mjs              # link them
 *     node scripts/claude-scripts.mjs --dry-run    # say what would change
 *     node scripts/claude-scripts.mjs --replace    # move a hand-made copy aside first
 *     node scripts/claude-scripts.mjs --uninstall  # remove only the links install made
 *
 * Run for you by `npm run install-service` (with --replace) and `npm run uninstall-service`
 * (bc-tnd4y.2). Asks nothing. Re-running changes nothing. Rules: lib/claudescripts.js.
 *
 * Exit 2 when a script could not be linked because something else is in its place.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR } from '../lib/config.js';
import { installScripts, uninstallScripts, SHIPPED_SCRIPTS } from '../lib/claudescripts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Link beadcause's session scripts (${SHIPPED_SCRIPTS.join(', ')}).

  node scripts/claude-scripts.mjs              link them into $CLAUDE_CONFIG_DIR and ~/.claude
  node scripts/claude-scripts.mjs --dry-run    print what would change
  node scripts/claude-scripts.mjs --replace    move a hand-made copy aside (into beadcause's config dir) first
  node scripts/claude-scripts.mjs --uninstall  remove only the links install made`);
  process.exit(0);
}
const dryRun = argv.includes('--dry-run') || argv.includes('-n');
const say = (s) => console.log(`\x1b[1m==>\x1b[0m ${s}`);
const warn = (s) => console.error(`\x1b[33m warn\x1b[0m ${s}`);
const would = dryRun ? 'would ' : '';

if (argv.includes('--uninstall')) {
  const rows = uninstallScripts({ configDir: CONFIG_DIR, dryRun });
  if (!rows.length) say('no session-script links to remove');
  for (const r of rows) {
    if (r.action === 'removed') say(`${would}remove script link ${r.dest}`);
    else if (r.action === 'kept') say(`kept ${r.dest} — ${r.reason}`);
  }
  process.exit(0);
}

let skipped = false;
for (const r of installScripts({ root: ROOT, configDir: CONFIG_DIR, replace: argv.includes('--replace'), dryRun })) {
  if (r.action === 'link') say(`${would}link ${r.name} → ${r.dest}`);
  else if (r.action === 'repoint') say(`${would}re-point ${r.dest} at this checkout (was ${r.from})`);
  else if (r.action === 'replace') say(`${would}move your ${r.dest} aside${r.movedTo ? ` to ${r.movedTo}` : ''} and link ${r.name}`);
  else if (r.action === 'skip') {
    skipped = true;
    warn(`${r.name} not linked: ${r.dest} is ${r.reason}`);
  }
}
process.exit(skipped ? 2 : 0);
