#!/usr/bin/env node
/**
 * post-guard — a PreToolUse gate on anything that posts, under your name, to people who
 * cannot be un-notified (bc-xfjr7).
 *
 * A comment, a chat message or an email reaches real people the moment it is sent, and a
 * run approved as a whole is not an approval of each thing it says. So every such call
 * becomes an **ask**: the tool call is shown with a preview, and you approve it or not.
 * When a signature is configured, a post that does not open with it says UNSIGNED in
 * capitals — still an ask and never a deny, because text you dictated verbatim is a
 * legitimate exception that only you can judge.
 *
 * ## Off until configured, and never in a session nobody is watching
 *
 * Everything — who signs, which tools post — comes from `postGuard` in
 * `~/.config/beadcause/config.json` (docs/config.md), never from this file, so no name and
 * no employer's tool list is in the code:
 *
 *   "postGuard": {
 *     "signature": "Claude <Model> on behalf of Jane Doe:",   // <Model> matches any model name
 *     "github": true,                                        // gh pr|issue comment, gh pr review, gh api POST …/comments
 *     "signed":   { "mcp__slack__send_message": "Slack message" },
 *     "unsigned": { "mcp__gmail__send_message": "email" },    // outward, but not signed by convention
 *     "agents": false                                        // see below
 *   }
 *
 * No `postGuard` key: nothing is asked. A session beadcause launched (`BEADCAUSE_AGENT` is
 * set — workers, resolvers, handoff successors) is skipped unless `agents` is true: those
 * are briefed to post PR comments themselves, and an ask in a window nobody is watching
 * stalls it for hours.
 *
 * ## Wiring
 *
 * lib/claudehooks.js wires `scripts/post-guard.sh` twice: on `Bash`, where its fast path
 * spawns nothing unless the command mentions `gh` and a posting verb, and on `mcp__.*`,
 * where this runs and does nothing for a tool the config does not list. Fails open on its
 * own errors, like every guard here. test/postguard.mjs drives it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PREVIEW = 240;

/** `signature` with `<Model>` standing for any short model name, as a RegExp; null for none. */
export function signatureRe(signature) {
  if (typeof signature !== 'string' || !signature.trim()) return null;
  const parts = signature.trim().split('<Model>').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(parts.join('[\\w .\\-]{1,40}'));
}

/**
 * Split a shell command into simple commands, each an argv — quotes, backslashes and the
 * `; & | ( )` and newline separators, the way `shlex` with punctuation does. Not a shell:
 * a `$(…)` is a word like any other. Good enough to find `gh … comment` and its `--body`.
 */
export function commands(cmd) {
  const out = [];
  let argv = [];
  let word = '';
  let inword = false;
  let q = '';
  const endword = () => {
    if (inword) argv.push(word);
    word = '';
    inword = false;
  };
  const endcmd = () => {
    endword();
    if (argv.length) out.push(argv);
    argv = [];
  };
  for (let i = 0; i < cmd.length; i += 1) {
    const c = cmd[i];
    if (q === "'") {
      if (c === "'") q = '';
      else word += c;
      continue;
    }
    if (q === '"') {
      if (c === '\\' && i + 1 < cmd.length && '"\\$`\n'.includes(cmd[i + 1])) word += cmd[++i];
      else if (c === '"') q = '';
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      inword = true;
    } else if (c === '\\') {
      if (cmd[i + 1] !== '\n') {
        word += cmd[i + 1] ?? '';
        inword = true;
      }
      i += 1;
    } else if (c === ' ' || c === '\t') endword();
    else if (';&|()\n'.includes(c)) endcmd();
    else {
      word += c;
      inword = true;
    }
  }
  endcmd();
  return out;
}

const WRAPPERS = new Set(['env', 'command', 'nohup', 'exec', 'time', 'sudo']);

function readBody(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** `{ kind, body }` (body null when it is not inline) if `cmd` posts to GitHub, else null. */
export function ghPost(cmd) {
  for (let argv of commands(cmd)) {
    while (argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0]) || WRAPPERS.has(argv[0]))) argv = argv.slice(1);
    if (!argv.length || argv[0].split('/').pop() !== 'gh') continue;
    const a = argv.slice(1);
    const vals = (longs, shorts = []) => {
      const got = [];
      a.forEach((x, i) => {
        for (const l of longs) {
          if (x === l && i + 1 < a.length) got.push(a[i + 1]);
          else if (x.startsWith(`${l}=`)) got.push(x.slice(l.length + 1));
        }
        for (const s of shorts) if (x === s && i + 1 < a.length) got.push(a[i + 1]);
      });
      return got;
    };
    const body = () => {
      const b = vals(['--body'], ['-b']);
      if (b.length) return b[0];
      const f = vals(['--body-file'], ['-F']);
      return f.length && f[0] !== '-' ? readBody(f[0]) : null;
    };
    const two = a.slice(0, 2).join(' ');
    if (two === 'pr comment' || two === 'issue comment') return { kind: 'GitHub comment', body: body() };
    if (two === 'pr review') return { kind: 'GitHub PR review', body: body() };
    if (a[0] === 'api') {
      const target = a.slice(1).find((x) => !x.startsWith('-') && x.includes('/')) || '';
      const method = (vals(['--method'], ['-X'])[0] || '').toUpperCase();
      const fields = vals(['--field', '--raw-field'], ['-f', '-F']);
      if (/\/(comments|replies|reviews)(\/|$|\?)/.test(target) && (['POST', 'PATCH', 'PUT'].includes(method) || (!method && fields.length))) {
        let b = fields.find((f) => f.startsWith('body='))?.slice(5) ?? null;
        if (b && b.startsWith('@')) b = readBody(b.slice(1));
        return { kind: 'GitHub comment via API', body: b };
      }
    }
  }
  return null;
}

function* strings(v) {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* strings(x);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) yield* strings(x);
}

/** The ask's text. `sig` is signatureRe's result; null means nothing is checked. */
export function verdict(kind, text, sig, signature) {
  let head = `Outward post (${kind}) — this notifies people and cannot be un-sent.`;
  if (sig && text != null && !sig.test(text.slice(0, 400))) {
    head += ` UNSIGNED: it does not open with '${signature}'. Approve only if this is text dictated verbatim.`;
  } else if (sig && text == null) {
    head += ' (Body not inline, signature not checked.)';
  }
  const preview = (text || '').trim().replace(/\s*\n\s*/g, ' ');
  if (preview) head += ` Preview: ${preview.slice(0, PREVIEW)}${preview.length > PREVIEW ? '…' : ''}`;
  return head;
}

/**
 * Pure: the hook's decision for one PreToolUse payload. `{ ask: reason }` or null.
 * `cfg` is the `postGuard` object; `env` decides whether this is a launched agent.
 */
export function decide(payload, cfg, env = {}) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  if (env.BEADCAUSE_AGENT && cfg.agents !== true) return null;
  const sig = signatureRe(cfg.signature);
  const tool = payload?.tool_name || '';
  const input = payload?.tool_input || {};
  const signed = cfg.signed && typeof cfg.signed === 'object' ? cfg.signed : {};
  const unsigned = cfg.unsigned && typeof cfg.unsigned === 'object' ? cfg.unsigned : {};
  if (Object.hasOwn(signed, tool) || Object.hasOwn(unsigned, tool)) {
    const text = [...strings(input)].filter((s) => s.length > 20).join('\n') || null;
    const isSigned = Object.hasOwn(signed, tool);
    const kind = String((isSigned ? signed[tool] : unsigned[tool]) || tool);
    return { ask: verdict(kind, text, isSigned ? sig : null, cfg.signature) };
  }
  if (tool === 'Bash' && cfg.github !== false) {
    const cmd = typeof input.command === 'string' ? input.command : '';
    if (!/\bgh\s/.test(cmd)) return null;
    const hit = ghPost(cmd);
    if (hit) return { ask: verdict(hit.kind, hit.body, sig, cfg.signature) };
  }
  return null;
}

export function loadPostGuard(env = process.env) {
  const dir = env.BEADCAUSE_CONFIG_DIR || path.join(env.HOME || os.homedir(), '.config', 'beadcause');
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).postGuard ?? null;
  } catch {
    return null;
  }
}

function main() {
  try {
    const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    const d = decide(payload, loadPostGuard(), process.env);
    if (d) {
      process.stdout.write(
        `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `post-guard: ${d.ask}` } })}\n`
      );
    }
  } catch {
    /* fails open */
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
