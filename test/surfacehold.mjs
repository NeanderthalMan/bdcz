/**
 * An effort's children are not opened side by side until their files are declared —
 * bc-ip8t0.25, lib/surfacehold.js.
 *
 * Pins the rule as a pure function (held until declared, released once declared, the
 * `surface:unknown` escape, the bounded hold, a single child never held), the checked
 * declarer's path check, the filing-time warning, the Effort Advocate's brief, and the wiring
 * in lib/advocate.js that the pure function cannot see.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advocateSource } from './helpers/advocatesource.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const {
  UNKNOWN_SURFACE,
  UNDECLARED_HOLD_MINUTES,
  surfaceKind,
  withoutUndeclaredSiblings,
  undeclaredFilingWarning,
  checkSurface,
} = await import(path.join(ROOT, 'lib', 'surfacehold.js'));
const { effortAdvocatePrompt } = await import(path.join(ROOT, 'lib', 'effortadvocate.js'));

let failures = 0;
let ran = 0;
const check = (name, fn) => {
  ran += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err.message).split('\n').slice(0, 8).join('\n       ')}`);
  }
};

console.log('\nsurfacehold — undeclared siblings are not opened side by side\n');

const declared = (id, ...files) => ({ id, description: `Do it.\n\n\`\`\`beadfiles\n${files.join('\n')}\n\`\`\`` });
const bare = (id) => ({ id, description: 'Touches lib/session.js somewhere, probably.' });
const unknown = (id) => ({ id, description: 'Nobody knows yet.', labels: [UNKNOWN_SURFACE] });

const NOW = 1_000_000_000_000;
/** An owned epic `ep` with `n` open children, unless told otherwise. */
const world = ({ n = 3, isOwned = true, live = [], heldSince = new Map(), now = NOW, skip } = {}) => ({
  parentOf: (id) => (String(id).startsWith('ep.') ? 'ep' : null),
  openChildren: (p) => (p === 'ep' ? n : 0),
  owned: (p) => p === 'ep' && isOwned,
  live,
  heldSince,
  now,
  ...(skip ? { skip } : {}),
});
const ids = (rows) => rows.map((r) => r.id);

check('surfaceKind: a block is declared, the label is unknown, neither is none', () => {
  assert.equal(surfaceKind(declared('x', 'lib/a.js')), 'declared');
  assert.equal(surfaceKind(unknown('x')), 'unknown');
  assert.equal(surfaceKind(bare('x')), 'none');
  // A declaration wins over a stale marker.
  assert.equal(surfaceKind({ ...declared('x', 'lib/a.js'), labels: [UNKNOWN_SURFACE] }), 'declared');
});

check('held until declared: undeclared children of an owned epic with siblings are held', () => {
  const q = [bare('ep.1'), bare('ep.2'), declared('ep.3', 'lib/c.js')];
  const { workable, held } = withoutUndeclaredSiblings(q, world());
  assert.deepEqual(ids(workable), ['ep.3']);
  assert.deepEqual(ids(held), ['ep.1', 'ep.2']);
  assert.match(held[0].why, /no declared files/);
  assert.match(held[0].why, /beadcause-surface/);
  assert.equal(held[0].since, NOW, 'the hold must carry when it began, so the bound survives ticks');
});

check('released once declared: the same children go together once each declares its files', () => {
  const q = [declared('ep.1', 'lib/a.js'), declared('ep.2', 'lib/b.js'), declared('ep.3', 'lib/c.js')];
  const { workable, held } = withoutUndeclaredSiblings(q, world());
  assert.deepEqual(ids(workable), ['ep.1', 'ep.2', 'ep.3']);
  assert.equal(held.length, 0);
});

check('a single open child is never held, whatever it declares', () => {
  const { workable, held } = withoutUndeclaredSiblings([bare('ep.1')], world({ n: 1 }));
  assert.deepEqual(ids(workable), ['ep.1']);
  assert.equal(held.length, 0);
});

check('an epic nobody owns is left alone', () => {
  const { workable } = withoutUndeclaredSiblings([bare('ep.1'), bare('ep.2')], world({ isOwned: false }));
  assert.deepEqual(ids(workable), ['ep.1', 'ep.2']);
});

check('a bead with no parent, or a skipped row, is never held', () => {
  const { workable } = withoutUndeclaredSiblings([bare('loose'), bare('ep.1')], world({ skip: (b) => b.id === 'ep.1' }));
  assert.deepEqual(ids(workable), ['loose', 'ep.1']);
});

check('unknown escape: marked unknown is worked alone — opened when nothing else is', () => {
  const { workable, held } = withoutUndeclaredSiblings([unknown('ep.1'), declared('ep.2', 'lib/b.js')], world());
  assert.deepEqual(ids(workable), ['ep.1'], 'the unknown child goes, and alone');
  assert.deepEqual(ids(held), ['ep.2']);
  assert.match(held[0].why, /ep\.1 is being worked alone/);
});

check('unknown escape: it waits while a sibling is already in a window, rather than being held for ever', () => {
  const live = [{ id: 'ep.3', kind: 'declared' }];
  const { workable, held } = withoutUndeclaredSiblings([unknown('ep.1'), declared('ep.2', 'lib/b.js')], world({ live }));
  assert.deepEqual(ids(workable), ['ep.2'], 'a declared sibling still goes beside a declared live one');
  assert.deepEqual(ids(held), ['ep.1']);
  assert.match(held[0].why, /waiting for sibling ep\.3 to finish/);
  // And once the live sibling has gone, it opens.
  const after = withoutUndeclaredSiblings([unknown('ep.1')], world());
  assert.deepEqual(ids(after.workable), ['ep.1']);
});

check('a live sibling with no declared files holds every other sibling', () => {
  const live = [{ id: 'ep.9', kind: 'none' }];
  const { workable, held } = withoutUndeclaredSiblings([declared('ep.1', 'lib/a.js')], world({ live }));
  assert.equal(workable.length, 0);
  assert.match(held[0].why, /ep\.9 is being worked alone/);
});

check('the hold is bounded: past the limit an undeclared child is worked alone, not held for ever', () => {
  const since = NOW - (UNDECLARED_HOLD_MINUTES + 1) * 60000;
  const heldSince = new Map([['ep.1', since]]);
  const { workable, held } = withoutUndeclaredSiblings([bare('ep.1'), bare('ep.2')], world({ heldSince }));
  assert.deepEqual(ids(workable), ['ep.1'], 'the expired one goes, alone');
  assert.deepEqual(ids(held), ['ep.2'], 'its sibling is still inside its own window');
  // And an expired one with a sibling in a window waits for it, carrying its original start.
  const busy = withoutUndeclaredSiblings([bare('ep.1')], world({ heldSince, live: [{ id: 'ep.2', kind: 'declared' }] }));
  assert.equal(busy.workable.length, 0);
  assert.equal(busy.held[0].since, since);
  assert.match(busy.held[0].why, /worked alone/);
});

check('filing warning: names the siblings filed under one epic with no files', () => {
  const w = undeclaredFilingWarning([
    { id: 'ep.1', parent: 'ep', files: ['lib/a.js'] },
    { id: 'ep.2', parent: 'ep', files: [] },
    { id: 'ep.3', parent: 'ep' },
  ]);
  assert.match(w, /2 of the 3 beads filed under ep name no files: ep\.2, ep\.3/);
  assert.match(w, /beadcause-surface/);
});

check('filing warning: silent for one bead, for all declared, and for different parents', () => {
  assert.equal(undeclaredFilingWarning([{ id: 'a', parent: 'ep' }]), null);
  assert.equal(
    undeclaredFilingWarning([
      { id: 'a', parent: 'ep', files: ['x/y.js'] },
      { id: 'b', parent: 'ep', files: ['x/z.js'] },
    ]),
    null
  );
  assert.equal(undeclaredFilingWarning([{ id: 'a', parent: 'p' }, { id: 'b', parent: 'q' }]), null);
});

check('checkSurface: a file, a new file in a real directory and a matching glob pass; the rest are refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfacehold-'));
  try {
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'lib', 'a.js'), '');
    const { ok, bad } = checkSurface(['lib/a.js', 'lib/new.js', 'lib/*.js', 'nope/x.js', 'docs/*.md'], dir);
    assert.deepEqual(
      ok.map((o) => o.file),
      ['lib/a.js', 'lib/new.js', 'lib/*.js']
    );
    assert.match(ok[1].note, /new file/);
    assert.deepEqual(
      bad.map((b) => b.file),
      ['nope/x.js', 'docs/*.md']
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check('the Effort Advocate is asked to declare its children only when there are two or more open', () => {
  const epic = { id: 'bc-x', title: 'An effort', labels: ['owner:a@example.com'] };
  const two = effortAdvocatePrompt('beadcause', epic, [
    { id: 'bc-x.1', status: 'open' },
    { id: 'bc-x.2', status: 'open' },
  ]);
  assert.match(two, /beadcause-surface -w beadcause -b <child> lib\/a\.js/);
  assert.match(two, /--unknown/);
  const one = effortAdvocatePrompt('beadcause', epic, [
    { id: 'bc-x.1', status: 'open' },
    { id: 'bc-x.2', status: 'closed' },
  ]);
  assert.doesNotMatch(one, /beadcause-surface/);
});

check('lib/advocate.js wires it outermost, reports it, and the Effort Advocate may run the declarer', () => {
  const src = advocateSource();
  assert.match(src, /return withoutUndeclaredSiblings\(\s*a,\s*withoutCollidingSiblings\(/, 'not outermost in the survey');
  assert.match(src, /heldByUndeclared: \[\],/, 'hold list not initialised');
  assert.match(src, /field: 'heldByUndeclared'/, 'not in QUEUE_HOLDS');
  assert.match(src, /heldByUndeclared: \(a\.heldByUndeclared \|\| \[\]\)\.map/, 'not in the snapshot the Work page reads');
  const mon = fs.readFileSync(path.join(ROOT, 'public', 'monitor.js'), 'utf8');
  assert.match(mon, /a\.heldByUndeclared/, 'the Work page does not draw it');
  const found = fs.readFileSync(path.join(ROOT, 'lib', 'foundation.js'), 'utf8');
  assert.match(found, /'Bash\(beadcause-surface:\*\)'/);
  const grants = fs.readFileSync(path.join(ROOT, 'lib', 'grants.js'), 'utf8');
  assert.match(grants, /'Bash\(beadcause-surface:\*\)': \{/);
  assert.ok(fs.statSync(path.join(ROOT, 'bin', 'beadcause-surface')).mode & 0o111, 'bin/beadcause-surface is not executable');
});

console.log(`\n${ran - failures}/${ran} passed\n`);
process.exit(failures ? 1 : 0);
