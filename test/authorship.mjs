#!/usr/bin/env node
/**
 * No agent claims who wrote something without having checked.
 *
 *     npm test
 *     node test/authorship.mjs
 *
 * bc-vlv9c. Three times in one afternoon, two agents read `created_by` and asserted
 * authorship from it — twice wrongly, once rightly off reasoning that could not have
 * supported it. `created_by` is a byline: `beadcause` for everything the daemon files
 * however many sessions are running, the flat string `agent` for an agent's own `bd`
 * (lib/byline.js chose that on purpose), and a git identity for anything typed by hand,
 * which in a personal workspace is one address for everybody. There is no session in it.
 *
 * The fix is a prompt, because there is nothing to guard: reading the field is not an
 * error, and no code can tell an agent quoting it from an agent concluding from it. So
 * what this suite holds is that the sentence reaches every agent, and that it stays true:
 *
 *   1. **The brief says the two things it exists to say** — that `created_by` cannot
 *      distinguish sessions, and what command answers file authorship instead. A brief
 *      that forbids the inference without naming the alternative is a brief an agent in
 *      a hurry walks past, which is what happened to a note in the session that filed
 *      this.
 *   2. **Every command it names is one that actually runs here.** The four evidence
 *      commands are executed against this checkout. A brief promising an answer the repo
 *      cannot give is worse than no brief: the agent runs it, gets an error, and is back
 *      to guessing with a clear conscience.
 *   3. **The chat session gets the rule and no commands.** Its `allowedTools` are
 *      read-only `bd` and its own role promises "Bash is read-only `bd` and nothing
 *      else"; four `git` invocations it would be denied is the brief and the command
 *      disagreeing, which is the failure test/land.mjs is built around.
 *   4. **All five prompt builders still interpolate it**, as source assertions with
 *      comments blanked. Driving them for real means spawning `claude`, so the seam is
 *      pinned where it is written — the shape test/surveybrief.mjs uses. This is the
 *      check that earns its keep: a sixth agent kind, or a call site refactored away,
 *      is a red here rather than one population quietly losing the rule.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorshipBrief } from '../lib/byline.js';
import { blankComments } from '../lib/evidence.js';
import { FILED_LABEL, FILED_WHILE_PREFIX } from '../lib/filing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (f) => blankComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));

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

const brief = authorshipBrief();
const chat = authorshipBrief({ shell: false });

console.log('\nauthorship brief\n');

/* ------------------------------------------------------ what the brief has to say */

check('it forbids the claim, not merely the field', () => {
  assert.match(brief, /Never say who wrote something you have not checked/);
  // Naming the four shapes matters more than the rule: every incident was a *different*
  // one of them, and an agent that reads "do not guess authorship" as being about files
  // still tells someone who filed a bead.
  for (const shape of [/who filed a bead/, /whose file/, /which session/, /which agent/]) {
    assert.match(brief, shape, `the brief no longer names ${shape}`);
  }
});

check('it says why created_by cannot answer it, rather than just that it cannot', () => {
  assert.match(brief, /`created_by` cannot answer any of it/);
  assert.match(brief, /There is no session in it at all/, 'the reason is gone');
  // The half an agent has to be told twice: a right answer off this field is still a
  // wrong argument, and nothing about it feeling right will flag that.
  assert.match(brief, /Guessing right is not better than guessing\nwrong/);
});

check('and it hands over the "I have not checked" sentence', () => {
  for (const text of [brief, chat]) assert.match(text, /I have not checked who wrote this/);
});

/* --------------------------------------------- and every command in it actually runs */

const COMMANDS = [
  ['who last touched a file', ['log', '-1', '--format=%h %an %ad', '--', 'lib/byline.js']],
  ['who wrote particular lines', ['log', '-L', '1,3:lib/byline.js', '--max-count=1']],
  ['which bead and session a commit came from', ['log', '--notes=beadcause', '-1', '--format=%h%n%N', 'HEAD']],
];

check('the two labels it names are the two lib/filing.js writes', () => {
  // Pinned to the constants rather than to what is in the tracker today: the chain from a
  // bead back to the run that filed it is only as real as these two strings, and a rename
  // here would leave the brief telling every agent to grep for a label nothing writes. It
  // resolved for 29 of the 33 `agent-filed` beads in this tracker on 2026-08-28 — the four
  // it missed were a sibling workspace's bead, an epic, and a run still open, which is the
  // "it does not always close" the brief admits to.
  assert.match(brief, new RegExp(`\\\`${FILED_LABEL}\\\``), 'the provenance label was renamed out from under the brief');
  assert.match(brief, new RegExp(`\\\`${FILED_WHILE_PREFIX}<bead>\\\``), 'the filed-while label was renamed out from under the brief');
});

check('the brief names exactly the commands this suite runs', () => {
  assert.match(brief, /git log -1 --format='%h %an %ad' -- <path>/);
  assert.match(brief, /git log -L <a>,<b>:<path>/);
  assert.match(brief, /git log --notes=beadcause <sha>/);
  assert.match(brief, /git cat-file -p refs\/beadcause\/sessions\/<bead>:meta\.json/);
});

for (const [what, args] of COMMANDS) {
  check(`\`git ${args[0]} …\` answers "${what}" in this checkout`, () => {
    // Not a snapshot of the output — a fresh clone has no notes ref and every sha here
    // differs. All that is asserted is that git accepts the invocation the brief hands
    // an agent, which is the half that rots when a flag is mistyped into the prompt.
    execFileSync('git', args, { cwd: ROOT, stdio: 'pipe' });
  });
}

check('`git cat-file -p refs/beadcause/sessions/<bead>:meta.json` reads a real session record', () => {
  const refs = execFileSync('git', ['for-each-ref', 'refs/beadcause/sessions', '--format=%(refname)', '--count=1'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  // A checkout that has never run a session has no such ref, and that is not a failure of
  // the brief — it is a repo with nothing to look up. Assert the shape only where there
  // is one to assert against.
  if (!refs) return;
  const meta = JSON.parse(execFileSync('git', ['cat-file', '-p', `${refs}:meta.json`], { cwd: ROOT, encoding: 'utf8' }));
  assert.ok(meta.sessionId, 'the session record no longer carries the session it names');
  assert.ok(meta.bead, 'nor the bead');
});

/* ------------------------------------------------ the window that cannot run any of it */

check('the chat session is given the rule without commands it would be denied', () => {
  assert.match(chat, /Never say who wrote something you have not checked/, 'the rule went with the commands');
  // Indented lines only: the paragraph above legitimately says the words "git identity",
  // and it is the command block — the thing an agent would copy and be denied — that must
  // not be there.
  const commands = chat.split('\n').filter((l) => /^\s+\S/.test(l));
  assert.deepEqual(commands, [], `the chat brief still hands out commands: ${commands.join(' | ')}`);
  assert.match(chat, /read-only\s+`bd`/, 'it no longer says why it cannot check');
});

check('and it is the chat session, and only it, that is handed that variant', () => {
  const consoleSrc = source('lib/console.js');
  assert.match(consoleSrc, /authorshipBrief\(\{ shell: false \}\)/, 'the chat session lost the shell-less brief');
  for (const f of ['lib/session.js', 'lib/advocateprompt.js', 'lib/dispatch.js', 'lib/jiraingest.js']) {
    assert.ok(!/shell: false/.test(source(f)), `${f} is now given the brief for a window with no shell`);
  }
});

/* ------------------------------------------------------------------ every call site */

// The five places a system prompt is composed. Each pairs the brief with `memoryBrief`,
// which is the existing every-agent text and so the honest marker for "this list is
// complete": a new agent kind that needs one needs the other.
const SITES = ['lib/session.js', 'lib/console.js', 'lib/advocateprompt.js', 'lib/dispatch.js', 'lib/jiraingest.js'];

for (const f of SITES) {
  check(`${f} interpolates the brief into the prompt it builds`, () => {
    const code = source(f);
    assert.match(code, /import \{ authorshipBrief \} from '\.\/byline\.js';/, 'the import is gone');
    // Not `${authorshipBrief(` — session.js joins its prompt parts as an array rather
    // than interpolating them, and pinning the punctuation would fail the one call site
    // that is composed differently rather than the one that is missing.
    const calls = code.split('authorshipBrief(').length - 1;
    assert.ok(calls >= 1, 'it is imported but never put in a prompt');
  });
}

check('and nothing else composes an every-agent prompt without it', () => {
  const missing = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'lib'))) {
    if (!f.endsWith('.js') || SITES.includes(`lib/${f}`)) continue;
    const code = source(`lib/${f}`);
    if (/\bmemoryBrief\(/.test(code) && !/\bauthorshipBrief\(/.test(code)) missing.push(f);
  }
  assert.deepEqual(missing, [], `these hand an agent the memory brief and not the authorship one: ${missing.join(', ')}`);
});

console.log(`\n${ran - failures}/${ran} passed\n`);
if (failures) process.exit(1);
