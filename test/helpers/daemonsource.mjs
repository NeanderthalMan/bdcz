/**
 * The daemon's source as one string, for the suites that check wiring by reading it.
 *
 * lib/server.js used to hold all of it. It is being split into smaller modules one move at
 * a time (bc-xhswd), and a check like "the poll cycle calls the sweep" should not go red
 * just because the poll cycle moved to another file. A suite that reads the source reads
 * it from here, and the next move adds one name to `DAEMON_FILES` instead of editing every
 * one of those suites.
 *
 * The files are joined in this order with a blank line between them. A check that needs
 * to know which file a line is in (line numbers, import statements) should read that file
 * itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const DAEMON_FILES = Object.freeze([
  'lib/server.js',
  'lib/poller.js',
]);

export function daemonSource() {
  return DAEMON_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n\n');
}
