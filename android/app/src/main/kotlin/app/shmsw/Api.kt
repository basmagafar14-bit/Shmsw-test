package app.shmsw

import android.content.Context
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.coroutines.coroutineContext

const val REDIRECT = "shmsw://auth"

class ApiException(val code: String, message: String) : Exception(message)

data class Session(val access: String, val refresh: String, val expiresAt: Long, val email: String, val name: String)
data class ModelInfo(val slug: String, val name: String, val isDefault: Boolean)
data class Quota(
    val plan: String,
    val usedDaily: Long, val limitDaily: Long?,
    val usedMonthly: Long, val limitMonthly: Long?,
    val usedRequests: Long, val limitRequests: Long?,
)
data class Msg(val role: String, val content: String, val images: List<String> = emptyList())
data class Reply(val text: String, val modelName: String, val tokens: Long, val quota: Quota?)

private fun b64url(b: ByteArray) = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

/** Quota limits: JSON null (or -1) means "no limit". */
private fun JSONObject.limit(k: String): Long? = if (isNull(k) || getLong(k) < 0) null else getLong(k)

private fun parseQuota(j: JSONObject): Quota {
    val l = j.getJSONObject("limits"); val u = j.getJSONObject("used")
    return Quota(
        j.getJSONObject("plan").getString("name"),
        u.getLong("daily_tokens"), l.limit("daily_tokens"),
        u.getLong("monthly_tokens"), l.limit("monthly_tokens"),
        u.getLong("daily_requests"), l.limit("daily_requests"),
    )
}

class Api(ctx: Context) {
    private val prefs = ctx.getSharedPreferences("shmsw_auth", Context.MODE_PRIVATE)
    private val base = BuildConfig.SUPABASE_URL
    private val key = BuildConfig.SUPABASE_KEY

    // ---------- session storage (app-private; wiped on uninstall) ----------
    fun load(): Session? = runCatching {
        val raw = prefs.getString("sess", null) ?: return null
        val j = JSONObject(String(Vault.open(Base64.decode(raw, Base64.NO_WRAP))))
        Session(j.getString("a"), j.optString("r"), j.getLong("e"), j.optString("m"), j.optString("n"))
    }.getOrNull()   // unreadable (e.g. restored on another phone) -> signed out

    private fun save(s: Session) {
        val j = JSONObject().put("a", s.access).put("r", s.refresh).put("e", s.expiresAt).put("m", s.email).put("n", s.name)
        prefs.edit().putString("sess", Base64.encodeToString(Vault.seal(j.toString().toByteArray()), Base64.NO_WRAP)).apply()
    }
    fun signOut() = prefs.edit().clear().apply()

    // ---------- OAuth (PKCE) ----------
    /** Returns the browser URL to open. The verifier is kept until the callback arrives. */
    fun beginOAuth(provider: String): Uri {
        val v = b64url(ByteArray(48).also { SecureRandom().nextBytes(it) })
        prefs.edit().putString("verifier", v).apply()
        val challenge = b64url(MessageDigest.getInstance("SHA-256").digest(v.toByteArray()))
        return Uri.parse("$base/auth/v1/authorize").buildUpon()
            .appendQueryParameter("provider", provider)
            .appendQueryParameter("redirect_to", REDIRECT)
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("code_challenge_method", "s256").build()
    }

    suspend fun finishOAuth(code: String): Session {
        val v = prefs.getString("verifier", null) ?: throw ApiException("no_verifier", "انتهت محاولة الدخول، حاول من جديد")
        val j = call("POST", "/auth/v1/token?grant_type=pkce", null, JSONObject().put("auth_code", code).put("code_verifier", v))
        prefs.edit().remove("verifier").apply()
        return parseSession(j as JSONObject).also(::save)
    }

    private fun parseSession(j: JSONObject): Session {
        val u = j.optJSONObject("user"); val meta = u?.optJSONObject("user_metadata")
        val exp = if (j.has("expires_at")) j.getLong("expires_at") else System.currentTimeMillis() / 1000 + j.optLong("expires_in", 3600)
        return Session(j.getString("access_token"), j.optString("refresh_token"), exp,
            u?.optString("email").orEmpty(), meta?.optString("full_name").orEmpty().ifBlank { meta?.optString("name").orEmpty() })
    }

    /** A valid access token, refreshing it a minute before expiry. */
    private suspend fun token(): String {
        var s = load() ?: throw ApiException("signed_out", "سجّل الدخول أولاً")
        if (s.expiresAt - 60 < System.currentTimeMillis() / 1000) {
            try {
                val j = call("POST", "/auth/v1/token?grant_type=refresh_token", null, JSONObject().put("refresh_token", s.refresh)) as JSONObject
                s = parseSession(j).also(::save)
            } catch (e: ApiException) { signOut(); throw ApiException("signed_out", "انتهت الجلسة، سجّل الدخول من جديد") }
        }
        return s.access
    }

    // ---------- app data ----------
    suspend fun models(): List<ModelInfo> {
        val a = call("POST", "/rest/v1/rpc/list_available_models", token(), JSONObject()) as JSONArray
        return (0 until a.length()).map { a.getJSONObject(it).let { m -> ModelInfo(m.getString("slug"), m.getString("display_name"), m.getBoolean("is_default")) } }
    }

    suspend fun quota(): Quota = parseQuota(call("POST", "/rest/v1/rpc/my_quota", token(), JSONObject()) as JSONObject)

    /** Images are attached only to the newest user message; older ones are replaced by a short note. */
    suspend fun chat(slug: String?, system: String, history: List<Msg>): Reply {
        val msgs = JSONArray().put(JSONObject().put("role", "system").put("content", system))
        history.forEachIndexed { i, m ->
            val o = JSONObject().put("role", m.role)
            if (m.images.isNotEmpty() && i == history.lastIndex && m.role == "user") {
                val parts = JSONArray().put(JSONObject().put("type", "text").put("text", m.content))
                m.images.forEach { parts.put(JSONObject().put("type", "image").put("media_type", "image/jpeg").put("data", it)) }
                o.put("content", parts)
            } else if (m.images.isNotEmpty()) o.put("content", m.content + "\n[أُرسل مرفق في رسالة سابقة]")
            else o.put("content", m.content)
            msgs.put(o)
        }
        val body = JSONObject().put("messages", msgs)
        if (slug != null) body.put("model", slug)
        val j = call("POST", "/functions/v1/shmsw-gateway", token(), body, timeoutMs = 120_000) as JSONObject
        return Reply(
            j.getJSONObject("message").getString("content"),
            j.getJSONObject("model").getString("name"),
            j.getJSONObject("usage").getLong("total_tokens"),
            j.optJSONObject("quota")?.let(::parseQuota),
        )
    }

    // ---------- plumbing ----------
    private suspend fun call(method: String, path: String, bearer: String?, body: JSONObject?, timeoutMs: Int = 20_000): Any =
        withContext(Dispatchers.IO) {
            val c = URL(base + path).openConnection() as HttpURLConnection
            // Stop button: cancelling the coroutine closes the socket so the request really stops.
            val hook = coroutineContext[Job]?.invokeOnCompletion { if (it is CancellationException) c.disconnect() }
            try {
                c.requestMethod = method; c.connectTimeout = 15_000; c.readTimeout = timeoutMs
                c.setRequestProperty("apikey", key)
                c.setRequestProperty("Authorization", "Bearer ${bearer ?: key}")
                c.setRequestProperty("Content-Type", "application/json")
                if (body != null) { c.doOutput = true; c.outputStream.use { it.write(body.toString().toByteArray()) } }
                val ok = c.responseCode in 200..299
                val text = (if (ok) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (!ok) throw errorOf(c.responseCode, text)
                val t = text.trim()
                if (t.startsWith("[")) JSONArray(t) else JSONObject(t)
            } catch (e: ApiException) { throw e
            } catch (e: java.io.IOException) { throw ApiException("network", "تعذّر الاتصال بالإنترنت")
            } finally { hook?.dispose(); c.disconnect() }
        }

    /** Maps gateway / Supabase errors to Arabic messages the user can act on. */
    private fun errorOf(status: Int, text: String): ApiException {
        val j = runCatching { JSONObject(text) }.getOrNull()
        val code = j?.optJSONObject("error")?.optString("code") ?: j?.optString("error_code") ?: status.toString()
        val msg = when (code) {
            "daily_token_limit" -> "وصلت حدّ التوكنات اليومي. يتجدد عند منتصف الليل بتوقيت القاهرة."
            "monthly_token_limit" -> "وصلت حدّ التوكنات الشهري."
            "daily_request_limit" -> "وصلت حدّ الطلبات اليومي."
            "ai_blocked" -> "تم إيقاف الذكاء الاصطناعي لحسابك."
            "banned" -> "هذا الحساب محظور."
            "model_not_found" -> "هذا النموذج غير متاح الآن. اختر نموذجاً آخر."
            else -> j?.optJSONObject("error")?.optString("message")?.takeIf { it.isNotBlank() }
                ?: j?.optString("msg")?.takeIf { it.isNotBlank() } ?: "حدث خطأ ($status)"
        }
        return ApiException(code, msg)
    }
}
