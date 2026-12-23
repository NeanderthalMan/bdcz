#!/usr/bin/env node
/**
 * bin/b7e-missed + lib/missed.js — one call says whether a command is granted, where a
 * worker is told about it, and whether the audit's misses came before or after that.
 *
 *     node test/b7emissed.mjs
 *
 * What breaks if this is wrong: six "keeps being done by hand" sessions each answered the
 * deciding question — did the misses predate the mention that should have prevented them —
 * by hand with `git log -S`, and one handed the bead back unsure. So the fixture is a repo
 * whose skill row lands between two ledger misses with a third after it, and the checks are
 * that the dates come from the commit that added the row (not a later one that edited it),
 * that each miss lands on the right side, and that a command nothing names is reported as
 * never named rather than as a clean bill.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';
import { classifyMisses, byHandLines, daysSince } from '../lib/missed.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const CMD = path.join(ROOT, 'bin', 'b7e-missed');

let failures = 0;
let ran = 0;
const ok = (name) => {
  ran += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};
const bad = (name, detail) => {
  ran += 1;
  failures += 1;
  console.log(`  \x1b[31m✗\x1b[0m ${name}`);
  if (detail) console.log(`      ${detail}`);
};
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7emissed-'));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });
fs.mkdirSync(path.join(repo, 'skills', 'gate'), { recursive: true });
fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
const git = (args, date = null, input = undefined) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    input,
    env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  }).trim();
git(['init', '-q', '--initial-branch=main']);
git(['config', 'user.email', 'beadcause@localhost']);
git(['config', 'user.name', 'beadcause']);

const put = (file, text) => fs.writeFileSync(path.join(repo, file), text);
put('bin/b7e-demo', '#!/usr/bin/env node\n/**\n * @grant read\n */\n');
put('bin/b7e-quiet', '#!/usr/bin/env node\n/**\n * @grant read\n */\n');
put('lib/session.js', '// brief\n');
put('skills/gate/SKILL.md', '| Question | Command |\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'fixture'], '2026-08-01T00:00:00Z');
// The row is added on 09-10 and edited on 10-20: the mention landed on the first date.
put('skills/gate/SKILL.md', '| Question | Command |\n| Is it red? | `b7e-demo` |\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'name b7e-demo in the skill'], '2026-09-10T00:00:00Z');
put('skills/gate/SKILL.md', '| Question | Command |\n| Is it red on main? | `b7e-demo` x |\n');
git(['add', '.']);
git(['commit', '-q', '-m', 'reword'], '2026-10-20T00:00:00Z');

const ledger = {
  version: 1,
  audited: [],
  candidates: [],
  missBeads: [],
  misses: [
    { slug: 'b7e-demo', existing: 'b7e-demo', sessions: ['bc-a.1'], at: '2026-08-25T00:00:00.000Z' },
    { slug: 'b7e-demo', existing: 'b7e-demo', sessions: ['bc-b.2', 'bc-c.3'], at: '2026-12-05T00:00:00.000Z' },
    { slug: 'b7e-demo', existing: 'b7e-demo', sessions: ['bc-d.4'], at: '2026-09-05T00:00:00.000Z' },
    { slug: 'b7e-quiet', existing: 'b7e-quiet', sessions: ['bc-q.1'], at: '2026-12-01T00:00:00.000Z' },
    { slug: 'b7e-other', existing: 'b7e-other', sessions: ['bc-o.1'], at: '2026-12-01T00:00:00.000Z' },
  ],
};
const blob = git(['hash-object', '-w', '--stdin'], null, JSON.stringify(ledger));
const tree = git(['mktree'], null, `100644 blob ${blob}\tstate.json\n`);
const commit = git(['commit-tree', tree, '-m', 'audit'], '2026-12-06T00:00:00Z');
git(['update-ref', 'refs/beadcause/audits', commit]);

const run = (...args) => spawnSync(process.execPath, [CMD, ...args, '--dir', repo], { encoding: 'utf8' });

/* ------------------------------------------------------------------ the checks */

const r = JSON.parse(run('b7e-demo', '--json').stdout);
check('grant is read from the bin header', r.grant?.kind === 'read' && r.grant.file === 'bin/b7e-demo', JSON.stringify(r.grant));
const skill = r.mentions.find((m) => m.file === 'skills/gate/SKILL.md');
check('the mention is dated by the commit that added it, not the reword', skill?.at?.startsWith('2026-09-10'), JSON.stringify(skill));
check('a command with no named file in lib/session.js is not credited with one', !r.mentions.some((m) => m.file === 'lib/session.js'));
check(
  'misses sort oldest first and split around the mention',
  r.misses.map((m) => m.vs).join() === 'before,before,after' && r.misses[2].at.startsWith('2026-12-05'),
  JSON.stringify(r.misses)
);
check('only this command’s misses are listed', r.misses.length === 3);
check('counts before and after', r.before === 2 && r.after === 1);

const text = run('b7e-demo').stdout;
check('printed report names the commit, date and sides', /skills\/gate\/SKILL\.md:2 +[0-9a-f]+ 2026-09-10/.test(text) && /after +bc-b\.2 bc-c\.3/.test(text), text);

const q = run('b7e-quiet');
check('a command nothing names reports "never named"', /never named/.test(q.stdout) && /unmentioned/.test(q.stdout), q.stdout);

const none = run('b7e-nothing-here');
check('an unknown command says there is no bin file', /no bin\/ file/.test(none.stdout) && none.status === 0, none.stdout + none.stderr);

check('bad usage exits 2', spawnSync(process.execPath, [CMD], { encoding: 'utf8' }).status === 2);

/* the pure pieces */
const pure = classifyMisses(ledger.misses, 'b7e-demo', '2026-09-10T00:00:00Z');
check('a miss on the mention’s own date counts as after', classifyMisses([{ slug: 'b7e-x', at: '2026-09-10T00:00:00Z' }], 'b7e-x', '2026-09-10T00:00:00Z')[0].vs === 'after');
check('classifyMisses ignores other commands', pure.length === 3);
check('daysSince counts whole days', daysSince('2026-12-05T00:00:00Z', Date.parse('2026-12-22T19:45:00Z')) === 17);
const lines = byHandLines('  > Bash b7e-demo x\n  > Bash grep -rn foo lib\n  ✻ thinking\n  > Bash sed -n 1,5p bin/y\n', 'b7e-demo');
check('byHandLines keeps hand-rolled commands and drops the command itself', lines.length === 2 && lines[0].startsWith('grep'), JSON.stringify(lines));

/* --------------------------------------------------------------------- done */

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
