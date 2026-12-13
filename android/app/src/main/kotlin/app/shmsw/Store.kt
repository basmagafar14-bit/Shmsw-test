package app.shmsw

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class AuditEntry(val time: Long, val type: String, val summary: String)
data class MemoryItem(val id: Long, val text: String)

/** Local, encrypted storage for the audit log and the user's memory. Nothing here is uploaded. */
class LocalStore(ctx: Context) {
    private val auditFile = File(ctx.filesDir, "audit.bin")
    private val memoryFile = File(ctx.filesDir, "memory.bin")

    private fun read(f: File): JSONArray =
        runCatching { JSONArray(String(Vault.open(f.readBytes()))) }.getOrDefault(JSONArray())

    private fun write(f: File, a: JSONArray) = runCatching { f.writeBytes(Vault.seal(a.toString().toByteArray())) }

    // ---- audit log: what was asked, what ran, what data was shared (never passwords or tokens) ----
    @Synchronized fun audit(type: String, summary: String) {
        val old = read(auditFile)
        val keep = JSONArray()
        for (i in maxOf(0, old.length() - 499) until old.length()) keep.put(old.get(i))
        keep.put(JSONObject().put("t", System.currentTimeMillis()).put("type", type).put("s", summary.take(160)))
        write(auditFile, keep)
    }

    @Synchronized fun auditList(): List<AuditEntry> {
        val a = read(auditFile)
        return (a.length() - 1 downTo 0).map { a.getJSONObject(it).let { j -> AuditEntry(j.getLong("t"), j.getString("type"), j.getString("s")) } }
    }

    @Synchronized fun clearAudit() { auditFile.delete() }

    // ---- memory: only what the user chose to save; reviewable and deletable ----
    @Synchronized fun memory(): List<MemoryItem> {
        val a = read(memoryFile)
        return (0 until a.length()).map { a.getJSONObject(it).let { j -> MemoryItem(j.getLong("id"), j.getString("text")) } }
    }

    @Synchronized fun addMemory(text: String) {
        val a = read(memoryFile)
        a.put(JSONObject().put("id", System.currentTimeMillis()).put("text", text.take(300)))
        write(memoryFile, a)
    }

    @Synchronized fun deleteMemory(id: Long) {
        val a = read(memoryFile); val out = JSONArray()
        for (i in 0 until a.length()) if (a.getJSONObject(i).getLong("id") != id) out.put(a.get(i))
        write(memoryFile, out)
    }
}
