#!/usr/bin/env node
/**
 * Wire this checkout's Claude Code hooks into user settings (bc-ip8t0.24).
 *
 *     node scripts/claude-hooks.mjs              # wire them in
 *     node scripts/claude-hooks.mjs --dry-run    # say what would change
 *     node scripts/claude-hooks.mjs --uninstall  # take ours out again
 *
 * The file-claim guard (scripts/claim-guard.sh, on PreToolUse and SessionEnd) and the
 * shell guard (scripts/bash-guard.sh, on PreToolUse for Bash). Run for you by
 * `npm run install-service` and `npm run uninstall-service`, on macOS and Linux. Asks
 * nothing; a re-run writes nothing. Which hooks, what counts as ours, and why a worker
 * host needs both: lib/claudehooks.js.
 *
 * Exit 2 when a settings file could not be read or written (it is left exactly as it
 * was); install.sh warns and carries on, and the Work page then says the hook is missing.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hooksFor, installHooks, uninstallHooks } from '../lib/claudehooks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Wire beadcause's Claude Code hooks into user settings.

  node scripts/claude-hooks.mjs              add (or re-point) them
  node scripts/claude-hooks.mjs --dry-run    print what would change
  node scripts/claude-hooks.mjs --uninstall  remove ours, from any checkout

Writes $CLAUDE_CONFIG_DIR/settings.json and ~/.claude/settings.json (whichever exist),
through symlinks. Hooks:
${hooksFor(ROOT).map((h) => `  ${h.event}${h.matcher ? ` (${h.matcher})` : ''}: ${h.hook.command}`).join('\n')}`);
  process.exit(0);
}
const dryRun = argv.includes('--dry-run') || argv.includes('-n');
const say = (s) => console.log(`\x1b[1m==>\x1b[0m ${s}`);
const warn = (s) => console.error(`\x1b[33m warn\x1b[0m ${s}`);
const would = dryRun ? 'would ' : '';

let failed = false;
const results = argv.includes('--uninstall') ? uninstallHooks({ dryRun }) : installHooks({ root: ROOT, dryRun });
for (const r of results) {
  const where = r.path === r.real ? r.real : `${r.path} → ${r.real}`;
  if (r.error) {
    failed = true;
    warn(`left ${where} alone: ${r.error}`);
  } else if ('removed' in r) {
    say(r.removed ? `${would}remove ${r.removed} beadcause hook(s) from ${where}` : `no beadcause hooks in ${where}`);
  } else if (r.changes.length) {
    for (const c of r.changes) say(`${would}${c.action === 'add' ? 'add' : 're-point'} hook in ${where}: ${c.command}`);
  } else {
    say(`beadcause hooks already wired in ${where}`);
  }
}
process.exit(failed ? 2 : 0);
