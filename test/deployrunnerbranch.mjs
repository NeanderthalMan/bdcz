/**
 * A deploy of a checkout left on the wrong branch stops, names the branch, and raises one
 * card (bc-xl7n.335).
 *
 * bc-xl7n.316: beadcause's main checkout sat on a feature branch for two days and every
 * deploy failed as "cannot fast-forward", in the log and nowhere else. The runner half is
 * exercised against real git — the branch is git's answer, and a fake would prove nothing
 * about asking for it — and the card half against a recording tracker, because the dedupe
 * is about which calls are made.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-deploybranch-'));
// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

const { startDeploy, showDeploy } = await import(LIB('deploy.js'));
const { DETACHED, WRONG_BRANCH_LABEL, raiseWrongBranchCard, clearWrongBranchCards, wrongBranchTitle } = await import(
  LIB('deploywrongbranch.js')
);

const git = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });

/** An origin, a seed to push from, and a checkout of it on `main`. */
function repo(name) {
  const origin = path.join(tmp, `${name}.git`);
  const work = path.join(tmp, `${name}-seed`);
  const checkout = path.join(tmp, name);
  git(tmp, ['init', '--bare', '--initial-branch=main', origin]);
  git(tmp, ['clone', '--quiet', origin, work]);
  fs.writeFileSync(path.join(work, 'README.md'), 'one\n');
  git(work, ['add', '-A']);
  git(work, ['commit', '--quiet', '-m', 'first']);
  git(work, ['push', '--quiet', 'origin', 'main']);
  git(tmp, ['clone', '--quiet', origin, checkout]);
  return { origin, work, checkout };
}

function advance(r) {
  fs.writeFileSync(path.join(r.work, 'more.txt'), `${Date.now()}\n`);
  git(r.work, ['add', '-A']);
  git(r.work, ['commit', '--quiet', '-m', 'more']);
  git(r.work, ['push', '--quiet', 'origin', 'main']);
}

const node = (code) => [process.execPath, '-e', code];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settled(id, ms = 30000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const rec = showDeploy(id);
    if (rec && !['queued', 'pulling', 'building', 'deploying'].includes(rec.status)) return rec;
    await sleep(100);
  }
  throw new Error(`deploy ${id} never settled (stuck at ${showDeploy(id)?.status})`);
}

const config = (deploys, dirs) => ({
  workspaces: Object.keys(dirs).map((name) => ({ name, dir: path.join(tmp, 'beads', name, '.beads') })),
  sessionDirs: dirs,
  pr: { base: 'main' },
  deploys,
});

/** What lib/bd.js does with a name string: it refuses. */
function needObject(ws, cmd) {
  if (!ws || typeof ws !== 'object' || !ws.dir) throw new Error(`${cmd}: needs the workspace object {name, dir}, got ${JSON.stringify(ws)}`);
}

/** A tracker that keeps its beads in memory and remembers every write. */
function fakeBd() {
  const beads = new Map();
  let n = 0;
  return {
    beads,
    created: [],
    closed: [],
    async listLabel(ws, label) {
      needObject(ws, 'bd list --label');
      return [...beads.values()].filter((b) => b.ws === ws && b.status === 'open' && b.labels.includes(label));
    },
    async create(ws, fields) {
      needObject(ws, 'bd create');
      const id = `t-${++n}`;
      beads.set(id, { id, ws, status: 'open', ...fields });
      this.created.push(id);
      return id;
    },
    async close(ws, id) {
      needObject(ws, 'bd close');
      const b = beads.get(id);
      if (b) b.status = 'closed';
      this.closed.push(id);
    },
  };
}
/** The workspace object bd takes; the record only carries its name. */
const WS = { name: 'beadcause', dir: '/home/x/.beads' };
/**
 * What the daemon hands over: its whole configured list (`cfg.workspaces`), not the one
 * object. The record's is looked up by name inside lib/deploywrongbranch.js, so another
 * workspace sits first here — a lookup that took the first, or none, files nothing.
 */
const WORKSPACES = [{ name: 'sorrel', dir: '/home/x/sorrel/.beads' }, WS];
const noHome = async () => ({ parent: '' });

let ran = 0;
let failures = 0;
async function check(what, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  \x1b[32m✓\x1b[0m ${what}`);
  } catch (err) {
    failures += 1;
    console.error(`  \x1b[31m✗\x1b[0m ${what}\n    ${err.message}`);
  }
}

/* ------------------------------------------------------------------ runner */

console.log('\nthe runner');

await check('on the base branch, the check passes and the deploy fast-forwards and runs', async () => {
  const r = repo('onbase');
  advance(r);
  const marker = path.join(tmp, 'onbase-ran');
  const cfg = config({ onbase: { command: node(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`), graceMs: 0 } }, { onbase: r.checkout });
  const rec = await settled(startDeploy(cfg, 'onbase', {}).id);
  assert.equal(rec.status, 'ok', rec.error);
  assert.equal(rec.wrongBranch, undefined);
  assert.ok(fs.existsSync(marker), 'the deploy command never ran');
  assert.ok(rec.steps.some((s) => s.name === 'git symbolic-ref'), 'the branch was never asked for');
});

await check('on another branch, nothing is merged or run, and the failure names the branch', async () => {
  const r = repo('offbase');
  advance(r);
  // A branch with nothing of its own: it *could* fast-forward, which is exactly why the
  // branch has to be checked rather than left to the merge to refuse.
  git(r.checkout, ['checkout', '--quiet', '-b', 'bc-xl7n.308-feature']);
  const before = git(r.checkout, ['rev-parse', 'HEAD']).trim();
  const marker = path.join(tmp, 'offbase-ran');
  const cfg = config({ offbase: { command: node(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`), graceMs: 0 } }, { offbase: r.checkout });
  const rec = await settled(startDeploy(cfg, 'offbase', {}).id);
  assert.equal(rec.status, 'failed');
  assert.equal(rec.wrongBranch, 'bc-xl7n.308-feature');
  assert.match(rec.error, /checked out on branch bc-xl7n\.308-feature, not main/);
  assert.match(rec.error, /checkout main/);
  assert.equal(git(r.checkout, ['rev-parse', 'HEAD']).trim(), before, 'the branch was moved');
  assert.ok(!fs.existsSync(marker), 'the deploy command ran anyway');
  assert.ok(!rec.steps.some((s) => s.name === 'git merge --ff-only'), 'a merge was attempted');
});

await check('a detached HEAD is not the base either', async () => {
  const r = repo('detached');
  git(r.checkout, ['checkout', '--quiet', '--detach']);
  const cfg = config({ detached: { command: node('0'), graceMs: 0 } }, { detached: r.checkout });
  const rec = await settled(startDeploy(cfg, 'detached', {}).id);
  assert.equal(rec.status, 'failed');
  assert.equal(rec.wrongBranch, DETACHED);
  assert.match(rec.error, /detached HEAD, not main/);
});

/* -------------------------------------------------------------------- card */

console.log('\nthe card');

const wrong = (branch, extra = {}) => ({
  id: `d-${branch}`,
  workspace: 'beadcause',
  dir: '/home/x/beadcause',
  base: 'main',
  status: 'failed',
  wrongBranch: branch,
  plan: { pull: true },
  ...extra,
});

await check('a wrong-branch record files one human card naming the branch and the checkout', async () => {
  const bd = fakeBd();
  const out = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'filed');
  const card = bd.beads.get(out.card);
  assert.ok(card.labels.includes('human') && card.labels.includes(WRONG_BRANCH_LABEL));
  assert.match(card.title, /feat-a/);
  assert.match(card.title, /\/home\/x\/beadcause/);
  assert.match(card.body, /git -C \/home\/x\/beadcause checkout main/);
  assert.match(card.body, /```decision/);
});

await check('the same branch again is held, not filed twice; another branch gets its own card', async () => {
  const bd = fakeBd();
  const first = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  const again = await raiseWrongBranchCard(bd, wrong('feat-a', { id: 'd-2' }), { homeIn: noHome, workspaces: WORKSPACES });
  assert.deepEqual(again, { action: 'held', card: first.card });
  const other = await raiseWrongBranchCard(bd, wrong('feat-b'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(other.action, 'filed');
  assert.equal(bd.created.length, 2);
});

await check('a record that is not about the branch files nothing', async () => {
  const bd = fakeBd();
  const out = await raiseWrongBranchCard(bd, { ...wrong(''), wrongBranch: undefined }, { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'skipped');
  assert.equal(bd.created.length, 0);
});

await check('a deploy of the same checkout that went through closes its cards, and only its own', async () => {
  const bd = fakeBd();
  const mine = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  const theirs = await raiseWrongBranchCard(bd, wrong('feat-a', { dir: '/home/x/other' }), { homeIn: noHome, workspaces: WORKSPACES });
  // `pull: false` never checked the branch, so it says nothing about it.
  assert.deepEqual(await clearWrongBranchCards(bd, { ...wrong(''), status: 'ok', plan: { pull: false } }, WORKSPACES), []);
  const closed = await clearWrongBranchCards(bd, { ...wrong(''), wrongBranch: undefined, status: 'ok' }, WORKSPACES);
  assert.deepEqual(closed, [mine.card]);
  assert.equal(bd.beads.get(theirs.card).status, 'open');
  // And once it is closed, a later slip onto the same branch files afresh.
  const later = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(later.action, 'filed');
});

await check("the card is filed in the record's own workspace, looked up by name among the configured ones", async () => {
  const bd = fakeBd();
  const out = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'filed', out.why);
  assert.equal(bd.beads.get(out.card).ws, WS, 'filed in some other workspace than the record names');
  const closed = await clearWrongBranchCards(bd, { ...wrong(''), wrongBranch: undefined, status: 'ok' }, WORKSPACES);
  assert.deepEqual(closed, [out.card]);
});

await check('a record naming no configured workspace files and closes nothing, and says why', async () => {
  const bd = fakeBd();
  const stray = wrong('feat-a', { workspace: 'nowhere' });
  const out = await raiseWrongBranchCard(bd, stray, { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'failed');
  assert.match(out.why, /no configured workspace named "nowhere"/);
  assert.equal(bd.created.length, 0);
  // Nor with the list missing altogether, which is what dropping it at the call site would do.
  assert.equal((await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome })).action, 'failed');
  assert.deepEqual(await clearWrongBranchCards(bd, { ...wrong(''), status: 'ok' }), []);
});

await check("the daemon hands both calls its configured workspaces (lib/poller.js settleDeploys)", () => {
  // The lookup is tested above; what is left at the call site is passing the list at all.
  // Dropping it there is how the card stopped filing in bc-xl7n.368, with every suite green.
  const src = fs.readFileSync(path.join(HERE, '..', 'lib', 'poller.js'), 'utf8');
  assert.match(src, /raiseWrongBranchCard\(app\.bd, rec, \{ workspaces: cfg\.workspaces \}\)/, 'raiseWrongBranchCard is not given cfg.workspaces');
  assert.match(src, /clearWrongBranchCards\(app\.bd, rec, cfg\.workspaces\)/, 'clearWrongBranchCards is not given cfg.workspaces');
});

await check('the title is fixed per checkout and branch', () => {
  assert.equal(wrongBranchTitle(wrong('feat-a')), wrongBranchTitle(wrong('feat-a', { id: 'other' })));
  assert.notEqual(wrongBranchTitle(wrong('feat-a')), wrongBranchTitle(wrong('feat-b')));
});

await check('a tracker that throws costs nothing but the card', async () => {
  const bd = { listLabel: async () => [], create: async () => { throw new Error('dolt lock'); } };
  const out = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'failed');
  assert.match(out.why, /dolt lock/);
});

await check('a dedupe read that throws files nothing: no blind second card while the first may be open', async () => {
  const bd = fakeBd();
  bd.listLabel = async () => { throw new Error('dolt lock'); };
  let created = 0;
  const create = bd.create.bind(bd);
  bd.create = async (...a) => { created++; return create(...a); };
  const out = await raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES });
  assert.equal(out.action, 'failed');
  assert.equal(out.card, null);
  assert.match(out.why, /dolt lock/);
  assert.equal(created, 0);
});

await check('two raises for the same branch started together file one card, not two', async () => {
  const bd = fakeBd();
  // Make the dedupe read slow, answering with what was open when it started, so both
  // calls would see no card before either creates one.
  const list = bd.listLabel.bind(bd);
  bd.listLabel = async (...a) => {
    const seen = await list(...a);
    await new Promise((r) => setTimeout(r, 20));
    return seen;
  };
  const [a, b] = await Promise.all([
    raiseWrongBranchCard(bd, wrong('feat-a'), { homeIn: noHome, workspaces: WORKSPACES }),
    raiseWrongBranchCard(bd, wrong('feat-a', { id: 'd-2' }), { homeIn: noHome, workspaces: WORKSPACES }),
  ]);
  assert.equal(bd.created.length, 1);
  assert.equal(a.action, 'filed');
  assert.deepEqual(b, { action: 'held', card: a.card });
  // Another branch in the same sweep is not held behind it.
  const [c, d] = await Promise.all([
    raiseWrongBranchCard(bd, wrong('feat-b'), { homeIn: noHome, workspaces: WORKSPACES }),
    raiseWrongBranchCard(bd, wrong('feat-c'), { homeIn: noHome, workspaces: WORKSPACES }),
  ]);
  assert.equal(c.action, 'filed');
  assert.equal(d.action, 'filed');
  assert.equal(bd.created.length, 3);
});

await cleanupTmp(tmp);
console.log(`\n${ran - failures}/${ran} passed`);
process.exit(failures ? 1 : 0);
