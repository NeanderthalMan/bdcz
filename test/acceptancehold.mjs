/**
 * A new bead with no acceptance is held; the backlog gets one drafted-acceptance card a
 * day; accepting writes the field — bc-ip8t0.74 (Adam's ruling on bc-ip8t0.4).
 *
 *     node test/acceptancehold.mjs
 *
 * The pure half drives lib/acceptancehold.js directly. The advocate half is the harness
 * from test/adamsturnqueue.mjs: `open` and `draftRun` are injected, so no iTerm, no `bd`
 * and no `claude -p`.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupTmp, quiesce, removeTree } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = (name) => path.join(HERE, '..', 'lib', name);

// Before anything under lib/ is imported: CONFIG_DIR resolves once, at module load.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-acceptancehold-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const SESSIONS = path.join(tmp, 'claude-sessions');
const REPO = path.join(tmp, 'projects', 'alpha');
fs.mkdirSync(SESSIONS, { recursive: true });
fs.mkdirSync(REPO, { recursive: true });

const H = await import(LIB('acceptancehold.js'));
const { parseDecision } = await import(LIB('decision.js'));
const { createAdvocates, QUEUE_HOLDS } = await import(LIB('advocate.js'));
const { parseArgs } = await import(path.join(HERE, '..', 'skills', 'bdcz', 'file.mjs'));

/* ------------------------------------------------------------------- harness */

let failures = 0;
let ran = 0;
async function check(name, fn) {
  ran += 1;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}`);
    console.error(`       ${(err && err.message ? err.message : String(err)).split('\n').join('\n       ')}`);
  }
}

const OLD = '2020-01-01T00:00:00Z';
const FUTURE = new Date(Date.now() - 120000).toISOString();
const bead = (id, title, over = {}) => ({ id, title, priority: 2, issue_type: 'task', created_at: OLD, ...over });

/* ------------------------------------------------------------- pure: the hold */

await check('epics, ship beads, handoffs and merge beads are exempt; ordinary work is not', async () => {
  assert.match(H.exemptWhy(bead('x', 't', { issue_type: 'epic' })), /epic/);
  assert.match(H.exemptWhy(bead('x', 't', { labels: ['ship'] })), /ship/);
  assert.match(H.exemptWhy(bead('x', 't', { labels: ['handoff'] })), /handoff/);
  assert.match(H.exemptWhy(bead('x', 't', { labels: ['merge-queue'] })), /merge/);
  assert.equal(H.exemptWhy(bead('x', 't')), '');
});

await check('only a bead created after the stamp, with no acceptance and no exemption, is held', async () => {
  const since = '2026-12-04T00:00:00Z';
  assert.equal(H.heldForAcceptance(bead('x', 't', { created_at: '2026-12-05T00:00:00Z' }), since), true);
  assert.equal(H.heldForAcceptance(bead('x', 't', { created_at: '2026-12-03T00:00:00Z' }), since), false, 'old beads keep dispatching');
  assert.equal(
    H.heldForAcceptance(bead('x', 't', { created_at: '2026-12-05T00:00:00Z', acceptance_criteria: 'It works.' }), since),
    false
  );
  assert.equal(H.heldForAcceptance(bead('x', 't', { created_at: '2026-12-05T00:00:00Z', issue_type: 'epic' }), since), false);
  assert.equal(H.heldForAcceptance(bead('x', 't', { created_at: '' }), since), false, 'no date, no hold');
});

await check('the hold stamps once per workspace and keeps the first stamp', async () => {
  const file = path.join(tmp, 'state-a.json');
  const first = H.holdSince('alpha', { now: Date.parse('2026-12-04T10:00:00Z'), file });
  const again = H.holdSince('alpha', { now: Date.parse('2026-12-09T10:00:00Z'), file });
  const other = H.holdSince('beta', { now: Date.parse('2026-12-09T10:00:00Z'), file });
  assert.equal(first, '2026-12-04T10:00:00.000Z');
  assert.equal(again, first);
  assert.equal(other, '2026-12-09T10:00:00.000Z', 'a workspace added later starts its own clock');
});

await check('the reason names the card, a declined draft, or the next card', async () => {
  assert.match(H.holdWhy(bead('x-1', 't'), { card: 'x-9' }), /waiting for you on x-9/);
  assert.match(H.holdWhy(bead('x-1', 't', { labels: [H.DECLINED_LABEL] })), /declined/);
  assert.match(H.holdWhy(bead('x-1', 't')), /next daily card/);
});

/* ------------------------------------------------------------ pure: drafting */

await check('drafting picks at most five, held ones first, skipping exempt, declined and covered beads', async () => {
  const since = '2026-12-04T00:00:00Z';
  const rows = [
    bead('a', 'old p2'),
    bead('b', 'old p1', { priority: 1 }),
    bead('c', 'new', { created_at: '2026-12-05T00:00:00Z', priority: 3 }),
    bead('d', 'has it', { acceptance_criteria: 'done' }),
    bead('e', 'epic', { issue_type: 'epic' }),
    bead('f', 'declined', { labels: [H.DECLINED_LABEL] }),
    bead('g', 'old p2 later', { created_at: '2021-01-01T00:00:00Z' }),
    bead('h', 'old p3', { priority: 3 }),
    bead('i', 'old p4', { priority: 4 }),
  ];
  const picked = H.pickForDrafting(rows, { since }).map((r) => r.id);
  assert.deepEqual(picked, ['c', 'b', 'a', 'g', 'h']);
  assert.equal(H.pickForDrafting(rows, { since, onCard: new Set(['c', 'b']) })[0].id, 'a');
});

await check('the model answer is read by id; unknown ids and empty drafts are dropped', async () => {
  const got = H.parseDrafts(
    JSON.stringify({ drafts: [{ id: 'a', acceptance: '1. It works.' }, { id: 'zz', acceptance: 'x' }, { id: 'b', acceptance: ' ' }] }),
    ['a', 'b']
  );
  assert.deepEqual([...got], [['a', '1. It works.']]);
});

await check('draftAcceptance runs once, on the cheap model, with a schema naming the beads', async () => {
  const calls = [];
  const drafts = await H.draftAcceptance([bead('a', 'A'), bead('b', 'B')], {
    runImpl: async (args) => {
      calls.push(args);
      return JSON.stringify({ drafts: [{ id: 'b', acceptance: 'B is done.' }] });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, H.DRAFT_MODEL);
  assert.deepEqual(calls[0].jsonSchema.properties.drafts.items.properties.id.enum, ['a', 'b']);
  assert.deepEqual(drafts, [{ id: 'b', title: 'B', acceptance: 'B is done.' }]);
});

/* ---------------------------------------------------------------- pure: card */

const DRAFTS = [
  { id: 'x-1', title: 'One', acceptance: '1. One works.' },
  { id: 'x-2', title: 'Two', acceptance: '1. Two works.\n2. And says so.' },
  { id: 'x-3', title: 'Three', acceptance: '1. Three works.' },
];
const CARD = {
  id: 'x-9',
  labels: ['human', 'card', H.DRAFTS_LABEL],
  description: H.cardBody(DRAFTS),
  design: H.cardData(DRAFTS),
};

await check('the card carries one parseable decision: accept all (recommended) or decline all', async () => {
  const { decision } = parseDecision(CARD.description);
  assert.ok(decision, 'a decision block');
  assert.deepEqual(decision.options.map((o) => o.id), ['accept-all', 'decline-all']);
  assert.equal(decision.options.find((o) => o.id === 'accept-all').recommended, true);
  assert.match(CARD.description, /x-2/);
  assert.match(H.cardTitle(DRAFTS), /3 beads/);
});

await check('the drafts round-trip off the card, and nothing else reads as a drafts card', async () => {
  assert.deepEqual(H.draftsOn(CARD), DRAFTS.map((d) => ({ id: d.id, acceptance: d.acceptance })));
  assert.deepEqual(H.draftsOn({ ...CARD, labels: ['human'] }), []);
});

await check('answers: the buttons, typed "accept all", and a mixed per-line answer', async () => {
  const drafts = H.draftsOn(CARD);
  assert.deepEqual(H.parseAnswer('', 'accept-all', drafts).map((a) => a.act), ['accept', 'accept', 'accept']);
  assert.deepEqual(H.parseAnswer('', 'decline-all', drafts).map((a) => a.act), ['decline', 'decline', 'decline']);
  assert.deepEqual(H.parseAnswer('Accept all', null, drafts).map((a) => a.act), ['accept', 'accept', 'accept']);
  const mixed = H.parseAnswer('1 accept\n2 decline\nx-3: Three prints its name.', null, drafts);
  assert.deepEqual(mixed, [
    { id: 'x-1', act: 'accept', text: '1. One works.' },
    { id: 'x-2', act: 'decline', text: '' },
    { id: 'x-3', act: 'edit', text: 'Three prints its name.' },
  ]);
  assert.deepEqual(H.parseAnswer('not sure yet', null, drafts), []);
});

function fakeBd({ failOn = '' } = {}) {
  const writes = [];
  return {
    writes,
    update: async (_ws, id, fields) => {
      if (id === failOn) throw new Error('bd is down');
      writes.push({ id, ...fields });
    },
    comment: async () => {},
  };
}

await check('accepting writes each draft into its bead; declining labels it; the note says which', async () => {
  const bd = fakeBd();
  const out = await H.applyAnswer(bd, { name: 'alpha' }, CARD, '1 accept\n2 decline\n3: Edited.', {});
  assert.deepEqual(bd.writes, [
    { id: 'x-1', acceptance: '1. One works.' },
    { id: 'x-2', addLabels: [H.DECLINED_LABEL] },
    { id: 'x-3', acceptance: 'Edited.' },
  ]);
  assert.match(out.note, /back in the queue: x-1, x-3/);
  assert.match(out.note, /not drafted again: x-2/);
});

await check('a write that fails is named and does not stop the others; other cards are untouched', async () => {
  const bd = fakeBd({ failOn: 'x-2' });
  const out = await H.applyAnswer(bd, { name: 'alpha' }, CARD, '', { option: 'accept-all' });
  assert.deepEqual(bd.writes.map((w) => w.id), ['x-1', 'x-3']);
  assert.match(out.note, /Could not write: x-2/);
  const none = await H.applyAnswer(fakeBd(), { name: 'alpha' }, { id: 'q', labels: ['human'], description: 'x' }, 'yes', {});
  assert.equal(none.note, '');
});

/* ------------------------------------------------------------- the advocate */

async function tick({ ready = [], overrides = {}, open = [], draft = null, stamp = null } = {}) {
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  await quiesce();
  for (const f of fs.readdirSync(dir)) await removeTree(path.join(dir, f));
  if (stamp) fs.writeFileSync(path.join(dir, 'acceptance-hold.json'), JSON.stringify({ since: { alpha: stamp }, lastCardAt: {} }));

  const cfg = {
    projectRoot: path.join(tmp, 'projects'),
    fallbackWorkspace: 'other',
    claudeSessionsDir: SESSIONS,
    spaces: [],
    workspaces: [{ name: 'alpha', dir: path.join(os.homedir(), 'beads', 'alpha', '.beads') }],
    advocates: {
      enabled: true,
      workspaces: '*',
      maxWorkers: 3,
      settleSeconds: 0,
      launchCooldownSeconds: 0,
      propose: false,
      sessionLog: false,
      tidyWorktrees: false,
      respectQuietHours: false,
      ...overrides,
    },
  };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));

  const opened = [];
  const created = [];
  const runs = [];
  const bd = {
    ready: async () => ready,
    listLabel: async (_ws, label) => (label === H.DRAFTS_LABEL ? open : []),
    show: async (_ws, id) => ({ id, status: 'in_progress' }),
    children: async () => [],
    listStatus: async () => [],
    create: async (_ws, fields) => {
      created.push(fields);
      return 'alpha-card';
    },
  };
  const advocates = createAdvocates(cfg, {
    bd,
    bus: { emit() {} },
    open: async (_cfg, _ws, b) => {
      opened.push(b.id);
      return { dir: REPO, mode: 'test', term: null };
    },
    psLines: async () => [],
    draftRun: async (args) => {
      runs.push(args);
      if (draft) return draft(args);
      const ids = args.jsonSchema.properties.drafts.items.properties.id.enum;
      return JSON.stringify({ drafts: ids.map((id) => ({ id, acceptance: `1. ${id} is done.` })) });
    },
  });
  await advocates.tick();
  return { opened, created, runs, card: advocates.snapshot().find((a) => a.workspace === 'alpha') };
}

const STAMP = '2026-01-01T00:00:00Z';

await check('a new bead with no acceptance gets no window and says why; an old one dispatches', async () => {
  const { opened, card } = await tick({
    stamp: STAMP,
    overrides: { acceptanceDrafts: false },
    ready: [bead('x-new', 'New and vague', { created_at: FUTURE }), bead('x-old', 'Old and vague', { created_at: '2021-01-01T00:00:00Z' })],
  });
  assert.deepEqual(opened, ['x-old']);
  assert.deepEqual(card.heldByAcceptance.map((h) => h.id), ['x-new']);
  assert.match(card.heldByAcceptance[0].why, /no acceptance criteria/);
});

await check('a new bead with acceptance, and a new epic, both dispatch', async () => {
  const { opened, card } = await tick({
    stamp: STAMP,
    overrides: { acceptanceDrafts: false },
    ready: [
      bead('x-1', 'Has it', { created_at: FUTURE, acceptance_criteria: '1. Done.' }),
      bead('x-2', 'Handed off', { created_at: FUTURE, labels: ['handoff'] }),
    ],
  });
  assert.deepEqual(opened.sort(), ['x-1', 'x-2']);
  assert.deepEqual(card.heldByAcceptance, []);
});

await check('acceptanceHold: false switches the hold off', async () => {
  const { opened } = await tick({
    stamp: STAMP,
    overrides: { acceptanceHold: false, acceptanceDrafts: false },
    ready: [bead('x-new', 'New and vague', { created_at: FUTURE })],
  });
  assert.deepEqual(opened, ['x-new']);
});

await check('the daily sweep files ONE card for at most five beads, held ones first', async () => {
  const ready = [
    bead('x-new', 'New', { created_at: FUTURE }),
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((s, i) => bead(`x-${s}`, s, { created_at: `202${i}-01-01T00:00:00Z` })),
  ];
  const { created, runs, card } = await tick({ stamp: STAMP, ready, overrides: { maxWorkers: 0 } });
  assert.equal(runs.length, 1);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].labels.sort(), ['acceptance-drafts', 'card', 'human']);
  const ids = H.draftsOn({ labels: created[0].labels, design: created[0].design }).map((d) => d.id);
  assert.equal(ids.length, 5);
  assert.equal(ids[0], 'x-new');
  assert.ok(parseDecision(created[0].body).decision, 'the body carries the decision block');
  assert.match(card.heldByAcceptance[0].why, /waiting for you on alpha-card/);
});

await check('no second card while one is open, and no card again within a day', async () => {
  const openCard = { id: 'alpha-c1', status: 'open', labels: ['human', 'card', H.DRAFTS_LABEL], design: H.cardData([{ id: 'x-new', acceptance: 'x' }]) };
  const first = await tick({ stamp: STAMP, open: [openCard], ready: [bead('x-new', 'New', { created_at: FUTURE })], overrides: { maxWorkers: 0 } });
  assert.equal(first.created.length, 0);
  assert.match(first.card.heldByAcceptance[0].why, /alpha-c1/);

  H.markCard('alpha');
  const dir = process.env.BEADCAUSE_CONFIG_DIR;
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'acceptance-hold.json'), 'utf8'));
  assert.ok(state.lastCardAt.alpha);
});

await check('every hold list on the card has a QUEUE_HOLDS row', async () => {
  assert.ok(QUEUE_HOLDS.some((h) => h.field === 'heldByAcceptance'));
});

/* ------------------------------------------------------------------- /bdcz */

await check('/bdcz takes --acceptance', async () => {
  const o = parseArgs(['--title', 'T', '--acceptance', ' The page shows it. ']);
  assert.equal(o.acceptance, 'The page shows it.');
  assert.equal(parseArgs(['--title', 'T']).acceptance, '');
});

/* --------------------------------------------------------------------- report */

console.log(`\n${failures ? `${failures} of ${ran} checks failed` : `all ${ran} checks passed`}`);
try {
  await cleanupTmp(tmp);
} catch {
  /* a temp directory that will not go is not a failure of the thing under test */
}
process.exit(failures ? 1 : 0);
