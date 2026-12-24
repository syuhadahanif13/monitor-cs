package id.rajaemas.cs;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Raja Emas CS: membuka konsol CS/admin di server Raja Emas (halaman pembuka lokal di www/index.html
 * lalu {server}/admin). Bukan mode kios: tombol Back dan aplikasi lain tetap bisa dipakai. Dari konsol,
 * CS menampilkan QR "Pasang tablet" yang dipindai aplikasi Raja Emas Tablet Pelanggan.
 * Layar penuh tanpa status bar (sinyal, jam, baterai); bar navigasi tetap ada untuk tombol Back.
 * Status bar muncul sebentar bila layar diusap dari atas.
 */
public class MainActivity extends BridgeActivity {

    private static final String LOCAL_START = "https://localhost/";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            // tablets with a camera notch: the page uses that strip too instead of a black band
            getWindow().getAttributes().layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        hideStatusBar();
        handleSetupIntent(getIntent());
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // back from the camera, a dialog or another app: hide it again
        if (hasFocus) hideStatusBar();
    }

    private void hideStatusBar() {
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        c.hide(WindowInsetsCompat.Type.statusBars());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleSetupIntent(intent);
    }

    /** rajaemas-cs://setup?server=… → buka halaman pembuka lokal dengan alamat server itu. */
    private void handleSetupIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null || !"rajaemas-cs".equals(data.getScheme())) return;
        String srv = data.getQueryParameter("server");
        final String target = LOCAL_START + "index.html?" + (srv == null
                ? "ubah=1"
                : "server=" + URLEncoder.encode(srv, StandardCharsets.UTF_8));
        if (getBridge() == null) return;
        final WebView wv = getBridge().getWebView();
        wv.post(() -> wv.loadUrl(target));
    }
}
