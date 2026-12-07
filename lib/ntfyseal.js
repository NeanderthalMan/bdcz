/**
 * Sealing an ntfy push so the relay carries only ciphertext (bc-g9qzr).
 *
 * ntfy has no end-to-end encryption, and `https://ntfy.sh` is public and caches what it
 * is sent. A topic name was the only thing between a question's text and anyone who
 * guessed it. So with `ntfy.encrypt` on (the default), the whole notification —
 * title, text, the link it opens, what kind of push it is — goes inside one AES-256-GCM
 * envelope, and what ntfy stores is `bc1.<base64url>`.
 *
 * **The official ntfy app cannot read that, by design.** The beadcause Android app
 * subscribes to the topic itself (WatchService → Relay.kt), opens the envelope and draws
 * the card. A PWA-only phone gets no readable push while this is on; `ntfy.encrypt:
 * false` is the way back, and it brings back the cleartext relay with it.
 *
 * The key is derived from the pairing token, not shared separately. The phone already
 * holds the token — it is a stronger credential than anything a push carries — so there
 * is no second secret to hand over, and rotating the token rotates this key with it.
 * HKDF keeps the two uses apart: knowing the push key tells you nothing about the token.
 *
 * The topic is the additional data, so an envelope copied to another topic will not open.
 *
 * Wire format, mirrored in android/.../Relay.kt — change both or neither:
 *   "bc1." + base64url( iv[12] || ciphertext || tag[16] )
 *   key = HKDF-SHA256(ikm = token, salt = "beadcause-ntfy", info = "v1", 32 bytes)
 */
import crypto from 'node:crypto';

export const SEAL_PREFIX = 'bc1.';

export function ntfyKey(token) {
  if (!token) throw new Error('ntfy seal: no token to derive a key from');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(String(token), 'utf8'), 'beadcause-ntfy', 'v1', 32));
}

export function seal(token, topic, payload) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ntfyKey(token), iv);
  c.setAAD(Buffer.from(String(topic), 'utf8'));
  const ct = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return SEAL_PREFIX + Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64url');
}

/** The inverse, for tests and for anyone checking what the relay holds. Throws on tamper. */
export function unseal(token, topic, text) {
  if (!String(text).startsWith(SEAL_PREFIX)) throw new Error('ntfy seal: not a sealed message');
  const raw = Buffer.from(String(text).slice(SEAL_PREFIX.length), 'base64url');
  const d = crypto.createDecipheriv('aes-256-gcm', ntfyKey(token), raw.subarray(0, 12));
  d.setAAD(Buffer.from(String(topic), 'utf8'));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString('utf8'));
}
