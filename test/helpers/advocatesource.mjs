/**
 * The advocate's source as one string, for the suites that check wiring by reading it.
 *
 * lib/advocate.js used to hold all of it. It is being split into smaller modules one move
 * at a time (bc-xhswd), and a check like "DEFAULTS carries the sweep" should not go red
 * just because `DEFAULTS` moved to lib/advocateconfig.js. A suite that reads the source
 * reads it from here, and the next move adds one name to `ADVOCATE_FILES` instead of
 * editing every one of those suites.
 *
 * The files are joined in this order with a blank line between them. A check that needs
 * to know which file a line is in should read that file itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const ADVOCATE_FILES = Object.freeze([
  'lib/advocate.js',
  'lib/advocateconfig.js',
  'lib/advocatefiles.js',
  'lib/advocateprompt.js',
  'lib/advocatetree.js',
]);

export function advocateSource() {
  return ADVOCATE_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n\n');
}
