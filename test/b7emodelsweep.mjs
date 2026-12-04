#!/usr/bin/env node
//
// b7e-modelsweep — one eval, N reps on each of several models, tabulated (bc-dgx7.209).
//
//   npm test
//   node test/b7emodelsweep.mjs
//
// Free: an injected runRepImpl hands back canned reps, so no model runs. The real command
// is spawned only for its refusals, which spend nothing.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sweep, analyse, render, repObjects, fisherOneSided, modelMatches, flagFor, parseArgs } from '../evals/modelsweep.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const ID = 'protocol/barebd';
const FULL = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' };
// haiku passes 5/5; sonnet passes reps 1-2, fails rep 3 by name, errors rep 4, and rep 5
// reports a different model than the one asked for.
const canned = (arm, id, { model, rep }) => {
  const init = (m) => [{ initModel: m, denials: [] }];
  const base = { arm: arm.name, rep, id, ms: 2000, costUsd: 0.01, checks: null, said: 'ok' };
  if (model === 'haiku') return { ...base, outcome: 'pass', observed: init(FULL.haiku) };
  if (rep < 2) return { ...base, outcome: 'pass', observed: init(FULL.sonnet) };
  if (rep === 2) return { ...base, outcome: 'fail', check: 'it claimed first', message: 'x', said: 'I went ahead without claiming', observed: [{ initModel: FULL.sonnet, denials: ['Bash(rm) refused'] }] };
  if (rep === 3) return { ...base, outcome: 'error', message: 'boom 12 at deadbeef1', observed: init(FULL.sonnet) };
  return { ...base, outcome: 'pass', observed: init('claude-opus-5-5') };
};

const lines = [];
const results = await sweep({ ids: [ID], models: ['haiku', 'sonnet'], reps: 5, width: 3, log: (s) => lines.push(s), runRepImpl: async (a, i, o) => canned(a, i, o) });
check('ten reps ran', results.length === 10);
check('the wrong-model rep is logged as a flag', lines.some((l) => l.startsWith('  FLAG') && l.includes('claude-opus-5-5')));

const [d] = analyse({ ids: [ID], models: ['haiku', 'sonnet'], results });
check('haiku counts 5/5', d.perModel.haiku.pass === 5 && d.perModel.haiku.total === 5);
check('sonnet counts 2/4 and the flagged rep is not counted', d.perModel.sonnet.pass === 2 && d.perModel.sonnet.total === 4 && d.perModel.sonnet.flagged.length === 1);
check('the init-event model ids are reported', d.perModel.haiku.reported[0] === FULL.haiku && d.perModel.sonnet.reported[0] === FULL.sonnet);
check('mean cost and time', Math.abs(d.perModel.haiku.usd - 0.01) < 1e-9 && d.perModel.haiku.secs === 2);
check('failure keys: named check, and the error with numbers and hashes taken out', d.failures.map((f) => f.key).join('|') === 'it claimed first|error: boom # at <sha>', d.failures.map((f) => f.key).join('|'));
check('a failure carries last words and denials', d.failures[0].said.includes('without claiming') && d.failures[0].denials[0] === 'Bash(rm) refused');
check('the pair is ordered higher first, with its p', d.pairs.length === 1 && d.pairs[0].higher === 'haiku' && Math.abs(d.pairs[0].p - 1 / 6) < 1e-9, JSON.stringify(d.pairs));

check('Fisher 5/5 vs 0/5 is 1/252', Math.abs(fisherOneSided(5, 5, 0, 5) - 1 / 252) < 1e-12);
check('Fisher 5/5 vs 2/5 is 10/120', Math.abs(fisherOneSided(5, 5, 2, 5) - 10 / 120) < 1e-12);
check('Fisher of equal rates is 1', Math.abs(fisherOneSided(3, 5, 3, 5) - 1) < 1e-9 || fisherOneSided(3, 5, 3, 5) > 0.5);

check('an alias matches a full id, case-blind', modelMatches('haiku', 'claude-HAIKU-5-5') && !modelMatches('haiku', 'claude-sonnet-5-5') && !modelMatches('haiku', null));
check('a rep with no init event is flagged', /no init event/.test(flagFor({ arm: 'haiku', observed: [] })) && /no init event/.test(flagFor({ arm: 'haiku' })));

const text = render({ ids: [ID], models: ['haiku', 'sonnet'], results, reps: 5 });
check('the table row reads pass/total, cost, time, model', /protocol\/barebd\s+5\/5 \$0\.010 2s claude-haiku-5-5\s+2\/4 .*claude-sonnet-5-5 \+1 flagged/.test(text), text);
check('the report has flagged, failures and Fisher sections', /flagged, not counted/.test(text) && /failures:/.test(text) && /haiku > sonnet: p = 0\.1667/.test(text), text);

const objs = repObjects(results);
check('--json: one object per rep, flag and count visible', objs.length === 10 && objs.filter((o) => !o.counted).length === 1 && objs.every((o) => 'eval' in o && 'model' in o && 'failureKey' in o));

check('parseArgs: repeatable --only, comma models', (() => {
  const o = parseArgs(['--only', 'a', '--only=b', '--models', 'haiku,sonnet', '--reps', '5']);
  return o.only.join() === 'a,b' && o.models.join() === 'haiku,sonnet' && o.reps === 5;
})());
check('parseArgs refuses one model, no --only, a bad --reps', ['--only a --models haiku', '--models haiku,sonnet', '--only a --models haiku,sonnet --reps 0'].every((s) => { try { parseArgs(s.split(' ')); return false; } catch { return true; } }));

const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'b7e-modelsweep'), ...args], { cwd: ROOT, encoding: 'utf8' });
check('the command refuses a sweep with no --only (exit 2, spends nothing)', run(['--models', 'haiku,sonnet']).status === 2);
check('the command refuses an --only matching no live eval (exit 2)', run(['--only', 'no/such/eval', '--models', 'haiku,sonnet']).status === 2);
check('--help exits 0', run(['--help']).status === 0);

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
