#!/usr/bin/env node
/**
 * `/bdcz` with no argument — walk Adam through the human beads waiting on him, one at a time.
 *
 *   node ~/.claude/skills/bdcz/inbox.mjs next [--skip <ws/id>]... [-w <workspace>] [--json]
 *   node ~/.claude/skills/bdcz/inbox.mjs answer <ws/id> [--option <id>] [--response <text> | --response-file <path>]
 *
 * bc-rf9a7. The skill loops: `next` prints one card, Claude puts it to Adam with
 * AskUserQuestion, `answer` records what he picked, and round it goes until he cancels the
 * dialog or `next` says the inbox is empty.
 *
 * **Through the daemon, not `bd`.** The list is `GET /api/questions?scope=human` — the same
 * inbox, in the same order, that the Work page and the phone draw — and the answer is
 * `POST /api/respond`, the door every other surface answers through. That route is where
 * an option that commissions work is told apart from one that settles the question, where
 * "not yet" sets a card aside instead of closing it, where a delivery's MERGE:/SHIP: puts
 * a pull request on the merge queue, and where the answer is recorded as answered. A bare
 * `bd comment` + `bd close` would skip all of it (and `bd human respond` is broken in bd
 * 1.1.2 — see lib/session.js).
 *
 * **Which cards.** Questions only (not the foundation channel's requests), minus the ones
 * addressed to somebody else (`addressedElsewhere`) and the ones an agent is already
 * answering (`awaitingAgent`) — neither is Adam's move. `--skip` drops cards he passed on
 * earlier in the same loop, so a skipped card does not come straight back.
 *
 * Exit codes: 0 a card was printed / the answer landed; 10 nothing left to show; 2 usage;
 * 4 the daemon could not be reached or refused the token; 5 the daemon refused the answer.
 */
import fs from 'node:fs';
import { loadConfig } from '../../lib/config.js';
import { daemonFor } from '../../lib/remotews.js';
import { addressedElsewhere } from '../../lib/addressee.js';
import { MERGE_MARKER, SHIP_MARKER, CHANGES_MARKER, DECLINE_MARKER } from '../../lib/delivery.js';

const USAGE = `usage: inbox.mjs next [--skip <ws/id>]... [-w <workspace>] [--json]
       inbox.mjs answer <ws/id> [--option <id>] [--response <text> | --response-file <path>]`;

/** The four answers a delivery card takes, as the markers `/api/respond` reads (lib/delivery.js). */
export const DELIVERY_OPTIONS = Object.freeze([
  { id: 'merge', label: 'Merge', marker: MERGE_MARKER, hint: 'put it on the merge queue' },
  { id: 'ship', label: 'Ship it', marker: SHIP_MARKER, hint: 'merge, then deploy' },
  { id: 'changes', label: 'Request changes', marker: CHANGES_MARKER, hint: 'your note goes back to a session on the branch', needsNote: true },
  { id: 'decline', label: 'Decline', marker: DECLINE_MARKER, hint: 'close the PR unmerged; the work goes back in the queue' },
]);

export function parseArgs(argv) {
  const out = { cmd: argv[0], skip: [], workspace: '', json: false, key: '', option: '', response: '' };
  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${a} needs a value`);
      i += 1;
      return v;
    };
    if (a === '--skip') out.skip.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '-w' || a === '--workspace') out.workspace = val();
    else if (a === '--json') out.json = true;
    else if (a === '--option') out.option = val();
    else if (a === '--response' || a === '-r') out.response = val();
    else if (a === '--response-file') out.response = fs.readFileSync(val(), 'utf8');
    else if (a === '-h' || a === '--help') out.help = true;
    else if (!a.startsWith('-') && out.cmd === 'answer' && !out.key) out.key = a;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.help) return out;
  if (out.cmd !== 'next' && out.cmd !== 'answer') throw new Error('first argument must be next or answer');
  if (out.cmd === 'answer') {
    if (!/^[^/\s]+\/\S+$/.test(out.key)) throw new Error('answer needs the card as <workspace>/<id>');
    if (!out.option && !out.response.trim()) throw new Error('answer needs --option, --response or --response-file');
  }
  return out;
}

/** Is this card Adam's move? Pure, so the filter is testable without a daemon. */
export function isMine(cfg, q, { skip = [], workspace = '' } = {}) {
  if (skip.includes(q.key)) return false;
  if (workspace && q.workspace !== workspace) return false;
  if (q.awaitingAgent) return false;
  if (addressedElsewhere(cfg, q)) return false;
  return true;
}

/** The answers a card offers, in one shape whatever kind of card it is. */
export function optionsOf(q) {
  if (q.delivery) return DELIVERY_OPTIONS.map(({ marker, ...o }) => o);
  if (q.proposal) return [];
  const opts = q.decision?.options || [];
  if (opts.length) {
    return opts.map((o) => ({
      id: o.id,
      label: o.label,
      hint: o.hint || (o.defers ? 'not yet — sets the card aside' : o.closes === false ? 'hands it back as work' : ''),
    }));
  }
  // Extracted from the prose rather than written by the agent: offered as typed answers
  // (no option id), exactly as the app fills the box with them instead of sending them.
  return (q.suggested?.options || []).map((o) => ({ id: '', label: typeof o === 'string' ? o : o.label, hint: 'suggested from the text' }));
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n).trimEnd()}\n… (${s.length - n} more characters — \`bd show\` for the rest)` : s);

/** One card, as text Claude can put in front of Adam. */
export function render(q, remaining) {
  const lines = [`# ${q.key} — ${q.title}`, ''];
  lines.push(`${remaining} question${remaining === 1 ? '' : 's'} waiting (this one included).`);
  if (q.answeredBefore) lines.push(`⟳ You answered this before.`);
  if (q.delivery) lines.push(`Kind: pull request delivery — #${q.delivery.number}${q.delivery.url ? ` ${q.delivery.url}` : ''}`);
  if (q.proposal) lines.push(`Kind: proposal of ${q.proposal.beads.length} bead(s) — answer it on the Work page; this loop can only skip it.`);
  if (!q.delivery && q.question && q.question !== q.title) lines.push('', `**Question:** ${q.question}`);
  const body = (q.sections || []).map((s) => s.markdown).join('\n\n').trim();
  if (body) lines.push('', clip(body, 2500));
  const opts = optionsOf(q);
  if (opts.length) {
    lines.push('', 'Options:');
    for (const o of opts) lines.push(`- [${o.id || 'typed'}] ${o.label}${o.hint ? ` — ${o.hint}` : ''}`);
  } else if (!q.proposal) {
    lines.push('', 'No options on this card — the answer is typed.');
  }
  return lines.join('\n');
}

/** The response text `/api/respond` should get for a picked option (or a typed answer). */
export function responseFor(q, optionId, note = '') {
  if (q?.delivery) {
    const d = DELIVERY_OPTIONS.find((o) => o.id === optionId);
    if (!d) throw new Error(`a delivery card takes ${DELIVERY_OPTIONS.map((o) => o.id).join(', ')}`);
    if (d.needsNote && !note.trim()) throw new Error('Request changes needs a note saying what to change');
    return `${d.marker} ${note}`.trim();
  }
  const opt = (q?.decision?.options || []).find((o) => o.id === optionId);
  if (optionId && !opt) throw new Error(`${q.key} has no option ${optionId}`);
  return [opt?.label, note.trim()].filter(Boolean).join(' — ');
}

async function call(cfg, method, route, body) {
  const { base, token } = daemonFor(cfg, body?.workspace || '');
  let res;
  try {
    res = await fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-beadcause-token': token },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    fail(`could not reach the beadcause daemon at ${base} — ${err.message}`, 4);
  }
  if (res.status === 401) fail(`${base} rejected the token`, 4);
  let out = null;
  try {
    out = await res.json();
  } catch {
    /* below */
  }
  if (!res.ok || !out || out.error) fail(`${base}${route} answered ${res.status}: ${out?.error || 'nothing readable'}`, 5);
  return out;
}

function fail(msg, code) {
  console.error(`bdcz inbox: ${msg}`);
  process.exit(code);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    fail(`${err.message}\n${USAGE}`, 2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const cfg = loadConfig();
  const inbox = await call(cfg, 'GET', '/api/questions?scope=human');
  const mine = (inbox.questions || []).filter((q) => isMine(cfg, q, args));

  if (args.cmd === 'next') {
    if (!mine.length) {
      console.log(args.skip.length ? `No more human beads (${args.skip.length} skipped this round).` : 'No human beads waiting.');
      process.exit(10);
    }
    const q = mine[0];
    if (args.json) console.log(JSON.stringify({ ...q, options: optionsOf(q), remaining: mine.length }, null, 2));
    else console.log(render(q, mine.length));
    return;
  }

  // answer
  const [workspace, ...rest] = args.key.split('/');
  const id = rest.join('/');
  const q = (inbox.questions || []).find((x) => x.key === args.key);
  if (!q) fail(`${args.key} is no longer in the inbox — somebody may have answered it already`, 5);
  // With --option, --response is the note that rides along with the pick (optional, except
  // on Request changes); the option's own words lead, as they do when the app sends a tap.
  let response = args.response.trim();
  if (args.option) {
    try {
      response = responseFor(q, args.option, response);
    } catch (err) {
      fail(err.message, 2);
    }
  }
  if (!response) fail('nothing to send — give --response, or --option', 2);
  const option = q.delivery ? null : args.option || null;
  const out = await call(cfg, 'POST', '/api/respond', { workspace, id, response, ...(option ? { option } : {}) });
  const what = out.needsChoice
    ? 'recorded, but NOT settled — a typed answer cannot pick between options where one starts work; pick an option'
    : out.handedBack
      ? 'answered and handed back as work'
      : out.deferred || out.setAside
        ? 'set aside for later'
        : out.keptOpen
          ? `answered; bead left open (${out.keptOpen})`
          : out.closed
            ? 'answered and closed'
            : 'answered';
  console.log(`${args.key}: ${what}`);
  if (out.needsChoice) process.exit(5);
}

if (import.meta.url === `file://${fs.realpathSync(process.argv[1])}`) await main();
