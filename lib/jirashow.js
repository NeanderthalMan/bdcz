/**
 * The live JIRA ticket behind a bead, as one readable report (cl-g69e.1, `b7e-jira`).
 *
 * Four sessions on JIRA-mirror beads each fetched the source ticket by hand, four
 * different ways (acli text, acli JSON plus python, raw curl), and only one of them found
 * out when the description was last edited — which was the fact that mattered, because it
 * showed a promise made in a comment had never reached the description. This is the read
 * that all four wanted.
 *
 * Read-only by construction, the same rule as lib/jira.js: every request goes through
 * `jira.get`, whose verb is a GET literal, and nothing here names a verb or builds a body.
 * test/jirashow.mjs asserts it.
 *
 * What the bead's own description lacks: the import flattens ADF, so lists and tables
 * arrive as bare lines. `adfMarkdown` keeps them.
 */
import * as jira from './jira.js';

const KEY = /\b([A-Z][A-Z0-9]+-\d+)\b/;
export const isJiraKey = (s) => /^[A-Z][A-Z0-9]+-\d+$/.test(String(s || '').trim());

/** The JIRA key a bead mirrors: external_ref, then source_system, then a leading title key. */
export function keyOfBead(row) {
  if (!row) return null;
  const ref = String(row.external_ref || row.externalRef || '');
  const m =
    ref.match(/^jira-([A-Z][A-Z0-9]+-\d+)$/) ||
    ref.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/) ||
    String(row.metadata?.source_system || '').match(/^jira:[^:]*:([A-Z][A-Z0-9]+-\d+)$/) ||
    String(row.title || '').match(new RegExp(`^${KEY.source}\\s*[—–:-]`));
  return m ? m[1] : null;
}

/* ------------------------------------------------------------------ ADF -> markdown */

function inline(node) {
  if (node == null) return '';
  if (Array.isArray(node)) return node.map(inline).join('');
  if (typeof node === 'string') return node;
  const kids = () => (node.content || []).map(inline).join('');
  switch (node.type) {
    case 'text': {
      let t = node.text || '';
      for (const mk of node.marks || []) {
        if (mk.type === 'code') t = `\`${t}\``;
        else if (mk.type === 'strong') t = `**${t}**`;
        else if (mk.type === 'em') t = `*${t}*`;
        else if (mk.type === 'strike') t = `~~${t}~~`;
        else if (mk.type === 'link' && mk.attrs?.href) t = `[${t}](${mk.attrs.href})`;
      }
      return t;
    }
    case 'hardBreak':
      return '\n';
    case 'mention':
      return String(node.attrs?.text || '@someone');
    case 'emoji':
      return String(node.attrs?.text || node.attrs?.shortName || '');
    case 'inlineCard':
    case 'blockCard':
      return String(node.attrs?.url || '');
    case 'status':
      return `[${node.attrs?.text || ''}]`;
    case 'date':
      return node.attrs?.timestamp ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    default:
      return kids();
  }
}

const indent = (s, pad) => s.split('\n').map((l) => (l ? pad + l : l)).join('\n');

function block(node, depth = 0) {
  if (node == null) return '';
  if (Array.isArray(node)) return node.map((n) => block(n, depth)).join('');
  if (typeof node === 'string') return `${node}\n\n`;
  const kids = () => (node.content || []).map((n) => block(n, depth)).join('');
  switch (node.type) {
    case 'doc':
      return kids();
    case 'paragraph':
      return `${inline(node.content)}\n\n`;
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, node.attrs?.level || 1)))} ${inline(node.content)}\n\n`;
    case 'bulletList':
    case 'orderedList': {
      const ordered = node.type === 'orderedList';
      const items = (node.content || []).map((li, i) => {
        const bullet = ordered ? `${(node.attrs?.order || 1) + i}. ` : '- ';
        const parts = (li.content || []).map((c) => block(c, depth + 1).replace(/\n+$/, ''));
        const [first = '', ...rest] = parts;
        return bullet + first + (rest.length ? `\n${indent(rest.join('\n'), '  ')}` : '');
      });
      return `${items.join('\n')}\n\n`;
    }
    case 'taskList':
      return `${(node.content || []).map((t) => `- [${t.attrs?.state === 'DONE' ? 'x' : ' '}] ${inline(t.content)}`).join('\n')}\n\n`;
    case 'codeBlock':
      return `\`\`\`${node.attrs?.language || ''}\n${inline(node.content)}\n\`\`\`\n\n`;
    case 'blockquote':
    case 'panel':
      return `${indent(kids().replace(/\n+$/, ''), '> ')}\n\n`;
    case 'rule':
      return '---\n\n';
    case 'table': {
      const rows = (node.content || []).map((tr) =>
        (tr.content || []).map((cell) =>
          (cell.content || []).map((c) => block(c, depth + 1).replace(/\n+$/, '').replace(/\n+/g, ' / ')).join(' ').replace(/\|/g, '\\|')
        )
      );
      if (!rows.length) return '';
      const width = Math.max(...rows.map((r) => r.length));
      const pad = (r) => [...r, ...Array(width - r.length).fill('')];
      const [head, ...body] = rows.map(pad);
      const line = (r) => `| ${r.join(' | ')} |`;
      return `${[line(head), line(Array(width).fill('---')), ...body.map(line)].join('\n')}\n\n`;
    }
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '[attachment]\n\n';
    default:
      // A node nobody here has heard of costs its wrapper, not its words.
      return node.content ? (node.content.some((c) => c && c.type && !isInlineType(c.type)) ? kids() : `${inline(node.content)}\n\n`) : inline(node);
  }
}

const isInlineType = (t) =>
  ['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'status', 'date'].includes(t);

/** An ADF document (or a plain string) as markdown, lists and tables intact. Never throws. */
export function adfMarkdown(doc) {
  try {
    return block(doc).replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return jira.adfText(doc).trim();
  }
}

/* ---------------------------------------------------------------------- history */

/** Flatten the changelog into `{ at, who, field, from, to }`, oldest first. */
export function historyOf(changelog) {
  const out = [];
  for (const h of changelog?.histories || []) {
    for (const it of h.items || []) {
      out.push({
        at: h.created,
        who: h.author?.displayName || h.author?.emailAddress || 'someone',
        field: it.field,
        from: it.fromString ?? null,
        to: it.toString ?? null,
      });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const day = (iso) => (iso ? String(iso).slice(0, 10) : '?');
const lc = (s) => String(s || '').toLowerCase();

/** The last time the description was edited — `null` if it never was after creation. */
export function lastDescriptionEdit(history) {
  const edits = history.filter((h) => h.field === 'description');
  return edits.length ? edits[edits.length - 1] : null;
}

/* ------------------------------------------------------------------------- fetch */

/** Everything one ticket needs: the issue, its changelog, and its children. */
export async function fetchTicket(settings, key, opts = {}) {
  const fields = ['summary', 'status', 'resolution', 'assignee', 'reporter', 'issuetype', 'created', 'updated', 'description', 'comment', 'parent', 'labels'];
  const body = await jira.get(
    settings,
    `/rest/api/3/issue/${encodeURIComponent(key)}`,
    { fields: fields.join(','), expand: 'changelog' },
    opts
  );
  let children = [];
  try {
    children = await jira.search(settings, `parent = ${key} ORDER BY key`, { fields: ['summary', 'status'], limit: 100, ...opts });
  } catch {
    /* a ticket with no children, or a site that refuses the query: the rest still stands */
  }
  return { body, children };
}

/* ------------------------------------------------------------------------ render */

/** The report, as text. `since` is an ISO date: comments and history before it are left out. */
export function render({ key, body, children = [], since = null, url = null }) {
  const f = body?.fields || {};
  const history = historyOf(body?.changelog);
  const after = (iso) => !since || Date.parse(iso) >= Date.parse(since);
  const L = [];
  const name = (u) => u?.displayName || u?.emailAddress || '(unassigned)';

  L.push(`# ${key} — ${f.summary || ''}`);
  L.push(`type: ${f.issuetype?.name || '?'}`);
  L.push(`status: ${f.status?.name || '?'}${f.status?.statusCategory?.name ? ` (${f.status.statusCategory.name})` : ''}`);
  L.push(`resolution: ${f.resolution?.name || 'none'}`);
  L.push(`assignee: ${name(f.assignee)}`);
  L.push(`reporter: ${name(f.reporter)}`);
  L.push(`created: ${day(f.created)}   last updated: ${day(f.updated)}`);
  if (f.parent?.key) L.push(`parent: ${f.parent.key} — ${f.parent.fields?.summary || ''}`);
  if (url) L.push(`url: ${url}/browse/${key}`);

  const edit = lastDescriptionEdit(history);
  L.push('');
  L.push(
    edit
      ? `description last edited ${day(edit.at)} by ${lc(edit.who)}`
      : `description never edited since creation (${day(f.created)})`
  );
  const truncated = body?.changelog && body.changelog.total > (body.changelog.histories || []).length;
  if (truncated) L.push(`(history truncated: JIRA returned ${body.changelog.histories.length} of ${body.changelog.total} entries — the edit date above may be older than the real one)`);

  L.push('', '## Description', '', adfMarkdown(f.description) || '(empty)');

  const comments = [...(f.comment?.comments || [])]
    .filter((c) => after(c.created))
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  L.push('', `## Comments (${comments.length}${since ? ` since ${day(since)}` : ''}, newest first)`);
  for (const c of comments) {
    L.push('', `### ${day(c.created)} — ${name(c.author)}`, '', adfMarkdown(c.body) || '(empty)');
  }
  if (!comments.length) L.push('', '(none)');

  const moves = history.filter((h) => h.field === 'status' && after(h.at));
  L.push('', '## History');
  if (!moves.length) L.push('(no status moves' + (since ? ` since ${day(since)}` : '') + ')');
  for (const m of moves) L.push(`${day(m.at)}  ${m.from} → ${m.to}  (${m.who})`);
  if (edit && after(edit.at)) L.push(`${day(edit.at)}  description edited  (${edit.who})`);

  if (children.length) {
    const done = children.filter((c) => lc(c.fields?.status?.statusCategory?.name) === 'done').length;
    L.push('', `## Children (${done}/${children.length} done)`);
    for (const c of children) L.push(`${c.key}  [${c.fields?.status?.name || '?'}]  ${c.fields?.summary || ''}`);
  }
  return L.join('\n');
}
