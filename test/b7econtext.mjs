#!/usr/bin/env node
//
// b7e-context — one command assembles a session's opening context (bc-dgx7.3).
//
//   npm test
//   node test/b7econtext.mjs
//
// Driven as a real subprocess against a stub `bd`, the same construction as
// test/b7eorient.mjs (whose report this one extends): the stub answers `show`,
// `comments` and `export` from one JSON world. The checkout is a throwaway git repo, so
// the CLAUDE.md line, the debrief read and the git half of the prior-work section are
// real. `gh` is a stub that always fails, so the pull-request half reports that it could
// not check rather than reaching GitHub.
//
// What this suite is for, beyond b7e-orient's own: the dependency's text arrives without
// a second lookup, what waits on the bead is listed, a long comment is written to a file
// verbatim and summarised rather than pasted (the sp-6bt.1 CSV case), and the files the
// bead names are reported.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';
import { summarize, tooLong, SPILL_LINES, landedLine } from '../lib/context.js';
import { workPromptFor, remoteSshFor, remoteBeadsDirFor } from '../lib/session.js';
import { attemptDigest, gatherAttempts } from '../lib/attemptdigest.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const BIN = path.join(ROOT, 'bin', 'b7e-context');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7econtext-'));
process.on('exit', () => removeTreeSync(tmp));

/* -------------------------------------------------------------- the code checkout */

const REPO = path.join(tmp, 'repo');
fs.mkdirSync(path.join(REPO, 'lib'), { recursive: true });
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 'test@localhost');
git('config', 'user.name', 'test');
fs.writeFileSync(path.join(REPO, 'lib', 'widget.js'), 'export const widget = 1;\n');
git('add', '.');
git('commit', '-q', '-m', 'root');
// A commit naming the bead, which the prior-work section must find.
git('commit', '-q', '--allow-empty', '-m', 'cx-epic.1: an earlier attempt');

function writeDebrief(bead, text) {
  const blob = execFileSync('git', ['-C', REPO, 'hash-object', '-w', '--stdin'], { input: text, encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['-C', REPO, 'mktree'], { input: `100644 blob ${blob}\tmemory.md\n`, encoding: 'utf8' }).trim();
  const commit = execFileSync('git', ['-C', REPO, 'commit-tree', tree, '-m', 'debrief'], { encoding: 'utf8' }).trim();
  git('update-ref', `refs/beadcause/sessions/${bead}`, commit);
}
writeDebrief('cx-epic.1', 'worker · 2026-01-01T00:00:00Z\n\nThe bead\'s own earlier run left this note.');

/* ------------------------------------------------------------- stub bd and gh */

const BIN_DIR = path.join(tmp, 'bin');
fs.mkdirSync(BIN_DIR);
const FAKE_BD = path.join(BIN_DIR, 'bd');

fs.writeFileSync(
  FAKE_BD,
  `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = process.env.BEADS_DIR;
const args = process.argv.slice(2);
const world = JSON.parse(fs.readFileSync(path.join(dir, 'world.json'), 'utf8'));
const die = (m) => { process.stderr.write(m + '\\n'); process.exit(1); };
const verb = args[0];
const rest = args.slice(1);
const ids = [];
const flags = new Set();
for (let i = 0; i < rest.length; i += 1) {
  const a = rest[i];
  if (a === '--json' || a === '--include-comments') { flags.add(a); continue; }
  if (a === '--actor') { i += 1; continue; }
  ids.push(a);
}
if (verb === 'show') {
  const rows = [];
  for (const id of ids) {
    const issue = world.issues[id];
    if (!issue) die('Error fetching ' + id + ': no issue found matching "' + id + '"');
    // bd show --json expands each dependency into the depended-on bead's whole row.
    const row = { ...issue, dependencies: (issue.dependencies || []).map((d) => ({ ...world.issues[d.depends_on_id], dependency_type: d.type })) };
    if (flags.has('--include-comments')) row.comments = world.comments[id] || [];
    rows.push(row);
  }
  process.stdout.write(JSON.stringify(rows));
  process.exit(0);
}
if (verb === 'comments') {
  process.stdout.write(JSON.stringify(world.comments[ids[0]] || []));
  process.exit(0);
}
if (verb === 'export') {
  process.stdout.write(Object.values(world.issues).map((i) => JSON.stringify(i)).join('\\n') + '\\n');
  process.exit(0);
}
die('stub bd: unexpected verb "' + verb + '"');
`,
  { mode: 0o755 }
);
fs.writeFileSync(path.join(BIN_DIR, 'gh'), '#!/bin/sh\necho "gh: not logged in (stub)" >&2\nexit 1\n', { mode: 0o755 });

/* ------------------------------------------------------------------- the world */

const dep = (from, to, type) => ({ issue_id: from, depends_on_id: to, type });
const issue = (id, over = {}) => ({
  id,
  title: '',
  description: '',
  status: 'open',
  issue_type: 'task',
  priority: 2,
  assignee: '',
  labels: [],
  acceptance_criteria: '',
  parent: null,
  dependencies: [],
  ...over,
});

const CSV = ['date,store,units,revenue', ...Array.from({ length: 400 }, (_, i) => `2026-0${1 + (i % 9)}-1${i % 10},s${i % 7},${i},${i * 3}.50`)].join('\n');

const WORLD = {
  issues: {
    'cx-epic.1': issue('cx-epic.1', {
      title: 'The bead under test',
      status: 'in_progress',
      priority: 1,
      assignee: 'carol@example.com',
      description: 'Change lib/widget.js so it does the thing.\nAlso mentions lib/nonexistent.js, which is not on disk.',
      notes: 'A short note on the bead itself.',
      acceptance_criteria: 'It works.',
      parent: 'cx-epic',
      dependencies: [dep('cx-epic.1', 'cx-epic', 'parent-child'), dep('cx-epic.1', 'cx-dep', 'blocks')],
    }),
    'cx-epic': issue('cx-epic', { title: 'The parent epic', issue_type: 'epic' }),
    'cx-epic.2': issue('cx-epic.2', { title: 'An open sibling', parent: 'cx-epic', dependencies: [dep('cx-epic.2', 'cx-epic', 'parent-child')] }),
    'cx-epic.3': issue('cx-epic.3', {
      title: 'A closed sibling',
      status: 'closed',
      parent: 'cx-epic',
      dependencies: [dep('cx-epic.3', 'cx-epic', 'parent-child')],
    }),
    'cx-dep': issue('cx-dep', {
      title: 'The dependency',
      status: 'closed',
      close_reason: 'Landed in #12',
      description: 'What the dependency decided: widgets are blue.',
    }),
    'cx-after': issue('cx-after', { title: 'Waits on the bead under test', dependencies: [dep('cx-after', 'cx-epic.1', 'blocks')] }),
  },
  comments: {
    'cx-epic.1': [
      { id: 1, author: 'carol@example.com', text: 'A short comment.', created_at: '2026-01-01T00:00:00Z' },
      { id: 2, author: 'adam@example.com', text: CSV, created_at: '2026-01-02T00:00:00Z' },
    ],
    'cx-epic': [],
  },
};

const WS_DIR = path.join(tmp, 'beads', 'ctx-ws');
fs.mkdirSync(WS_DIR, { recursive: true });
fs.writeFileSync(path.join(WS_DIR, 'world.json'), JSON.stringify(WORLD, null, 2));

const configDir = path.join(tmp, 'config');
fs.mkdirSync(configDir, { recursive: true });
fs.writeFileSync(
  path.join(configDir, 'config.json'),
  JSON.stringify({ bdBin: FAKE_BD, actor: 'beadcause-test', workspaces: [{ name: 'ctx-ws', dir: WS_DIR }], sessionDirs: { 'ctx-ws': REPO }, remoteWorkspaces: { 'far-ws': { url: 'http://far.example:4318', ssh: 'studio' } } }, null, 2)
);

// Two outcomes the advocate recorded for the bead (bc-jdmuj): `b7e-context` prints the
// same digest of them that a retry's brief carries.
fs.mkdirSync(path.join(configDir, 'attempts', 'ctx-ws'), { recursive: true });
fs.writeFileSync(
  path.join(configDir, 'attempts', 'ctx-ws', 'cx-epic.1.json'),
  JSON.stringify({
    bead: 'cx-epic.1',
    workspace: 'ctx-ws',
    outcomes: [
      { reason: 'timed-out', ending: 'timeout', why: 'still open after 2h', detail: '', lastWords: 'Stopped halfway.', at: '2026-01-01T00:00:00Z', model: 'sonnet', effort: null, attempt: 1 },
      { reason: 'refused', ending: 'unfinished', why: '', detail: 'Permission denied', lastWords: '', at: '2026-01-01T04:00:00Z', model: 'opus', effort: 'high', attempt: 2 },
    ],
  })
);

const OUT = path.join(tmp, 'spill');
const UNRELATED_CWD = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-b7econtext-elsewhere-'));
process.on('exit', () => removeTreeSync(UNRELATED_CWD));

function run(args) {
  const res = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    cwd: UNRELATED_CWD,
    env: { ...process.env, HOME: tmp, BEADCAUSE_CONFIG_DIR: configDir, PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH}` },
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

/* --------------------------------------------------------------------- harness */

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 10).join('\n       ')}`);
  }
};

console.log('\nb7e-context\n');

check('--help prints usage and exits 0', () => {
  const { status, stdout } = run(['--help']);
  assert.equal(status, 0);
  assert.match(stdout, /usage: b7e-context/);
});

check('a missing -w or bead is refused', () => {
  assert.match(run(['-b', 'cx-epic.1']).stderr, /-w\/--workspace is required/);
  assert.match(run(['-w', 'ctx-ws']).stderr, /a bead is required/);
});

check('a bead that does not exist is a clean refusal with exit 4', () => {
  const { status, stderr } = run(['-w', 'ctx-ws', '-b', 'zz-nope']);
  assert.equal(status, 4);
  assert.match(stderr, /^b7e-context: .*no bead zz-nope/m);
});

const report = run(['-w', 'ctx-ws', '-b', 'cx-epic.1', '--out', OUT]);

check('the report exits 0 and carries every section, in order', () => {
  assert.equal(report.status, 0, report.stderr);
  const order = [
    'has NO CLAUDE.md',
    'b7e-counterproof --dir <worktree> <fixed-path>... -- <suite>...',
    '## Bead',
    '## Thread',
    '## Depends on',
    '## What depends on it',
    '## Family',
    '## Plan group',
    '## Files it expects to touch',
    '## Earlier work and main',
    '## Earlier attempts',
    '## Debriefs',
    '## Notes about this repo',
  ];
  let at = -1;
  for (const s of order) {
    const i = report.stdout.indexOf(s);
    assert.ok(i > at, `"${s}" missing or out of order`);
    at = i;
  }
});

check('b7e-counterproof is named on the first screen, where a session cutting the report with head still sees it (bc-tnd4y.36)', () => {
  const head = report.stdout.split('\n').slice(0, 5).join('\n');
  assert.match(head, /`b7e-counterproof --dir <worktree> <fixed-path>\.\.\. -- <suite>\.\.\.`/, head);
  // Bare, a worktree session runs the main checkout's copy, which reverts against main and
  // runs main's suites — a false "did not flip" (bc-pbu7q c4, as AFFECTED_LINE for b7e-affected).
  assert.doesNotMatch(report.stdout, /`b7e-counterproof <fixed-path>/, head);
});

check('the first-screen counterproof line names the line-range form, for one fix among two in a file (bc-tnd4y.47)', () => {
  const head = report.stdout.split('\n').slice(0, 5).join('\n');
  assert.match(head, /`<path>:<a>-<b>` reverts only the changes on those lines/, head);
});

check('the bead bare-argument form gives the same report', () => {
  const { status, stdout } = run(['cx-epic.1', '-w', 'ctx-ws', '--out', OUT]);
  assert.equal(status, 0);
  assert.equal(stdout, report.stdout);
});

check('the bead section carries its description and notes, which b7e-orient leaves out', () => {
  assert.match(report.stdout, /Description:\nChange lib\/widget\.js so it does the thing\./);
  assert.match(report.stdout, /Notes:\nA short note on the bead itself\./);
});

check('the dependency arrives with its status, edge type, close reason and text — no second lookup', () => {
  assert.match(report.stdout, /cx-dep \[closed, blocks\] — The dependency/);
  assert.match(report.stdout, /closed: Landed in #12/);
  assert.match(report.stdout, /widgets are blue/);
  assert.doesNotMatch(report.stdout.split('## Depends on')[1].split('##')[0], /cx-epic \[/, 'the parent edge is not a dependency');
});

check('what waits on the bead is listed', () => {
  assert.match(report.stdout, /## What depends on it\n\s+cx-after\s+\[open.*Waits on the bead under test\s+\(blocks\)/);
});

check('the family lists open siblings and only counts the closed', () => {
  assert.match(report.stdout, /1 open sibling, and 1 closed/);
  assert.match(report.stdout, /cx-epic\.2\s+\[open/);
  assert.doesNotMatch(report.stdout, /cx-epic\.3\s+\[/);
});

check('the long CSV comment is written verbatim to a file and summarised, not pasted', () => {
  assert.ok(!report.stdout.includes('2026-01-10,s0,0,0.50'), 'the CSV body must not be in the report');
  const m = report.stdout.match(/written verbatim to (\S+)\)/);
  assert.ok(m, 'names the file');
  assert.equal(fs.readFileSync(m[1], 'utf8'), CSV, 'the file is the comment byte for byte');
  assert.ok(m[1].startsWith(OUT), '--out is honoured');
  assert.match(report.stdout, /reads as a ,-delimited table: 400 rows × 4 columns/);
  assert.match(report.stdout, /header: date,store,units,revenue/);
  assert.match(report.stdout, /dates in it run 2026-01-10 → 2026-09-19/);
  assert.match(report.stdout, /A short comment\./, 'a short comment is still printed whole');
});

check('the files it expects to touch are the paths it names that exist', () => {
  const section = report.stdout.split('## Files it expects to touch')[1].split('\n## ')[0];
  assert.match(section, /Guessed from paths/);
  assert.match(section, /lib\/widget\.js/);
  assert.doesNotMatch(section, /nonexistent/);
});

check('earlier work finds the commit naming the bead, and says pull requests could not be checked', () => {
  const section = report.stdout.split('## Earlier work and main')[1].split('\n## ')[0];
  assert.match(section, /an earlier attempt/);
  assert.match(section, /[Pp]ull requests could not be checked/);
});

const gathered = await gatherAttempts({ workspace: 'ctx-ws', bead: 'cx-epic.1', dir: REPO, configDir });
const wholeDigest = attemptDigest(gathered);
// What the retry's brief is handed (bc-xl7n.395.3): the last attempt is told by
// `outcomeBrief`, so its digest cuts that one to a line. session.js reads its config at
// import, hence the env first.
process.env.BEADCAUSE_CONFIG_DIR = configDir;
const { retryDigest } = await import('../lib/session.js');
const { readOutcomes } = await import('../lib/attemptoutcome.js');
const retryText = retryDigest(gathered, readOutcomes('ctx-ws', 'cx-epic.1', { dir: configDir }).at(-1));
check('earlier attempts: every attempt whole, oldest first — what a retry is told and more', () => {
  const section = report.stdout.split('## Earlier attempts\n')[1].split('\n## ')[0];
  assert.equal(section.trim(), wholeDigest.trim());
  // Every attempt the retry's digest names is here under the same heading; the last one,
  // a line there, is a whole block here because nothing above it tells it.
  const heads = retryText.match(/\*\*Attempt \d+\*\*[^\n]*?ended `[^`]+`(?: · verdict `[^`]+`)?/g) || [];
  assert.equal(heads.length, gathered.length, retryText);
  for (const h of heads) assert.ok(section.includes(h), `missing from b7e-context: ${h}`);
  assert.match(retryText, /Every attempt before the last/);
  assert.ok(section.indexOf('**Attempt 1** — sonnet · ended `timed-out`') < section.indexOf('**Attempt 2** — opus, effort high · ended `refused`'));
  assert.match(section, /gate: no gate run/);
});

check('the debriefs and notes sections are present and honest when empty', () => {
  assert.match(report.stdout, /own earlier run left this note/);
  assert.match(report.stdout, /## Notes about this repo\n.*noted nothing/);
});

check('--json carries the orient facts plus every added section', () => {
  const { status, stdout } = run(['-w', 'ctx-ws', '-b', 'cx-epic.1', '--out', OUT, '--json']);
  assert.equal(status, 0);
  const d = JSON.parse(stdout);
  assert.equal(d.bead.id, 'cx-epic.1');
  assert.equal(d.family.parent, 'cx-epic');
  assert.deepEqual(d.dependsOn.map((x) => x.id), ['cx-dep']);
  assert.deepEqual(d.dependents.map((x) => x.id), ['cx-after']);
  assert.deepEqual(d.surface.files, ['lib/widget.js']);
  assert.equal(d.spilled.length, 1);
  assert.equal(d.spilled[0].table.rows, 400);
});

check('summarize: a prose block is not a table, and tooLong follows SPILL_LINES', () => {
  const prose = 'One line, with a comma.\nAnother line here.\nA third, and a fourth, with two.';
  assert.equal(summarize(prose).table, null);
  assert.equal(summarize(prose).lines, 3);
  assert.equal(tooLong('x\n'.repeat(SPILL_LINES - 1)), false);
  assert.equal(tooLong('x\n'.repeat(SPILL_LINES + 1)), true);
  assert.equal(tooLong('y'.repeat(20000)), true);
});

check('landedLine: bc-xl7n.405 — the b7e-landed verdict is printed, and silence is empty', () => {
  const commits = [{ sha: 'abcdef0123456789', subject: 'bc-x.2: fix it' }];
  assert.match(landedLine({ ok: true, verdict: 'landed', base: 'origin/main', commits }), /ALREADY ON origin\/main — abcdef01 bc-x.2: fix it/);
  assert.match(landedLine({ ok: true, verdict: 'superseded', supersededBy: 'bc-y', supersededLanded: true, base: 'origin/main', commits }), /superseded by bc-y, which is on origin\/main/);
  assert.equal(landedLine({ ok: true, verdict: 'no-evidence', quick: true, id: 'bc-x.1', base: 'origin/main', family: [] }), '');
  const family = [{ sha: 'abcdef0123456789', subject: 'bc-x.7.2: fix it', ids: ['bc-x.7.2'] }];
  assert.match(landedLine({ ok: true, verdict: 'no-evidence', quick: true, id: 'bc-x.7.1', base: 'origin/main', family }), /no commit on origin\/main names bc-x.7.1, but a sibling's did — abcdef01 bc-x.7.2: fix it/);
  // One dot deep the family is the whole epic, so a sibling there says nothing.
  assert.equal(landedLine({ ok: true, verdict: 'no-evidence', quick: true, id: 'bc-x.1', base: 'origin/main', family }), '');
  const un = { ok: true, verdict: 'unlanded', id: 'bc-x.1', base: 'origin/main', branch: 'worktree-x-1', ahead: 2 };
  assert.match(landedLine({ ...un, github: { open: { number: 729 } } }), /branch worktree-x-1 has unlanded work, 2 commits ahead; #729 is open for it/);
  assert.match(landedLine({ ...un, github: { merged: { number: 700 } } }), /GitHub says branch worktree-x-1 merged as #700/);
  assert.doesNotMatch(landedLine({ ...un, github: { merged: { number: 700 } } }), /not on origin/);
  assert.equal(landedLine({ error: 'boom' }), '');
  assert.equal(landedLine(null), '');
});

check('a remote workspace says how to run it, over its ssh alias (bc-ip8t0.86)', () => {
  const r = run(['-w', 'far-ws', '-b', 'fw-1']);
  assert.equal(r.status, 4);
  assert.match(r.stderr, /"far-ws" is a remote workspace served from studio/);
  assert.match(r.stderr, /ssh studio "bash -lc 'b7e-context -w far-ws -b fw-1'"/);
});

check('the work brief names the ssh route only for a remote workspace (bc-ip8t0.86)', () => {
  const bead = { id: 'fw-1', title: 'x' };
  const remote = workPromptFor('far-ws', bead, 1, null, 'me', { remoteSsh: 'studio' });
  assert.match(remote, /remote workspace\.\*\* far-ws's tracker lives on `studio`/);
  assert.match(remote, /ssh studio "bash -lc 'b7e-context -w far-ws -b <bead>'"/);
  assert.doesNotMatch(remote, /zsh -lc/);
  assert.doesNotMatch(workPromptFor('far-ws', bead, 1, null, 'me'), /remote workspace\.\*\*/);
  // The Start block's own commands are the ones a session runs first, so they carry the route too.
  assert.match(remote, /^    ssh studio "bash -lc 'b7e-context -w far-ws -b fw-1'"$/m);
  // Review c5: an ssh login shell starts in $HOME, where bd finds a stray ~/.beads, so the
  // bd lines name the workspace's tracker.
  assert.match(remote, /^    ssh studio "bash -lc 'BEADS_DIR=~\/beads\/far-ws\/\.beads bd update fw-1 --claim'"$/m);
  assert.match(remote, /ssh studio "bash -lc 'BEADS_DIR=~\/beads\/far-ws\/\.beads bd show <bead>'"/);
  const named = workPromptFor('far-ws', bead, 1, null, 'me', { remoteSsh: 'studio', remoteBeadsDir: '~/trackers/far/.beads' });
  assert.match(named, /^    ssh studio "bash -lc 'BEADS_DIR=~\/trackers\/far\/\.beads bd update fw-1 --claim'"$/m);
  assert.match(remote, /--agent=\$BEADCAUSE_AGENT --bead=\$BEADCAUSE_BEAD/);
  // Review c6: the two that read the repo they run in are told to cd into it first.
  assert.match(remote, /`b7e-sessions` and `beadcause-memory` also read the repo[\s\S]*`cd <far-ws's checkout there> &&`/);
  const local = workPromptFor('far-ws', bead, 1, null, 'me');
  assert.match(local, /^    b7e-context -w far-ws -b fw-1$/m);
  assert.match(local, /^    bd update fw-1 --claim$/m);
});

check('remoteSshFor: the alias only for a remote workspace this machine does not serve (bc-ip8t0.86)', () => {
  const remoteWorkspaces = { 'far-ws': { url: 'http://far.example:4318', ssh: 'studio' }, 'bare-ws': { url: 'http://far.example:4318' } };
  assert.equal(remoteSshFor({ workspaces: [{ name: 'ctx-ws' }], remoteWorkspaces }, 'far-ws'), 'studio');
  assert.equal(remoteSshFor({ workspaces: [{ name: 'far-ws' }], remoteWorkspaces }, 'far-ws'), null);
  assert.equal(remoteSshFor({ workspaces: [], remoteWorkspaces }, 'bare-ws'), null);
  assert.equal(remoteSshFor({ workspaces: [{ name: 'ctx-ws' }], remoteWorkspaces }, 'ctx-ws'), null);
});

check('remoteBeadsDirFor: the entry\'s dir, spelled under ~ for the serving host (bc-ip8t0.86 c5)', () => {
  const home = os.homedir();
  const cfgWith = (dir) => ({ workspaces: [], workspaceRoots: ['/nowhere'], remoteWorkspaces: { 'far-ws': { url: 'http://far.example:4318', ssh: 'studio', ...(dir ? { dir } : {}) } } });
  assert.equal(remoteBeadsDirFor(cfgWith('~/beads/far-ws'), 'far-ws'), '~/beads/far-ws/.beads');
  assert.equal(remoteBeadsDirFor(cfgWith(path.join(home, 'x', '.beads')), 'far-ws'), '~/x/.beads');
  assert.equal(remoteBeadsDirFor(cfgWith('/srv/t/.beads'), 'far-ws'), '/srv/t/.beads');
  assert.equal(remoteBeadsDirFor(cfgWith("/srv/it's here"), 'far-ws'), '~/beads/far-ws/.beads');
});

console.log(failures ? `\n${failures} failed\n` : '\nall passed\n');
process.exit(failures ? 1 : 0);
