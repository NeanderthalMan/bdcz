#!/usr/bin/env node
/**
 * The third door: `POST /api/handoff`, and the brief it sends.
 *
 *     npm test
 *     node test/handoffdoor.mjs
 *
 * bc-s336, out of bc-ol4d. The `/handoff` skill on this Mac used to end by driving iTerm
 * with AppleScript; it now asks the local daemon to open the successor and falls back to
 * the script when no daemon answers. The question bc-ol4d was filed to settle is *which
 * door*, and the answer was neither of the two that already existed — which is the whole
 * of what this pins, because both wrong answers look right from the outside:
 *
 * 1. **`POST /api/bead/advocate` refuses every handoff, and always has.** `wantsAdvocate`
 *    needs a *root* — an epic at any priority, or a P0 — carrying an owner (an `owner:`
 *    label, lib/ownership.js); the skill files handoffs `--type=task --priority=1
 *    --labels=handoff` and never claims them, *on purpose* — a handoff is the top of the
 *    next session's queue, not an epic on the board. So that door is a 409 for every
 *    handoff there has ever been. This is asserted against `wantsAdvocate` itself rather
 *    than described, because the day somebody relaxes that gate is the day this door stops
 *    being needed and nothing else would say so.
 *
 *    **bc-htoy relaxed exactly half of it and this is where that was checked.** Epics no
 *    longer need to be P0 to be owned or advocated — but a handoff is a `task`, so it is
 *    still turned away, and the assertions below pin both halves: the widening reaches a
 *    P1 epic and stops short of a P1 task.
 * 2. **`POST /api/session` would take it and brief it wrong**, which is worse. `promptFor`
 *    says "don't answer it on my behalf … we'll decide together" and ends by telling the
 *    session to `bd close` the bead `--reason "Answered in a Claude session"`. A successor
 *    briefed that way *discusses* the handoff and marks it answered instead of doing the
 *    work it describes — a failure that reads as success from every screen. So the two
 *    briefs are asserted to be different in exactly that respect: this one must not carry
 *    the discuss-and-close instructions, and must carry the claim-and-continue ones.
 * 3. **The brief is the words the fallback has been sending all along.** The fallback,
 *    `bin/open-handoff`, lived outside this repo until bc-nense; now both briefs are here
 *    and are held to the same four load-bearing sentences, so a
 *    rewrite that drops one fails here rather than in a session six hours later that
 *    quietly did the wrong thing. The `--json | jq` form is one of them: bare `bd show`
 *    pretty-prints the description and eats the backticks, fences and long paths a handoff
 *    exists to hand over.
 * 4. **The fallback's `cd` is a checkout, never a worktree** — bc-tstol, and the one claim
 *    here that is not read off a source file. When the script is installed it is *run*,
 *    `--dry-run --no-daemon`, against a real temp worktree, because the day this broke it
 *    broke in the direction that reads as correct from every screen: the successor came up
 *    somewhere plausible, in a repo, on a branch, with a green banner saying the worktree
 *    was its own. Nothing short of looking at the emitted `cd` distinguishes that from the
 *    right answer. Skipped when the script is not installed.
 *
 * The route's own guards are asserted against the source, the way test/p0advocate.mjs
 * asserts its wiring: every path through this door either opens an iTerm window or is a
 * refusal, so there is nothing here it would be honest to call and assert the result of.
 * A test that started the real server and posted to it would open a window on whoever ran
 * `npm test`.
 */
import assert from 'node:assert/strict';

// bc-obucr.11: this suite used to be skipped whole off a Mac (bc-obucr.7) because bin/open-handoff
// prints a paste-it instruction instead of opening iTerm there. Only the checks that need the
// iTerm branch are Darwin-gated now. bin/open-handoff picks its branch with `uname -s`, found on
// PATH, so the dry-run checks put a `uname` stub first and run either branch on either OS. The
// one live check that goes on to osascript/lsappinfo is the only one that needs a real Mac.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTmp } from './helpers/tmp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const LIB = (f) => path.join(ROOT, 'lib', f);
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beadcause-handoffdoor-'));
process.env.BEADCAUSE_CONFIG_DIR = path.join(tmp, 'config');
fs.mkdirSync(process.env.BEADCAUSE_CONFIG_DIR, { recursive: true });

const { handoffPromptFor } = await import(LIB('session.js'));
const { wantsAdvocate } = await import(LIB('effortadvocate.js'));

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
    console.log(`       ${String(err.message).split('\n').slice(0, 6).join('\n       ')}`);
  }
};

/**
 * A handoff bead exactly as `/handoff` Step 2 files it: `--type=task --priority=1
 * --labels=handoff`, never `--claim`ed. Note ownership here is an `owner:<handle>` label
 * (lib/ownership.js) and not the `assignee` field — a bead can be assigned and still
 * unowned, and `wantsAdvocate` asks for the label.
 */
const handoffBead = (over = {}) => ({
  id: 'bc-hb7j',
  title: 'Handoff — /handoff should ask the local beadcause to open the successor',
  type: 'task',
  priority: 1,
  status: 'open',
  labels: ['handoff'],
  ...over,
});

/* ------------------------------------------- why neither existing door would do */

check('the advocate door refuses a handoff, on both counts', () => {
  const bead = handoffBead();
  assert.equal(wantsAdvocate(bead), false, 'a P1 task with no owner is not advocatable');
  assert.equal(wantsAdvocate({ ...bead, priority: 0 }), false, 'still not — nobody owns it');
  assert.equal(
    wantsAdvocate({ ...bead, labels: ['handoff', 'owner:adam'] }),
    false,
    'still not — it is a task, and bc-htoy widened the gate to epics rather than to everything owned'
  );
  // And the pair together is what the skill would have to file to get in, which is the
  // change bc-ol4d rejected: it would put every handoff on the board, owned, forever.
  assert.equal(wantsAdvocate({ ...bead, priority: 0, labels: ['handoff', 'owner:adam'] }), true);
  // The other way in since bc-htoy, and the one that must *not* let a handoff through:
  // being an epic is enough at any priority, so the type is now the whole of what turns
  // this bead away. A regression that read the type loosely would show up right here.
  assert.equal(
    wantsAdvocate({ ...bead, type: 'epic', labels: ['handoff', 'owner:adam'] }),
    true,
    'a P1 epic with an owner is advocatable — that is bc-htoy'
  );
  assert.equal(
    wantsAdvocate({ ...bead, issue_type: 'epic', labels: ['handoff', 'owner:adam'] }),
    true,
    'and by `issue_type` too, which is the spelling a bd export carries'
  );
});

check('the handoff brief is not the discuss-a-question brief', () => {
  const brief = handoffPromptFor('beadcause', 'bc-hb7j');
  // The three sentences `promptFor` sends that would turn a successor into a discussion.
  assert.ok(!/don't answer it on my behalf/i.test(brief), 'a handoff is work, not a question to weigh in on');
  assert.ok(!/we'll decide together/i.test(brief));
  assert.ok(!/Answered in a Claude session/.test(brief), 'a successor must never close its handoff as answered');
  assert.ok(!/bd close /.test(brief), 'and must not be told to close it at all — the work decides that');
});

/* --------------------------------------------------- what the successor is told */

check('read it, claim it, continue from Next action', () => {
  const brief = handoffPromptFor('beadcause', 'bc-hb7j');
  assert.match(brief, /bd show bc-hb7j --json \| jq -r '\.\[0\]\.description'/, 'the byte-exact read');
  assert.match(brief, /node \S+\/bin\/claim\.js bc-hb7j/, 'the successor claims the handoff for its own session (bc-3jzrd)');
  assert.ok(!/bd update bc-hb7j --claim/.test(brief), 'never the actor-keyed claim two sessions can both win');
  assert.match(brief, /exits 3[\s\S]*\*\*stop\*\*/, 'and a refused claim stops the session');
  assert.match(brief, /## Next action/, 'and continues from the one section that says what to do');
  assert.match(brief, /UNVERIFIED/, 'a claim the handoff marked unverified is verified before it is relied on');
  assert.match(brief, /beadcause\/bc-hb7j/, 'the workspace is named, so `bd` in the window is unambiguous');
});

check("the fallback's words are the daemon's: bin/open-handoff says the same load-bearing lines", () => {
  // Which path opened the successor must not change what the successor does. Since
  // bc-nense the fallback is in this repo, so the two briefs can be held to each other.
  const src = read('bin', 'open-handoff');
  const END = 'blocked by its own child."';
  const prompt = src.slice(src.indexOf('PROMPT="'), src.indexOf(END) + END.length);
  assert.ok(prompt.length > 20, 'the PROMPT block moved — find it again rather than pass vacuously');
  assert.match(prompt, /bd show \$\{ID\} --json \| jq -r '\.\[0\]\.description'/, 'the byte-exact read');
  assert.match(prompt, /node \$\{CLAIM_BIN\} \$\{ID\}/, 'the session-keyed claim (bc-3jzrd)');
  assert.ok(!/bd update \$\{ID\} --claim/.test(prompt), 'not the actor-keyed one');
  assert.match(prompt, /exits 3, another live session/, 'and the stop on a refusal');
  assert.match(prompt, /Next action/, 'the section to continue from');
  assert.match(prompt, /UNVERIFIED/, 'verify before relying');
  assert.ok(!/bd close/.test(prompt), 'and never the discuss-and-close brief');
  assert.match(prompt, /bd comments add \$\{ID\}/, 'the status goes on the bead');
  assert.match(prompt, /--labels=human,author-decision/, 'and each question is its own human bead');
  // bc-or3e3: and under an effort, never the handoff it parks.
  assert.match(prompt, /--labels=human,author-decision --parent=<effort>/, 'filed under an effort');
  assert.match(prompt, /never \$\{ID\} itself/, 'and not under the bead it blocks');
});

check('a question the successor files carries --parent, and is told how to find one — bc-or3e3', () => {
  const brief = handoffPromptFor('beadcause', 'bc-hb7j');
  assert.match(brief, /--labels=human,author-decision --parent=<effort>/);
  assert.match(brief, /bd show bc-hb7j --json \| jq -r '\.\[0\]\.parent'/, 'where the effort comes from');
  assert.match(brief, /bd list --type=epic --status=open/, 'or the list to pick one from');
  assert.match(brief, /Never bc-hb7j itself/, 'never the handoff it then blocks');
});

check('before it stops, the successor writes to the tracker rather than the window', () => {
  // A parked window is closed and Adam resumes by session id — so anything the successor
  // only *said* is gone from view. Measured on ehden/eh-oac, 2026-10-22: two new questions
  // in its last message, no bead for either, window closed half an hour later.
  const brief = handoffPromptFor('beadcause', 'bc-hb7j');
  assert.match(brief, /bd comments add bc-hb7j/, 'where it stands goes on the handoff bead');
  assert.match(brief, /--labels=human,author-decision/, 'each question is a bead in the phone queue');
  assert.match(brief, /\*\*own\*\*\s+bead, one per question/, 'one per question, never a bundle');
  assert.match(brief, /RECOMMEND/, 'with a recommendation to choose against');
  assert.match(brief, /bd dep add bc-hb7j/, 'wired to block the handoff');
});

check('bare `bd show` is warned off by name, not just avoided', () => {
  const brief = handoffPromptFor('beadcause', 'bc-hb7j');
  // The reason travels with the instruction: a session told only "use --json" reaches for
  // the shorter command the moment the longer one is inconvenient. What it eats — the
  // backticks, the fences, the hard wrap — is the whole content of a handoff.
  assert.match(brief, /never with a bare `bd show`/i);
  assert.match(brief, /hard-wraps/);
});

check('the session names itself after the handoff', () => {
  assert.match(handoffPromptFor('beadcause', 'bc-hb7j'), /Name this session "Beadcause - handoff bc-hb7j"/);
  assert.match(handoffPromptFor('sorrel', 'sp-1a2'), /Name this session "Sorrel - handoff sp-1a2"/);
});

check('a multi-repo workspace tells the window which checkout it is', () => {
  const plain = handoffPromptFor('architecture', 'cl-4o4');
  assert.ok(!/checkout/.test(plain), 'a single-repo workspace says nothing about repos');
  const scoped = handoffPromptFor('architecture', 'cl-4o4', { name: 'atrium-service', token: 'atrium-service' });
  assert.match(scoped, /atrium-service/, 'and a scoped one names it');
  assert.match(scoped, /bin\/claim\.js cl-4o4/, 'without displacing the instructions');
});

/* ------------------------------------------------------------------ the wiring */

check('the route exists and is a POST', () => {
  const src = read('lib', 'server.js');
  assert.match(src, /if \(p === '\/api\/handoff' && req\.method === 'POST'\)/);
  assert.match(src, /openHandoffSession,/, 'and the opener is imported rather than reimplemented here');
});

check('the guards, in the order a refusal is cheapest', () => {
  const src = read('lib', 'server.js');
  const route = src.slice(src.indexOf("if (p === '/api/handoff'"));
  const door = route.slice(0, route.indexOf('/api/terminals'));
  assert.match(door, /cfg\.openSessions === false/, 'this door opens a session, so the switch applies to it');
  assert.match(door, /if \(OBSERVING\)/, 'an observer instance must not open windows on another Mac');
  assert.match(door, /BEAD_ID_RE\.test\(id\)/, 'nothing that is not a bead id goes near a command line');
  assert.match(door, /=== 'handoff'/, 'and the brief is only true of a handoff');
});

check('a bead that is gone is a 404, not a 500 with bd’s command line in it', () => {
  const src = read('lib', 'server.js');
  const route = src.slice(src.indexOf("if (p === '/api/handoff'"));
  const door = route.slice(0, route.indexOf('/api/terminals'));
  // This shipped wrong once and nothing noticed, which is the argument for pinning it.
  // `bd.show` **throws** for an id bd does not have — it does not resolve null — so the
  // `if (!issue) return 404` this door was written with was dead code, and a missing bead
  // came back 500 with bd's whole command line in the body, the actor's email address
  // included. Verified live against the running daemon on 2026-08-14 before the fix.
  //
  // The caller falls back to iTerm on any non-200, so the wrong status changed no
  // behaviour and would have sat there indefinitely. `loadBead` (lib/verdict.js) is the
  // one place bd's two spellings of "no such bead" are known, and the advocate door
  // already reads through it.
  assert.match(door, /await loadBead\(bd, ws, id\)/, 'the read goes through loadBead');
  assert.ok(!/await bd\.show\(ws, id\)/.test(door), 'and never a bare bd.show, whose null branch cannot fire');
});

check('never two successors on one handoff', () => {
  const src = read('lib', 'server.js');
  const route = src.slice(src.indexOf("if (p === '/api/handoff'"));
  const door = route.slice(0, route.indexOf('/api/terminals'));
  // The same rule the P0 door uses and for the same reason — `advocateSession` asks "is a
  // live session named after this bead, or did we launch one in the last minute", which
  // has nothing to do with advocacy. A `/handoff` retried through a slow launch must not
  // get a second window onto the same work.
  assert.match(door, /advocateSession\(liveSessions\(cfg\), id/);
  assert.match(door, /rememberAdvocateOpened\(/, 'a launch that worked has to be remembered');
  assert.match(door, /already\.opening/, 'and the minute before it names itself is a state, not a free second window');
});

check('a handoff is marked opening before the slow part, not after it (bc-t5inx)', () => {
  const src = read('lib', 'server.js');
  const route = src.slice(src.indexOf("if (p === '/api/handoff'"));
  const door = route.slice(0, route.indexOf('/api/terminals'));
  // 2026-10-31, dv-q52fe: the POST took 44 s, the client gave up at 20 and opened iTerm,
  // and the daemon opened its own window 24 s later — two successors on one handoff. The
  // mark used to land after the launch, so a second ask during those 44 s found nothing.
  const guard = door.indexOf('advocateSession(liveSessions(cfg), id, { openedAt');
  const mark = door.indexOf('rememberAdvocateOpened(key)');
  const endorse = door.indexOf('await endorse(bd, ws, issue)');
  const launch = door.indexOf('await openHandoffSession(');
  assert.ok(guard > 0 && mark > guard && endorse > mark, 'guard, then mark, then the first await');
  const between = door
    .slice(guard + 1, mark)
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
  assert.ok(!/\bawait\b/.test(between), 'nothing awaited between the check and the mark');
  // A window opened by hand while the endorse ran is registered by then and must win.
  const recheck = door.indexOf('advocateSession(liveSessions(cfg), id)', mark);
  assert.ok(recheck > endorse && recheck < launch, 'the live sessions are looked at again just before launching');
  assert.match(door, /catch \(err\) \{\s*forgetAdvocateOpening\(key\)/, 'a launch that threw takes its mark back');
  assert.match(door, /already: true/, 'the "somebody has it" 409s say so, for bin/open-handoff');
});

check('it endorses, like the door beside it', () => {
  const src = read('lib', 'server.js');
  const route = src.slice(src.indexOf("if (p === '/api/handoff'"));
  const door = route.slice(0, route.indexOf('/api/terminals'));
  // A handoff bead was filed by an agent moments ago, so it is held (lib/endorse.js). The
  // person who ran `/handoff` is present and asking; sending them to the endorsement queue
  // to release their own successor would be absurd.
  assert.match(door, /await endorse\(bd, ws, issue\)/);
});

check('the window is a worker session, not an agent one', () => {
  const src = read('lib', 'session.js');
  const fn = src.slice(src.indexOf('export async function openHandoffSession('));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /resolveSessionRepo\(cfg, workspace, bead\)/, "the bead's repo: label picks the checkout");
  assert.match(body, /handoffPromptFor\(workspace\.name, id, repo\)/);
  assert.ok(!/agent: /.test(body), 'no foundation override — a handoff successor is an ordinary worker');
  assert.match(body, /bead: id, workspace: workspace\.name/, 'and it is registered against its bead');
});

/* ----------------------------------------------- the fallback half of Step 6 */

/**
 * `bin/open-handoff`, run for real. Two facts are pinned, and they pull in
 * opposite directions, which is why both are here:
 *
 * - the **`cd` must be the checkout**, even when `-d` names a worktree and even when `-d`
 *   is omitted and `$PWD` is one. That is the bc-tstol fix.
 * - the **workspace must not move** when it redirects. `-d` does two jobs — it derives the
 *   beads workspace on the daemon path and it is the `cd` on the fallback — and the whole
 *   reason the wrong value survived so long is that it was *correct* for the first job.
 *   A "fix" that redirected the workspace too would file the successor's `bd` calls into a
 *   different graph than the handoff, which is a worse bug than the one being fixed.
 *
 * A stub `claude` goes on `PATH` (the script refuses to plan a window without one), a stub
 * `bd` answers `where --json` the way the real one does (BEADS_DIR if set, else the nearest
 * `.beads` above the cwd), and a one-route stand-in for the daemon answers `/api/health`,
 * which is what makes the script print the workspace it derived. Nothing opens and nothing is POSTed: `--dry-run` returns
 * before both AppleScript and `/api/handoff`.
 *
 * The stand-in is a **separate process**, deliberately. An `http.createServer` in this
 * process cannot answer, because `spawnSync` blocks the event loop for the whole of the
 * script's 2-second health probe — the daemon path would silently never be taken and
 * every assertion below would pass against the fallback for the wrong reason.
 */
const OPENER = path.join(ROOT, 'bin', 'open-handoff');
const haveTools = ['curl', 'jq'].every((c) => spawnSync('command', ['-v', c], { shell: true }).status === 0);

if (!haveTools) {
  console.log('  (curl or jq is missing — bin/open-handoff needs both, so its half is not checked here)');
} else {
  console.log('bin/open-handoff — where the fallback puts the successor');

  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'home-')));
  const stub = path.join(home, 'bin');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  // `bd where`, as the real one answers it: BEADS_DIR when set, else the nearest .beads
  // walking up from the cwd. The script must ask with BEADS_DIR unset — this suite's own
  // environment usually carries one — or every directory resolves to the caller's graph.
  fs.writeFileSync(
    path.join(stub, 'bd'),
    [
      '#!/bin/sh',
      // `show <id> --json`, for the host:mac check (bc-d2ope): whatever $HOME/show.json holds.
      'if [ "$1" = show ]; then cat "$HOME/show.json" 2>/dev/null || echo "[]"; exit 0; fi',
      '[ "$1" = where ] || exit 1',
      'if [ -n "$BEADS_DIR" ]; then printf \'{"path":"%s"}\\n\' "$BEADS_DIR"; exit 0; fi',
      'd="$(pwd -P)"',
      'while [ "$d" != / ]; do',
      '  if [ -d "$d/.beads" ]; then printf \'{"path":"%s"}\\n\' "$d/.beads"; exit 0; fi',
      '  d="$(dirname "$d")"',
      'done',
      'echo \'{"error":"no_beads_directory"}\'',
      'exit 1',
      '',
    ].join('\n'),
    { mode: 0o755 }
  );

  // Under a fake $HOME with no shell startup file, so the fresh shell the script asks from
  // has only the walk-up rule to go on.
  const main = path.join(home, 'projects', 'wsrepo');
  fs.mkdirSync(path.join(main, '.beads'), { recursive: true });
  const stray = path.join(home, 'elsewhere');
  fs.mkdirSync(stray, { recursive: true });
  fs.mkdirSync(path.join(main, '.claude', 'worktrees'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: main, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(main, 'README.md'), 'hi\n');
  git('add', '-A');
  git('commit', '-qm', 'first');
  const wt = path.join(main, '.claude', 'worktrees', 'wt');
  git('worktree', 'add', '-q', '-b', 'worktree-wt', wt);

  // A remote workspace's checkout, with its `dir` in config; and one with no `dir`, found the
  // way lib/remotews.js findWorkspace finds it — at ~/beads/<name>/.beads.
  const remote = path.join(home, 'projects', 'remoterepo');
  fs.mkdirSync(path.join(remote, '.beads'), { recursive: true });
  const remote2 = path.join(home, 'beads', 'rws2');
  fs.mkdirSync(path.join(remote2, '.beads'), { recursive: true });

  // bc-7xgdr: a graph that writes `mp-`, known only by its one database directory (no
  // metadata.json), and the checkout's own graph made to say it writes `bc-`, so that an
  // mp- handoff from the checkout is a mismatch the script can see.
  const mpws = path.join(home, 'beads', 'mpws', '.beads');
  fs.mkdirSync(path.join(mpws, 'embeddeddolt', 'mp'), { recursive: true });
  fs.writeFileSync(path.join(main, '.beads', 'metadata.json'), JSON.stringify({ dolt_database: 'bc' }));

  const portFile = path.join(home, 'health-port');
  const daemon = spawn(
    process.execPath,
    [
      '-e',
      "const http=require('http'),fs=require('fs');" +
        "const s=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'application/json'});" +
        "r.end(JSON.stringify({ok:true,workspaces:['wsrepo','rws','rws2','mpws']}))});" +
        "s.listen(0,'127.0.0.1',()=>fs.writeFileSync(process.argv[1],String(s.address().port)))",
      portFile,
    ],
    { stdio: 'ignore' }
  );
  let port = '';
  for (let i = 0; i < 200 && !port; i += 1) {
    try {
      port = fs.readFileSync(portFile, 'utf8').trim();
    } catch {
      spawnSync('sleep', ['0.05']);
    }
  }
  fs.mkdirSync(path.join(home, '.config', 'beadcause'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.config', 'beadcause', 'config.json'),
    JSON.stringify({
      port: Number(port),
      token: 'test-token',
      workspaces: [
        { name: 'wsrepo', dir: path.join(main, '.beads') },
        { name: 'mpws', dir: mpws },
      ],
      // Another machine's (bc-d2ope). `localhost`, not 127.0.0.1, so the emitted base says
      // which daemon was chosen; the same stand-in answers both.
      remoteWorkspaces: {
        rws: { url: `http://localhost:${port}/`, token: 'remote-token', dir: path.join(remote, '.beads') },
        rws2: { url: `http://localhost:${port}` },
      },
    })
  );

  const esc = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The emitted line is `cd <dir> || return`, so the directory is anchored on both sides:
  // a substring match would pass for a cd into a *subdirectory* of the checkout too.
  const cdLine = (dir) => new RegExp(`^cd ${esc(dir)} \\|\\| return$`, 'm');

  const env = { ...process.env };
  delete env.ZDOTDIR; // would point the fresh shell at a real startup file
  // `bin/open-handoff` asks `uname -s` which fallback to take. A stub earlier on PATH answers
  // for it, so the iTerm branch (--dry-run stops before osascript) runs on Linux too.
  const unameStub = (name) => {
    const dir = path.join(home, 'uname-' + name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'uname'), '#!/bin/sh\necho ' + name + '\n', { mode: 0o755 });
    return dir;
  };
  const fakeOs = { Darwin: unameStub('Darwin'), Linux: unameStub('Linux') };
  const opener = (args, cwd, os = 'Darwin', id = 'bc-hb7j') => {
    const r = spawnSync('bash', [OPENER, id, '--dry-run', ...args], {
      encoding: 'utf8',
      timeout: 60000,
      cwd,
      env: {
        ...env,
        HOME: home,
        BEADCAUSE_CONFIG_DIR: path.join(home, '.config', 'beadcause'),
        // The caller's graph, which is never the answer for -d: the script has to ask
        // with this unset or every directory resolves to it.
        BEADS_DIR: path.join(home, 'callers-graph', '.beads'),
        PATH: `${fakeOs[os]}:${stub}:${process.env.PATH}`,
      },
    });
    return { code: r.status, out: r.stdout || '', err: r.stderr || '', all: `${r.stdout || ''}${r.stderr || ''}` };
  };

  check('-d a worktree opens in the parent checkout, and says it redirected', () => {
    const r = opener(['--no-daemon', '-d', wt]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, cdLine(main), `the emitted cd is not the checkout:\n${r.all}`);
    assert.ok(!/^cd .*worktrees\/wt/m.test(r.out), `it cd'd into the worktree:\n${r.out}`);
    // A silent cd somewhere other than what was asked for is its own trap.
    assert.match(r.err, /was a worktree/, `the redirect has to be visible: ${r.err}`);
    assert.match(r.err, /worktrees\/wt/, r.err);
  });

  check('and so does the $PWD default, which is how it actually happened', () => {
    // Nobody passed `-d <worktree>` on purpose; the skill said to pass the session's
    // primary working directory, which for a session in a worktree *is* the worktree —
    // and `DIR="$PWD"` reaches the same place with no flag at all.
    const r = opener(['--no-daemon'], wt);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, cdLine(main), r.all);
    assert.match(r.err, /was a worktree/, r.err);
  });

  check('a checkout is left exactly as given, with nothing said about it', () => {
    const r = opener(['--no-daemon', '-d', main]);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, cdLine(main), r.all);
    assert.ok(!/was a worktree/.test(r.err), `nothing was redirected, so nothing should be said: ${r.err}`);
  });

  check('the workspace is the same either way — the redirect must not move the graph', () => {
    // This is the assertion that keeps the fix honest. Both spellings strip to `wsrepo` by
    // the `_bd_set_workspace` rule, which is why passing the worktree was harmless on the
    // daemon path and fatal on the fallback; the fix has to preserve the harmless half.
    const ws = (r) => {
      const m = r.all.match(/POST \/api\/handoff\s+(\{.*\})/);
      assert.ok(m, `the daemon path was not taken, so this asserts nothing:\n${r.all}`);
      return JSON.parse(m[1]).workspace;
    };
    assert.equal(ws(opener(['-d', wt])), 'wsrepo');
    assert.equal(ws(opener(['-d', main])), 'wsrepo');
  });

  check('a directory no configured workspace holds skips the daemon, says why, and still opens', () => {
    // The personal rule this replaced guessed a workspace for any path; a guess is a POST
    // into the wrong graph. Unknown is said out loud, and the window opens regardless.
    // The id's prefix is one no workspace writes: since bc-7xgdr a prefix some workspace
    // does write is an answer, not a guess (checked further down).
    const r = opener(['-d', stray], undefined, 'Darwin', 'zz-hb7j');
    assert.equal(r.code, 0, r.all);
    assert.ok(!/POST \/api\/handoff/.test(r.all), `it asked the daemon about a workspace it made up:\n${r.all}`);
    assert.match(r.err, /no workspace .* pass -w/, r.err);
    assert.match(r.out, cdLine(stray), r.all);
  });

  check('off a Mac the fallback hands over a paste-it instruction instead of opening anything', () => {
    // The other branch of open_iterm, the one a Linux host takes: no cd line, no window,
    // exit 4, and the kickoff printed so it can be pasted. Run on either OS via the uname stub.
    const r = opener(['--no-daemon', '-d', main], undefined, 'Linux');
    assert.equal(r.code, 4, r.all);
    assert.match(r.err, /this host is not macOS/, r.all);
    assert.match(r.err, /node \/\S+\/bin\/claim\.js bc-hb7j/, 'the kickoff is printed, with the claim by absolute path');
    assert.ok(!/^cd /m.test(r.out), `it planned a window on a host with no terminal:\n${r.all}`);
  });

  check('-w still decides when given', () => {
    const r = opener(['-d', stray, '-w', 'wsrepo']);
    const m = r.all.match(/POST \/api\/handoff\s+(\{.*\})/);
    assert.ok(m, r.all);
    assert.equal(JSON.parse(m[1]).workspace, 'wsrepo');
  });

  /* ----------------------- a workspace another daemon serves goes there (bc-d2ope) */

  const asked = (r) => {
    const m = r.all.match(/would ask the beadcause on (\S+):\n\s+POST \/api\/handoff\s+(\{.*\})/);
    assert.ok(m, `the daemon path was not taken:\n${r.all}`);
    return { base: m[1], ws: JSON.parse(m[2]).workspace };
  };

  check('a remoteWorkspaces name is sent to that daemon, not to loopback', () => {
    // The laptop serves only the work graph; every personal one is studio's. Before this the
    // script matched `.workspaces[]` alone, found nothing, and opened a local iTerm.
    assert.deepEqual(asked(opener(['-d', remote])), { base: `http://localhost:${port}`, ws: 'rws' });
  });

  check('one with no `dir` is found at ~/beads/<name>, like findWorkspace', () => {
    assert.deepEqual(asked(opener(['-d', remote2])), { base: `http://localhost:${port}`, ws: 'rws2' });
  });

  check('a local workspace still goes to loopback', () => {
    assert.deepEqual(asked(opener(['-d', main])), { base: `http://127.0.0.1:${port}`, ws: 'wsrepo' });
  });

  check('a host:mac handoff is not sent to another machine — it opens here', () => {
    fs.writeFileSync(path.join(home, 'show.json'), JSON.stringify([{ id: 'bc-hb7j', labels: ['handoff', 'host:mac'] }]));
    try {
      const r = opener(['-d', remote]);
      assert.equal(r.code, 0, r.all);
      assert.ok(!/POST \/api\/handoff/.test(r.all), `it sent a Mac-only handoff away:\n${r.all}`);
      assert.match(r.err, /host:mac/, r.all);
      assert.match(r.out, cdLine(remote), r.all);
      // And only to *another* machine: the local daemon may still have it.
      assert.equal(asked(opener(['-d', main])).ws, 'wsrepo');
    } finally {
      fs.rmSync(path.join(home, 'show.json'), { force: true });
    }
  });

  /* ------------- the folder's graph is not the handoff's: the id prefix decides (bc-7xgdr) */

  check('a folder resolving a different graph opens in the workspace the id prefix names, and says so', () => {
    // daw-mcp has no .beads, so bd there walked up to beadcause's graph, while its
    // handoff mp-1e3 was filed in melody-app's. The script gave up on the daemon.
    const r = opener(['-d', main], undefined, 'Darwin', 'mp-1e3');
    assert.deepEqual(asked(r), { base: `http://127.0.0.1:${port}`, ws: 'mpws' });
    assert.match(r.err, /'wsrepo' graph, which does not have mp-1e3 — using 'mpws'/, r.all);
  });

  check('so does a folder resolving no graph at all', () => {
    const r = opener(['-d', stray], undefined, 'Darwin', 'mp-1e3');
    assert.equal(asked(r).ws, 'mpws');
  });

  check('a matching prefix, or a graph whose prefix cannot be read, is left alone', () => {
    // wsrepo writes bc-, so bc-hb7j stays; rws's graph has no prefix on disk, so it is trusted.
    const same = opener(['-d', main]);
    assert.equal(asked(same).ws, 'wsrepo');
    assert.ok(!/does not have/.test(same.err), same.err);
    assert.equal(asked(opener(['-d', remote], undefined, 'Darwin', 'mp-1e3')).ws, 'rws');
  });

  check('a graph whose database name differs but which bd shows has the id keeps it', () => {
    // A database name is not an issue prefix (one real graph: database `sm`, ids `sl-`), and a graph
    // can hold imported ids. Only a graph bd says lacks the id is passed over (#662 review c2).
    const show = path.join(home, 'show.json');
    fs.writeFileSync(show, JSON.stringify([{ id: 'mp-1e3' }]));
    try {
      const r = opener(['-d', main], undefined, 'Darwin', 'mp-1e3');
      assert.equal(asked(r).ws, 'wsrepo', r.all);
      assert.ok(!/does not have/.test(r.err), r.err);
    } finally {
      fs.rmSync(show, { force: true });
    }
  });

  check('and -w still beats the prefix', () => {
    assert.equal(asked(opener(['-d', main, '-w', 'wsrepo'], undefined, 'Darwin', 'mp-1e3')).ws, 'wsrepo');
  });

  check('a config jq cannot read still ends in the fallback, never in silence', () => {
    // The prefix lookups run jq over the config under set -euo pipefail; a failing jq must
    // not take the script down before it says how to open the handoff by hand (#662 review).
    const cfg = path.join(home, '.config', 'beadcause', 'config.json');
    const good = fs.readFileSync(cfg, 'utf8');
    try {
      for (const bad of ['not json', JSON.stringify({ remoteWorkspaces: { x: 'a string' } })]) {
        fs.writeFileSync(cfg, bad);
        for (const d of [stray, main]) {
          const r = opener(['-d', d], undefined, 'Linux', 'zz-1');
          assert.equal(r.code, 4, `${bad} / ${d}:\n${r.all}`);
          assert.match(r.err, /paste this into a new claude session/, r.all);
          assert.match(r.err, /claim\.js zz-1/, r.all);
        }
      }
    } finally {
      fs.writeFileSync(cfg, good);
    }
  });

  daemon.kill();

  /* ---------------------------------- a slow daemon is not a refusal (bc-t5inx) */
  //
  // The script for real, no --dry-run, against a stand-in that answers /api/handoff the
  // way the daemon can: slowly, with a 409 `already`, with an ordinary 409, or not at all.
  // `osascript` is stubbed to write a line to a file, so "would it have opened iTerm" is
  // read off that file rather than off the script's own account of itself.
  console.log('bin/open-handoff — a slow daemon gives one successor, not two');

  const modeFile = path.join(home, 'mode');
  const postsFile = path.join(home, 'posts');
  const itermFile = path.join(home, 'iterm');
  fs.writeFileSync(
    path.join(stub, 'osascript'),
    `#!/bin/sh\ncat >/dev/null\necho opened >> ${JSON.stringify(itermFile)}\n`,
    { mode: 0o755 }
  );
  const port2File = path.join(home, 'slow-port');
  const slow = spawn(
    process.execPath,
    [
      '-e',
      "const http=require('http'),fs=require('fs');const [pf,mf,cf]=process.argv.slice(1);" +
        "const send=(r,c,b)=>{r.writeHead(c,{'content-type':'application/json'});r.end(JSON.stringify(b))};" +
        "const s=http.createServer((q,r)=>{if(q.url==='/api/health')return send(r,200,{ok:true,workspaces:['wsrepo']});" +
        "q.resume();q.on('end',()=>{fs.appendFileSync(cf,'x');const n=fs.readFileSync(cf,'utf8').length;" +
        "const m=fs.readFileSync(mf,'utf8').trim();" +
        "const taken={error:'already has a session opening',already:true,opening:true};" +
        "if(m==='slow'){if(n===1)return setTimeout(()=>send(r,200,{ok:true,dir:'/x'}),3000);return send(r,409,taken)}" +
        "if(m==='taken')return send(r,409,taken);" +
        "if(m==='nothandoff')return send(r,409,{error:'not a handoff'});" +
        "if(m==='hang')return setTimeout(()=>send(r,200,{ok:true}),6000);" +
        "send(r,200,{ok:true,dir:'/x'})})});" +
        "s.listen(0,'127.0.0.1',()=>fs.writeFileSync(pf,String(s.address().port)))",
      port2File,
      modeFile,
      postsFile,
    ],
    { stdio: 'ignore' }
  );
  let port2 = '';
  for (let i = 0; i < 200 && !port2; i += 1) {
    try {
      port2 = fs.readFileSync(port2File, 'utf8').trim();
    } catch {
      spawnSync('sleep', ['0.05']);
    }
  }
  fs.writeFileSync(
    path.join(home, '.config', 'beadcause', 'config.json'),
    JSON.stringify({ port: Number(port2), token: 'test-token', workspaces: [{ name: 'wsrepo', dir: path.join(main, '.beads') }] })
  );

  const live = (mode) => {
    fs.writeFileSync(modeFile, mode);
    fs.writeFileSync(postsFile, '');
    fs.rmSync(itermFile, { force: true });
    const r = spawnSync('bash', [OPENER, 'bc-hb7j', '-d', main], {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...env,
        HOME: home,
        BEADCAUSE_CONFIG_DIR: path.join(home, '.config', 'beadcause'),
        BEADS_DIR: path.join(home, 'callers-graph', '.beads'),
        PATH: `${stub}:${process.env.PATH}`,
        OPEN_HANDOFF_TIMEOUT: '1',
      },
    });
    return {
      code: r.status,
      err: r.stderr || '',
      all: `${r.stdout || ''}${r.stderr || ''}`,
      posts: fs.readFileSync(postsFile, 'utf8').length,
      iterm: fs.existsSync(itermFile),
    };
  };

  check('a POST that times out is asked again, and the daemon having it opens nothing more', () => {
    // dv-q52fe exactly: the daemon is still launching when the client gives up.
    const r = live('slow');
    assert.equal(r.iterm, false, `it opened iTerm on a timeout — the second successor:\n${r.all}`);
    assert.equal(r.code, 0, r.all);
    assert.equal(r.posts, 2, `one ask, one re-ask:\n${r.all}`);
    assert.match(r.err, /asking again/, r.all);
    assert.match(r.err, /already has/, r.all);
  });

  check('a 409 that says somebody has it is the guard working, not a refusal', () => {
    const r = live('taken');
    assert.equal(r.iterm, false, r.all);
    assert.equal(r.code, 0, r.all);
    assert.equal(r.posts, 1, r.all);
  });

  // Needs the real Darwin branch end to end (lsappinfo, osascript), so a Mac only.
  if (process.platform === 'darwin') check('any other 409 still falls through to iTerm, so a handoff never opens nothing', () => {
    const r = live('nothandoff');
    assert.equal(r.iterm, true, `an ordinary refusal must still open the fallback:\n${r.all}`);
    assert.match(r.err, /refused \(409/, r.all);
  });

  check('a daemon that never answers opens nothing, exits 4, and prints the kickoff', () => {
    const r = live('hang');
    assert.equal(r.iterm, false, r.all);
    assert.equal(r.code, 4, r.all);
    assert.equal(r.posts, 2, r.all);
    assert.match(r.err, /node \/\S+\/bin\/claim\.js bc-hb7j/, 'the kickoff is printed for pasting, with the claim by absolute path');
  });

  slow.kill();
}

/* ------------------------------------------------------------------------ done */

await cleanupTmp(tmp);
console.log(failures ? `\n\x1b[31m${failures} of ${ran} failed\x1b[0m\n` : `\n${ran} passed\n`);
process.exit(failures ? 1 : 0);
