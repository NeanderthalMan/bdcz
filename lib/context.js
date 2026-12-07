/**
 * `b7e-context` — everything a session opening on a bead needs, assembled once, in code
 * (bc-dgx7.3). bin/b7e-context is the argv parsing; this is the reading and the drawing.
 *
 * It is `b7e-orient`'s report (lib/orient.js: the CLAUDE.md line, the bead, its thread,
 * its family, its plan group, its debriefs) plus the five things a session still went
 * and fetched by hand after orienting:
 *
 *   1. **What it depends on, and what those say.** `bd show --json` already carries each
 *      dependency's whole row — description, status, close reason — so this costs no
 *      extra spawn. What depends on *it* comes off the same `bd export` the family used.
 *   2. **The files it expects to touch** — `lib/beadfiles.js`'s `surfaceOf`, the same
 *      declared-or-guessed surface the advocate checks claims against — and which live
 *      worktrees are already changing them (`lib/siblings.js`).
 *   3. **Where earlier work on it is sitting** — branches, commits and pull requests
 *      naming it (`lib/prior.js`) — and where `origin/main` is, against this checkout.
 *   4. **What this repo's notes say about it** — `lib/memory.js`'s `notesFor`, which reads
 *      the index and opens only the chosen notes. Never the whole store: sp-xae's audit
 *      found sessions taking 60–150 lines of `beadcause-memory notes` to find one key.
 *   5. **Long text goes to a file, not the transcript.** sp-6bt.1 needed a CSV that had
 *      been pasted as a comment: `bd comments` hard-wrapped it into 8292 lines and 664KB
 *      of nothing. Any comment, description or notes field over `SPILL_LINES` lines or
 *      `SPILL_BYTES` bytes is written verbatim (from `--json`, so nothing is re-wrapped)
 *      to a file and replaced here by its path and a summary: lines, bytes, CSV shape if
 *      it has one, and the span of ISO dates in it.
 *
 * Every one of the five is best-effort: a failure prints which section could not be read
 * and why, and the rest of the report still arrives. A missing bead is the one refusal.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gatherOrient, claudeMdLine, renderBead, renderPlan, renderDebriefs, rowLine, orientJson } from './orient.js';
import { surfaceOf } from './beadfiles.js';
import { siblingsFor } from './siblings.js';
import { priorWork, describePrior } from './prior.js';
import { notesFor, notesBrief } from './memory.js';
import { git, ok, mainCheckout } from './gitref.js';

/** A text longer than either of these is written to a file instead of printed. */
export const SPILL_LINES = 150;
export const SPILL_BYTES = 12000;
/** How much of a dependency's description is printed before pointing at `bd show`. */
export const DEP_CHARS = 700;
/** How many open siblings the printed family lists; closed ones are only counted. */
export const OPEN_SIBLINGS_CAP = 15;

const PARENT_EDGE = 'parent-child';
const firstLine = (err) => String(err?.message || err).split('\n')[0];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where spilled text goes when the caller names nowhere: a per-bead directory in tmp. */
export const defaultSpillDir = (beadId) => path.join(os.tmpdir(), 'b7e-context', beadId.replace(/[^A-Za-z0-9._-]/g, '_'));

/* ------------------------------------------------------------------- the spill */

/**
 * The shape of a block of text, without printing it: line and byte counts, whether it
 * reads as a delimited table (and if so its rows, columns and header), and the earliest
 * and latest ISO date in it. Pure, so the suite can call it directly.
 */
export function summarize(text) {
  const s = String(text ?? '');
  const lines = s.split('\n');
  const body = lines.filter((l) => l.trim());
  const out = { lines: lines.length, bytes: Buffer.byteLength(s), table: null, dates: null };

  for (const delim of [',', '\t', ';', '|']) {
    const count = (l) => l.split(delim).length - 1;
    const head = count(body[0] || '');
    if (head < 1 || body.length < 3) continue;
    const agree = body.filter((l) => count(l) === head).length;
    if (agree / body.length >= 0.8) {
      out.table = {
        delimiter: delim === '\t' ? 'tab' : delim,
        rows: body.length - 1,
        columns: head + 1,
        header: body[0].length > 240 ? `${body[0].slice(0, 240)}…` : body[0],
      };
      break;
    }
  }

  const dates = s.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (dates && dates.length) {
    const sorted = [...new Set(dates)].sort();
    out.dates = { first: sorted[0], last: sorted[sorted.length - 1], distinct: sorted.length };
  }
  return out;
}

/** Whether a text is long enough to be written to a file instead of printed. */
export const tooLong = (text) => {
  const s = String(text ?? '');
  return s.split('\n').length > SPILL_LINES || Buffer.byteLength(s) > SPILL_BYTES;
};

/**
 * Write `text` to `<dir>/<name>.txt` verbatim and return `{ path, ...summarize(text) }`.
 * The directory is made on demand, so a bead with nothing long never creates one.
 */
export function spill(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name.replace(/[^A-Za-z0-9._-]/g, '_')}.txt`);
  fs.writeFileSync(file, String(text ?? ''));
  return { path: file, ...summarize(text) };
}

/** The lines that stand in for a spilled text in the printed report. */
export function describeSpill(sp) {
  const out = [`(${plural(sp.lines, 'line')}, ${sp.bytes} bytes — too long to print; written verbatim to ${sp.path})`];
  if (sp.table) {
    out.push(`  reads as a ${sp.table.delimiter}-delimited table: ${plural(sp.table.rows, 'row')} × ${plural(sp.table.columns, 'column')}`);
    out.push(`  header: ${sp.table.header}`);
  }
  if (sp.dates) out.push(`  dates in it run ${sp.dates.first} → ${sp.dates.last} (${sp.dates.distinct} distinct)`);
  return out.join('\n');
}

/** `text` as-is, or a spill and its description when it is too long to print. */
function printable(text, spillDir, name, spilled) {
  if (!tooLong(text)) return { text: String(text ?? '').trim(), spill: null };
  const sp = spill(spillDir, name, text);
  spilled.push({ name, ...sp });
  return { text: describeSpill(sp), spill: sp };
}

/* ------------------------------------------------------------------ gathering */

/** Run one best-effort section: its value, or `{ error }` naming why it could not be read. */
async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    return { error: firstLine(err) };
  }
}

/** Where `origin/main` is, and where the caller's checkout stands against it. */
async function mainState(dir, cwd) {
  const main = await mainCheckout(dir);
  const tip = (ref) => ok(git(main, ['log', '-1', '--format=%h%x09%s%x09%cr', ref])).then((s) => (s ? s.trim().split('\t') : null));
  const origin = await tip('origin/main');
  const local = await tip('main');
  let here = null;
  const cwdMain = await ok(mainCheckout(cwd));
  if (cwdMain && path.resolve(cwdMain) === path.resolve(main) && path.resolve(cwd) !== path.resolve(main)) {
    const branch = (await ok(git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])))?.trim() || null;
    const counts = (await ok(git(cwd, ['rev-list', '--left-right', '--count', 'HEAD...origin/main'])))?.trim().split(/\s+/).map(Number);
    here = { path: cwd, branch, ahead: counts ? counts[0] : null, behind: counts ? counts[1] : null };
  }
  return {
    main,
    origin: origin ? { sha: origin[0], subject: origin[1], when: origin[2] } : null,
    local: local ? { sha: local[0], subject: local[1], when: local[2] } : null,
    here,
  };
}

/**
 * Everything `b7e-context` reports about one bead. `cwd` is where the caller is asking
 * from — its own worktree is never listed as somebody else's, and its position against
 * `origin/main` is reported. `spillDir` is where long text goes.
 */
export async function gatherContext({ cfg, ws, bd, beadId, cwd = process.cwd(), spillDir = defaultSpillDir(beadId), agent = 'worker' }) {
  const o = await gatherOrient({ cfg, ws, bd, beadId });
  const { row, index, dir } = o;
  const spilled = [];

  const description = printable(row.description, spillDir, `${beadId}.description`, spilled);
  const notes = printable(row.notes, spillDir, `${beadId}.notes`, spilled);
  const thread = (row.comments || []).map((c, i) => ({
    author: c.author || 'unknown',
    created_at: c.created_at || '',
    ...printable(c.text, spillDir, `${beadId}.comment-${c.id ?? i + 1}`, spilled),
  }));

  const dependsOn = (row.dependencies || [])
    .filter((d) => (d.dependency_type || d.type) !== PARENT_EDGE)
    .map((d) => ({
      id: d.id || d.depends_on_id,
      title: d.title || index.beads.get(d.id)?.title || '',
      status: d.status || index.beads.get(d.id)?.status || 'unknown',
      type: d.dependency_type || d.type || '',
      description: d.description || '',
      acceptance: d.acceptance_criteria || '',
      closeReason: d.close_reason || '',
    }));

  const dependents = [...index.edges.values()]
    .filter((e) => e.to === beadId && e.type !== PARENT_EDGE)
    .map((e) => {
      const b = index.beads.get(e.from) || { id: e.from, title: '', status: 'unknown', assignee: '' };
      return { id: e.from, title: b.title, status: b.status, assignee: b.assignee || '', type: e.type };
    })
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  const surface = await attempt(async () => {
    const s = surfaceOf(row, dir ? [dir] : []);
    if (!dir || !s.files.length) return { ...s, held: [] };
    // Ask from the caller's own worktree when it is in this repo, so that worktree is
    // never reported back to it as somebody else's.
    const [cwdMain, dirMain] = await Promise.all([ok(mainCheckout(cwd)), ok(mainCheckout(dir))]);
    const asking = cwdMain && dirMain && path.resolve(cwdMain) === path.resolve(dirMain) ? cwd : dir;
    const held = await siblingsFor(asking, s.files, { cfg });
    return { ...s, held };
  });

  const prior = dir ? await attempt(() => priorWork(dir, beadId)) : { error: 'no checkout resolved' };
  const main = dir ? await attempt(() => mainState(dir, cwd)) : { error: 'no checkout resolved' };
  const learned = dir ? await attempt(() => notesFor(dir, agent, row)) : { error: 'no checkout resolved' };

  return { ...o, spillDir, spilled, description, notes, thread, dependsOn, dependents, surface, prior, main, learned, agent };
}

/* -------------------------------------------------------------------- drawing */

function renderThreadSpilled({ thread }) {
  const out = [`## Thread (${plural(thread.length, 'comment')})`];
  if (!thread.length) out.push('(no comments)');
  for (const c of thread) {
    out.push(`\n${c.author} · ${c.created_at || 'unknown time'}`);
    out.push(c.text);
  }
  return out.join('\n');
}

function clip(text, n = DEP_CHARS) {
  const s = String(text || '').trim();
  return s.length > n ? `${s.slice(0, n).trimEnd()}…` : s;
}

function renderDependsOn({ dependsOn }) {
  const out = ['## Depends on'];
  if (!dependsOn.length) {
    out.push('Nothing — no dependency other than its tracker parent.');
    return out.join('\n');
  }
  for (const d of dependsOn) {
    out.push(`\n${d.id} [${d.status}, ${d.type}] — ${d.title || '(untitled)'}`);
    if (d.closeReason) out.push(`  closed: ${clip(d.closeReason, 300)}`);
    if (d.description) {
      const body = clip(d.description);
      out.push(body.split('\n').map((l) => `  ${l}`.trimEnd()).join('\n'));
      if (body.endsWith('…')) out.push(`  (the rest: bd show ${d.id})`);
    }
  }
  return out.join('\n');
}

function renderDependents({ dependents }) {
  const out = ['## What depends on it'];
  if (!dependents.length) out.push('Nothing is waiting on this bead.');
  for (const d of dependents) out.push(`${rowLine(d)}   (${d.type})`);
  return out.join('\n');
}

function renderFamilyCompact({ parentId, epic, siblings }) {
  const out = ['## Family'];
  if (!parentId) {
    out.push('This bead has no tracker parent — nothing above it, and no siblings to list.');
    return out.join('\n');
  }
  out.push(`parent ${epic.id} (${epic.status}${epic.assignee ? `, ${epic.assignee}` : ''}) — ${epic.title || '(untitled)'}`);
  const open = siblings.filter((s) => s.status !== 'closed');
  const closed = siblings.length - open.length;
  if (!siblings.length) {
    out.push('No other children under that parent.');
    return out.join('\n');
  }
  out.push(`${plural(open.length, 'open sibling')}${closed ? `, and ${closed} closed` : ''}:`);
  for (const s of open.slice(0, OPEN_SIBLINGS_CAP)) out.push(rowLine(s));
  if (open.length > OPEN_SIBLINGS_CAP) out.push(`  … and ${open.length - OPEN_SIBLINGS_CAP} more open`);
  if (closed) out.push(`  (the closed ones: b7e-orient lists them, or pass --json)`);
  return out.join('\n');
}

function renderSurface({ surface }) {
  const out = ['## Files it expects to touch'];
  if (surface.error) {
    out.push(`could not work that out — ${surface.error}`);
    return out.join('\n');
  }
  if (!surface.files.length) {
    out.push('It names none — neither a `beadfiles` block nor a path that exists in the checkout.');
    return out.join('\n');
  }
  out.push(surface.source === 'declared' ? 'Declared by the bead (its `beadfiles` block):' : 'Guessed from paths its text names that exist in the checkout:');
  for (const f of surface.files) out.push(`  ${f}`);
  if (!surface.held.length) {
    out.push('No other live worktree is changing any of them.');
  } else {
    out.push(`\n${plural(surface.held.length, 'other worktree is', 'other worktrees are')} already changing some of them:`);
    for (const h of surface.held) {
      const who = h.session ? ` — live session pid ${h.session.pid}${h.bead ? ` on ${h.bead}` : ''}` : '';
      out.push(`  ${h.branch} (${h.state}) at ${h.path}${who}`);
      for (const f of h.files) out.push(`    ${f.file} ${f.ranges}`);
    }
  }
  return out.join('\n');
}

function renderPrior({ prior, main }) {
  const out = ['## Earlier work and main'];
  if (main.error) out.push(`could not read main — ${main.error}`);
  else {
    if (main.origin) out.push(`origin/main is ${main.origin.sha} — ${main.origin.subject} (${main.origin.when})`);
    if (main.local && main.origin && main.local.sha !== main.origin.sha) out.push(`local main is ${main.local.sha} — it differs from origin/main; branch from origin/main`);
    if (main.here) {
      const pos =
        main.here.behind === null ? 'position against origin/main unknown' : `${main.here.ahead} ahead, ${main.here.behind} behind origin/main`;
      out.push(`this checkout is ${main.here.branch || '(detached)'} at ${main.here.path}: ${pos}`);
    }
  }
  if (prior.error) out.push(`could not look for earlier branches or pull requests — ${prior.error}`);
  else out.push(...describePrior(prior).slice(1));
  return out.join('\n');
}

function renderLearned({ learned, agent }) {
  const out = ['## Notes about this repo'];
  if (learned.error) {
    out.push(`could not read them — ${learned.error}`);
    return out.join('\n');
  }
  const brief = learned.total ? notesBrief(learned, null, { who: agent }).trim() : '';
  out.push(brief || `The ${agent} has noted nothing about this repo yet.`);
  return out.join('\n');
}

/** The whole printed `b7e-context` report. */
export function renderContext(c) {
  const bead = [renderBead(c)];
  if (c.description.text) bead.push(`\nDescription:\n${c.description.text}`);
  if (c.notes.text) bead.push(`\nNotes:\n${c.notes.text}`);
  return [
    `b7e-context ${c.beadId} · ${c.ws.name}\n`,
    claudeMdLine(c),
    `\n${bead.join('\n')}`,
    `\n${renderThreadSpilled(c)}`,
    `\n${renderDependsOn(c)}`,
    `\n${renderDependents(c)}`,
    `\n${renderFamilyCompact(c)}`,
    `\n${renderPlan(c)}`,
    `\n${renderSurface(c)}`,
    `\n${renderPrior(c)}`,
    `\n${renderDebriefs(c)}`,
    `\n${renderLearned(c)}`,
  ].join('\n');
}

/** `b7e-context --json`'s object: `b7e-orient --json` plus the sections above. */
export function contextJson(c) {
  const base = orientJson(c);
  // The thread in `bead.comments` is the raw text; a spilled one is also named here.
  return {
    ...base,
    dependsOn: c.dependsOn,
    dependents: c.dependents,
    surface: c.surface,
    prior: c.prior,
    main: c.main,
    notes: c.learned,
    spilled: c.spilled,
  };
}
