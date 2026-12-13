package app.shmsw

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject

/** A validated action proposed by the model. The model can only *suggest*; the user approves each one. */
data class Proposal(val action: String, val args: JSONObject)

class ActionEnv(val ctx: Context, val lastFile: Uri?, val addMemory: (String) -> Unit)

/**
 * Action Registry (blueprint §7). Only the actions listed here exist. Anything else the model
 * writes is dropped before it can reach the user, let alone the system.
 */
object Registry {
    private val block = Regex("```action\\s*(\\{.*?\\})\\s*```", RegexOption.DOT_MATCHES_ALL)
    private const val MAX_PER_REPLY = 3

    /** Splits a model reply into the text to show and the valid, allow-listed proposals. */
    fun parse(reply: String): Pair<String, List<Proposal>> {
        val found = block.findAll(reply).mapNotNull { m ->
            runCatching {
                val j = JSONObject(m.groupValues[1])
                Proposal(j.getString("action"), j.optJSONObject("args") ?: JSONObject())
            }.getOrNull()?.takeIf(::valid)
        }.take(MAX_PER_REPLY).toList()
        return reply.replace(block, "").trim() to found
    }

    fun valid(p: Proposal): Boolean = when (p.action) {
        "open_app" -> p.args.optString("name").trim().length in 1..60
        "open_url" -> p.args.optString("url").let { u ->
            u.length <= 500 && Uri.parse(u).let { it.scheme == "https" && !it.host.isNullOrBlank() }
        }
        "open_file" -> true
        "save_memory" -> p.args.optString("text").trim().length in 1..300
        else -> false
    }

    /** What the user sees on the approval card. */
    fun describe(p: Proposal): String = when (p.action) {
        "open_app" -> "فتح تطبيق «${p.args.optString("name").trim()}»"
        "open_url" -> "فتح الرابط ${p.args.optString("url")}"
        "open_file" -> "فتح الملف الذي اخترته مؤخراً"
        "save_memory" -> "حفظ في الذاكرة المحلية: «${p.args.optString("text").trim()}»"
        else -> p.action
    }

    /** Runs an approved action. Returns a short result message, or throws with a reason to show. */
    fun execute(p: Proposal, env: ActionEnv): String {
        check(valid(p)) { "إجراء غير مسموح" }
        return when (p.action) {
            "open_app" -> {
                val want = p.args.optString("name").trim().lowercase()
                val pm = env.ctx.packageManager
                val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                    .map { it.loadLabel(pm).toString() to it.activityInfo.packageName }
                val hit = apps.firstOrNull { it.first.lowercase() == want } ?: apps.firstOrNull { it.first.lowercase().contains(want) }
                    ?: error("لم أجد تطبيقاً باسم «${p.args.optString("name")}» على هذا الهاتف")
                val i = pm.getLaunchIntentForPackage(hit.second) ?: error("تعذّر فتح «${hit.first}»")
                env.ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                "تم فتح «${hit.first}»"
            }
            "open_url" -> {
                env.ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(p.args.getString("url"))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                "تم فتح الرابط"
            }
            "open_file" -> {
                val u = env.lastFile ?: error("لم تختر ملفاً بعد")
                val i = Intent(Intent.ACTION_VIEW).setData(u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { env.ctx.startActivity(i) }.getOrElse { error("لا يوجد تطبيق يفتح هذا الملف") }
                "تم فتح الملف"
            }
            "save_memory" -> { env.addMemory(p.args.optString("text").trim()); "تم الحفظ في الذاكرة" }
            else -> error("إجراء غير مسموح")
        }
    }
}
