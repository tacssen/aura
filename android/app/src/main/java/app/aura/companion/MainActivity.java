package app.aura.companion;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;

import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

import java.util.Locale;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AuraNativePlugin.class);
        super.onCreate(savedInstanceState);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() == null || getBridge().getWebView() == null) {
                    moveTaskToBack(true);
                    return;
                }
                getBridge().getWebView().evaluateJavascript(
                        "!window.dispatchEvent(new Event('auraBack', {cancelable: true}))",
                        handled -> { if (!"true".equals(handled)) moveTaskToBack(true); }
                );
            }
        });
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        syncSystemBarIconContrast();

        getBridge().getWebView().getSettings().setTextZoom(100);
        View webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (v, windowInsets) -> {
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;

            Insets sysBars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

            int topDp = Math.round(sysBars.top / density);
            int bottomDp = Math.round(sysBars.bottom / density);
            int imeDp = Math.round(ime.bottom / density);

            int frameDp = Build.VERSION.SDK_INT >= 30
                    ? Math.round(getWindowManager().getCurrentWindowMetrics().getBounds().height() / density) : 0;
            applyInsetsToWeb(topDp, bottomDp, imeDp, frameDp);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    public void requestInsetsRefresh() {
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                ViewCompat.requestApplyInsets(getBridge().getWebView());
            }
        });
    }

    private void applyInsetsToWeb(int topDp, int bottomDp, int imeDp, int frameDp) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        final String js = String.format(
                Locale.US,
                "document.documentElement.style.setProperty('--safe-top','%dpx');" +
                "document.documentElement.style.setProperty('--safe-bottom','%dpx');" +
                "document.documentElement.style.setProperty('--aura-native-ime','%dpx');" +
                "document.documentElement.style.setProperty('--aura-native-frame','%dpx');" +
                "window.dispatchEvent(new Event('auraViewport'));",
                topDp, bottomDp, imeDp, frameDp
        );
        getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));

        PluginHandle handle = getBridge().getPlugin("AuraNative");
        if (handle != null && handle.getInstance() instanceof AuraNativePlugin) {
            ((AuraNativePlugin) handle.getInstance()).notifyWindowInsets(topDp, bottomDp, imeDp);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (getBridge() != null) getBridge().getWebView().getSettings().setTextZoom(100);
        requestInsetsRefresh();
        syncSystemBarIconContrast();
    }

    private void syncSystemBarIconContrast() {
        Window window = getWindow();
        boolean isNight = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!isNight);
        controller.setAppearanceLightNavigationBars(!isNight);
    }
}
