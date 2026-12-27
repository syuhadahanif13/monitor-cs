package id.rajaemas.edge.xrf

import net.zetetic.database.sqlcipher.SQLiteConnection
import net.zetetic.database.sqlcipher.SQLiteDatabase
import net.zetetic.database.sqlcipher.SQLiteDatabaseHook
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Reads the TrueX results DB (basedata/sample.dat, SQLCipher v3) pulled off the analyzer.
 * One JSON record per reading, same shape the server expects:
 * {readingNo, name, mode, method, unit, time, timestamp, serialNumber, bestMatch, ..., elements:[{element,value,error,lod,units}]}
 */
object TruexDb {
    private const val KEY = "lanscientific_info_truex" // from the TrueX app (libtruex-jni.so)
    private val META = listOf(
        "readingNo", "name", "mode", "method", "unit", "time", "timestamp", "serialNumber",
        "bestMatch", "bestMatchNumber", "model", "totalTestTime", "sample", "origin", "type", "batch",
    )

    @Volatile private var loaded = false

    fun readings(file: File, afterReadingNo: Int): List<JSONObject> {
        if (!loaded) { System.loadLibrary("sqlcipher"); loaded = true }
        val hook = object : SQLiteDatabaseHook {
            override fun preKey(c: SQLiteConnection) {}
            override fun postKey(c: SQLiteConnection) { c.executeRaw("PRAGMA cipher_compatibility = 3", null, null) }
        }
        val db = SQLiteDatabase.openDatabase(file.absolutePath, KEY, null, SQLiteDatabase.OPEN_READONLY, null, hook)
        try {
            val cols = mutableSetOf<String>()
            db.rawQuery("PRAGMA table_info(sample)", arrayOf<String>()).use { c -> while (c.moveToNext()) cols += c.getString(1) }
            val meta = META.filter { it in cols }
            val icon = "iconPath" in cols
            if ("readingNo" !in cols || "elemContent" !in cols) return emptyList()
            val out = mutableListOf<JSONObject>()
            db.rawQuery(
                "SELECT ${meta.joinToString(",")}, elemContent${if (icon) ", iconPath" else ""} FROM sample WHERE readingNo > ? ORDER BY readingNo",
                arrayOf(afterReadingNo.toString()),
            ).use { c ->
                while (c.moveToNext()) {
                    val rec = JSONObject()
                    meta.forEachIndexed { i, name ->
                        if (c.isNull(i)) rec.put(name, JSONObject.NULL)
                        else when (name) {
                            "readingNo" -> rec.put(name, c.getInt(i))
                            "timestamp" -> rec.put(name, c.getString(i).toDoubleOrNull()?.toLong() ?: 0L)
                            else -> rec.put(name, c.getString(i))
                        }
                    }
                    val els = JSONArray()
                    runCatching {
                        val arr = JSONArray(c.getString(meta.size) ?: "[]")
                        for (k in 0 until arr.length()) {
                            val e = arr.getJSONObject(k)
                            els.put(
                                JSONObject()
                                    .put("element", e.opt("caption"))
                                    .put("value", e.optString("content").ifEmpty { e.optString("displayVal") })
                                    .put("error", e.optString("marginalError").ifEmpty { e.optString("displayErrorVal") })
                                    .put("lod", e.opt("lodValue"))
                                    .put("units", e.opt("units")),
                            )
                        }
                    }.onFailure { rec.put("_parse_error", it.message) }
                    rec.put("elements", els)
                    // where the analyzer saved this reading's picture, relative to the TrueX folder (taken off before upload)
                    if (icon && !c.isNull(meta.size + 1)) rec.put("iconPath", c.getString(meta.size + 1))
                    out += rec
                }
            }
            return out
        } finally {
            db.close()
        }
    }
}
