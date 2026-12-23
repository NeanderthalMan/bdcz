#!/usr/bin/env node
/**
 * Make every Claude Code session load beadcause's workflow rules: add one `@`-import of
 * this checkout's claude/beadcause-rules.md to the global CLAUDE.md.
 *
 *     node scripts/claude-md.mjs              # add the import
 *     node scripts/claude-md.mjs --dry-run    # say what would change
 *     node scripts/claude-md.mjs --uninstall  # remove only the lines install added
 *
 * Run for you by `npm run install-service` and `npm run uninstall-service` (bc-tnd4y.3).
 * Asks nothing. Re-running changes nothing. Rules: lib/claudemd.js.
 *
 * Exit 2 when a CLAUDE.md was left without this checkout's import (it imports another
 * rules file by hand, or is not a file).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR } from '../lib/config.js';
import { installClaudeMd, uninstallClaudeMd, importLine } from '../lib/claudemd.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Import beadcause's workflow rules into the global CLAUDE.md (${importLine(ROOT)}).

  node scripts/claude-md.mjs              add the import to $CLAUDE_CONFIG_DIR/CLAUDE.md and ~/.claude/CLAUDE.md
  node scripts/claude-md.mjs --dry-run    print what would change
  node scripts/claude-md.mjs --uninstall  remove only the lines install added`);
  process.exit(0);
}
const dryRun = argv.includes('--dry-run') || argv.includes('-n');
const say = (s) => console.log(`\x1b[1m==>\x1b[0m ${s}`);
const warn = (s) => console.error(`\x1b[33m warn\x1b[0m ${s}`);
const would = dryRun ? 'would ' : '';

if (argv.includes('--uninstall')) {
  const rows = uninstallClaudeMd({ configDir: CONFIG_DIR, dryRun });
  if (!rows.length) say('no beadcause rules import to remove');
  for (const r of rows) {
    if (r.action === 'removed') say(`${would}remove the beadcause rules import from ${r.file}`);
    else if (r.action === 'deleted') say(`${would}delete ${r.file} (install created it and nothing else is in it)`);
    else if (r.action === 'kept') say(`left ${r.file} alone — the import is no longer the one install added`);
  }
  process.exit(0);
}

let skipped = false;
for (const r of installClaudeMd({ root: ROOT, configDir: CONFIG_DIR, dryRun })) {
  if (r.action === 'create') say(`${would}create ${r.file} importing beadcause's rules`);
  else if (r.action === 'append') say(`${would}add beadcause's rules import to the end of ${r.file}`);
  else if (r.action === 'repoint') say(`${would}re-point the rules import in ${r.file} at this checkout (was ${r.from})`);
  else if (r.action === 'skip') {
    skipped = true;
    warn(`beadcause's rules not imported into ${r.file}: ${r.reason}`);
  }
}
process.exit(skipped ? 2 : 0);
