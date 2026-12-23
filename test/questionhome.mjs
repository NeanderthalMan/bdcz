#!/usr/bin/env node
/**
 * Every `human` bead sits under an effort — bc-or3e3.
 *
 * The Inbox groups a question under an effort only through its parent (`rowEpics` in
 * lib/server.js), so a question filed loose fell into "No effort": 88 of 96 in the cl-
 * graph on 2026-11-24. This holds the pieces that stop it, each by itself:
 *
 *   1. the rule — `questionHome` / `effortOver` / `effortFor` in lib/homing.js, over an
 *      index, no tracker;
 *   2. the daemon's doors — `Bd.create`, `Bd.update` and `Bd.addLabel` home a question
 *      the caller did not place, with `graph`/`json`/`run`/`adopt` stubbed on an instance;
 *   3. the CLIs' door — `questionHomeSync` over a `run` that answers one `bd export`.
 *
 * Against the real bd (the refusal the parks rule exists for, and bin/ask.js end to end):
 * test/questionhomereal.mjs. The shell guard: test/bashguard.mjs. The Inbox heading:
 * test/epicgroups.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (f) => path.join(HERE, '..', 'lib', f);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-questionhome-'));
// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { questionHome, questionHomeSync, effortOver, effortFor, NO_EFFORT_HELP } = await import(LIB('homing.js'));
const { indexFrom, PARENT_EDGE } = await import(LIB('ancestry.js'));
const { Bd, depIds } = await import(LIB('bd.js'));
const { EFFORT_LABEL } = await import(LIB('effort.js'));
const { RED_BASE_LABEL } = await import(LIB('redbase.js'));
const { CONTAINER } = await import(LIB('container.js'));

let failures = 0;
let ran = 0;
const check = async (name, fn) => {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
};

const row = (id, extra = {}) =>
  JSON.stringify({ id, title: `bead ${id}`, status: 'open', priority: 2, issue_type: 'task', labels: [], dependencies: [], ...extra });
const under = (child, parent) => ({ issue_id: child, depends_on_id: parent, type: PARENT_EDGE });
// `bd dep add <blocked> <blocker>` is a row on the blocked bead pointing at its blocker.
const blocks = (blocker, blocked) => ({ issue_id: blocked, depends_on_id: blocker, type: 'blocks' });
const link = (a, b, type = 'discovered-from') => ({ issue_id: a, depends_on_id: b, type });

/**
 * Two epics with work under them, a `/bdcz` effort (a P2 task with the `effort` label),
 * a nested epic, a top-level epic with no parent, a red-base hold, a closed epic, and
 * the loose questions every branch of the rule is asked about.
 */
const INDEX = indexFrom(
  [
    row('zz-alpha', { issue_type: 'epic', priority: 1 }),
    row('zz-alpha.1', { dependencies: [under('zz-alpha.1', 'zz-alpha')] }),
    row('zz-alpha.sub', { issue_type: 'epic', dependencies: [under('zz-alpha.sub', 'zz-alpha')] }),
    row('zz-alpha.sub.1', { dependencies: [under('zz-alpha.sub.1', 'zz-alpha.sub')] }),
    row('zz-beta', { issue_type: 'epic' }),
    row('zz-beta.1', { dependencies: [under('zz-beta.1', 'zz-beta')] }),
    row('zz-bdcz', { labels: [EFFORT_LABEL, 'owner:adam'] }),
    row('zz-bdcz.1', { dependencies: [under('zz-bdcz.1', 'zz-bdcz')] }),
    row('zz-task-top'),
    row('zz-hold', { priority: 0, labels: [RED_BASE_LABEL] }),
    row('zz-shut', { issue_type: 'epic', status: 'closed' }),
    row('zz-shut.1', { dependencies: [under('zz-shut.1', 'zz-shut')] }),
    // Loose questions, by what they are linked to.
    row('zz-q-one', { labels: ['human'], dependencies: [link('zz-q-one', 'zz-alpha.1')] }),
    row('zz-q-two', { labels: ['human'], dependencies: [link('zz-q-two', 'zz-alpha.1'), link('zz-q-two', 'zz-beta.1', 'related')] }),
    row('zz-q-parks-epic', { labels: ['human'] }),
    row('zz-q-parks-sub', { labels: ['human'] }),
    row('zz-q-none', { labels: ['human'] }),
    row('zz-q-parented', { labels: ['human'], dependencies: [under('zz-q-parented', 'zz-beta')] }),
    // A container shelf (the unsorted backlog, bc-xl7n) with a bead on it, and a loose
    // question linked to that bead (bc-gjuje.7, finding c1).
    row('zz-shelf', { issue_type: 'epic', priority: 0, labels: [CONTAINER] }),
    row('zz-shelf.1', { dependencies: [under('zz-shelf.1', 'zz-shelf')] }),
    row('zz-q-shelved', { labels: ['human'], dependencies: [link('zz-q-shelved', 'zz-shelf.1')] }),
    // The edges a park writes live on the parked bead.
    row('zz-beta-parked', {
      issue_type: 'epic',
      dependencies: [blocks('zz-q-parks-epic', 'zz-beta-parked')],
    }),
    row('zz-sub-parked', {
      issue_type: 'epic',
      dependencies: [under('zz-sub-parked', 'zz-alpha'), blocks('zz-q-parks-sub', 'zz-sub-parked')],
    }),
  ].join('\n')
);

console.log('\nevery question sits under an effort — bc-or3e3\n');

/* ------------------------------------------------------------------ 1. the rule */

await check('the effort of a bead is the top of its family, when that top is an effort', () => {
  assert.equal(effortOver(INDEX, 'zz-alpha.1'), 'zz-alpha');
  // Changed by bc-gjuje.1: this was 'zz-alpha.sub', the nearest epic. Only a top-level
  // bead is an effort (lib/effort.js), so an inner epic is part of its parent's effort.
  assert.equal(effortOver(INDEX, 'zz-alpha.sub.1'), 'zz-alpha', 'bc-gjuje.1: only a top-level bead is an effort, so a nested epic is not one and the question goes to the top');
  assert.equal(effortOver(INDEX, 'zz-alpha'), 'zz-alpha', 'an epic is its own effort');
});

await check('a /bdcz effort counts though it is a P2 task — lib/efforts.js, not isRoot', () => {
  assert.equal(effortOver(INDEX, 'zz-bdcz.1'), 'zz-bdcz', 'the top of a family with children');
  assert.equal(effortOver(INDEX, 'zz-bdcz'), 'zz-bdcz', 'the effort label makes the bead its own effort');
  assert.equal(EFFORT_LABEL, 'effort', 'lib/homing.js carries the literal; a rename must fail here');
});

await check('nothing is an effort that is not one — a lone task, a hold, a closed epic', () => {
  assert.equal(effortOver(INDEX, 'zz-task-top'), null, 'a childless top-level task is one bead');
  assert.equal(effortOver(INDEX, 'zz-hold'), null, 'a red-base hold adopts nothing (bc-beleq.2)');
  assert.equal(effortOver(INDEX, 'zz-shut.1'), null, 'a closed effort is no home');
});

await check('a named subject decides: the question goes under the effort of what it is about', () => {
  assert.deepEqual(questionHome(INDEX, { about: ['zz-alpha.1'] }).parent, 'zz-alpha');
  assert.deepEqual(questionHome(INDEX, { about: ['zz-alpha'] }).parent, 'zz-alpha', 'about an epic: under it');
});

await check('a parked bead is never its own question’s parent — bd refuses an epic blocked by its child', () => {
  assert.equal(questionHome(INDEX, { parks: ['zz-alpha.sub'] }).parent, 'zz-alpha', 'one step up');
  // Changed by bc-gjuje.1: was 'zz-alpha.sub', the task's nearest epic.
  assert.equal(questionHome(INDEX, { parks: ['zz-alpha.sub.1'] }).parent, 'zz-alpha', 'a task: its effort');
  assert.equal(questionHome(INDEX, { parks: ['zz-alpha'] }).parent, '', 'a top-level epic has no legal home');
});

await check('mentions home a question only when they all come to one effort', () => {
  assert.equal(questionHome(INDEX, { mentions: ['zz-alpha.1', 'zz-alpha'] }).parent, 'zz-alpha');
  const two = questionHome(INDEX, { mentions: ['zz-alpha.1', 'zz-beta.1'] });
  assert.equal(two.parent, '', 'two efforts is a guess, and a wrong home reads as decided');
  assert.deepEqual(two.candidates.sort(), ['zz-alpha', 'zz-beta']);
  assert.equal(questionHome(INDEX, { mentions: ['zz-nope'] }).parent, '', 'a bead not in the graph is nothing');
});

await check('an existing question is homed by its own links, when they agree', () => {
  assert.equal(questionHome(INDEX, { id: 'zz-q-one' }).parent, 'zz-alpha');
  assert.equal(questionHome(INDEX, { id: 'zz-q-two' }).parent, '', 'linked into two efforts');
  assert.equal(questionHome(INDEX, { id: 'zz-q-none' }).parent, '');
  // A filing may not put it under the epic it parks; this is a write, so it does not.
  assert.equal(questionHome(INDEX, { id: 'zz-q-parks-epic' }).parent, '');
  assert.equal(questionHome(INDEX, { id: 'zz-q-parks-sub' }).parent, 'zz-alpha', 'above the parked sub-epic');
});

await check('the Inbox groups by parent first, then by links — and only a real orphan is unhomed', () => {
  assert.equal(effortFor(INDEX, 'zz-q-parented'), 'zz-beta');
  assert.equal(effortFor(INDEX, 'zz-alpha.sub.1'), 'zz-alpha', 'the top of the tree, as rowEpics always did');
  assert.equal(effortFor(INDEX, 'zz-q-one'), 'zz-alpha', 'a loose question linked one way');
  assert.equal(effortFor(INDEX, 'zz-q-parks-epic'), 'zz-beta-parked', 'grouping writes nothing, so beside the epic it parks');
  assert.equal(effortFor(INDEX, 'zz-q-parks-sub'), 'zz-alpha', 'and to the top of that tree');
  assert.equal(effortFor(INDEX, 'zz-q-two'), null, 'ambiguous: unhomed, said out loud');
  assert.equal(effortFor(INDEX, 'zz-q-none'), null);
  assert.equal(effortFor(INDEX, 'zz-bdcz'), 'zz-bdcz', 'an effort asking its own question is its own group');
  assert.equal(effortFor(INDEX, 'zz-missing'), null);
});

await check('a loose question about a bead on a shelf groups with the shelf, as the bead does — bc-gjuje.7 c1', () => {
  assert.equal(effortFor(INDEX, 'zz-shelf.1'), 'zz-shelf', 'the bead itself: the top of its family');
  assert.equal(effortFor(INDEX, 'zz-q-shelved'), 'zz-shelf', 'the question about it: beside it, not unhomed');
  assert.equal(questionHome(INDEX, { about: ['zz-shelf.1'], readOnly: true }).parent, 'zz-shelf');
  assert.equal(questionHome(INDEX, { about: ['zz-shelf.1'] }).parent, '', 'a filing never writes a question under a shelf');
  assert.equal(questionHome(INDEX, { id: 'zz-q-shelved' }).parent, '');
  assert.equal(effortFor(INDEX, 'zz-shut.1'), 'zz-shut', 'a closed head groups its family too');
  assert.equal(questionHome(INDEX, { about: ['zz-task-top'], readOnly: true }).parent, '', 'a lone bead is no group of its own');
});

await check('create’s deps split into what the card is about and what it parks', () => {
  assert.deepEqual(depIds(['discovered-from:zz-a', 'blocks:zz-b', 'zz-c', 'related:zz-d'], { blocking: false }), [
    'zz-a',
    'zz-c',
    'zz-d',
  ]);
  assert.deepEqual(depIds(['discovered-from:zz-a', 'blocks:zz-b'], { blocking: true }), ['zz-b']);
  assert.deepEqual(depIds(undefined), []);
});

/* ------------------------------------------------------------ 2. the daemon's doors */

/** A real `Bd` with the four seams it reaches the tracker through replaced. */
function fakeBd(index = INDEX) {
  const bd = new Bd({ bin: '/nonexistent/bd', actor: 'beadcause-test' });
  const seen = { creates: [], runs: [], adopts: [], graphs: 0 };
  bd.graph = async () => {
    seen.graphs += 1;
    return index;
  };
  bd.liveTitles = async () => [];
  bd.json = async (_ws, args) => {
    if (args[0] === 'create') {
      seen.creates.push(args);
      return { id: 'zz-new' };
    }
    return [];
  };
  bd.run = async (_ws, args) => {
    seen.runs.push(args);
    return '';
  };
  bd.relateMentions = async () => {};
  bd.adopt = async (_ws, id, parent) => {
    seen.adopts.push([id, parent]);
  };
  return { bd, seen };
}
const WS = { name: 'zz', dir: path.join(tmp, 'zz', '.beads') };
const parentOf = (args) => (args.includes('--parent') ? args[args.indexOf('--parent') + 1] : '');

await check('Bd.create files a question about a bead under that bead’s effort', async () => {
  const { bd, seen } = fakeBd();
  await bd.create(WS, { title: 'Ship it?', about: ['zz-alpha.sub.1'] });
  // Changed by bc-gjuje.1: was 'zz-alpha.sub'. bc-gjuje.1: only a top-level bead is an effort, so a nested epic is not one and the question goes to the top.
  assert.equal(parentOf(seen.creates[0]), 'zz-alpha');
  assert.ok(seen.creates[0].includes('--no-inherit-labels'), 'and it is born carrying only its own labels');
});

await check('Bd.create: a blocks dep is a park, a discovered-from dep is a subject', async () => {
  const a = fakeBd();
  await a.bd.create(WS, { title: 'q', deps: ['blocks:zz-alpha.sub'] });
  assert.equal(parentOf(a.seen.creates[0]), 'zz-alpha');
  const b = fakeBd();
  await b.bd.create(WS, { title: 'q', deps: ['discovered-from:zz-beta.1'] });
  assert.equal(parentOf(b.seen.creates[0]), 'zz-beta');
});

await check('Bd.create homes a card off the one bead its text names — a crash card, a sweep card', async () => {
  const { bd, seen } = fakeBd();
  await bd.create(WS, { title: 'A well-known branch never reached main', body: 'See zz-alpha.1 and zz-alpha.' });
  assert.equal(parentOf(seen.creates[0]), 'zz-alpha', 'a hyphenated word ahead of the id does not hide it');
  const two = fakeBd();
  await two.bd.create(WS, { title: 'zz-alpha.1 and zz-beta.1 collided' });
  assert.equal(parentOf(two.seen.creates[0]), '', 'two efforts named: left loose rather than guessed');
});

await check('Bd.create leaves alone what it should: a named parent, a work bead, a card with nothing to go on', async () => {
  const named = fakeBd();
  await named.bd.create(WS, { title: 'q', parent: 'zz-beta', about: ['zz-alpha.1'] });
  assert.equal(parentOf(named.seen.creates[0]), 'zz-beta', 'a caller that chose has decided');
  const work = fakeBd();
  await work.bd.create(WS, { title: 'fix zz-alpha.1', labels: ['agent-filed'] });
  assert.equal(parentOf(work.seen.creates[0]), '', 'only a question is homed here; lib/filing.js homes work');
  const bare = fakeBd();
  await bare.bd.create(WS, { title: 'Is the build green?' });
  assert.equal(parentOf(bare.seen.creates[0]), '');
  assert.equal(bare.seen.graphs, 0, 'and with nothing to home by, no export is paid for');
});

await check('Bd.create never loses a question over a graph it could not read', async () => {
  const { bd, seen } = fakeBd();
  bd.graph = async () => {
    throw new Error('database is locked');
  };
  const id = await bd.create(WS, { title: 'q', about: ['zz-alpha.1'] });
  assert.equal(id, 'zz-new');
  assert.equal(parentOf(seen.creates[0]), '');
});

await check('a bead turned into a question is adopted under the one effort its links name', async () => {
  const { bd, seen } = fakeBd();
  await bd.addLabel(WS, 'zz-q-one', 'human');
  assert.deepEqual(seen.adopts, [['zz-q-one', 'zz-alpha']]);
  const upd = fakeBd();
  await upd.bd.update(WS, 'zz-q-parks-sub', { addLabels: ['human', 'pr-delivery'] });
  assert.deepEqual(upd.seen.adopts, [['zz-q-parks-sub', 'zz-alpha']], 'the merge queue’s Merge #N? conversion');
});

await check('…and left where it is when it already has a home, is an effort, or is ambiguous', async () => {
  for (const id of ['zz-q-parented', 'zz-alpha', 'zz-q-two', 'zz-q-none', 'zz-q-parks-epic']) {
    const { bd, seen } = fakeBd();
    await bd.addLabel(WS, id, 'human');
    assert.deepEqual(seen.adopts, [], id);
  }
  const other = fakeBd();
  await other.bd.addLabel(WS, 'zz-q-one', 'pr-delivery');
  assert.equal(other.seen.graphs, 0, 'any other label costs nothing');
});

/* ---------------------------------------------------------------- 3. the CLIs' door */

await check('questionHomeSync reads one export and answers the same rule', () => {
  const calls = [];
  const exportText = [
    row('zz-e', { issue_type: 'epic' }),
    row('zz-e.1', { dependencies: [under('zz-e.1', 'zz-e')] }),
  ].join('\n');
  const run = (args) => {
    calls.push(args);
    return exportText;
  };
  assert.equal(questionHomeSync(run, { parks: ['zz-e.1'] }).parent, 'zz-e');
  assert.deepEqual(calls, [['export']]);
  assert.equal(questionHomeSync(run, { parks: ['zz-e'] }).parent, '');
  const broken = () => {
    throw new Error('Error: database is locked');
  };
  assert.deepEqual(questionHomeSync(broken, { parks: ['zz-e.1'] }), { parent: '', why: '', candidates: [] });
});

await check('the refusal says how to find an effort, not only no', () => {
  assert.match(NO_EFFORT_HELP, /--parent <effort>/);
  assert.match(NO_EFFORT_HELP, /bd list --type=epic --status=open/);
  assert.match(NO_EFFORT_HELP, /ABOVE that bead/);
});

console.log(`\n${failures ? `${failures} of ${ran} failed` : `${ran} passed`}\n`);
cleanupTmp(tmp);
process.exit(failures ? 1 : 0);
