/**
 * What may be written as the far end of a dependency edge (bc-xl7n.447).
 *
 * On 2026-12-21 an advocate ran `id=$(bd create … --silent 2>&1); echo "$id"; bd dep add
 * dv-unolo "$id"`, so bd's stderr line "warning: beads.role not configured (GH#2950).
 * Fix: git …" was captured as the id and became the target. That call is raw Bash, so it
 * never reaches this module: scripts/bash-guard.sh denies the capture itself. bd stored it as an *external* reference (depends_on_issue_id NULL), readiness
 * ignored the edge, and a bead still waiting on an unanswered decision was dispatched.
 *
 * A bead id or an external ref is one token: no whitespace, no control characters, and
 * never a diagnostic. Everything that builds an edge from ids it holds calls this first.
 */
const BAD_TEXT_RE = /\bwarning:|\berror:/i;

/** The reason `target` cannot be an edge end, or null when it can. */
export function edgeTargetProblem(target) {
  if (typeof target !== 'string' && typeof target !== 'number') return 'is not a string';
  const t = String(target);
  if (!t.trim()) return 'is empty';
  if (/\s/.test(t)) return 'contains whitespace — that is command output, not an id';
  if (BAD_TEXT_RE.test(t)) return 'looks like a warning or error message, not an id';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'contains a control character';
  return null;
}

/** Throws when either end of the edge is not one clean token. */
export function assertEdgeTargets(...targets) {
  for (const t of targets) {
    const why = edgeTargetProblem(t);
    if (why) {
      const shown = String(t).length > 80 ? `${String(t).slice(0, 80)}…` : String(t);
      throw new Error(
        `refusing dependency edge: target ${JSON.stringify(shown)} ${why}. Take the id from stdout or --json only, never from 2>&1.`
      );
    }
  }
}
