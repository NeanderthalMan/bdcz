import { ntfyBackend } from './notifybackend-ntfy.js';
import { spaceFor } from './spaces.js';

/**
 * The notification-backend seam — one interface over wherever a push goes, chosen per
 * space (bc-oibj1). Built the way lib/termbackend.js is.
 *
 * lib/notify.js used to *be* ntfy: every push function checked `cfg.ntfy`, worked out
 * whether the workspace was "minimal" because an ntfy.sh topic is public, and knew that
 * a sealed push may carry no buttons. Now it composes a message and hands it here, and
 * the backend for the message's workspace decides what of it can travel. ntfy
 * (lib/notifybackend-ntfy.js) is the first backend; `none` is the second, so a space can
 * say "never push for these repos" without a dummy topic.
 *
 * **A message** — what lib/notify.js builds, backend-neutral:
 *
 *   { kind, key, workspace,        // what it is about; `workspace` null for install-wide
 *     title, message, click,       // the full text, and where a tap goes
 *     priority, tags,              // 1–5, ntfy's scale; emoji short-codes
 *     options, answer,             // decision options, and `answer(o)` → the
 *                                  //   { url, method, headers, body } that answers with o —
 *                                  //   a function, so a backend that shows no buttons
 *                                  //   never mints a grant for one
 *     nudge: { title, message, click } }  // what to say instead when the channel
 *                                          //   must not carry the text
 *
 * **A backend**: `{ name, ready(cfg) → bool, send(cfg, msg) → Promise<result> }`.
 * `ready` false means the push is skipped (`{ skipped: true }`), exactly as an ntfy that
 * is switched off always was. How much detail, how many buttons, and any envelope are
 * the backend's own business — callers no longer know the relay is public.
 *
 * **Chosen per space**: the space's `notifyBackend`, else `notify.backend`, else `ntfy`.
 * A push with no workspace (the certificate, the router's outage pushes) uses the
 * global. A name this build has no backend for is an error rather than a quiet fallback
 * — a space that asked for something private and got the public relay is the failure
 * this file exists to make impossible.
 */

/** A backend that sends nothing: a space that should never push. */
export const noneBackend = Object.freeze({
  name: 'none',
  ready: () => false,
  send: async () => ({ skipped: true }),
});

/** Every backend this build has, by the name `notifyBackend` / `notify.backend` use. */
export const BACKENDS = Object.freeze({ ntfy: ntfyBackend, none: noneBackend });

export const DEFAULT_BACKEND = 'ntfy';

/** The backend name for a workspace (or, with none, the install). Pure. */
export function notifyBackendName(cfg, workspace = null, { backends = BACKENDS } = {}) {
  const space = workspace ? spaceFor(cfg || {}, workspace) : null;
  const fromSpace = typeof space?.notifyBackend === 'string' ? space.notifyBackend.trim() : '';
  const fromGlobal = typeof cfg?.notify?.backend === 'string' ? cfg.notify.backend.trim() : '';
  const name = fromSpace || fromGlobal || DEFAULT_BACKEND;
  if (!backends[name]) {
    const where = fromSpace ? `space "${space.name}"` : 'notify.backend';
    throw new Error(`${where} names notification backend "${name}", which this build does not have (it has: ${Object.keys(backends).join(', ')})`);
  }
  return name;
}

/** The backend a message about `workspace` goes through. */
export function notifier(cfg, workspace = null) {
  return BACKENDS[notifyBackendName(cfg, workspace)];
}

/** Send one message through its workspace's backend, or `{ skipped: true }`. */
export async function deliver(cfg, msg) {
  const backend = notifier(cfg, msg.workspace ?? null);
  if (!backend.ready(cfg)) return { skipped: true };
  return backend.send(cfg, msg);
}

/** Would a message about `workspace` go anywhere at all? */
export function canNotify(cfg, workspace = null) {
  return notifier(cfg, workspace).ready(cfg);
}
