/**
 * Whether a delivery has gate evidence for the exact commit it is about to push — and, when
 * it has, the `--tests` sentence that evidence supports.
 *
 * bc-ip8t0.5: tests were honour-system at delivery. `--tests` on `bin/deliver.js` was free
 * text, every gate command (`b7e-gate`, `b7e-shipgate`, `b7e-gated`, `b7e-verified`) was
 * opt-in, and over ten days the call log showed `b7e-gate` called twice and `b7e-shipgate`
 * not at all. Pull-request CI only runs the narrowed "affected" suites, so the one place a
 * fuller local run could be checked was the delivery itself, and it checked nothing.
 *
 * So a code delivery now needs a **green `lib/gaterun.js` record whose tree is the branch
 * head**: a run that ended `ok`, that `compareToTree` says saw exactly what HEAD holds.
 * Two runs count that a plain `run.sha === HEAD` check would wrongly refuse:
 *
 * - a gate run over a dirty tree, then committed byte for byte — `run.sha` is the parent,
 *   but the tree it tested *is* HEAD's, and that is the ordinary order of work;
 * - a file untracked during the run and `git add`ed afterwards — `compareToTree` already
 *   nets that out (bc-dgx7.49).
 *
 * And one run that `sha === HEAD` would wrongly accept is refused: a run at HEAD over a
 * tree with uncommitted edits in it, which tested something nobody is delivering.
 *
 * What is **not** gated, and why:
 *
 * - a repo with no gate at all. Only a checkout that carries `bin/b7e-gate` and
 *   `scripts/test.mjs` (beadcause and its forks) or declares a Python arm in
 *   `.beadcause/gate.json` (lib/pygate.js) can ever produce a record, so asking any other
 *   repo for one would refuse every delivery it makes. Those keep the typed `--tests`.
 * - a docs-only diff (`DOC_RE` below) — there is nothing for a suite to execute.
 * - a branch with nothing ahead — that path is `landHere`'s, over work already merged.
 * - `--review` — the session has already said a human should look before anything merges,
 *   which is the bead's own escape hatch; the typed `--tests` is passed through unchanged.
 *
 * Candidates are found cheaply before any are compared: only runs that ended `ok`, written
 * after the branch's merge-base was committed, whose recorded `sha` is a commit on this
 * branch (or the merge-base itself). Each surviving candidate costs one `compareToTree`,
 * newest first, and the first match wins.
 */
import fs from 'node:fs';
import path from 'node:path';
import { git, ok } from './gitref.js';
import { compareToTree, listRunFiles, readRun, runsDir } from './gaterun.js';
import { GATE_DECL_REL } from './pygate.js';

/** A path with no code in it: prose, by extension. */
export const DOC_RE = /\.(md|markdown|txt|rst)$/i;

/** True when every changed file is prose — an empty list is not docs-only, it is no diff. */
export function docsOnly(files) {
  return files.length > 0 && files.every((f) => DOC_RE.test(f));
}

/** `'node'`, `'python'`, or `null` when this checkout has no gate that writes a run record. */
export function gateArm(dir) {
  if (fs.existsSync(path.join(dir, GATE_DECL_REL))) return 'python';
  if (fs.existsSync(path.join(dir, 'bin', 'b7e-gate')) && fs.existsSync(path.join(dir, 'scripts', 'test.mjs'))) {
    return 'node';
  }
  return null;
}

/**
 * The one command that produces the record this asks for. `--dir` is spelt out because a
 * `b7e-*` typed by name runs the *main checkout's* bin, whose default tree is the main
 * checkout — not the worktree being delivered.
 */
export function gateCommand(dir, arm) {
  const quoted = /[^\w./-]/.test(dir) ? `'${dir.replace(/'/g, `'\\''`)}'` : dir;
  return arm === 'python' ? `b7e-gate --dir ${quoted}` : `b7e-shipgate --dir ${quoted}`;
}

const short = (sha) => String(sha || '').slice(0, 8);

/** The `--tests` sentence a matched run supports — built from the record, never typed. */
export function testsLine(run, { head, typed = '' } = {}) {
  const n = run.done ?? (run.results || []).length;
  const what = run.selection?.reason || `${n} suite${n === 1 ? '' : 's'}`;
  const secs = Number.isFinite(run.elapsedSeconds) ? ` in ${run.elapsedSeconds}s` : '';
  const at = run.sha === head ? `at ${short(head)}` : `on a tree identical to ${short(head)} (gated before it was committed)`;
  const line = `b7e-gate run ${run.runId} ${at}: ${what} — all ${n} passed${secs}`;
  const note = String(typed || '').trim();
  return note ? `${line}. Worker's note: ${note}` : line;
}

/** Files changed on the branch since it left `upstream`. */
async function changedFiles(dir, upstream) {
  const out = (await ok(git(dir, ['diff', '--name-only', `${upstream}...HEAD`]))) || '';
  return out.split('\n').filter(Boolean);
}

/**
 * The newest green run whose tree is HEAD's, or null. `runs` lets a test hand in run
 * files directly; otherwise they come from the shared `.claude/gate-runs` directory.
 */
export async function findGreenRun(dir, { upstream, runs } = {}) {
  const head = ((await ok(git(dir, ['rev-parse', 'HEAD']))) || '').trim();
  if (!head) return null;
  const mergeBase = ((await ok(git(dir, ['merge-base', upstream, 'HEAD']))) || '').trim();
  const onBranch = new Set(
    ((await ok(git(dir, ['rev-list', `${upstream}..HEAD`]))) || '').split('\n').filter(Boolean)
  );
  if (mergeBase) onBranch.add(mergeBase);
  onBranch.add(head);
  const since = mergeBase ? Number(((await ok(git(dir, ['show', '-s', '--format=%ct', mergeBase]))) || '0').trim()) * 1000 : 0;

  const files = runs || listRunFiles(await runsDir(dir).catch(() => ''));
  for (const file of files) {
    try {
      if (since && fs.statSync(file).mtimeMs < since) continue;
      const run = readRun(file);
      if (run.running || run.status !== 'ok' || !run.sha || !onBranch.has(run.sha)) continue;
      const cmp = await compareToTree(run, { cwd: dir });
      if (cmp.matches === true) return { run, head };
    } catch {
      /* a run file removed or torn mid-read is not evidence either way */
    }
  }
  return null;
}

/**
 * The whole decision for `bin/deliver.js`:
 *
 *   { required: false, why }               nothing to check — use the typed `--tests`
 *   { required: true, ok: true, tests }    a green run at HEAD — `tests` replaces `--tests`
 *   { required: true, ok: false, message } refuse, and `message` says the one command to run
 */
export async function gateEvidence(dir, { upstream, review = false, typed = '', runs } = {}) {
  if (review) return { required: false, why: 'review' };
  const arm = gateArm(dir);
  if (!arm) return { required: false, why: 'no-gate' };
  const files = await changedFiles(dir, upstream);
  if (!files.length) return { required: false, why: 'no-diff' };
  if (docsOnly(files)) return { required: false, why: 'docs-only' };

  const found = await findGreenRun(dir, { upstream, runs });
  if (found) return { required: true, ok: true, run: found.run, tests: testsLine(found.run, { head: found.head, typed }) };

  const head = short(((await ok(git(dir, ['rev-parse', 'HEAD']))) || '').trim());
  return {
    required: true,
    ok: false,
    message:
      `no green gate run for ${head}, the commit this would deliver — nothing was pushed.\n\n` +
      `Run the gate against exactly this commit, then deliver again:\n\n` +
      `    ${gateCommand(dir, arm)}\n\n` +
      'Its record is what the --tests line is built from, so a typed --tests is kept only as a note.\n' +
      'A long gate outlives a foreground call: start it in the background and wait for it to end.\n' +
      'If a red suite is genuinely not yours, or the change needs a human anyway, deliver with --review instead.',
  };
}
