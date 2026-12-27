package id.rajaemas.edge.xrf

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.hardware.usb.UsbManager
import android.util.Base64
import android.util.Log
import id.rajaemas.edge.EdgeConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Pulls new readings off the TrueX XRF analyzer and sends them to the server — the only way
 * analyzer data reaches CS Monitor.
 *
 *  every few seconds: ADB (USB OTG or Wi-Fi) → STAT basedata/sample.dat → pull when it changed
 *  → decrypt (SQLCipher v3) → readings newer than the last one sent → pull pic/#N.png
 *  → POST /api/agent/xrf-readings (agent token) → remember the last readingNo sent.
 *
 * The server is idempotent per (serial, readingNo), so a resend after a crash is harmless.
 */
class XrfPuller(
    private val ctx: Context,
    private val onStatus: (XrfStatus) -> Unit,
) {
    private val prefs = ctx.getSharedPreferences("xrf", Context.MODE_PRIVATE)
    private val http = OkHttpClient.Builder().callTimeout(60, TimeUnit.SECONDS).build()
    private val key by lazy { AdbKey.loadOrCreate(ctx.filesDir) }
    private var job: Job? = null
    private var status = XrfStatus()
    private var lastStat: Pair<Long, Long>? = null
    /**
     * Readings sent without their camera picture (the analyzer was still writing it): readingNo → (reading, since).
     * `since` is this tablet's clock when the reading was sent, not the analyzer's timestamp: the analyzer's clock is
     * often off by hours, which would drop the retry at once and lose the picture.
     */
    private val tanpaFoto = mutableMapOf<Int, Pair<JSONObject, Long>>()

    fun start(scope: CoroutineScope, cfg: EdgeConfig) {
        stop()
        lastStat = null
        if (cfg.xrfMode == "off" || !cfg.isPaired) {
            set(XrfStatus(state = if (cfg.xrfMode == "off") "Tidak dipakai" else "Belum terhubung ke server"))
            return
        }
        job = scope.launch(Dispatchers.IO) {
            while (isActive) {
                val wait = try {
                    cycle(cfg)
                    4_000L
                } catch (e: AdbAuthPending) {
                    set(status.copy(ok = false, state = e.message ?: "Menunggu izin di alat XRF"))
                    3_000L
                } catch (e: Exception) {
                    Log.w("xrf", "pull gagal", e)
                    set(status.copy(ok = false, state = e.message ?: e.javaClass.simpleName))
                    8_000L
                }
                delay(wait)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    private fun set(s: XrfStatus) {
        status = s
        onStatus(s)
    }

    private fun openTransport(cfg: EdgeConfig): AdbTransport = when (cfg.xrfMode) {
        "wifi" -> {
            val (host, port) = cfg.xrfHost.trim().let {
                val i = it.lastIndexOf(':')
                if (i > 0) it.substring(0, i) to (it.substring(i + 1).toIntOrNull() ?: 5555) else it to 5555
            }
            if (host.isBlank()) throw IllegalStateException("Alamat Wi-Fi alat XRF belum diisi")
            TcpTransport(host, port)
        }
        else -> {
            val um = ctx.getSystemService(UsbManager::class.java)
            val dev = um.deviceList.values.firstOrNull { UsbTransport.isAdbDevice(it) }
                ?: throw IllegalStateException("Alat XRF belum tersambung kabel USB (atau USB debugging alat mati)")
            if (!um.hasPermission(dev)) {
                val pi = PendingIntent.getBroadcast(
                    ctx, 0, Intent(ACTION_USB_PERMISSION).setPackage(ctx.packageName),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                um.requestPermission(dev, pi)
                throw IllegalStateException("Izinkan akses USB ke alat XRF di layar tablet")
            }
            UsbTransport(um, dev)
        }
    }

    private suspend fun cycle(cfg: EdgeConfig) {
        val base = cfg.xrfPath.trimEnd('/')
        val dbPath = "$base/basedata/sample.dat"
        AdbConnection(openTransport(cfg), key).use { adb ->
            adb.connect()
            val sync = adb.Sync()
            sync.use {
                val (mode, size, mtime) = sync.stat(dbPath)
                if (mode == 0) throw IllegalStateException("File hasil ukur tidak ditemukan di alat ($dbPath)")
                // The analyzer writes the picture a moment after the result: try again for readings sent without
                // one, for up to 15 minutes. The server keeps the reading it has and only adds the picture.
                val iter = tanpaFoto.entries.iterator()
                while (iter.hasNext()) {
                    val (no, t) = iter.next()
                    val (r, since) = t
                    if (System.currentTimeMillis() - since > 15 * 60_000L) { iter.remove(); continue }
                    val photo = pullFoto(sync, base, r) ?: continue
                    upload(cfg, r, photo)
                    iter.remove()
                }
                if (lastStat == size to mtime) {
                    set(status.copy(ok = true, state = "Terhubung"))
                    return
                }
                val local = File(ctx.cacheDir, "truex_sample.dat")
                sync.pull(dbPath, local)
                val all = TruexDb.readings(local, 0)
                // a picture path the analyzer filled in after the reading was sent
                for ((no, t) in tanpaFoto.entries.toList()) {
                    val baru = all.firstOrNull { it.optInt("readingNo") == no } ?: continue
                    if (baru.optString("iconPath").isNotEmpty()) tanpaFoto[no] = baru to t.second
                }
                val serial = all.lastOrNull()?.optString("serialNumber").orEmpty()
                var last = prefs.getInt("last_$serial", -1)
                val maxNo = all.maxOfOrNull { it.optInt("readingNo") } ?: 0
                if (last > maxNo) last = -1 // analyzer data was reset
                val fresh = if (last < 0) {
                    // First time with this analyzer: only today's readings, not its whole history.
                    val since = System.currentTimeMillis() - 24 * 3600_000L
                    all.filter { it.optLong("timestamp") >= since }
                } else all.filter { it.optInt("readingNo") > last }
                if (last < 0) prefs.edit().putInt("last_$serial", (fresh.minOfOrNull { it.optInt("readingNo") } ?: (maxNo + 1)) - 1).apply()

                var sent = status.sent
                for (r in fresh) {
                    val no = r.optInt("readingNo")
                    val photo = pullFoto(sync, base, r)
                    upload(cfg, r, photo)
                    if (photo == null) tanpaFoto[no] = r to System.currentTimeMillis()
                    prefs.edit().putInt("last_$serial", no).apply()
                    sent++
                    set(XrfStatus(ok = true, state = "Terhubung", serial = serial, lastReading = no, sent = sent))
                }
                lastStat = size to mtime
                set(status.copy(ok = true, state = "Terhubung", serial = serial,
                    lastReading = prefs.getInt("last_$serial", status.lastReading)))
            }
        }
    }

    /**
     * The camera picture of one reading as base64 JPEG, or null when the analyzer has none (yet). The path comes from
     * the reading's iconPath (relative to the TrueX folder), else the usual sample_data/pic/#N.png.
     */
    private fun pullFoto(sync: AdbConnection.Sync, base: String, r: JSONObject): String? = runCatching {
        val f = File(ctx.cacheDir, "truex_pic.png")
        f.delete()
        val rel = r.optString("iconPath").ifEmpty { "sample_data/pic/#${r.optInt("readingNo")}.png" }
        sync.pull(if (rel.startsWith("/")) rel else "$base/${rel.removePrefix("./").trimStart('/')}", f)
        toJpeg(f)
    }.getOrNull()

    private fun toJpeg(f: File): String? {
        val bmp = BitmapFactory.decodeFile(f.absolutePath) ?: return null
        val scaled = if (bmp.width > 960) Bitmap.createScaledBitmap(bmp, 960, bmp.height * 960 / bmp.width, true) else bmp
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, 85, out)
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    private fun upload(cfg: EdgeConfig, reading: JSONObject, photo: String?) {
        val body = JSONObject().put("reading", JSONObject(reading.toString()).apply { remove("iconPath") })
        if (photo != null) body.put("photo", photo)
        val req = Request.Builder()
            .url(cfg.serverUrl.trimEnd('/') + "/api/agent/xrf-readings")
            .header("x-agent-token", cfg.agentToken)
            .post(body.toString().toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful) {
                val msg = runCatching { JSONObject(res.body?.string().orEmpty()).optString("error") }.getOrNull()
                throw IllegalStateException("Server menolak hasil XRF: ${msg?.ifBlank { null } ?: "HTTP ${res.code}"}")
            }
        }
    }

    companion object {
        const val ACTION_USB_PERMISSION = "id.rajaemas.edge.USB_PERMISSION"
    }
}

data class XrfStatus(
    val ok: Boolean = false,
    val state: String = "Tidak dipakai",
    val serial: String = "",
    val lastReading: Int = -1,
    val sent: Int = 0,
)
