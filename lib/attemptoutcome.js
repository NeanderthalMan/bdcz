/**
 * Why an attempt ended — bc-ip8t0.14.
 *
 * Before this, a bead's second window was told "this is attempt 2 … read the comments",
 * and the comments were whatever debriefs the first window had chosen to leave. A window
 * that was killed, timed out or was refused mid-edit leaves none. So the retry started
 * from the same brief, on the same model, with nothing about what went wrong, and
 * `maxAttemptsPerBead` then retired the bead with nothing said to anybody.
 *
 * This module is the record that fixes the first half of that. When the advocate ends a
 * window on one of the endings nobody chose, it writes one **outcome**:
 *
 *     { reason, ending, why, detail, at, startedAt, sessionId, model, effort, attempt }
 *
 * - `reason` is one of `REASONS`. It is a fixed list so the next brief, the audit and
 *   the card can all switch on it. The order of precedence is the transcript first, then
 *   the ending: a window that exited because the classifier refused its edit has the
 *   reason `refused`, not `exited`, because the refusal is what the next attempt can act
 *   on.
 * - `detail` is the last error or refusal text the transcript shows, or the window's last
 *   words when there was no error. Capped at `DETAIL_CHARS`.
 * - `ending` and `why` are the advocate's own: the `finish` kind and its sentence.
 *
 * The record is kept in `<config dir>/attempts/<workspace>/<bead>.json`, the newest
 * `KEEP` of them. That is a plain file on the Mac that runs the advocate, because the
 * advocate that opens the next window is the one that reads it. The same record also goes
 * into the session archive's `meta.json` as `attemptOutcome`, which is the copy that lasts.
 *
 * `outcomeBrief` is the second half: the section of the next worker's brief that says
 * what happened.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR } from './config.js';

/** The reasons an attempt can end with, and what each one tells the next window. */
export const REASONS = Object.freeze({
  refused: 'a permission request was refused (the auto-mode classifier or a denied tool call)',
  'context-full': 'the conversation ran out of context',
  'api-error': 'the model API returned an error',
  exited: 'the session exited without delivering, closing the bead or asking a question',
  'timed-out': 'the window was still open at the worker timeout and was released',
  'window-gone': 'the window disappeared, and its conversation had already been resumed once',
  'never-claimed': 'the session went away without claiming the bead',
  unresponsive: 'the window was asked to check in and never answered',
  'never-started': 'the window never got as far as starting the session',
  unknown: 'the attempt ended without a reason anything here could read',
});

/** `finish` kinds in lib/advocate.js that are an attempt ending badly, and their reason. */
export const ENDING_REASON = Object.freeze({
  unfinished: 'exited',
  timeout: 'timed-out',
  gone: 'window-gone',
  lapsed: 'never-claimed',
  silent: 'unresponsive',
  'never-started': 'never-started',
});

/** Is this `finish` kind one an outcome is recorded for? */
export const recordsOutcome = (kind) => Object.hasOwn(ENDING_REASON, kind);

export const DETAIL_CHARS = 600;
export const KEEP = 5;
/** How many of the transcript's last entries an error must be in to name the reason. */
export const RECENT = 30;
/** How much of a transcript's end is read. The reason is near the end or nowhere. */
const TAIL_BYTES = 2 * 1024 * 1024;

const REFUSAL = /denied by the Claude Code auto mode classifier|Permission (?:to use \S+ |for this action )?(?:has been |was )?denied|haven't granted it yet|The user doesn't want to proceed with this tool use/i;
const CONTEXT = /prompt is too long|context (?:window|length) (?:exceeded|limit)|exceeds? the (?:maximum )?context/i;

const clip = (s, n = DETAIL_CHARS) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The text of a tool result's `content`, which is a string or an array of parts. */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join(' ');
  return '';
}

/**
 * What the end of a transcript says went wrong: `{ reason, detail, lastWords }`.
 *
 * `reason` is `refused`, `context-full` or `api-error` when the most recent trouble in
 * the last `RECENT` entries is one of those, and null otherwise. `detail` is the most
 * recent error text of any kind (a refusal, an API error, a failed tool call). `lastWords`
 * is the last thing the assistant said, for an attempt with no error at all. Pure; takes
 * the transcript's text.
 */
export function troubleInTranscript(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  let reason = null;
  let detail = '';
  let lastWords = '';
  let seen = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const content = row?.message?.content;
    if (row?.type !== 'assistant' && row?.type !== 'user') continue;
    seen++;
    const recent = seen <= RECENT;
    if (row.type === 'assistant') {
      const said = Array.isArray(content)
        ? content.filter((p) => p?.type === 'text').map((p) => p.text).join(' ')
        : typeof content === 'string'
          ? content
          : '';
      if (row.isApiErrorMessage || /^API Error\b/.test(said.trim())) {
        if (!detail) detail = said;
        if (recent && !reason) reason = CONTEXT.test(said) ? 'context-full' : 'api-error';
      } else if (said.trim() && !lastWords) {
        lastWords = said;
      }
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type !== 'tool_result') continue;
        const t = resultText(part.content);
        const refusal = REFUSAL.test(t);
        if (!part.is_error && !refusal) continue;
        if (!detail) detail = t;
        if (recent && !reason && refusal) reason = 'refused';
        if (recent && !reason && CONTEXT.test(t)) reason = 'context-full';
      }
    }
    if (detail && lastWords && (reason || !recent)) break;
  }
  return { reason, detail: clip(detail), lastWords: clip(lastWords) };
}

/** The end of a file, as text — the reason is near the end or nowhere. */
export function readTail(file, bytes = TAIL_BYTES) {
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.min(size, bytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const text = buf.toString('utf8');
      // A cut in the middle of a line is a line that will not parse; drop it.
      return len < size ? text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/**
 * The outcome of one ended attempt. `kind` and `why` are what `finish` was given;
 * `transcript` is the transcript's text, or '' where none survived.
 */
export function attemptOutcome({ kind, why = '', transcript = '', sessionId = null, model = null, effort = null, attempt = null, at = new Date().toISOString(), startedAt = null }) {
  const t = troubleInTranscript(transcript);
  const reason = t.reason || ENDING_REASON[kind] || 'unknown';
  return {
    reason,
    ending: kind || null,
    why: clip(why, 300),
    detail: t.detail || '',
    lastWords: t.detail ? '' : t.lastWords,
    at,
    // When the window opened — lib/attemptdigest.js cuts the previous attempt's window
    // here, so a fast retry's own evidence is not filed under the attempt before it.
    startedAt: startedAt || null,
    sessionId,
    model,
    effort,
    attempt,
  };
}

/**
 * The outcome of one finished window, as the advocate's finish loop records it. `f` is an
 * entry of `a.finished` — `{ outcome, why, worker }` — and `transcript` the tail of its
 * transcript. Its own function so a test can hold the mapping, `startedAt` above all:
 * drop it and lib/attemptdigest.js silently stops cutting a fast retry's evidence off the
 * attempt before it (bc-xl7n.402.1).
 */
export function finishedOutcome(f, transcript = '') {
  const w = f.worker || {};
  return attemptOutcome({
    kind: f.outcome,
    why: f.why,
    transcript,
    sessionId: w.sessionId || null,
    model: w.model || null,
    effort: w.effort || null,
    attempt: w.attempt ?? null,
    startedAt: w.at || null,
  });
}

const safe = (s) => String(s || '').replace(/[^A-Za-z0-9._-]/g, '_');
export const outcomeFile = (workspace, bead, dir = CONFIG_DIR) => path.join(dir, 'attempts', safe(workspace), `${safe(bead)}.json`);

/** Every outcome kept for a bead, oldest first. `[]` when none. */
export function readOutcomes(workspace, bead, { dir = CONFIG_DIR } = {}) {
  try {
    const raw = JSON.parse(fs.readFileSync(outcomeFile(workspace, bead, dir), 'utf8'));
    return Array.isArray(raw?.outcomes) ? raw.outcomes.filter((o) => o && REASONS[o.reason]) : [];
  } catch {
    return [];
  }
}

/** The most recent outcome for a bead, or null. */
export const lastOutcome = (workspace, bead, opts) => readOutcomes(workspace, bead, opts).at(-1) || null;

/** Keep one more outcome for a bead. Never throws: the record is advice to a retry. */
export function recordOutcome(workspace, bead, outcome, { dir = CONFIG_DIR } = {}) {
  try {
    const file = outcomeFile(workspace, bead, dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const outcomes = [...readOutcomes(workspace, bead, { dir }), outcome].slice(-KEEP);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ bead, workspace, outcomes }, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Rewrite the newest kept outcome for a bead as `patch` says — a key set to `undefined`
 * is removed. For a write that has to land before what it describes is known in full: the
 * advocate records `escalated: true` before it files the `human` bead, then writes the id
 * here (or takes the marker back off when the filing failed). Returns whether it wrote;
 * never throws.
 */
export function amendLastOutcome(workspace, bead, patch, { dir = CONFIG_DIR } = {}) {
  try {
    const outcomes = readOutcomes(workspace, bead, { dir });
    if (!outcomes.length) return false;
    const last = { ...outcomes.at(-1), ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete last[k];
    outcomes[outcomes.length - 1] = last;
    const file = outcomeFile(workspace, bead, dir);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ bead, workspace, outcomes }, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Forget a bead's outcomes — called when a window delivers it or closes it. What failed
 * before is no evidence about work asked for after a delivery (a "request changes", a
 * reopen), and kept, it would escalate that work as if it were a retry. Never throws.
 */
export function clearOutcomes(workspace, bead, { dir = CONFIG_DIR } = {}) {
  try {
    fs.rmSync(outcomeFile(workspace, bead, dir), { force: true });
  } catch {
    /* nothing to forget */
  }
}

/**
 * The section of a retry's brief that says why the last attempt ended — '' when there is
 * no record. Pure.
 */
export function outcomeBrief(outcome, { owner = 'the owner' } = {}) {
  if (!outcome || !REASONS[outcome.reason]) return '';
  const what = REASONS[outcome.reason];
  const ran = [outcome.model, outcome.effort ? `effort ${outcome.effort}` : ''].filter(Boolean).join(', ');
  const lines = [
    '',
    `**Why the last attempt ended: \`${outcome.reason}\`** — ${what}.` +
      (outcome.why ? ` The advocate's note: ${outcome.why}.` : '') +
      (ran ? ` It ran on ${ran}.` : ''),
  ];
  const text = outcome.detail || outcome.lastWords;
  if (text) {
    lines.push('', outcome.detail ? 'The last error it hit:' : 'The last thing it said:', '', ...text.split('\n').map((l) => `> ${l}`));
  }
  const advice = {
    refused:
      `If you need the same action, do not try a way around the refusal. Label the bead \`interactive-only\` and \`human\` as described below, and stop.`,
    'context-full':
      'Keep less in context this time: read files in ranges, keep tool output short, and commit as you go so the work survives.',
    'api-error': 'That was probably transient. Check what the last window left on its branch before you start again.',
    'timed-out': 'It ran out of time. Check whether it left a branch with work on it before you start again, and cut the work to what one window can finish.',
  }[outcome.reason];
  if (advice) lines.push('', advice);
  // bc-apt0c: the verdict on the work, when lib/runverdict.js gave one. A `good` run left
  // green work, so this window is a delivery, not a re-implementation.
  const verdict = typeof outcome.verdict === 'string' ? { kind: outcome.verdict } : outcome.verdict || null;
  if (verdict?.kind === 'good') {
    lines.push(
      '',
      `**Its work was judged good${verdict.why ? ` — ${verdict.why}` : ''}.** Do not re-implement it. Check that branch out in a new worktree, bring it up to date with main, re-run the gate, and deliver it.`
    );
  } else if (verdict?.kind === 'execution-broken') {
    lines.push('', `**Its approach was judged right and its execution broken${verdict.why ? ` — ${verdict.why}` : ''}.** Fix what broke; do not start over on a different plan.`);
  } else if (verdict?.kind === 'approach-wrong') {
    // bc-xl7n.395.3: a retry's digest keeps this attempt as one line at most (none when it is
    // the only one), so the "do not repeat" mark is said here too.
    lines.push('', `**Its approach was judged wrong${verdict.why ? ` — ${verdict.why}` : ''}.** Do not repeat this approach; find a different one.`);
  }
  lines.push('', `If what stopped it is a question only ${owner} can answer, hand it back rather than trying again the same way.`);
  return `${lines.join('\n')}\n`;
}
