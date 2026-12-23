/**
 * The turn meter: one line, handed to an agent session after its tool calls, saying how
 * full its context is, how many tokens it has spent and how much of that was cache, what
 * that cost and how long it has been running (bc-00q5q).
 *
 * Borrowed from FreeHand's "meter" (https://microsoft.github.io/FreeHand/): after every
 * turn the model sees its own context size, tokens, cost so far and elapsed time. A
 * session beadcause opened is alone — nobody is watching its status line — and the only
 * thing that can pace it is the session itself, which until now could not see any of
 * those four numbers. The status line (scripts/statusline.sh) draws them for a *person*;
 * this hands them to the *model*:
 *
 *   Meter: context 142k of 1.00M (14%) · 3.21M tokens, 96% cached · ≈$4.87 · 23m elapsed · 41 turns
 *
 * ## Where it runs, and who sees it
 *
 * `scripts/turn-meter.sh` on `PostToolUse` (every tool), wired by lib/claudehooks.js.
 * PostToolUse is the one event that fires *inside* a turn and can add context — the
 * dispatched session gets one prompt and then works for an hour without another, so a
 * `UserPromptSubmit` meter would be read once and never again.
 *
 * Only in sessions beadcause launched, which carry `BEADCAUSE_AGENT` (lib/foundation.js
 * stamps it on every one). A window somebody opened by hand has a person and a status
 * line; `BEADCAUSE_TURN_METER=1` turns it on there too, `=0` turns it off everywhere.
 *
 * **Not after every single tool call.** A burst of twenty reads would get twenty copies
 * of a line that changed by a few hundred tokens. `due` lets one through when the last
 * was at least `BEADCAUSE_TURN_METER_EVERY` seconds ago (default 60; 0 = every call), or
 * at once when the context has crossed into a new tenth of its window — the event the
 * agent most needs to see when it happens, not a minute later.
 *
 * ## Reading the transcript, incrementally
 *
 * The hook payload carries `transcript_path` and `session_id` and nothing about usage, so
 * the numbers come off the transcript the same way lib/sessiontokens.js reads it: only
 * `assistant` events, only `message.usage`. Three things differ, all because this runs
 * dozens of times a session rather than once at the end:
 *
 * - **It reads only what was appended since last time** — a byte offset per file, kept in
 *   a small state file under `$TMPDIR` keyed by session id. A half-written last line is
 *   left for the next read rather than skipped for ever.
 * - **One response is several lines, deduplicated by message id.** Claude Code writes one
 *   line per content block, each repeating the response's `usage`; summing lines counts a
 *   response two or three times (lib/tokenspend.js says the same). A short ring of recent
 *   ids is enough, since the repeats are adjacent.
 * - **Every file of the session counts toward spend**: the transcript, the same session
 *   id under any other project slug (a session that entered a worktree writes under two),
 *   and subagent transcripts under `<session>/subagents/`. Only main-chain turns set the
 *   context reading — a subagent's tokens are on the bill but not in this window.
 *
 * ## Cost is an estimate, and says so
 *
 * `≈$`, from the list prices in `PRICES` (Anthropic first-party, $/MTok, as of
 * 2026-11) by the model id each turn names. Cache writes are priced at 1.25× input for the
 * 5-minute cache and 2× for the 1-hour one, read off `usage.cache_creation` when it splits
 * them; fast mode (`usage.speed: 'fast'`) at 2×. A turn on a model not in the table adds
 * its tokens and no dollars, and the line then says `≈$… +?` rather than pretending to a
 * total. A plan subscription is not billed per token at all, so the figure is what the
 * session *would* cost on the API — which is still the right thing to pace by.
 *
 * ## The window comes off the launcher, like everywhere else
 *
 * The transcript never names the context limit (lib/sessiontokens.js `contextWindow` says
 * why), so it is `CLAUDE_CTX_LIMIT` if set, else the `--model` the `claude` process was
 * started with, found by walking up the hook's parent processes once and kept in the
 * state. No `--model` anywhere means no limit and no percentage — just the size. A reading
 * above the limit proves the window was the long one, and the limit is raised to match.
 *
 * Pure apart from `readState`, `writeState`, `readAppended` and `launchModel`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LONG_WINDOW, TIGHT_PCT, contextWindow } from './sessiontokens.js';

/* ------------------------------------------------------------------ prices */

/**
 * List prices in dollars per million tokens: `[input, output, cacheRead]`. Matched by
 * prefix against `message.model`, longest first, so `claude-opus-5-5` is not read as
 * `claude-opus-5`. Cache writes are derived from input (see `turnCost`).
 */
export const PRICES = [
  ['claude-fable-5-2', [8, 40, 0.2]],
  ['claude-mythos-5-2', [8, 40, 0.2]],
  ['claude-fable-5-1', [10, 50, 1]],
  ['claude-mythos-5-1', [10, 50, 1]],
  ['claude-fable-5', [10, 50, 1]],
  ['claude-mythos-5', [10, 50, 1]],
  ['claude-opus-5-5', [4, 20, 0.2]],
  ['claude-opus-5', [5, 25, 0.5]],
  ['claude-opus-4-8', [5, 25, 0.5]],
  ['claude-opus-4-7', [5, 25, 0.5]],
  ['claude-opus-4-6', [5, 25, 0.5]],
  ['claude-sonnet-5-5', [2, 10, 0.1]],
  ['claude-sonnet-5', [2, 10, 0.2]],
  ['claude-sonnet-4-6', [3, 15, 0.3]],
  ['claude-haiku-5-5', [0.1, 0.5, 0.01]],
  ['claude-haiku-4-5', [1, 5, 0.1]],
].sort((a, b) => b[0].length - a[0].length);

/** `[input, output, cacheRead]` for a model id, or null for one the table does not know. */
export function priceOf(model) {
  const id = String(model ?? '').trim().toLowerCase();
  if (!id) return null;
  for (const [prefix, price] of PRICES) if (id === prefix || id.startsWith(`${prefix}-`) || id.startsWith(`${prefix}[`)) return price;
  return null;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** One response's usage, in the four buckets the meter adds up. */
export function bucketsOf(usage) {
  return {
    input: num(usage?.input_tokens),
    cacheRead: num(usage?.cache_read_input_tokens),
    cacheCreation: num(usage?.cache_creation_input_tokens),
    output: num(usage?.output_tokens),
  };
}

/** Dollars for one response's `usage` on `model`, or null when the model is unpriced. */
export function turnCost(model, usage) {
  const price = priceOf(model);
  if (!price) return null;
  const [inP, outP, readP] = price;
  const b = bucketsOf(usage);
  // The 1-hour cache writes at 2× input, the 5-minute one at 1.25×. Claude Code uses both,
  // and says which in `cache_creation` when it does; without the split, 1.25× for all.
  const split = usage?.cache_creation;
  const oneHour = num(split?.ephemeral_1h_input_tokens);
  const fiveMin = split ? Math.max(0, b.cacheCreation - oneHour) : b.cacheCreation;
  const dollars = (b.input * inP + b.output * outP + b.cacheRead * readP + fiveMin * inP * 1.25 + oneHour * inP * 2) / 1e6;
  return usage?.speed === 'fast' ? dollars * 2 : dollars;
}

/* ------------------------------------------------------------------- state */

/** A session's running totals before anything has been read. */
export function emptyState() {
  return {
    offsets: {},
    recent: [],
    input: 0,
    cacheRead: 0,
    cacheCreation: 0,
    output: 0,
    cost: 0,
    unpriced: 0,
    turns: 0,
    context: 0,
    contextAt: '',
    startedAt: '',
    limit: null,
    limitLooked: false,
    lastEmitMs: 0,
    lastBand: -1,
  };
}

/** How many recent message ids to remember. Repeats of one response are adjacent. */
const RING = 64;

/**
 * Fold appended transcript text into `state` (mutated and returned). `main` is false for a
 * subagent's own file, whose turns count toward spend and never toward the context.
 */
export function absorb(state, text, { main = true } = {}) {
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = typeof event?.timestamp === 'string' ? event.timestamp : '';
    if (main && ts && (!state.startedAt || ts < state.startedAt)) state.startedAt = ts;
    if (event?.type !== 'assistant') continue;
    const message = event.message || {};
    const usage = message.usage;
    if (!usage || typeof usage !== 'object') continue;

    const b = bucketsOf(usage);
    const sidechain = !main || event.isSidechain === true;
    if (!sidechain && (!state.contextAt || ts >= state.contextAt)) {
      state.context = b.input + b.cacheRead + b.cacheCreation;
      state.contextAt = ts || state.contextAt;
    }

    // A repeat of a response already counted: only the output can have grown.
    const id = typeof message.id === 'string' ? message.id : '';
    const seen = id ? state.recent.find((r) => r.id === id) : null;
    if (seen) {
      const grown = b.output - seen.output;
      if (grown > 0) {
        state.output += grown;
        const price = priceOf(message.model);
        if (price) state.cost += (grown * price[1] * (usage.speed === 'fast' ? 2 : 1)) / 1e6;
        seen.output = b.output;
      }
      continue;
    }
    if (id) {
      state.recent.push({ id, output: b.output });
      if (state.recent.length > RING) state.recent.splice(0, state.recent.length - RING);
    }

    state.input += b.input;
    state.cacheRead += b.cacheRead;
    state.cacheCreation += b.cacheCreation;
    state.output += b.output;
    if (!sidechain) state.turns += 1;
    const dollars = turnCost(message.model, usage);
    if (dollars === null) state.unpriced += 1;
    else state.cost += dollars;
  }
  return state;
}

/* -------------------------------------------------------------------- line */

const k = (n) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

/** `4s`, `23m`, `1h 05m`. */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** The window to measure against: the recorded one, raised when a reading proves it longer. */
export function limitFor(state) {
  const limit = Number(state.limit);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  return state.context > limit && limit < LONG_WINDOW ? LONG_WINDOW : limit;
}

/** Which tenth of the window the context is in, or -1 with no window. */
export function bandOf(state) {
  const limit = limitFor(state);
  return limit ? Math.min(10, Math.floor((state.context / limit) * 10)) : -1;
}

/** The one line. `nowMs` is the clock, passed in so the line is testable. */
export function meterLine(state, nowMs) {
  const parts = [];
  const limit = limitFor(state);
  if (limit) {
    const pct = Math.round((state.context / limit) * 100);
    parts.push(`context ${k(state.context)} of ${k(limit)} (${pct}%${pct >= TIGHT_PCT ? ', tight' : ''})`);
  } else {
    parts.push(`context ${k(state.context)}`);
  }
  const fed = state.input + state.cacheRead + state.cacheCreation;
  const total = fed + state.output;
  const cached = fed ? Math.round((state.cacheRead / fed) * 100) : 0;
  parts.push(`${k(total)} tokens, ${cached}% cached`);
  if (state.cost > 0 || !state.unpriced) parts.push(`≈$${state.cost.toFixed(2)}${state.unpriced ? ' +?' : ''}`);
  else parts.push('cost unknown');
  const started = Date.parse(state.startedAt);
  if (Number.isFinite(started)) parts.push(`${elapsed(nowMs - started)} elapsed`);
  parts.push(`${state.turns} turn${state.turns === 1 ? '' : 's'}`);
  return `Meter: ${parts.join(' · ')}`;
}

/**
 * Is a line due now? The first one always; then once `everySec` has passed since the last,
 * or at once when the context has moved into a new tenth of its window.
 */
export function due(state, nowMs, everySec = 60) {
  if (!state.lastEmitMs) return true;
  if (bandOf(state) !== state.lastBand && bandOf(state) >= 0) return true;
  return nowMs - state.lastEmitMs >= Math.max(0, everySec) * 1000;
}

/* ------------------------------------------------------------------ the I/O */

/** Where a session's state lives. Session ids are uuids; anything else gets no file. */
export function statePath(sessionId, tmp = os.tmpdir()) {
  const sid = String(sessionId ?? '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sid)) return null;
  return path.join(tmp, `claude-turn-meter-${sid}.json`);
}

export function readState(file) {
  try {
    return { ...emptyState(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return emptyState();
  }
}

export function writeState(file, state) {
  try {
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch {
    /* a meter that cannot remember starts over next time; it never fails the hook */
  }
}

/**
 * Every file of this session: the transcript, the same session id under any other project
 * slug, and each one's subagent transcripts. `[{ file, main }]`.
 */
export function sessionFiles(transcriptPath, sessionId) {
  const out = [];
  const seen = new Set();
  const add = (file, main) => {
    if (seen.has(file)) return;
    seen.add(file);
    out.push({ file, main });
  };
  if (transcriptPath) add(transcriptPath, true);
  const sid = String(sessionId ?? '');
  if (!transcriptPath || !/^[A-Za-z0-9_-]+$/.test(sid)) return out.filter((f) => fs.existsSync(f.file));
  const projects = path.dirname(path.dirname(transcriptPath));
  let slugs = [];
  try {
    slugs = fs.readdirSync(projects);
  } catch {
    /* no projects dir to look in */
  }
  for (const slug of slugs) {
    const dir = path.join(projects, slug);
    const file = path.join(dir, `${sid}.jsonl`);
    if (fs.existsSync(file)) add(file, true);
    const subs = path.join(dir, sid, 'subagents');
    let names = [];
    try {
      names = fs.readdirSync(subs);
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith('.jsonl')) add(path.join(subs, name), false);
  }
  return out.filter((f) => fs.existsSync(f.file));
}

/**
 * The complete lines appended to `file` since `offset`, and the offset after the last of
 * them — a half-written last line stays unread until it is finished.
 */
export function readAppended(file, offset = 0) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    const from = size < offset ? 0 : offset; // a file that shrank was rewritten: start over
    if (size === from) return { text: '', offset: from };
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return { text: '', offset: from };
    return { text: buf.subarray(0, end + 1).toString('utf8'), offset: from + end + 1 };
  } catch {
    return { text: '', offset };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** `--model <x>` or `--model=<x>` in an argv string, or ''. */
export function modelArg(args) {
  const m = String(args ?? '').match(/(?:^|\s)--model(?:=|\s+)(\S+)/);
  return m ? m[1] : '';
}

/**
 * The `--model` the session's `claude` was launched with, found by walking up from `pid`
 * through `ps`. '' when no ancestor within a few levels carries one.
 */
export function launchModel(pid = process.ppid) {
  let at = pid;
  for (let i = 0; i < 8 && at > 1; i += 1) {
    let row = '';
    try {
      row = execFileSync('ps', ['-o', 'ppid=', '-o', 'args=', '-p', String(at)], { encoding: 'utf8', timeout: 2000 }).trim();
    } catch {
      return '';
    }
    const m = row.match(/^(\d+)\s+(.*)$/);
    if (!m) return '';
    const model = modelArg(m[2]);
    if (model) return model;
    at = Number(m[1]);
  }
  return '';
}

/** The window for this session, from the environment or the launcher; null when unknown. */
export function windowFor(env = process.env, lookup = launchModel) {
  const pinned = Number(env.CLAUDE_CTX_LIMIT);
  if (Number.isFinite(pinned) && pinned > 0) return pinned;
  const selection = lookup();
  return selection ? contextWindow(selection) : null;
}

/** Is the meter on for a session with this environment? */
export function enabled(env = process.env) {
  const flag = String(env.BEADCAUSE_TURN_METER ?? '').trim();
  if (flag === '0' || flag.toLowerCase() === 'off') return false;
  if (flag === '1' || flag.toLowerCase() === 'on') return true;
  return Boolean(String(env.BEADCAUSE_AGENT ?? '').trim());
}

/**
 * The whole hook, short of stdin and stdout: the payload in, the line to inject (or '')
 * out. Never throws.
 */
export function run(payload, { env = process.env, nowMs = Date.now(), tmp = os.tmpdir(), lookup = launchModel } = {}) {
  try {
    if (!enabled(env)) return '';
    const sid = payload?.session_id;
    const transcript = typeof payload?.transcript_path === 'string' ? payload.transcript_path : '';
    const file = statePath(sid, tmp);
    if (!file || !transcript) return '';
    const state = readState(file);
    for (const { file: f, main } of sessionFiles(transcript, sid)) {
      const { text, offset } = readAppended(f, state.offsets[f] || 0);
      state.offsets[f] = offset;
      if (text) absorb(state, text, { main });
    }
    if (!state.limitLooked) {
      state.limit = windowFor(env, lookup);
      state.limitLooked = true;
    }
    const every = env.BEADCAUSE_TURN_METER_EVERY === undefined ? 60 : Number(env.BEADCAUSE_TURN_METER_EVERY);
    let line = '';
    if (state.turns > 0 && due(state, nowMs, Number.isFinite(every) ? every : 60)) {
      line = meterLine(state, nowMs);
      state.lastEmitMs = nowMs;
      state.lastBand = bandOf(state);
    }
    writeState(file, state);
    return line;
  } catch {
    return '';
  }
}
