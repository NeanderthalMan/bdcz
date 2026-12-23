/**
 * Put the base's `.gitattributes` on a branch before merging the base into it — bc-wxdro.
 *
 * Git reads merge attributes from the **working tree of the checkout doing the merge**.
 * A downmerge has the branch checked out, so it is the *branch's* `.gitattributes` that
 * decides which files merge with `union` — never the base's. Two things follow:
 *
 * - a branch that forked before the file existed gets no union at all on the one merge
 *   that would bring it in;
 * - a branch that forked before an entry was taken *off* the list (bc-wbrhi removed
 *   `lib/grants.js` and `lib/toolbelt.js`, because union "refuses deletions") still applies
 *   union to those files, keeps the block the base deleted, and git reports the merge
 *   **clean**. #643 and #656 merged rc=0 that way, and only the suites noticed.
 *
 * The fix is a commit, not a checkout: `git merge` refuses to start over a staged change
 * to a file it also touches, and refuses to overwrite it untracked. Newer git has
 * `--attr-source`, but the Mac's Apple git (2.39) does not, so this works with any git.
 *
 * **Only when the branch never changed the file itself.** `git diff --quiet base...HEAD`
 * compares HEAD with the merge-base. If it is unchanged, the base's copy is exactly what
 * the merge would leave there anyway, so seeding it first changes nothing but which rules
 * the merge runs under. If the branch *did* edit `.gitattributes`, that edit is the
 * branch's to keep: it is left alone, and the merge runs as it always did.
 *
 * Returns `{ seeded, reason, commit? }`. Never throws for an ordinary refusal; a git
 * failure inside the commit does throw, so the caller does not merge over a half-seed.
 */
import { execFileSync } from 'node:child_process';

export const ATTRS = '.gitattributes';
export const SEED_MESSAGE = (base) => `seed ${ATTRS} from ${base} before the downmerge (bc-wxdro)`;

const run = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const code = (dir, args) => {
  try {
    run(dir, args);
    return 0;
  } catch (err) {
    return typeof err?.status === 'number' ? err.status : 128;
  }
};

/** Does `rev` carry a `.gitattributes`? */
const hasAttrs = (dir, rev) => code(dir, ['cat-file', '-e', `${rev}:${ATTRS}`]) === 0;

export function seedAttributes(dir, base = 'origin/main') {
  if (!hasAttrs(dir, base)) return { seeded: false, reason: `${base} has no ${ATTRS}` };
  // First, because a branch seeded once has "changed" the file since the merge-base —
  // with the seed commit — and would otherwise read as having an edit of its own.
  if (code(dir, ['diff', '--quiet', 'HEAD', base, '--', ATTRS]) === 0) {
    return { seeded: false, reason: `${ATTRS} already matches ${base}` };
  }
  // Exit 1 means the branch changed it since the merge-base; anything else non-zero is git
  // being unable to answer (no merge-base, a bad ref), and neither is a licence to overwrite.
  const touched = code(dir, ['diff', '--quiet', `${base}...HEAD`, '--', ATTRS]);
  if (touched === 1) return { seeded: false, reason: `the branch edits ${ATTRS} itself, so its copy is kept` };
  if (touched !== 0) return { seeded: false, reason: `could not compare ${ATTRS} with ${base}` };
  run(dir, ['checkout', base, '--', ATTRS]);
  run(dir, ['commit', '-q', '-m', SEED_MESSAGE(base), '--', ATTRS]);
  return { seeded: true, reason: `seeded ${ATTRS} from ${base}`, commit: run(dir, ['rev-parse', 'HEAD']).trim() };
}
