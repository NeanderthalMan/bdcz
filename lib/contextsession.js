import { PHONE_RULES } from './session.js';

/**
 * "Open a terminal here" — the context half (bc-6e2xt).
 *
 * Every screen in beadcause carries one button that opens a Claude Code session already
 * pointed at what that screen is showing: the bead on a card, the pull request on a PR
 * card, the advocate or the merge queue of a workspace, or just the view and its filter.
 * On a phone it is the in-app pty (`/terminal`, lib/terminal.js); on a desktop it is a
 * window of the workspace's tmux session, shown in the tmux you are attached to
 * (lib/termbackend-tmux.js `showInAttached`). The route is `POST /api/context-terminal`
 * in lib/server.js; this file is everything about the context that does not need a
 * process: reading it off a request, and writing the brief from it.
 *
 * **What comes from the page is a description, never a command.** The client says
 * *where it is* — a kind, an id, a repo and a number — and every field is checked against
 * the shape it must have before it is kept. The bead's title is read back from `bd` by the
 * route, not taken from the body. The brief travels through a temp file (`launch`,
 * `openTerminal`), so nothing here reaches a command line either way; the checks are what
 * keep a crafted body from putting words in the session's mouth beyond a short label.
 */

export const CONTEXT_KINDS = Object.freeze(['bead', 'pr', 'jira', 'advocate', 'merge', 'view']);

const BEAD_ID = /^[a-z][a-z0-9]*-[a-z0-9.]+$/i;
const REPO = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/;
const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;
const JIRA = /^[A-Z][A-Z0-9]+-\d+$/;

/** Printable, one line, at most `max` characters — for the parts of a context that are prose. */
export function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

/**
 * The request's `context`, reduced to fields of known shape. Throws a 400 for a field that
 * is present and malformed — a button that sent a broken id is a bug worth seeing, not a
 * context to quietly drop — and fills nothing in. Pure.
 *
 *   { kind, id?, repo?, number?, key?, view?, query?, page?, label? }
 */
export function normalizeContext(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const kind = CONTEXT_KINDS.includes(c.kind) ? c.kind : 'view';
  const out = { kind };

  if (c.id != null && c.id !== '') {
    const id = String(c.id);
    if (!BEAD_ID.test(id)) throw bad('not a bead id');
    out.id = id;
  }
  if (c.repo != null && c.repo !== '') {
    const repo = String(c.repo);
    if (!REPO.test(repo)) throw bad('not a repository name');
    out.repo = repo;
  }
  if (c.number != null && c.number !== '') {
    const n = Number(c.number);
    if (!Number.isInteger(n) || n <= 0 || n > 9_999_999) throw bad('not a pull request number');
    out.number = n;
  }
  if (c.key != null && c.key !== '') {
    const key = String(c.key);
    if (!JIRA.test(key)) throw bad('not a Jira key');
    out.key = key;
  }
  for (const f of ['view', 'page']) {
    if (c[f] == null || c[f] === '') continue;
    const v = String(c[f]);
    if (!NAME.test(v)) throw bad(`not a ${f} name`);
    out[f] = v;
  }
  const query = cleanText(c.query, 200);
  if (query) out.query = query;
  const label = cleanText(c.label, 120);
  if (label) out.label = label;

  if (kind === 'bead' && !out.id) throw bad('a bead context needs an id');
  if (kind === 'pr' && !out.number) throw bad('a pull request context needs a number');
  if (kind === 'jira' && !out.key) throw bad('a Jira context needs a key');
  return out;
}

/** Where the button was pressed, as a phrase: "the History view (status=closed)". Pure. */
export function whereFrom(ctx) {
  const view = ctx.view || ctx.page;
  if (!view) return 'beadcause';
  return `beadcause's **${view}** ${ctx.page && !ctx.view ? 'page' : 'view'}${ctx.query ? ` (\`${ctx.query}\`)` : ''}`;
}

/**
 * The tab or window title for a context session. Short, and naming the bead when there is
 * one, because that is what lib/reap.js and the session list match windows to beads by.
 */
export function contextTitle(ctx) {
  switch (ctx.kind) {
    case 'bead':
      return ctx.label || '';
    case 'pr':
      return `PR #${ctx.number}${ctx.repo ? ` ${ctx.repo}` : ''}`;
    case 'jira':
      return ctx.key;
    case 'advocate':
      return 'advocate';
    case 'merge':
      return 'merge queue';
    default:
      return ctx.view || ctx.page || 'terminal';
  }
}

/**
 * The brief. `bead` is the row the route read back from `bd` for a context that names
 * one (`{ id, title, status }`), else null. `phone` adds the phone rules.
 *
 * Every kind ends the same way on purpose: say where things stand in a few lines and
 * **wait**. The person pressed a button on a screen; they have not asked for anything yet,
 * and a session that starts working the bead it was opened on is doing what nobody said.
 */
export function contextPrompt(workspace, ctx, { bead = null, owner = 'I', phone = false } = {}) {
  const from = whereFrom(ctx);
  const lines = [];
  switch (ctx.kind) {
    case 'bead': {
      const title = bead?.title || ctx.label || '(untitled)';
      lines.push(
        `${owner} opened this terminal from the card for **${workspace}/${ctx.id}** on ${from}.`,
        '',
        `> ${title}`,
        '',
        `Read it first — \`bd show ${ctx.id}\`, and \`bd comments ${ctx.id}\` if it has a thread${
          bead?.status ? ` (it is **${bead.status}**)` : ''
        }. Do not work it, close it or answer it on ${owner === 'I' ? 'my' : `${owner}'s`} behalf.`
      );
      break;
    }
    case 'pr': {
      const r = ctx.repo ? ` --repo ${ctx.repo}` : '';
      lines.push(
        `${owner} opened this terminal from pull request **#${ctx.number}**${ctx.repo ? ` in \`${ctx.repo}\`` : ''} on ${from}${
          ctx.label ? ` — “${ctx.label}”` : ''
        }.`,
        '',
        `Look at it first: \`gh pr view ${ctx.number}${r}\` and \`gh pr checks ${ctx.number}${r}\`${
          ctx.id ? `, and its bead \`bd show ${ctx.id}\`` : ''
        }. Do not merge, close, push to or comment on it until asked.`
      );
      break;
    }
    case 'jira':
      lines.push(
        `${owner} opened this terminal from the Jira issue **${ctx.key}** on ${from}${ctx.label ? ` — “${ctx.label}”` : ''}.`,
        '',
        `If a beadcause bead mirrors it, \`bd search ${ctx.key}\` finds it. Change nothing in Jira until asked.`
      );
      break;
    case 'advocate':
      lines.push(
        `${owner} opened this terminal from the **advocate** for the **${workspace}** workspace, on ${from}.`,
        '',
        'Get the lie of the land first: what is ready (`bd ready`), what is in progress',
        '(`bd list --status=in_progress`), and anything that looks stuck. You are not the',
        'advocate and no survey is running — do not dispatch, endorse or file anything.'
      );
      break;
    case 'merge':
      lines.push(
        `${owner} opened this terminal from the **merge queue** for the **${workspace}** workspace, on ${from}.`,
        '',
        'Get the lie of the land first: the open pull requests and where each stands',
        '(`gh pr list`, then `gh pr checks <n>` on the ones that look stuck). Do not merge,',
        'approve or downmerge anything — the MergeAdvocate owns the queue.'
      );
      break;
    default:
      lines.push(
        `${owner} opened this terminal from ${from}, in the **${workspace}** workspace${ctx.label ? ` — “${ctx.label}”` : ''}.`,
        '',
        'A plain `bd` command already points at the right tracker.'
      );
  }
  lines.push('', 'Then say, in three or four lines, where it stands, and wait for me.');
  if (bead?.id && ctx.kind !== 'bead') lines.push('', `The bead in view is \`${bead.id}\`${bead.title ? ` — ${bead.title}` : ''}.`);
  return `${lines.join('\n')}\n${phone ? `\n${PHONE_RULES}` : ''}`;
}
