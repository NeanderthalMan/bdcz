/**
 * Is this checkout the repo a pull request is on? — bc-xl7n.306.
 *
 * `gh pr view <n>` answers about whichever repo the checkout it runs in is a clone of.
 * A workspace that is one repo resolves every delivery to its own directory, so a card
 * whose pull request is on a *different* repo (melody-app delivering to
 * daw-mcp) was asked about the workspace's own #n — which merged long ago — and
 * its merge bead was closed as "merged outside the queue" over an open pull request.
 * The multi-repo path already matches the card's slug against the board; this is the
 * same refusal for the single-repo path.
 */
import { git, ok } from './gitref.js';

/** `owner/repo`, lower-cased, from the origin remote. Null when there is none to read. */
export async function originSlug(dir) {
  const url = await ok(git(dir, ['remote', 'get-url', 'origin']));
  const m = /github\.com[/:]([^/]+\/[^/\s]+?)(?:\.git)?\/?\s*$/i.exec(String(url || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * Throws when `dir`'s origin is a different repo from `slug`. A card naming no repo, or
 * a checkout whose remote cannot be read, passes: refusing those would stop every
 * delivery that worked before, and the check exists to catch a *known* mismatch.
 */
export async function assertCheckoutIs(dir, slug, number) {
  const want = String(slug || '').trim().toLowerCase();
  if (!want) return;
  const have = await originSlug(dir);
  if (have && have !== want) {
    throw new Error(
      `#${number} is on ${want}, but this workspace's checkout is ${have} — acting on it here would act on ${have}'s #${number}, a different pull request`
    );
  }
}
