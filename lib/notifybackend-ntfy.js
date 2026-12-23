/**
 * The ntfy notification backend — everything that is true of ntfy and of nothing else
 * (bc-oibj1).
 *
 * lib/notify.js decides *what* to say: a title, a sentence, where a tap goes, how loud,
 * which answers could be buttons, and a contentless nudge for a channel that may not
 * carry the text. This file decides what of that reaches an ntfy relay, and the three
 * things it has to know to decide are all ntfy's own problems:
 *
 * - **The relay is public.** A topic on `https://ntfy.sh` is readable by anyone who
 *   guesses its name, and option labels leak as much as the question does. So a
 *   "minimal" workspace (`ntfyDetailFor` in lib/spaces.js — `ntfy.minimalWorkspaces`,
 *   the space's `ntfyDetail`, `ntfy.detail`) gets the nudge and no buttons.
 * - **Sealing** (bc-g9qzr, lib/ntfyseal.js). With `ntfy.encrypt` on the relay holds one
 *   envelope and nothing else, which makes "minimal" moot — that mode exists because the
 *   relay could read the text, and now it cannot — and rules out buttons, whose URL,
 *   headers and body would have to sit on the relay in the clear.
 * - **An observer instance shares the topic** with the live one — it was booted from a
 *   copy of its config. Two notifications for one question, whose buttons answer via two
 *   different ports, is a worse phone than no second instance at all, so an observer
 *   sends nothing.
 *
 * ntfy allows at most three action buttons; that ceiling is applied here too, not by
 * the caller.
 */
import { OBSERVING } from './config.js';
import { seal } from './ntfyseal.js';
import { ntfyDetailFor } from './spaces.js';

const MAX_BUTTONS = 3;
const MAX_LABEL = 24;
const MAX_SEALED_TEXT = 2000;

/**
 * Whether pushes go out sealed. Strictly `true`: the default config sets it, so every
 * real install seals, while a hand-built cfg (tests, a fixture) that never mentions it
 * keeps the cleartext shape it was written against. Deliberately not conditional on a
 * token being present — sealing with none throws, and a push that fails loudly beats
 * one that quietly went out in the clear.
 */
const sealing = (cfg) => cfg?.ntfy?.encrypt === true;

/** Does this workspace get only the nudge on this relay? */
const minimalFor = (cfg, workspace) => !sealing(cfg) && ntfyDetailFor(cfg, workspace ?? undefined) === 'minimal';

export const ntfyBackend = Object.freeze({
  name: 'ntfy',

  /** Configured, and this instance is the one that should speak. */
  ready(cfg) {
    const n = cfg?.ntfy || {};
    return Boolean(n.enabled && n.topic && !OBSERVING);
  },

  /** Turn a lib/notify.js message into an ntfy publish, and send it. */
  async send(cfg, msg) {
    const n = cfg.ntfy || {};
    const minimal = minimalFor(cfg, msg.workspace);
    const nudge = msg.nudge || {};

    const body = {
      topic: n.topic,
      title: minimal ? nudge.title || 'Beadcause' : msg.title,
      message: minimal ? nudge.message : msg.message,
      click: minimal ? nudge.click || msg.click : msg.click,
      priority: msg.priority ?? 3,
      tags: msg.tags || [],
    };

    // Three is ntfy's own ceiling, not a taste — see lib/notify.js `pushQuestion` for
    // which answer falls off a four-option delivery card, and why that is the right one.
    if (n.actionButtons && !minimal && !sealing(cfg) && typeof msg.answer === 'function') {
      const actions = (msg.options || []).slice(0, MAX_BUTTONS).map((o) => ({
        action: 'http',
        label: String(o.label).slice(0, MAX_LABEL),
        ...msg.answer(o),
        clear: true,
      }));
      if (actions.length) body.actions = actions;
    }

    return publish(cfg, msg.kind, msg.key, body);
  },
});

/**
 * Hand one push to the relay — sealed, unless `ntfy.encrypt` is off.
 *
 * Sealed, the relay is given the topic and an envelope and nothing else: no title, no
 * tags, no priority, no click URL (it names the tailnet host), and **no action buttons**.
 * The native card the beadcause app draws from the envelope opens the app, which talks
 * to the daemon directly. `kind` and `key` ride inside, so the app can tell a question it
 * has already drawn from its own poll apart from a daemon that has gone quiet.
 *
 * The text is capped before sealing: ntfy turns a message over 4096 bytes into an
 * attachment, and base64 of a long question would cross that.
 */
async function publish(cfg, kind, key, body) {
  const n = cfg.ntfy || {};
  let wire = body;
  if (sealing(cfg)) {
    const inner = {
      v: 1,
      kind,
      key: key || null,
      title: body.title || '',
      message: String(body.message || '').slice(0, MAX_SEALED_TEXT),
      click: body.click || null,
      priority: body.priority ?? 3,
    };
    wire = { topic: n.topic, message: seal(cfg.token, n.topic, inner) };
  }
  const res = await fetch(n.server.replace(/\/$/, '') + '/', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(n.token ? { authorization: `Bearer ${n.token}` } : {}),
    },
    body: JSON.stringify(wire),
  });
  if (!res.ok) throw new Error(`ntfy ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { ok: true, sealed: wire !== body };
}
