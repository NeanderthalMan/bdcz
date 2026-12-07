package n12n.beadcause

import android.util.Base64
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The sealed ntfy relay, from the phone's side (bc-g9qzr).
 *
 * The daemon seals every ntfy push (lib/ntfyseal.js) so ntfy.sh only ever holds
 * ciphertext, which the official ntfy app cannot open. This is the other half: subscribe
 * to the same topic, open each envelope with a key derived from the pairing token, and
 * hand the payload to [Notifications.relayed].
 *
 * It matters most when the daemon cannot be reached at all. `/api/poll` already brings
 * questions over the tailnet; what only the relay can bring is "your certificate
 * expired" and "nothing is serving", which by their nature arrive when the poll is
 * failing. So the server and topic are cached in [Prefs], and the stream runs off the
 * cache when `/api/relay` does not answer.
 *
 * Wire format — mirrored in lib/ntfyseal.js; change both or neither:
 *   "bc1." + base64url( iv[12] || ciphertext || tag[16] ), AAD = topic
 *   key = HKDF-SHA256(ikm = token, salt = "beadcause-ntfy", info = "v1", 32 bytes)
 */
object Relay {
    private const val PREFIX = "bc1."

    /** ntfy sends a keepalive every 45s; twice that and the stream is dead. */
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(100, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            doFinal(data)
        }

    /** HKDF-SHA256 with one output block, which is exactly the 32 bytes AES-256 wants. */
    fun key(token: String): ByteArray {
        val prk = hmac("beadcause-ntfy".toByteArray(Charsets.UTF_8), token.toByteArray(Charsets.UTF_8))
        return hmac(prk, "v1".toByteArray(Charsets.UTF_8) + byteArrayOf(1))
    }

    /**
     * Open one envelope, or null for anything that is not ours or will not open — a
     * cleartext push from before `encrypt` was on, a rotated token, someone else
     * posting to a guessed topic. GCM's tag check is what makes the last one safe.
     */
    fun open(token: String, topic: String, text: String): JSONObject? {
        if (!text.startsWith(PREFIX)) return null
        return try {
            val raw = Base64.decode(text.substring(PREFIX.length), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
            if (raw.size < 12 + 16) return null
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key(token), "AES"), GCMParameterSpec(128, raw, 0, 12))
            cipher.updateAAD(topic.toByteArray(Charsets.UTF_8))
            val plain = cipher.doFinal(raw, 12, raw.size - 12)
            JSONObject(String(plain, Charsets.UTF_8))
        } catch (e: Exception) {
            null
        }
    }

    /**
     * Hold the topic's JSON stream open and call [onMessage] with each message's id and
     * text, in order, until the stream ends or fails (which throws). `since` resumes
     * after the last id handled, so a reconnect neither drops nor repeats; null means
     * "new messages only", which is what a first subscribe wants — the same reason the
     * watcher's cold start skips the backlog.
     */
    fun stream(server: String, topic: String, since: String?, onMessage: (id: String, time: Long, message: String) -> Unit) {
        val url = ("${server.trimEnd('/')}/${topic}/json").toHttpUrlOrNull()?.newBuilder()
            ?.apply { if (!since.isNullOrBlank()) addQueryParameter("since", since) }
            ?.build() ?: throw IOException("bad relay address: $server")
        client.newCall(Request.Builder().url(url).build()).execute().use { res ->
            if (!res.isSuccessful) throw IOException("relay HTTP ${res.code}")
            val source = res.body?.source() ?: throw IOException("relay: empty body")
            while (true) {
                val line = source.readUtf8Line() ?: return
                if (line.isBlank()) continue
                val ev = runCatching { JSONObject(line) }.getOrNull() ?: continue
                if (ev.optString("event") != "message") continue
                onMessage(ev.optString("id"), ev.optLong("time"), ev.optString("message"))
            }
        }
    }
}
