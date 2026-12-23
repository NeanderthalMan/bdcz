#!/usr/bin/env node
/**
 * The two briefs bc-jk4m adds — what an effort worker is told, and what a group is told.
 *
 *     npm test
 *     node test/planbrief.mjs
 *
 * The brief is the entire interface between this daemon and an unattended agent (see
 * test/land.mjs, which makes the same argument at length for the three worker endings).
 * These two are worth their own file because each carries a failure the others cannot:
 *
 * 1. **An effort worker that implements.** Every other brief here ends in a delivery, so an
 *    agent handed an epic and a list of ready children has every prior pointing at writing
 *    the code. The one thing that makes a planner a planner is that its brief says, early
 *    and with a reason, not to — and a brief that drifts back toward "work these beads" is
 *    bc-bhp9 with a longer preamble and one window doing five beads again.
 * 2. **An effort worker that endorses its own subtree.** lib/endorse.js is two layers
 *    precisely so an unattended hour cannot land on work nobody has looked at. A planner
 *    files the beads it thinks should exist, which is exactly the case the marker is for,
 *    so the brief has to say that filing is allowed and endorsing is not.
 * 3. **A group prompt that replaces the brief instead of sitting inside it.** The group
 *    section is the only text in any brief beadcause writes that another agent authored.
 *    If it ever became the brief, everything test/land.mjs asserts would stop being true
 *    for exactly the windows that a plan dispatched — so the assertion here is that the
 *    whole standard brief is still present around it, and that the quoted block is quoted.
 *
 * Nothing here opens a window, spawns an agent, touches a bead or reaches the network:
 * both are pure functions of their arguments, which is why they are exported.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { planPromptFor, workPromptFor } = await import(path.join(HERE, '..', 'lib', 'session.js'));
const { dispatchable } = await import(path.join(HERE, '..', 'lib', 'plan.js'));

let failures = 0;
const ok = (name) => console.log(`  ✓ ${name}`);
const bad = (name, detail) => {
  failures += 1;
  console.log(`  ✗ ${name}\n      ${detail}`);
};
const check = (name, cond, detail = '') => (cond ? ok(name) : bad(name, detail));

const EPIC = { id: 'x-1', title: 'Make the router terminate TLS' };
const KIDS = [
  { id: 'x-1.1', title: 'Read the certificate' },
  { id: 'x-1.2', title: 'Serve https' },
];

/* ------------------------------------------------------------- the effort worker */

const plan = planPromptFor('alpha', EPIC, KIDS, 'Adam');

check('it says which epic, and that nobody is watching', /alpha\/x-1/.test(plan) && /not at the keyboard/.test(plan), plan.slice(0, 200));
check(
  'it says not to implement, in the first paragraph and with a reason',
  /\*\*Do not implement any of this epic\.\*\*/.test(plan) && /one context window and one two-hour timeout/.test(plan),
  'a planner whose brief buries this writes code'
);
check('it lists the beads there are to group', KIDS.every((k) => plan.includes(`bd show ${k.id}    # ${k.title}`)));
check('it claims the epic before anything else', /bd update x-1 --claim/.test(plan));

// bc-khoe.33. The list above is "everything ready under it", which since bc-jk4m has meant
// the whole subtree — `unplanned` walks parent edges at any depth and `batchesFor` filters
// the queue by prefix, so a sub-epic's child arrives in that list already. What was missing
// was permission: `validatePlan` checked against direct children alone, so a planner that
// grouped one had its plan refused, and a planner that guessed the rule and left it out
// wrote the plan that re-opens a planner here. Now both ends agree, and the brief says so
// rather than leaving a planner to find out by refusal.
check(
  'it says a group may name a bead at any depth, not just a direct child',
  /at any depth/.test(plan) && /parent edges rather than against the shape of\nan id/.test(plan),
  'a planner that thinks a plan reaches one level leaves grandchildren ungrouped'
);
check(
  'and says what an ungrouped one costs, so leaving it out does not look free',
  /re-opens a planner here/.test(plan) && /required to cover and forbidden to/.test(plan)
);

check('filing is spelled out as a command it can run', /bin\/file\.js/.test(plan) && /--from x-1/.test(plan));
check(
  'and endorsing is refused rather than left unsaid',
  /arrive \*\*unendorsed\*\*/.test(plan) &&
    /may \*\*not\*\* try to endorse it/.test(plan) &&
    /no path here by which an agent endorses its own\nsubtree/.test(plan),
  'the one thing a planner must not be able to do for itself'
);

check('it says one group is one window in one checkout', /A group may not span repos/.test(plan));
check('it says a bead is in exactly one group', /A bead belongs to exactly one group/.test(plan));

/* What a group is FOR — bc-zjab.2. Nothing said this, so "these beads touch the same file"
 * read as a reason to group, and on bc-y3qk four beads went into one window on exactly that
 * reasoning. They ran as four windows anyway and merged as four pull requests seven minutes
 * apart with no collision: the merge queue's downmerge had already made that safe, so the
 * grouping bought protection that existed and cost three windows that did not run. Every
 * check below is one sentence of that, and the reviewer's test for the lot is at the end. */
check(
  'it says what a group is for, rather than only what a group may not be',
  /\*\*What a group is for\.\*\*/.test(plan) && /cannot sensibly be done apart/.test(plan),
  'a planner told only the refusals invents its own reason to group'
);
check(
  'the one-change test is two tests a planner can actually apply',
  /decision\*? exists/.test(plan) && /half a mechanism in each pull request/.test(plan),
  'a decision that does not exist yet, or a mechanism split down the middle'
);
check(
  'it says in terms that a shared file is not a reason to group',
  /Shared files are not a reason to group/.test(plan) && /"same subsystem"/.test(plan) && /"same\nauthor"/.test(plan),
  'the two neighbouring wrong reasons go with it, or they are the next one used'
);
check(
  'and names the downmerge as why a shared file is safe',
  /downmerges the base into each branch before it merges it/.test(plan) && /serialised, not conflicted/.test(plan),
  'without the mechanism it is an assertion a planner has every reason to doubt'
);
check(
  'it says what over-grouping costs, because nothing else ever will',
  /three windows that did not run/.test(plan) && /Over-grouping is silent/.test(plan),
  'under-grouping announces itself; this is the failure with no reporter'
);
check(
  'the file-overlap refusal points at ownership rather than at merging two groups',
  /Decide which group owns the file/.test(plan) && /merging two groups that are not one change is the wrong way/.test(plan),
  'otherwise the refusal reads as an instruction to group by file, which is the bug'
);
check(
  'a planner reading it has a reason to split beads that only share a file',
  plan.indexOf('**What a group is for.**') < plan.indexOf('Group the beads that only make sense done together'),
  'the rule has to arrive before the instruction it governs'
);

/* And the other half of the same window — bc-zjab.3. The mark is written in lib/advocate.js
 * and test/plandispatch.mjs pins the prefix; here it is only that the brief says a planner
 * can check at all, and what the absence of a mark means. */
check(
  'it says how anyone tells afterwards whether the plan dispatched',
  /How anyone tells afterwards whether the plan dispatched/.test(plan) && /dispatched:/.test(plan),
  'a plan obeyed and a plan ignored look identical from every other surface'
);
check('it asks for the pull requests and their repos', /prs:/.test(plan) && /the checkout the pull request opens in/.test(plan));
check('it names the command that files the plan', /bin\/plan\.js/.test(plan) && /-b x-1/.test(plan));
check(
  'it says the window ends there rather than supervising',
  /From then on this window is done/.test(plan) && /you do not hold this\nwindow open/.test(plan),
  'a supervisor that stays up is the thing this replaced'
);
check('it says not to close the epic', /\*\*Do not close x-1\.\*\*/.test(plan));
check('it names the promotion bead as something it does not do', /beadcause files a promotion bead for the epic by itself/.test(plan));

check(
  'it has both honest endings, and the ask is a real command',
  /bin\/ask\.js/.test(plan) && /--blocks x-1/.test(plan) && /bd update x-1 --status open --assignee ""/.test(plan)
);
check(
  'and the only marker a planner may write is CAN BE CLOSED',
  plan.includes('** BEAD WORK DONE ** CAN BE CLOSED **') &&
    !plan.includes('CAN BE DEPLOYED') &&
    !plan.includes('CAN BE REBUILT'),
  'planning changes nothing that is running, so it can owe neither'
);
check(
  'it never tells a planner to merge or push anything',
  !/git merge/.test(plan) && !/git push/.test(plan) && !/bin\/deliver\.js/.test(plan),
  'a planner has nothing to deliver'
);

/* a revision is a different brief, because a planner that does not know it is revising
 * rewrites the groups that already have windows open on them. */
const revise = planPromptFor('alpha', EPIC, [{ id: 'x-1.4', title: 'Rotate the key' }], 'Adam', { revising: true });
check(
  'a revision says so, and says to leave running groups alone',
  /already has a plan, and you are revising it/.test(revise) &&
    /Keep the groups that\nare already under way as they are/.test(revise) &&
    /bd comments x-1/.test(revise)
);
check('and a first plan does not claim to be one', !/you are revising it/.test(plan));

/* bc-dgx7.4: the planner's opening context is b7e-context on the epic, not notes and
 * debriefs rendered into the brief at launch. */
check('a planner opens with b7e-context on the epic, before the claim', /Start:\n\n {4}b7e-context -w alpha -b x-1\n/.test(plan) && plan.indexOf('b7e-context -w alpha -b x-1') < plan.indexOf('bd update x-1 --claim'));
const handed = planPromptFor('alpha', EPIC, [], 'Adam', { notes: { k: { value: 'NOTE-TEXT-INLINE', at: '2026-08-11T00:00:00Z' } }, debriefs: [{ bead: 'x-1.2', text: 'DEBRIEF-TEXT-INLINE' }] });
check('and neither notes nor debriefs handed in are inlined', !/NOTE-TEXT-INLINE|DEBRIEF-TEXT-INLINE/.test(handed));

/* ------------------------------------------------------------------- a group */

const PROMPT = 'These two are one change.\n\nThe switch is unreadable until the router owns the certificate.';
const bead = {
  id: 'x-1.1',
  title: 'Read the certificate',
  group: {
    epic: 'x-1',
    name: 'router-tls',
    prompt: PROMPT,
    prs: [{ repo: 'alpha', title: 'Terminate TLS in the router' }],
    beads: [{ id: 'x-1.2', title: 'Serve https' }],
  },
};
// The shape `prMode` really returns — `deliver` included, because the delivery command
// is written into the brief from it and a fixture that omits it asserts nothing.
const pr = { repo: 'NeanderthalMan/alpha', base: 'main', method: 'merge', autoMerge: true, requireApproval: false, deliver: 'node /x/bin/deliver.js' };
const brief = workPromptFor('alpha', bead, 1, pr, 'Adam');

check('the opening says the window carries a group', /bead \*\*alpha\/x-1\.1\*\* and the 1 bead grouped with it/.test(brief), brief.slice(0, 300));
check('the section names the group and its epic', /one group of x-1's plan: "router-tls"/.test(brief));
check('it lists the rest of the group', /bd show x-1\.2    # Serve https/.test(brief));
check('it says what pull requests were intended, and where', /The plan expects 1 pull request/.test(brief) && /    alpha — Terminate TLS in the router/.test(brief));

check(
  'the effort worker\'s words are quoted, every line of them',
  PROMPT.split('\n').every((line) => brief.includes(`> ${line}`.trimEnd())),
  'an unquoted heading in an agent-authored prompt restructures the page around it'
);
check(
  'and the brief says outright which of the two wins',
  /Where that block and this brief disagree, this brief wins/.test(brief) &&
    /where the block and the \*\*code\*\* disagree, the code wins/.test(brief)
);

/**
 * The point of the whole design: the group section is injected *into* the standard brief.
 * Everything test/land.mjs asserts about a worker window has to still be here.
 */
check('the standard brief is intact around it — the claim', /bd update x-1\.1 --claim/.test(brief));
check('— the delivery, which is what merges', /bin\/deliver\.js/.test(brief) && /-b x-1\.1/.test(brief));
check('— the marker step', brief.includes('** BEAD WORK DONE **'));
check('— the discovery ending', /bin\/file\.js/.test(brief));
check('— and it still never says to merge main by hand', !/git merge origin\/main[\s\S]*by hand/.test(brief) && !/git push origin main/.test(brief));

/* a group of one is an ordinary thing: an effort worker deciding a bead is its own change. */
const solo = workPromptFor('alpha', { ...bead, group: { ...bead.group, beads: [] } }, 1, pr, 'Adam');
check('a group of one still gets its prompt and its PR plan', /Yours is `x-1\.1` on its own/.test(solo) && /The plan expects 1 pull request/.test(solo));
check('and does not claim beads that are not there', !/bd show x-1\.2/.test(solo));

/**
 * bc-ogicx.12. `group.beads` is queue-scoped on purpose — `absent` is the plan's own
 * membership the queue never reached, and it has to read differently from the ready list
 * above: a `'priority'` reason says "do it too", every other reason says "leave it alone".
 */
const withAbsent = workPromptFor(
  'alpha',
  {
    ...bead,
    group: {
      ...bead.group,
      absent: [
        { id: 'x-1.10', title: 'the P4 one', reason: 'priority' },
        { id: 'x-1.11', title: 'waiting on a question', reason: 'human' },
      ],
    },
  },
  1,
  pr,
  'Adam'
);
check('a priority-cut member is offered as more work, not a mystery', /bd show x-1\.10    # the P4 one/.test(withAbsent) && /do it too/.test(withAbsent), withAbsent);
check(
  'a member nobody has cleared is named but not handed a `bd show`',
  /x-1\.11    # waiting on a question — waiting on a question only Adam can answer/.test(withAbsent) &&
    !/bd show x-1\.11/.test(withAbsent),
  withAbsent
);
check('and it says outright not to work the second kind', /leave (it|them) alone rather than working (it|them) anyway/.test(withAbsent));


/**
 * bc-tnd4y.45. A member whose only open blockers are other members of its own group is work
 * for this window, after its blocker. Anything blocked from outside stays withheld.
 */
const row = (id, extra = {}) => [id, { id, title: `title ${id}`, status: 'open', priority: 2, labels: [], ...extra }];
const dep = (from, to, type = 'blocks') => [`${from}~${to}`, { type, from, to }];
const gplan = { epic: 'x-9', groups: [{ name: 'g', prompt: 'p', prs: [{ repo: 'alpha' }], beads: ['x-9.1', 'x-9.2', 'x-9.3'] }] };
const gqueue = [{ id: 'x-9.1', title: 't', repo: 'alpha' }];
const reasonsOf = (rows, edges) => {
  const { groupOf } = dispatchable(gplan, { queue: gqueue, workers: [], beads: new Map(rows), edges: new Map(edges) });
  return Object.fromEntries(groupOf.get('x-9.1').absent.map((a) => [a.id, a]));
};
const base = [row('x-9.1'), row('x-9.2'), row('x-9.3')];

const chained = reasonsOf(base, [dep('x-9.2', 'x-9.1'), dep('x-9.3', 'x-9.2')]);
check('a member blocked only by the lead is group-blocked, not blocked', chained['x-9.2'].reason === 'group-blocked', JSON.stringify(chained));
check('and so is one blocked by a group-blocked member (a chain)', chained['x-9.3'].reason === 'group-blocked', JSON.stringify(chained));
check('it records what it waits on', chained['x-9.2'].after.join() === 'x-9.1' && chained['x-9.3'].after.join() === 'x-9.2');

const outside = reasonsOf([...base, row('y-1')], [dep('x-9.2', 'x-9.1'), dep('x-9.2', 'y-1')]);
check('a member also blocked from outside the group stays blocked', outside['x-9.2'].reason === 'blocked', JSON.stringify(outside));
const outsideChain = reasonsOf([...base, row('y-1')], [dep('x-9.2', 'y-1'), dep('x-9.3', 'x-9.2')]);
check('and so does one behind it', outsideChain['x-9.3'].reason === 'blocked' && outsideChain['x-9.2'].reason === 'blocked');
const held = reasonsOf([row('x-9.1'), row('x-9.2', { labels: ['human'] }), row('x-9.3')], [dep('x-9.3', 'x-9.2')]);
check('a member behind a held (human) group member stays blocked', held['x-9.3'].reason === 'blocked', JSON.stringify(held));
const closedBlocker = reasonsOf([...base.slice(0, 2), row('x-9.3'), row('y-1', { status: 'closed' })], [dep('x-9.2', 'y-1'), dep('x-9.2', 'x-9.1')]);
check('a closed outside blocker does not count', closedBlocker['x-9.2'].reason === 'group-blocked', JSON.stringify(closedBlocker));
const soft = reasonsOf([...base, row('y-1')], [dep('x-9.2', 'x-9.1'), dep('x-9.2', 'y-1', 'discovered-from')]);
check('a discovered-from edge outside the group does not make it look blocked', soft['x-9.2'].reason === 'group-blocked', JSON.stringify(soft));
const softOnly = reasonsOf(base, [dep('x-9.2', 'x-9.1', 'relates-to')]);
check('and a relates-to edge alone does not make it group-blocked', softOnly['x-9.2'].reason === 'blocked', JSON.stringify(softOnly));
const noEdges = dispatchable(gplan, { queue: gqueue, workers: [], beads: new Map(base) }).groupOf.get('x-9.1').absent;
check('with no edge map it is the old residual blocked', noEdges.every((a) => a.reason === 'blocked'));

const groupBrief = workPromptFor(
  'alpha',
  { ...bead, id: 'x-9.1', group: { ...bead.group, epic: 'x-9', beads: [], absent: Object.values(chained) } },
  1,
  pr,
  'Adam'
);
check(
  'the brief tells the window to do a group-blocked member in the same branch, after its blocker, with --also',
  /bd show x-9\.2    # title x-9\.2 — after x-9\.1/.test(groupBrief) && /same branch, after the bead/.test(groupBrief) && /--also/.test(groupBrief) && /repeatable \\?`?--also/.test(groupBrief),
  groupBrief
);
const blockedBrief = workPromptFor('alpha', { ...bead, group: { ...bead.group, absent: [{ id: 'x-9.4', title: 'out', reason: 'blocked' }] } }, 1, pr, 'Adam');
check('a blocked-from-outside member is still told to be left alone', /leave it alone/.test(blockedBrief) && !/bd show x-9\.4/.test(blockedBrief));

/* and a bead the advocate never touched must be byte-for-byte what it always was. */
const plainA = workPromptFor('alpha', { id: 'x-1.1', title: 'Read the certificate' }, 1, pr, 'Adam');
const plainB = workPromptFor('alpha', { id: 'x-1.1', title: 'Read the certificate', group: null, batch: [] }, 1, pr, 'Adam');
check('an ungrouped bead gets the brief it always got', plainA === plainB && !/one group of/.test(plainA));

console.log(failures ? `\n${failures} failed` : '\nall good');
process.exit(failures ? 1 : 0);
