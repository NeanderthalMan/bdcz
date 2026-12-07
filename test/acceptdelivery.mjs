#!/usr/bin/env node
/**
 * The acceptance check bin/deliver.js now runs on every delivery — bc-ip8t0.4.
 *
 *     node test/acceptdelivery.mjs
 *
 * `runPlan` and `acceptanceSection` in lib/accept.js, against a fixture `bin/` this suite
 * owns, plus the one line in lib/prtext.js that puts the section on the pull request and
 * the wiring in bin/deliver.js (read as source, the way the other deliver suites pin it).
 * The real tools run once, for real; a fake `spawn` covers the timeout and the throw.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';
import { acceptanceSection, acceptanceVerdict, planBead, runPlan } from '../lib/accept.js';
import { prBody } from '../lib/prtext.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-acceptdelivery-'));
process.on('exit', () => removeTreeSync(tmp));
const BIN = path.join(tmp, 'bin');
fs.mkdirSync(BIN);
const tool = (name, grant, body) => {
  const file = path.join(BIN, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n/**\n * @grant ${grant}\n */\n${body}\n`);
  fs.chmodSync(file, 0o755);
};
tool('b7e-ok', 'read', 'console.log("fine");');
tool('b7e-sad', 'read', 'console.log("line one"); console.error("it broke"); process.exit(1);');
tool('b7e-writes', 'write', 'process.exit(0);');

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}\n       ${String(err.message).split('\n').join('\n       ')}`);
  }
};

const CRITERIA =
  '1) `b7e-ok` exits 0. 2) `b7e-sad` exits 0. 3) `b7e-writes now` is never run. 4) The page reads well.';

check('runPlan runs only the read-granted invocations and tallies every criterion', () => {
  const run = runPlan(planBead(CRITERIA, tmp), { spawn: spawnSync, cwd: tmp });
  assert.equal(run.empty, false);
  assert.deepEqual(run.tally, { total: 4, ran: 2, ok: 1, failed: 1, refused: 1, notRunnable: 1 });
  assert.deepEqual(
    run.results.map((r) => r.outcome),
    ['ok', 'failed', 'refused', 'not runnable']
  );
  assert.equal(run.results[1].exit, 1);
  assert.match(run.results[1].output, /it broke/);
});

check('an empty field is its own verdict, and spawns nothing', () => {
  let spawned = 0;
  const run = runPlan(planBead('   ', tmp), { spawn: () => spawned++ });
  assert.equal(run.empty, true);
  assert.equal(spawned, 0);
  assert.match(acceptanceSection(run), /no acceptance criteria/);
});

check('a timeout and a spawn that throws are failures, not crashes', () => {
  const plan = planBead('`b7e-ok` then `b7e-ok`.', tmp);
  const timedOut = runPlan(plan, { spawn: () => ({ error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) }), timeoutMs: 2000 });
  assert.equal(timedOut.results[0].outcome, 'timed out');
  const threw = runPlan(plan, {
    spawn: () => {
      throw new Error('ENOENT');
    },
  });
  assert.equal(threw.results[0].outcome, 'failed');
  assert.match(threw.results[0].reason, /could not run: ENOENT/);
});

check('the section names each checked criterion, shows output only for the failures', () => {
  const md = acceptanceSection(runPlan(planBead(CRITERIA, tmp), { spawn: spawnSync, cwd: tmp }));
  assert.match(md, /^\*\*Acceptance check\*\*/);
  assert.match(md, /4 criteria · 2 checked \(1 ok, 1 failed\) · 1 refused · 1 prose only/);
  assert.match(md, /^- ✅ 1\) `b7e-ok` exits 0/m);
  assert.match(md, /`b7e-sad` — failed \(exit 1\)/);
  assert.match(md, /it broke/);
  assert.doesNotMatch(md, /fine/, 'output of a passing check is noise');
});

check('all prose: one line, no list repeating what the bead already says', () => {
  const md = acceptanceSection(runPlan(planBead('It works. It is fast.', tmp), { spawn: spawnSync }));
  assert.equal(md.split('\n').length, 1);
  assert.match(acceptanceVerdict(runPlan(planBead('It works.', tmp), { spawn: spawnSync })), /1 criterion · 1 prose only/);
});

check('prBody puts the section after Tests and before Worth knowing', () => {
  const body = prBody({ beadId: 'bc-x', summary: 'What changed.', tests: 'npm test', acceptance: '**Acceptance check** (x): y.', risk: 'r' });
  const at = (s) => body.indexOf(s);
  assert.ok(at('**Tests:**') < at('**Acceptance check**'));
  assert.ok(at('**Acceptance check**') < at('**Worth knowing:**'));
  assert.doesNotMatch(prBody({ beadId: 'bc-x', summary: 'S.' }), /Acceptance/);
});

check('bin/deliver.js runs the plan and hands the section to the body and the redelivery comment', () => {
  const src = fs.readFileSync(path.join(ROOT, 'bin', 'deliver.js'), 'utf8');
  assert.match(src, /runPlan\(planBead\(bead\.acceptance_criteria, root\)/);
  assert.match(src, /renderBody\(\{[\s\S]*?\n  acceptance,\n/);
  assert.match(src, /\$\{acceptance \? `\\n\\n\$\{acceptance\}` : ''\}/);
});

console.log(`\n${failures ? `\x1b[31m${failures} failed\x1b[0m` : '\x1b[32mall passed\x1b[0m'}\n`);
process.exit(failures ? 1 : 0);
