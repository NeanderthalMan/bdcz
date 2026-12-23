/**
 * What `b7e-orient` reads and prints, as functions — so `b7e-context` (bc-dgx7.3) can
 * build on the same reading instead of re-deriving it.
 *
 * Moved here from bin/b7e-orient unchanged in behaviour: the bin is now the argv parsing
 * around `gatherOrient` and `renderOrient`, and its printed report and `--json` are what
 * they were. The design argument — why the CLAUDE.md line prints first, why the family is
 * one `bd export` rather than `Bd.children`, why the plan is tried on the dotted prefix
 * too — stays in bin/b7e-orient's header, where it was written.
 *
 * `gatherOrient` throws an `OrientError` with an exit code for the one refusal it can
 * meet after argv parsing (the bead does not exist), so each bin keeps its own prefix on
 * the message.
 */
import fs from 'node:fs';
import path from 'node:path';
import { childrenFrom } from './ancestry.js';
import { planFrom } from './plan.js';
import { debriefFamily, debriefBrief } from './memory.js';
import { debriefBeads, readDebriefs } from './sessionlog.js';
import { resolveSessionDir } from './session.js';

export class OrientError extends Error {
  constructor(message, code = 4) {
    super(message);
    this.code = code;
  }
}

const firstLine = (err) => String(err?.message || err).split('\n')[0];

/**
 * Everything `b7e-orient` reports about one bead: the checkout it resolves to, the bead
 * with its comments, its family off one `bd export`, the plan group naming it, and the
 * debriefs its family left. `index` (the export) is returned too, so a caller can answer
 * further graph questions without a second export.
 */
export async function gatherOrient({ cfg, ws, bd, beadId }) {
  let dir = null;
  let dirErr = null;
  try {
    dir = resolveSessionDir(cfg, ws);
  } catch (err) {
    dirErr = err;
  }

  let row;
  try {
    row = await bd.showWithComments(ws, beadId);
  } catch (err) {
    throw new OrientError(`${ws.name} has no bead ${beadId}: ${firstLine(err)}`);
  }
  if (!row) throw new OrientError(`${ws.name} has no bead ${beadId}`);

  if (!dir) {
    try {
      dir = resolveSessionDir(cfg, ws, row);
    } catch (err) {
      dirErr = err;
    }
  }

  const index = await bd.graph(ws);
  const parentId = row.parent || index.parents.get(beadId) || null;

  let epic = null;
  let siblings = [];
  if (parentId) {
    epic = index.beads.get(parentId) || { id: parentId, title: '', status: 'unknown', assignee: '', labels: [] };
    const kids = childrenFrom(index.parents).get(parentId) || [];
    siblings = kids
      .filter((id) => id !== beadId)
      .map((id) => index.beads.get(id) || { id, title: '', status: 'unknown', assignee: '', labels: [] })
      .sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || a.id.localeCompare(b.id, undefined, { numeric: true }));
  }

  async function planGroupOn(epicId) {
    if (!epicId) return null;
    let comments;
    try {
      comments = await bd.comments(ws, epicId);
    } catch {
      return null;
    }
    const plan = planFrom(comments);
    if (!plan) return null;
    const group = (plan.groups || []).find((g) => (g.beads || []).includes(beadId));
    return group ? { epic: epicId, group } : null;
  }

  let plan = await planGroupOn(parentId);
  const dotAt = beadId.indexOf('.');
  const prefixId = dotAt > 0 ? beadId.slice(0, dotAt) : null;
  if (!plan && prefixId && prefixId !== parentId && prefixId !== beadId) {
    plan = await planGroupOn(prefixId);
  }

  const family = dir ? debriefFamily(await debriefBeads(dir), row) : [];
  const debriefs = family.length ? await readDebriefs(dir, family) : [];

  return {
    ws,
    beadId,
    dir,
    dirErr,
    row,
    index,
    parentId,
    epic,
    siblings,
    prefixId,
    plan,
    family,
    debriefs,
    debriefNoParent: !row.parent,
  };
}

/** The line that says whether the checkout has a CLAUDE.md — printed first, always. */
export function claudeMdLine({ ws, dir, dirErr }) {
  if (!dir) return `could not tell which checkout of ${ws.name} to look in yet (${firstLine(dirErr)}) — resolved once the bead names a repo, below.`;
  const claudeMdPath = path.join(dir, 'CLAUDE.md');
  return fs.existsSync(claudeMdPath)
    ? `${ws.name} HAS a CLAUDE.md, at ${claudeMdPath} — read it before anything else; it is this repo's own rules and it overrides everything below.`
    : `${ws.name} has NO CLAUDE.md anywhere in ${dir} — do not spend a call looking for one. Its README (or other docs) is the spec instead.`;
}

/** `b7e-orient --json`'s object. */
export function orientJson(o) {
  return {
    workspace: o.ws.name,
    claudeMd: { dir: o.dir, note: claudeMdLine(o) },
    bead: o.row,
    family: { parent: o.parentId, epic: o.epic, siblings: o.siblings },
    plan: o.plan,
    debriefs: { family: o.family, noParent: o.debriefNoParent, entries: o.debriefs },
  };
}

export const holder = (r) => (r.assignee ? r.assignee : r.status === 'closed' ? '' : 'unassigned');
export const rowLine = (r) =>
  `  ${r.id.padEnd(14)} [${(r.status || 'open').padEnd(11)}${holder(r) ? `, ${holder(r)}` : ''}]  ${r.title || '(untitled)'}`;

/** `## Bead`: id, title, status line, labels, acceptance. */
export function renderBead({ row }) {
  const out = [`## Bead`, `${row.id} — ${row.title || '(untitled)'}`];
  out.push(`status: ${row.status}   priority: ${row.priority ?? '(none)'}   type: ${row.issue_type || '(none)'}   assignee: ${row.assignee || '(unassigned)'}`);
  if ((row.labels || []).length) out.push(`labels: ${row.labels.join(', ')}`);
  const acceptance = row.acceptance_criteria || row.acceptance || '';
  if (acceptance) out.push(`\nAcceptance:\n${acceptance.split('\n').map((l) => `  ${l}`).join('\n')}`);
  return out.join('\n');
}

/** `## Thread`: every comment, whole. */
export function renderThread({ row }) {
  const comments = row.comments || [];
  const out = [`## Thread (${comments.length} comment${comments.length === 1 ? '' : 's'})`];
  if (!comments.length) out.push('(no comments)');
  for (const c of comments) {
    out.push(`\n${c.author || 'unknown'} · ${c.created_at || 'unknown time'}`);
    out.push(String(c.text || '').trim());
  }
  return out.join('\n');
}

/** `## Family`: the parent and up to `cap` siblings, open ones first. */
export function renderFamily({ parentId, epic, siblings }, { cap = 40 } = {}) {
  const out = [`## Family`];
  if (!parentId) {
    out.push('This bead has no tracker parent — nothing above it, and no siblings to list.');
    return out.join('\n');
  }
  out.push(`parent ${epic.id} (${epic.status}${epic.assignee ? `, ${epic.assignee}` : ''}) — ${epic.title || '(untitled)'}`);
  if (!siblings.length) {
    out.push('No other children under that parent.');
  } else {
    out.push(`${siblings.length} sibling${siblings.length === 1 ? '' : 's'}:`);
    for (const s of siblings.slice(0, cap)) out.push(rowLine(s));
    if (siblings.length > cap) out.push(`  … and ${siblings.length - cap} more — pass --json to see the rest`);
  }
  return out.join('\n');
}

/** `## Plan group`: the epic plan group naming this bead, if any. */
export function renderPlan({ plan, parentId, prefixId, beadId }) {
  const out = [`## Plan group`];
  if (!plan) {
    out.push(
      parentId || prefixId
        ? `No plan on ${[parentId, prefixId].filter(Boolean).join(' or ')} names ${beadId}.`
        : 'No epic to check — this bead has no tracker parent and no dotted id prefix.'
    );
    return out.join('\n');
  }
  const g = plan.group;
  const prs = g.prs || [];
  out.push(`${plan.epic}'s plan names this bead in group "${g.name}" (${prs.length} pull ${prs.length === 1 ? 'request' : 'requests'}):`);
  for (const p of prs) out.push(`  ${p.repo}${p.title ? ` — ${p.title}` : ''}`);
  if (g.prompt) out.push(`\nWhat the effort worker wrote for this group:\n${g.prompt.split('\n').map((l) => `  > ${l}`.trimEnd()).join('\n')}`);
  return out.join('\n');
}

/** `## Debriefs`: what earlier runs at this bead or its family left. */
export function renderDebriefs({ ws, dir, dirErr, debriefNoParent, debriefs, row }) {
  const out = [`## Debriefs`];
  if (!dir) {
    out.push(`could not resolve a checkout for ${ws.name} to read debriefs from (${firstLine(dirErr)}).`);
    return out.join('\n');
  }
  if (debriefNoParent) out.push('This bead has no tracker parent, so only ITS OWN prior runs are covered here — not any siblings\'.');
  const past = debriefBrief(debriefs, row);
  out.push(past ? past.trim() : 'Nothing archived for this bead or its family.');
  return out.join('\n');
}

/** The whole printed `b7e-orient` report. */
export function renderOrient(o) {
  return [
    `b7e-orient ${o.beadId} · ${o.ws.name}\n`,
    claudeMdLine(o),
    `\n${renderBead(o)}`,
    `\n${renderThread(o)}`,
    `\n${renderFamily(o)}`,
    `\n${renderPlan(o)}`,
    `\n${renderDebriefs(o)}`,
  ].join('\n');
}
