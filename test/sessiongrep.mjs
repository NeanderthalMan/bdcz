#!/usr/bin/env node
/**
 * `b7e-sessions <bead>` / `b7e-sessions grep <words>` — lexical search over the session
 * archive (lib/sessiongrep.js, bc-ll2ic.1).
 *
 *     node test/sessiongrep.mjs
 *
 * Builds a throwaway repo whose `refs/beadcause/sessions/*` mimic the archive — one chained
 * commit per attempt, tree = meta.json + session.log [+ memory.md] — then asks the real
 * command the questions bc-ll2ic measured: a bead whose earlier attempt was unfinished
 * (outcome, branch, commits), a bead whose sibling delivered a pull request, a word search
 * where the bead id outranks prose, `--before` hiding a later run, and a plain statement of
 * which archive was read.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeTreeSync } from './helpers/tmp.mjs';
import { exactIdPattern } from '../lib/sessiongrep.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'b7e-sessions');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-sessiongrep-'));
process.on('exit', () => removeTreeSync(tmp));

// The archive the helpers below write to and search; later sections point it at a fresh repo.
let repo;
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const run1 = (args, extra = {}, input = undefined) => execFileSync('git', args, { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', input });
function freshArchive(name) {
  repo = path.join(tmp, name);
  fs.mkdirSync(repo);
  run1(['init', '-q', '--bare']);
}
freshArchive('archive');

/**
 * Write one archived session: a commit on refs/beadcause/sessions/<bead>, dated `at`.
 * `missingMemory` names a memory.md blob that is not in the repo, which `git grep` cannot read.
 */
function archive(bead, at, meta, { log = '', memory = null, missingMemory = false } = {}) {
  const blob = (text) => run1(['hash-object', '-w', '--stdin'], {}, text).trim();
  const rows = [`100644 blob ${blob(JSON.stringify({ bead, workspace: 'beadcause', ...meta }))}\tmeta.json`, `100644 blob ${blob(log)}\tsession.log`];
  if (memory) rows.push(`100644 blob ${blob(memory)}\tmemory.md`);
  if (missingMemory) rows.push(`100644 blob ${'1'.repeat(40)}\tmemory.md`);
  const tree = run1(['mktree', ...(missingMemory ? ['--missing'] : [])], {}, rows.join('\n') + '\n').trim();
  const ref = `refs/beadcause/sessions/${bead}`;
  let parent = null;
  try {
    parent = run1(['rev-parse', '-q', '--verify', ref]).trim();
  } catch {
    parent = null;
  }
  const date = new Date(at).toISOString();
  const c = run1(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `beadcause/${bead} · ${meta.outcome}`], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }).trim();
  run1(['update-ref', ref, c]);
}

const T = (s) => Date.parse(s);
archive('bc-zz1.1', T('2026-08-18T15:57:00Z'), { title: 'first attempt', outcome: 'unfinished', branch: 'worktree-plan-zz11', commits: ['aaaaaaaa1111', 'bbbbbbbb2222'] }, { log: 'worked bc-zz1.1 on a branch\nnever pushed\n' });
archive('bc-zz1.1', T('2026-08-18T17:30:00Z'), { title: 'second attempt', outcome: 'done', branch: 'worktree-plan-zz11', commits: ['cccccccc3333'] }, { log: 'redid bc-zz1.1\n', memory: 'worker · attempt two\n' });
archive('bc-zz1.2', T('2026-08-17T10:00:00Z'), { title: 'a sibling', outcome: 'delivered', branch: 'worktree-sib-zz12', commits: ['dddddddd4444'] }, {
  log: 'queued #408 https://github.com/o/r/pull/408 bc-kfin\nremote: https://github.com/o/r/pull/new/branch\n',
  memory: 'worker · the diagnosis is in lib/sync.js — physical not logical storage differs\n',
});
// Its debrief mentions another pull request in passing; the one deliver.js printed is #99 (bc-ll2ic.2.6).
archive('bc-zz1.3', T('2026-08-17T10:30:00Z'), { title: 'a third sibling', outcome: 'delivered', branch: 'worktree-sib-zz13', commits: [] }, {
  log: 'queued #99 https://github.com/o/r/pull/99 bc-kfim\n',
  memory: 'worker · same trap as PR #12 hit last week\n',
});
archive('bc-zz1.10', T('2026-08-17T11:00:00Z'), { title: 'a tenth sibling', outcome: 'done', branch: null, commits: [] }, { log: 'unrelated\n' });
archive('bc-qq9', T('2026-08-16T09:00:00Z'), { title: 'a stranger', outcome: 'done', branch: 'worktree-q', commits: [] }, { log: 'talks about bc-zz1.1 in passing and about storage physical\n' });

const run = (...args) => {
  const r = spawnSync(process.execPath, [BIN, ...args, '--from', repo], { encoding: 'utf8', env: { ...process.env, XDG_CACHE_HOME: path.join(tmp, 'cache') } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

// A bead: its earlier unfinished attempt, branch, both commits — and the sibling's PR.
const asOf = run('bc-zz1.1', '--before', '2026-08-18T16:32:00Z');
assert.match(asOf, /archive searched: .* 5 refs/);
assert.match(asOf, /bc-zz1\.1 · unfinished/);
assert.match(asOf, /branch:\s+worktree-plan-zz11/);
assert.match(asOf, /commits: 2 — aaaaaaaa bbbbbbbb/);
assert.doesNotMatch(asOf, /second attempt|attempt 2/, '--before hides the run written after it');
assert.match(asOf, /bc-zz1\.2 \(sibling\) · delivered/);
assert.match(asOf, /PR:\s+#408 https:\/\/github\.com\/o\/r\/pull\/408/, 'the pull request, not the pull/new hint');
assert.match(asOf, /memory:\s+worker · the diagnosis is in lib\/sync\.js/);
assert.doesNotMatch(asOf, /bc-qq9/, 'an unrelated bead is not family');
assert.match(asOf, /Only this machine's archive was searched|archive searched/);

// `bc-zz1.10` is a sibling, never confused with `bc-zz1.1`.
const now = run('bc-zz1.1');
assert.match(now, /attempt 1 of 2 · unfinished/);
assert.match(now, /attempt 2 of 2 · done/);
assert.match(now, /bc-zz1\.10 \(sibling\)/);

// Words: the bead's own session ranks above family, above a stranger naming it, above prose.
const grep = run('grep', 'physical', 'bc-zz1.1');
const heads = grep.split('\n').filter((l) => l.startsWith('['));
assert.match(heads[0], /^\[bead\] bc-zz1\.1/);
assert.ok(heads.some((l) => /^\[family\] bc-zz1\.2/.test(l)), heads.join('\n'));
assert.ok(heads.findIndex((l) => /^\[mentions id\] bc-qq9/.test(l)) > heads.findIndex((l) => /^\[family\]/.test(l)));
assert.match(run('grep', 'physical', '--before', '2026-08-16T08:00:00Z'), /nothing in this archive matches/, 'sessions written after --before are hidden');
assert.match(run('grep', 'physical'), /\[words\] bc-qq9/);
assert.match(run('grep', 'nothingmatchesthis'), /nothing in this archive matches/);

// The explicit `grep` verb searches text even for one bead-shaped word (bc-ll2ic.2.1):
// `grep bc-zz1.1` lists matching lines, not the bead's attempts and family.
const grepId = run('grep', 'bc-zz1.1');
assert.doesNotMatch(grepId, /attempt \d+ of \d+|\(sibling\)/, 'grep never falls into the bead lookup');
assert.match(grepId, /^\[bead\] bc-zz1\.1/m);
assert.match(grepId, /^\[mentions id\] bc-qq9/m, 'a stranger naming the id is a text hit');
assert.match(run('grep', 'stuck-sync'), /nothing in this archive matches: stuck-sync/, 'a hyphenated word is searched as text');

// Not in the archive at all: said plainly, not an empty page.
assert.match(run('bc-nope1'), /no archived session of bc-nope1/);

// The PR a session delivered is the URL in its log, not a "PR #N" its debrief mentions (bc-ll2ic.2.6).
assert.match(now, /bc-zz1\.3 \(sibling\)[^]*?PR:\s+#99 https:\/\/github\.com\/o\/r\/pull\/99/);
assert.doesNotMatch(now, /PR:\s+#12/);
assert.match(run('grep', 'trap'), /\[words\] bc-zz1\.3 .* PR #99/);

// A --from archive's "read it" line names that repo, and the line works as printed (bc-ll2ic.2.4).
const readIt = now.match(/read it: (git -C \S+ cat-file -p [0-9a-f]+:session\.log)/);
assert.ok(readIt, `read-it line names the --from repo:\n${now}`);
assert.ok(readIt[1].includes(repo));
const [, , dirArg, ...rest] = readIt[1].split(' ');
assert.match(execFileSync('git', ['-C', dirArg, ...rest], { cwd: tmp, encoding: 'utf8' }), /bc-zz1\.1/);

// Bead mode is bounded (bc-ll2ic.2.5): the bead's own attempts always show, siblings only
// up to --limit, newest first, and the rest are counted.
freshArchive('wide');
archive('bc-ww5.1', T('2026-08-10T10:00:00Z'), { title: 'self one', outcome: 'unfinished', commits: [] });
archive('bc-ww5.1', T('2026-08-11T10:00:00Z'), { title: 'self two', outcome: 'unfinished', commits: [] });
for (let n = 2; n <= 7; n++) archive(`bc-ww5.${n}`, T(`2026-08-0${n}T10:00:00Z`), { title: `sibling ${n}`, outcome: 'done', commits: [] });
const wide = run('bc-ww5.1', '--limit', '2');
assert.match(wide, /attempt 1 of 2/);
assert.match(wide, /attempt 2 of 2/);
assert.deepEqual(wide.match(/bc-ww5\.\d \(sibling\)/g), ['bc-ww5.6 (sibling)', 'bc-ww5.7 (sibling)'], 'the two newest siblings');
assert.match(wide, /… 4 older sibling or child sessions not shown \(raise --limit\)/);
assert.doesNotMatch(run('bc-ww5.1'), /not shown/, 'under the default limit nothing is dropped');

// A git grep that cannot read part of the archive says so; it does not pass for "no hits" (bc-ll2ic.2.3).
freshArchive('broken');
archive('bc-bb1', T('2026-08-10T10:00:00Z'), { title: 'unreadable memory', outcome: 'done', commits: [] }, { log: 'plain\n', missingMemory: true });
const broken = run('grep', 'nothingmatchesthis');
assert.match(broken, /! git grep failed on 1 batch \(1 sessions\), so results may be missing: .*unable to read/);
assert.match(broken, /nothing in this archive matches/);

// The exact-id pattern, through the same `git grep -E -i` the search runs (bc-ll2ic.2.2):
// a session naming only a child, a grandchild or a longer sibling is not a hit for the id.
const exactHits = (id, lines) => {
  fs.writeFileSync(path.join(tmp, 'exact.txt'), lines.join('\n') + '\n');
  const r = spawnSync('git', ['grep', '--no-index', '-h', '-I', '-i', '-E', '-e', exactIdPattern(id), '--', 'exact.txt'], { cwd: tmp, encoding: 'utf8' });
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  return r.stdout.split('\n').filter(Boolean);
};
assert.deepEqual(exactHits('bc-zjab', ['see bc-zjab.10 only', 'and bc-zjab.1.3', 'or bc-zjabx', 'xbc-zjab', 'bc-zjab-2']), [], 'a child, grandchild or longer id is not the id');
const plain = ['bc-zjab', 'worked bc-zjab today', 'closed bc-zjab.', 'done (bc-zjab), then', 'BC-ZJAB: shouty', 'bc-zjab. next'];
assert.deepEqual(exactHits('bc-zjab', plain), plain, 'the id itself — at a line end, before a sentence-ending period or punctuation — is a hit');
assert.deepEqual(exactHits('bc-zjab.1', ['bc-zjab.12', 'bc-zjab.1.2', 'bc-zjab.1, then', 'end bc-zjab.1.']), ['bc-zjab.1, then', 'end bc-zjab.1.'], 'bc-zjab.1 is not bc-zjab.12 or its own child');

const help = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
assert.match(help.stdout, /Archive search/);
console.log('sessiongrep: ok');
