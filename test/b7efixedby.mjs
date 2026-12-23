/**
 * bin/b7e-fixedby — says whether a ref already carries a passing check for a bead.
 *
 *     node test/b7efixedby.mjs
 *
 * Four sessions proved "a sibling's merge already fixed this" by hand, each differently,
 * and the existing finders (b7e-landed by commit subject, b7e-premise by code spans in the
 * bead text) miss it by construction. The command is only worth having if its three exits
 * are trustworthy, so the checks are the three exits against a real throwaway repository:
 * a passing tagged check is COVERED (0) and names its commit and PR, a tagged check that
 * fails is FAILING (1), an id nobody quotes is UNCOVERED (3), and a near-miss id (`.3`
 * against `.30`) is not a quote. The scratch worktree is checked gone each time, because a
 * leak there would be one more directory per call, forever.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-fixedby');

let failures = 0;
let ran = 0;
const check = (name, cond, detail = '') => {
  ran += 1;
  if (cond) console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  else {
    failures += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n      ${detail}` : ''}`);
  }
};

const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'beadcause-b7efixedby-'));
const repo = path.join(tmp, 'repo');
fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
const g = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
g('init', '-q', '-b', 'main');
g('config', 'user.email', 't@example.com');
g('config', 'user.name', 't');

const write = (f, s) => fs.writeFileSync(path.join(repo, f), s);
write('test/ok.mjs', "// quotes (zz-ab1.3), not (zz-ab1.30)\nconsole.log('2/2 checks passed');\n");
write('test/near.mjs', '// only zz-ab1.30 here\n');
write('test/bad.mjs', '// (zz-ab2.1) fails\nprocess.exit(1);\n');
// (zz-ab3.1) passes only under the guarded env scripts/test.mjs gives a suite: NO_LAUNCH
// set, no observing switch, and a TMPDIR of its own that is gone once the run ends.
write('test/env.mjs', [
  '// (zz-ab3.1) runs under the suite env',
  "import fs from 'node:fs';",
  "const e = process.env;",
  "const own = e.TMPDIR && e.TMPDIR !== e.PARENT_TMPDIR && /beadcause-fixedby-/.test(e.TMPDIR);",
  "if (own) fs.writeFileSync(e.TMPDIR_REPORT, e.TMPDIR);",
  "process.exit(e.BEADCAUSE_NO_LAUNCH === '1' && !e.BEADCAUSE_OBSERVE && !e.BEADCAUSE_READONLY && own ? 0 : 1);",
  '',
].join('\n'));
// review c3: an id quoted only in a fixture or a helper is not a suite — never run.
fs.mkdirSync(path.join(repo, 'test', 'fixtures'), { recursive: true });
fs.mkdirSync(path.join(repo, 'test', 'helpers'), { recursive: true });
write('test/fixtures/pairs.json', '["zz-ab5.1"]\n');
write('test/helpers/h.mjs', '// zz-ab5.1\n');
// review c4: zz-ab4.10 lands straight on main first, then zz-ab4.1 comes in on a branch
// whose merge is titled squash-style `… (#801)`, not `Merge pull request #N`.
write('test/m.mjs', '// zz-ab4.10\n');
g('add', '-A');
g('commit', '-q', '-m', 'zz-ab1.2: land the checks (#5)');
g('checkout', '-q', '-b', 'side');
write('test/m.mjs', '// zz-ab4.10\n// (zz-ab4.1) here\n');
g('commit', '-q', '-am', 'zz-ab4.1: the check');
g('checkout', '-q', 'main');
g('merge', '-q', '--no-ff', 'side', '-m', 'zz-ab4.1: bring it in (#801)');

const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: repo, encoding: 'utf8' });
const scratch = () => g('worktree', 'list').split('\n').filter((l) => l.includes('beadcause-checks-')).length;

const ok = run('zz-ab1.3', '--ref', 'main');
check('a passing tagged check is COVERED, exit 0', ok.status === 0 && /COVERED — zz-ab1\.3/.test(ok.stdout), ok.stdout + ok.stderr);
check('it names file:line, the commit, the subject bead and the PR', /test\/ok\.mjs:1 /.test(ok.stdout) && /zz-ab1\.2/.test(ok.stdout) && /#5/.test(ok.stdout), ok.stdout);
check('it reports the run counts', /2\/2 passed, exit 0/.test(ok.stdout), ok.stdout);
check('no scratch worktree is left behind', scratch() === 0);

const bad = run('zz-ab2.1', '--ref', 'main');
check('a tagged check made to fail is FAILING, exit 1', bad.status === 1 && /FAILING — zz-ab2\.1/.test(bad.stdout), bad.stdout + bad.stderr);
check('a failing run leaves no scratch worktree either', scratch() === 0);

const none = run('zz-ab9.9', '--ref', 'main');
check('an id no test quotes exits 3', none.status === 3 && /UNCOVERED/.test(none.stdout), none.stdout + none.stderr);
const near = run('zz-ab1.30', '--ref', 'main');
check('zz-ab1.30 is quoted by near.mjs and ok.mjs, each on its own line', near.status === 0 && /near\.mjs:1 /.test(near.stdout) && /ok\.mjs:1 /.test(near.stdout), near.stdout);
const only3 = JSON.parse(ok.status === 0 ? run('zz-ab1.3', '--ref', 'main', '--json').stdout : '{"files":[]}');
check('zz-ab1.3 is not a quote of the zz-ab1.30 in near.mjs', only3.files.length === 1 && only3.files[0].file === 'test/ok.mjs', JSON.stringify(only3.files.map((f) => f.file)));

const report = path.join(tmp, 'tmpdir-seen');
const envRun = spawnSync(process.execPath, [BIN, 'zz-ab3.1', '--ref', 'main'], {
  cwd: repo,
  encoding: 'utf8',
  env: { ...process.env, BEADCAUSE_OBSERVE: '1', BEADCAUSE_READONLY: '1', BEADCAUSE_NO_LAUNCH: '', PARENT_TMPDIR: process.env.TMPDIR || '', TMPDIR_REPORT: report },
});
check('a tagged suite runs with NO_LAUNCH, no observing switch and its own TMPDIR, even from an observing shell', envRun.status === 0, envRun.stdout + envRun.stderr);
const seen = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : '';
check("the suite's TMPDIR sandbox is removed after the run", seen !== '' && !fs.existsSync(seen), seen);

const fx = run('zz-ab5.1', '--ref', 'main');
check('an id quoted only in test/fixtures and test/helpers is UNCOVERED, exit 3, and nothing is run', fx.status === 3 && /not a suite/.test(fx.stdout) && !/exit \d/.test(fx.stdout.replace(/exit 3/, '')), fx.stdout + fx.stderr);
const m = run('zz-ab4.1', '--ref', 'main', '--json');
const mi = JSON.parse(m.stdout || '{"files":[]}').files[0]?.checks[0]?.introduced;
check('the introducing commit is the one that added zz-ab4.1, not the earlier zz-ab4.10', mi?.subject === 'zz-ab4.1: the check', JSON.stringify(mi));
check('a merge titled "… (#801)" is the via merge and names the PR', mi?.merge && mi?.pr === 801, JSON.stringify(mi));

check('an unresolvable ref is refused, exit 2', run('zz-ab1.3', '--ref', 'nope').status === 2);
check('no id is refused, exit 2', run().status === 2);

await cleanupTmp(tmp);
console.log(failures ? `\n${failures}/${ran} failed\n` : `\n${ran}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
