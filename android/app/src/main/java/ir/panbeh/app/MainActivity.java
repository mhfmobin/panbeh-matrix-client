package ir.panbeh.app;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.Interpolator;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.JSObject;
import java.util.List;

public class MainActivity extends BridgeActivity {
    /** Resumed and on screen: no notification for the chat being looked at. */
    static boolean visible;
    /** A video call is on screen: leaving the app shrinks it to picture-in-picture. Set by PanbehPlugin.setPip. */
    static boolean pipAllowed;
    /** The emoji panel is standing in for the keyboard (Composer.tsx). Set by PanbehPlugin.holdIme. */
    static volatile boolean holdIme;
    /** The message box has the focus: its selection menu is drawn by the page (Composer.tsx), not the system. Set by PanbehPlugin.ownSelMenu. */
    static volatile boolean ownSelMenu;
    /** A chat's composer is about to take or has the focus: its page slides the chat along with a rising keyboard
     *  (imeSlide.ts). Set by PanbehPlugin.slideIme. */
    static volatile boolean slideIme;

    private static PictureInPictureParams.Builder pipParams() {
        return new PictureInPictureParams.Builder().setAspectRatio(new Rational(9, 16));
    }

    /** Android 12+ enters PiP by itself when we're left (smoother with gesture navigation); older ones go in onUserLeaveHint. */
    static void updatePip(Activity a) {
        if (Build.VERSION.SDK_INT < 31) return;
        try {
            a.setPictureInPictureParams(pipParams().setAutoEnterEnabled(pipAllowed).build());
        } catch (RuntimeException e) {
            // no PiP on this device
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (!pipAllowed || Build.VERSION.SDK_INT < 26 || Build.VERSION.SDK_INT >= 31) return;
        try {
            enterPictureInPictureMode(pipParams().build());
        } catch (RuntimeException e) {
            // no PiP on this device, or turned off for the app
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // before super: it loads our WebView, and the service's headless client must be gone by then
        SyncService.onActivityCreated();
        boolean call = isCall(getIntent()); // read first: the plugin consumes the launch intent during super.onCreate
        registerPlugin(PanbehPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(SpeechPlugin.class);
        super.onCreate(savedInstanceState);
        // the app lock's "hide content in recent apps": set before the first frame, also while locked
        if (getSharedPreferences("panbeh", MODE_PRIVATE).getBoolean("secure", false)) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        WebView w = bridge.getWebView();
        // the app's own sizes are the source of truth; don't let the system font scale inflate the UI
        w.getSettings().setTextZoom(100);
        // Telegram's way: no system toolbar over a selection in the message box (the page shows its own); everywhere else it stays
        w.setCustomSelectionActionModeCallback(new ActionMode.Callback() {
            @Override public boolean onCreateActionMode(ActionMode m, Menu menu) { return !ownSelMenu; }
            @Override public boolean onPrepareActionMode(ActionMode m, Menu menu) { return false; }
            @Override public boolean onActionItemClicked(ActionMode m, MenuItem item) { return false; }
            @Override public void onDestroyActionMode(ActionMode m) {}
        });
        // no grey ▶ placeholder on a <video> that has no frame yet (camera starting, upload previews): a transparent one
        w.setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public Bitmap getDefaultVideoPoster() {
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });
        // gallery thumbnails and files (MediaPlugin) are served as GET <app origin>/_media/...; everything else is Capacitor's
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest r) {
                Uri u = r.getUrl();
                if ("GET".equals(r.getMethod()) && u != null && bridge.getHost().equals(u.getHost()) && bridge.getScheme().equals(u.getScheme())) {
                    WebResourceResponse m = MediaPlugin.serve(MainActivity.this, u);
                    if (m != null) return m;
                }
                return super.shouldInterceptRequest(view, r);
            }
        });
        // keep the renderer at full priority while hidden, so the sync loop isn't starved in the background
        if (Build.VERSION.SDK_INT >= 26) w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        if (SyncService.isEnabled(this)) SyncService.start(this);
        if (call) showOverLockScreen(this, true);
        holdPageForKeyboard();
    }

    /** The WebView's major version, for how the window's insets reach the page (see applyInsets). */
    private int webViewMajor;
    /** The newest insets the window sent, as they are (held or not). */
    private WindowInsetsCompat lastInsets;
    /** A keyboard on its way up whose resize waits for it to arrive. */
    private boolean holding;
    /** System time (ms) its rise started: the page lines its slide up with it. */
    private long riseAt;

    /** The keyboard and the page (both docked emoji panel and typing in a chat).
     *
     *  Capacitor's SystemBars pads the decor view by the keyboard the moment its insets come in, which is at the start of
     *  the keyboard's animation: the page shrinks to its final height in the first frame and a bare strip shows under it
     *  while the keyboard slides up into it. Padding it back in onStart is too late, because by then that frame is laid
     *  out: the WebView shrinks and grows back, and the strip still flashes. So the decor's insets are ours (the same
     *  padding Capacitor gives, see applyInsets): while a rising keyboard is held, the page keeps the insets it had until
     *  the keyboard has arrived, then gets the real ones at once.
     *
     *  Meanwhile the page is told how far, how fast and along which curve the keyboard rises, and from when, so the
     *  messages and the composer ride it (imeSlide.ts); a falling keyboard tells it the same at the start, as the page
     *  grows back in that frame. With the emoji panel in the keyboard's place (holdIme) the page only waits: the keyboard
     *  slides up over the panel, then the panel goes. */
    private void holdPageForKeyboard() {
        View decor = getWindow().getDecorView();
        PackageInfo wv = WebViewCompat.getCurrentWebViewPackage(this);
        try {
            webViewMajor = wv != null && wv.versionName != null ? Integer.parseInt(wv.versionName.split("\\.")[0]) : 0;
        } catch (NumberFormatException e) {
            webViewMajor = 0;
        }
        // replaces SystemBars' listener (installed during super.onCreate); the animation callback below works with it
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            lastInsets = insets;
            // hidden again before it arrived: nothing left to wait for
            if (holding && !insets.isVisible(WindowInsetsCompat.Type.ime())) holding = false;
            return applyInsets(v, holding ? withoutIme(insets) : insets);
        });
        ViewCompat.setWindowInsetsAnimationCallback(decor, new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            @Override
            public void onPrepare(@NonNull WindowInsetsAnimationCompat a) {
                // before the new insets come in, so the first frame is laid out as it was
                if ((a.getTypeMask() & WindowInsetsCompat.Type.ime()) == 0) return;
                WindowInsetsCompat now = ViewCompat.getRootWindowInsets(decor);
                boolean shown = now != null && now.isVisible(WindowInsetsCompat.Type.ime());
                if (!shown) {
                    holding = holdIme || (slideIme && PanbehPlugin.listening("ime"));
                    riseAt = System.currentTimeMillis();
                } else {
                    // going down: the page grows in this frame, its slide starts with it
                    holding = false;
                    PanbehPlugin.deliver("ime", slide(a, 0, System.currentTimeMillis()));
                }
            }

            @NonNull
            @Override
            public WindowInsetsAnimationCompat.BoundsCompat onStart(@NonNull WindowInsetsAnimationCompat a, @NonNull WindowInsetsAnimationCompat.BoundsCompat b) {
                if (!holding || (a.getTypeMask() & WindowInsetsCompat.Type.ime()) == 0 || lastInsets == null) return b;
                if (holdIme) return b; // the emoji panel stands there meanwhile; the page needn't move
                int by = lastInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom - decor.getPaddingBottom();
                // not a rise after all, or a page that isn't listening: the plain resize, now
                if (by <= 0 || !PanbehPlugin.deliver("ime", slide(a, by, riseAt))) release(decor);
                return b;
            }

            @NonNull
            @Override
            public WindowInsetsCompat onProgress(@NonNull WindowInsetsCompat insets, @NonNull List<WindowInsetsAnimationCompat> running) {
                return insets;
            }

            @Override
            public void onEnd(@NonNull WindowInsetsAnimationCompat a) {
                if (holding && (a.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) release(decor);
            }
        });
    }

    /** The keyboard has arrived: the page gets its real insets (and height) in the next frame. */
    private void release(View decor) {
        holding = false;
        if (lastInsets != null) applyInsets(decor, lastInsets);
        ViewCompat.requestApplyInsets(decor); // and the WebView its own (the safe area under the keyboard)
    }

    /** The insets as they were with the keyboard down. */
    private static WindowInsetsCompat withoutIme(WindowInsetsCompat insets) {
        return new WindowInsetsCompat.Builder(insets).setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE).setVisible(WindowInsetsCompat.Type.ime(), false).build();
    }

    /** What Capacitor's SystemBars does with insets (insetsHandling "css", viewport-fit=cover, which index.html always has):
     *  a WebView from 140 on lays out its own safe area from the insets it's given, so the decor is padded by the keyboard
     *  only; an older one gets the system bars as padding and none as insets. Before 144 a WebView keeps the gesture bar's
     *  inset under an open keyboard, so it's left out then. */
    private WindowInsetsCompat applyInsets(View v, WindowInsetsCompat insets) {
        int bars = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
        Insets sys = insets.getInsets(bars);
        boolean kb = insets.isVisible(WindowInsetsCompat.Type.ime());
        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        if (webViewMajor >= 140) {
            v.setPadding(0, 0, 0, kb ? ime : 0);
            return new WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.of(sys.left, sys.top, sys.right, kb && webViewMajor < 144 ? 0 : sys.bottom)).build();
        }
        v.setPadding(sys.left, sys.top, sys.right, kb ? ime : sys.bottom);
        return new WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.NONE).build();
    }

    /** The keyboard's move for the page: how far it rises (device px; 0 going down), for how long, along which curve (as a
     *  CSS easing), and when it started (System.currentTimeMillis, the page's Date.now()). */
    private static JSObject slide(WindowInsetsAnimationCompat a, int by, long at) {
        JSObject o = new JSObject().put("by", by).put("ms", a.getDurationMillis()).put("at", at);
        Interpolator i = a.getInterpolator();
        if (i == null) return o;
        StringBuilder s = new StringBuilder("linear(0");
        for (int n = 1; n <= 20; n++) s.append(',').append(i.getInterpolation(n / 20f));
        return o.put("easing", s.append(')').toString());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        if (isCall(intent)) showOverLockScreen(this, true);
        super.onNewIntent(intent);
    }

    private boolean isCall(Intent i) {
        return Notifier.isTrustedCall(this, i);
    }

    /** A ringing or answered call shows over the lock screen and wakes it; cleared when the call ends. */
    static void showOverLockScreen(Activity a, boolean on) {
        if (Build.VERSION.SDK_INT >= 27) {
            a.setShowWhenLocked(on);
            a.setTurnScreenOn(on);
        } else {
            int f = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            if (on) a.getWindow().addFlags(f);
            else a.getWindow().clearFlags(f);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
    }

    @Override
    public void onPause() {
        super.onPause();
        visible = false;
        // keep JS timers running while we're in the background: they drive the /sync long-poll
        if (bridge != null) bridge.getWebView().resumeTimers();
    }

    @Override
    public void onDestroy() {
        visible = false;
        // stop this page's client before the service starts its own on the same stores
        if (bridge != null) {
            bridge.getWebView().stopLoading();
            bridge.getWebView().loadUrl("about:blank");
        }
        super.onDestroy();
        if (!isChangingConfigurations()) SyncService.onActivityDestroyed();
    }
}
