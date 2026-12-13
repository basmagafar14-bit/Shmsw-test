package app.shmsw

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

/** Something the user picked or captured, prepared for sending. Nothing leaves the phone until they approve. */
class Attachment(
    val name: String,
    val kind: String,            // "image" | "text" | "pdf"
    val images: List<String>,    // base64 JPEG (downscaled)
    val text: String?,
    val approxKb: Int,
    val truncated: Boolean,
)

object Attach {
    private const val MAX_SIDE = 1280
    private const val MAX_PDF_PAGES = 4
    private const val MAX_TEXT = 60_000

    suspend fun load(ctx: Context, uri: Uri): Attachment = withContext(Dispatchers.Default) {
        val cr = ctx.contentResolver
        val mime = cr.getType(uri).orEmpty()
        val name = cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "ملف"
        when {
            mime.startsWith("image/") -> {
                val b = decodeImage(ctx, uri)
                val j = jpeg(b)
                Attachment(name, "image", listOf(j), null, j.length * 3 / 4 / 1024, false)
            }
            mime == "application/pdf" -> {
                val pages = renderPdf(ctx, uri)
                Attachment(name, "pdf", pages, null, pages.sumOf { it.length } * 3 / 4 / 1024, false)
            }
            mime.startsWith("text/") || mime == "application/json" || mime == "application/xml" -> {
                val raw = cr.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { r ->
                    val sb = StringBuilder(); val buf = CharArray(8192)
                    while (sb.length <= MAX_TEXT) { val n = r.read(buf); if (n < 0) break; sb.append(buf, 0, n) }
                    sb.toString()
                } ?: error("تعذّرت قراءة الملف")
                val cut = raw.length > MAX_TEXT
                val t = raw.take(MAX_TEXT)
                Attachment(name, "text", emptyList(), t, t.toByteArray().size / 1024 + 1, cut)
            }
            else -> error("نوع الملف غير مدعوم بعد. المدعوم: صور، PDF، ملفات نصية.")
        }
    }

    private fun decodeImage(ctx: Context, uri: Uri): Bitmap {
        val cr = ctx.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > MAX_SIDE * 2) sample *= 2
        val raw = cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
            ?: error("تعذّر فتح الصورة")
        val rot = cr.openInputStream(uri)?.use {
            when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } ?: 0f
        val scale = minOf(1f, MAX_SIDE.toFloat() / maxOf(raw.width, raw.height))
        val m = Matrix().apply { postScale(scale, scale); postRotate(rot) }
        return Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true)
    }

    private fun renderPdf(ctx: Context, uri: Uri): List<String> {
        val pfd: ParcelFileDescriptor = ctx.contentResolver.openFileDescriptor(uri, "r") ?: error("تعذّر فتح الملف")
        pfd.use {
            PdfRenderer(it).use { r ->
                if (r.pageCount == 0) error("الملف فارغ")
                return (0 until minOf(r.pageCount, MAX_PDF_PAGES)).map { i ->
                    r.openPage(i).use { p ->
                        val w = MAX_SIDE; val h = (w.toFloat() * p.height / p.width).toInt().coerceAtLeast(1)
                        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                        Canvas(bmp).drawColor(android.graphics.Color.WHITE)
                        p.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        jpeg(bmp)
                    }
                }
            }
        }
    }

    private fun jpeg(b: Bitmap): String {
        val o = ByteArrayOutputStream()
        b.compress(Bitmap.CompressFormat.JPEG, 80, o)
        return Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP)
    }
}
