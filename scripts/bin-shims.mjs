#!/usr/bin/env node
/**
 * Put every package.json "bin" command (beadcause-merge, beadcause-file, b7e-gate, …) on
 * PATH, as a small shim in ~/.local/bin (bc-rqxn7).
 *
 *     node scripts/bin-shims.mjs              # write the shims (and the PATH block, if needed)
 *     node scripts/bin-shims.mjs --dry-run    # say what would change
 *     node scripts/bin-shims.mjs --uninstall  # remove only what install wrote
 *
 * Run for you by `npm run install-service` and `npm run uninstall-service`. Asks nothing.
 * Re-running changes nothing. Rules: lib/binshims.js.
 *
 * Exit 2 when a command could not be shimmed because a file of someone else's has its
 * name; install.sh warns and carries on, since a missing command is not an outage.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR } from '../lib/config.js';
import { installShims, uninstallShims, binDir } from '../lib/binshims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Put beadcause's commands on PATH, as shims in ${binDir()}.

  node scripts/bin-shims.mjs              write them (and a PATH block in ~/.zshrc / ~/.bashrc if needed)
  node scripts/bin-shims.mjs --dry-run    print what would change
  node scripts/bin-shims.mjs --uninstall  remove only what install wrote

  BEADCAUSE_BIN_DIR=<dir> puts them somewhere else.`);
  process.exit(0);
}
const dryRun = argv.includes('--dry-run') || argv.includes('-n');
const say = (s) => console.log(`\x1b[1m==>\x1b[0m ${s}`);
const warn = (s) => console.error(`\x1b[33m warn\x1b[0m ${s}`);
const would = dryRun ? 'would ' : '';

if (argv.includes('--uninstall')) {
  const { rows, rc } = uninstallShims({ configDir: CONFIG_DIR, dryRun });
  const removed = rows.filter((r) => r.action === 'removed');
  if (!rows.length && !rc.length) say('no beadcause commands to take off PATH');
  if (removed.length) say(`${would}remove ${removed.length} beadcause command shim${removed.length === 1 ? '' : 's'} from ${path.dirname(removed[0].dest)}`);
  for (const r of rows.filter((x) => x.action === 'kept')) say(`kept ${r.dest} — ${r.reason}`);
  for (const r of rc) say(`${would}take the beadcause PATH block out of ${r.file}`);
  process.exit(0);
}

const { dir, rows, rc } = installShims({ root: ROOT, configDir: CONFIG_DIR, dryRun });
const count = (a) => rows.filter((r) => r.action === a).length;
const written = count('write') + count('repoint');
const removed = count('remove');
const skipped = rows.filter((r) => r.action === 'skip');
if (written) say(`${would}put ${written} beadcause command${written === 1 ? '' : 's'} on PATH in ${dir}`);
else say(`beadcause's ${count('ok')} commands are already in ${dir}`);
if (removed) say(`${would}remove ${removed} that package.json no longer has`);
for (const r of skipped) warn(`${r.name} not installed: ${r.dest} is ${r.reason}`);
for (const r of rc) {
  if (r.action !== 'ok') say(`${would}${r.action === 'add' ? 'add' : 'update'} the PATH block in ${r.file} (open a new shell to pick it up)`);
}
process.exit(skipped.length ? 2 : 0);
