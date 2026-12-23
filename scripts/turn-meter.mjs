#!/usr/bin/env node
/**
 * The node half of scripts/turn-meter.sh (bc-00q5q): reads the PostToolUse payload on
 * stdin and, when a meter line is due, prints it as `additionalContext`. Everything it
 * decides is in lib/turnmeter.js. Prints nothing and exits 0 on anything odd.
 */
import fs from 'node:fs';
import { run } from '../lib/turnmeter.js';

let payload = null;
try {
  payload = JSON.parse(fs.readFileSync(0, 'utf8'));
} catch {
  process.exit(0);
}
const line = run(payload);
if (line) {
  process.stdout.write(
    `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: line } })}\n`,
  );
}
