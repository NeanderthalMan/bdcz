#!/usr/bin/env node
/**
 * `bdcz-resume` — bring back the windows the workspace this directory belongs to had open
 * when they were last closed.
 *
 *     bdcz-resume                 # the workspace `bd` here would write to, its last open set
 *     bdcz-resume -n              # list what would come back, open nothing
 *     bdcz-resume -w acme         # a workspace this directory is not in
 *     bdcz-resume --unresolved    # every unresolved session of the last week instead
 *
 * The case it is for, in Adam's words on 2026-12-16: "i might have closed all [work]
 * terminals intentionally on a friday and i want to resume them all on the monday". A
 * reboot is already covered (lib/rebootresume.js does it by itself); a deliberate close is
 * not, because the register drops a window closed while the Mac is up — by design, see
 * lib/sessionregister.js.
 *
 * ## Which windows — the last open set
 *
 * The register now remembers a window closed while the Mac is up (`closed`, two weeks), and
 * `lastOpenSet` takes the workspace's windows last seen alive within `CLOSE_OUT_MS` of the
 * newest one: the set that was open together at the close-out, not the one finished at
 * lunch. Asked of Adam on 2026-12-16 against the alternative, the week's *unresolved* pile
 * (lib/unresolved.js, bc-wsgj6), which was 129 conversations in one workspace that day;
 * `--unresolved` still asks for that. Either way `isUnresolved` applies: a `done-` name or
 * an unnamed session stays closed. Only closes after this shipped are remembered.
 *
 * ## Through the daemon
 *
 * The resume is `POST /api/sessions/resume`, the same door the monitor and the phone use,
 * so the windows land in the workspace's home iTerm window as tabs, get their names back on
 * the next register poll (`resumeReport`), and the route's refusals (`openSessions: false`,
 * an observer instance) apply here too. `--dry-run` is the one thing done locally: it plans
 * from the same rows with `planResume` and opens nothing.
 *
 * ## The cap
 *
 * The route stops at `MAX_RESUMED` windows, newest first. Running it again brings back the
 * next batch, because the first batch is live by then and is skipped — so a Monday with
 * more than that waiting is two runs, not a flag.
 *
 * @grant excluded — it opens windows on Adam's screen; that is his call, never an agent's.
 */
import '../lib/skillcall.js';
import fs from 'node:fs';
import path from 'node:path';
import { workspaceFor } from '../lib/claude.js';
import { loadConfig, loadState } from '../lib/config.js';
import { clientWorkspaces, daemonFor, findWorkspace } from '../lib/remotews.js';
import { MAX_RESUMED } from '../lib/rebootresume.js';
import { CLOSE_OUT_MS } from '../lib/sessionregister.js';
import { collectSessionRows, lastOpenRows, planResume } from '../lib/unresolved.js';

const argv = process.argv.slice(2);
const TAKES_VALUE = new Set(['--workspace', '-w', '--dir', '--url']);

function arg(...names) {
  for (const n of names) {
    const i = argv.indexOf(n);
    if (i > -1) return argv[i + 1];
  }
  return undefined;
}
const has = (...names) => names.some((n) => argv.includes(n));

const say = (line) => console.error(`bdcz-resume: ${line}`);
const die = (msg, code = 1) => {
  say(msg);
  process.exit(code);
};
const first = (err) => String(err?.message || err || '').split('\n')[0];

const USAGE = `usage: bdcz-resume [-n|--dry-run] [--unresolved] [-w <workspace>] [--dir <path>] [--url <daemon>]

Reopens, as \`claude --resume\` tabs, the windows the beads workspace this directory
belongs to had open when they were last closed (closed within ${CLOSE_OUT_MS / 60000} minutes of
each other). done- and unnamed sessions stay closed. Up to ${MAX_RESUMED} per run, newest
first; run it again for the rest.

  -n, --dry-run   list what would come back and what would be skipped; open nothing
  --unresolved    every unresolved session of the last week instead of the last open set
  -w <workspace>  a workspace other than the one this directory resolves to
  --dir <path>    resolve the workspace from this directory instead of the current one
  --url <daemon>  the daemon to ask (default: this Mac's)`;

if (has('--help', '-h')) {
  console.log(USAGE);
  process.exit(0);
}
for (let i = 0; i < argv.length; i += 1) {
  const tok = argv[i];
  if (TAKES_VALUE.has(tok)) {
    if (argv[i + 1] === undefined) die(`${tok} needs a value\n\n${USAGE}`, 2);
    i += 1;
  } else if (!['-n', '--dry-run', '--unresolved'].includes(tok)) {
    die(`unknown argument ${tok}\n\n${USAGE}`, 2);
  }
}

const cfg = loadConfig();
const dir = path.resolve(arg('--dir') || process.cwd());
const dryRun = has('--dry-run', '-n');
const set = has('--unresolved') ? 'unresolved' : 'last-open';

/* ------------------------------------------------------------------ the workspace */

// `workspaceFor` follows the shell's own `_bd_set_workspace` rule, so this agrees with the
// tracker `bd` would use here — a worktree resolves to its parent repo's workspace.
const wsName = arg('--workspace', '-w') || workspaceFor(cfg, dir);
const spaces = clientWorkspaces(cfg);
const ws = wsName ? findWorkspace(cfg, wsName) : null;
if (!ws) {
  die(
    wsName
      ? `no workspace called ${wsName} — ${spaces.map((w) => w.name).join(', ')}`
      : `${dir} resolves to no workspace on this Mac — name one with -w (${spaces.map((w) => w.name).join(', ')})`
  );
}

const label = (r) => `${r.name || '(unnamed)'}  ${String(r.sessionId).slice(0, 8)}  ${r.dir || ''}`;

/* ------------------------------------------------------------------------ dry run */

if (dryRun) {
  const state = loadState() || {};
  const { rows: all, now } = collectSessionRows(cfg, { loadState: () => state });
  const live = all.filter((r) => r.status === 'live');
  const rows = set === 'last-open' ? lastOpenRows(cfg, ws.name) : all;
  const plan = planResume({
    rows,
    workspace: ws.name,
    live,
    parked: state.parked,
    exists: (d) => Boolean(d) && fs.existsSync(d),
    now,
  });
  for (const r of plan.open) console.log(`would resume  ${label(r)}`);
  for (const r of plan.skipped) console.log(`would skip    ${label(r)} — ${r.why}`);
  if (!rows.length && set === 'last-open') {
    say(`no closed windows remembered for ${ws.name} — closes are remembered from the release of this command; --unresolved for the week's pile`);
  }
  say(
    `--dry-run: ${plan.open.length} would come back in ${ws.name}` +
      `${plan.skipped.length ? `, ${plan.skipped.length} skipped` : ''} — nothing opened`
  );
  process.exit(0);
}

/* ------------------------------------------------------------------------ the post */

const { base, token } = daemonFor(cfg, ws.name, arg('--url'));

let res;
try {
  res = await fetch(`${base}/api/sessions/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-beadcause-token': token },
    body: JSON.stringify({ workspace: ws.name, set }),
  });
} catch (err) {
  die(`could not reach the daemon at ${base} — ${first(err)}. It is a launchd agent (n12n.beadcause.plist); nothing was opened.`, 4);
}
if (res.status === 401) die(`${base} rejected the token — is this the same ~/.config/beadcause the daemon is running from?`, 4);

let body = null;
try {
  body = await res.json();
} catch {
  /* reported below */
}
if (!body || typeof body !== 'object') die(`${base} answered ${res.status} with nothing readable`, 5);
if (res.status === 400 && /unknown set|last-open/.test(body.error || '')) {
  die(`${base} is running a beadcause from before bdcz-resume — restart the daemon so it picks this up`, 5);
}
if (!res.ok || body.error) die(`${base} refused it — ${body.error || res.status}`, 5);

const opened = body.opened || [];
const skipped = body.skipped || [];
const failed = body.failed || [];
for (const r of opened) console.log(`resumed  ${label(r)}`);
for (const r of skipped) console.log(`skipped  ${label(r)} — ${r.why}`);
for (const r of failed) console.log(`FAILED   ${label(r)} — ${r.why}`);

const capped = skipped.some((r) => /over the cap/.test(r.why || ''));
say(
  `${opened.length} brought back in ${ws.name}` +
    `${skipped.length ? `, ${skipped.length} skipped` : ''}` +
    `${failed.length ? `, ${failed.length} could not open` : ''}` +
    (capped ? ' — more are waiting past the cap; run it again once these are up' : '')
);
process.exit(failed.length ? 5 : 0);
