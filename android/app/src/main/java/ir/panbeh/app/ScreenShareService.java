package ir.panbeh.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import java.nio.ByteBuffer;
import java.util.Collections;

/** The phone's screen as H.264 for the call page (Android 10+): MediaProjection -> encoder -> web message "panbehShare".
 *  Frame: [1 byte: 1 key / 0 delta][8 bytes: timestamp µs][key frames: SPS/PPS][H.264 Annex B]. */
public class ScreenShareService extends Service {
    private static final String TAG = "PanbehSync", ACTION_STOP = "ir.panbeh.app.SHARE_STOP", CHANNEL = "screenshare";
    private static final int NOTIF_ID = 9471;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static JavaScriptReplyProxy page;
    private static ScreenShareService live;
    private static boolean diag;

    private MediaProjection projection;
    private VirtualDisplay display;
    private MediaCodec codec;
    private Surface surface;
    private byte[] config = new byte[0];
    private int width, height, dpi, srcW, srcH, captured;
    private boolean stopped;
    private final Runnable report = new Runnable() {
        @Override
        public void run() {
            Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            int temp = b == null ? 0 : b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0);
            Log.i(TAG, "PBDIAG share captured/s=" + captured / 5f + " batteryC=" + temp / 10f);
            captured = 0;
            main.postDelayed(this, 5000);
        }
    };

    static boolean supported() {
        return Build.VERSION.SDK_INT >= 29 && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER);
    }

    /** Call before the page loads: the JS object only appears in pages loaded after this. Same origin only. */
    static void listen(android.webkit.WebView web, String origin) {
        if (!supported()) return;
        WebViewCompat.addWebMessageListener(web, "panbehShare", Collections.singleton(origin),
            (v, message, source, isMainFrame, reply) -> { if (isMainFrame) page = reply; });
    }

    static void begin(Context ctx, int code, Intent data, boolean withDiag) {
        diag = withDiag;
        ctx.startForegroundService(new Intent(ctx, ScreenShareService.class).putExtra("code", code).putExtra("data", data));
    }

    /** Ends a running share; null reason: the page asked, it needs no event. */
    static void end(String reason) {
        if (live != null) live.stop(reason);
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }

    @Override
    public int onStartCommand(Intent i, int flags, int startId) {
        if (i == null || Build.VERSION.SDK_INT < 29) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(i.getAction())) {
            if (live == this) stop("user");
            else stopSelf();
            return START_NOT_STICKY;
        }
        if (stopped) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (projection != null) return START_NOT_STICKY;
        live = this;
        Context ctx = Notifier.localized(this);
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL, ctx.getString(R.string.channel_share), NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, getPackageManager().getLaunchIntentForPackage(getPackageName()), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ScreenShareService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_stat_panbeh)
            .setContentTitle(ctx.getString(R.string.app_name)).setContentText(ctx.getString(R.string.share_text))
            .setOngoing(true).setContentIntent(open)
            .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_panbeh), ctx.getString(R.string.share_stop), stop).build()).build();
        // consent -> startForeground -> getMediaProjection: the projection needs the foreground service first
        startForeground(NOTIF_ID, n, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        try {
            start(i.getIntExtra("code", 0), i.getParcelableExtra("data"));
        } catch (Exception e) {
            Log.i(TAG, "PBDIAG share start failed: " + e);
            stop("error");
        }
        return START_NOT_STICKY;
    }

    /** Longest side 1280, sides a multiple of 16, from the real screen (rotation included) or the captured app's size. */
    private void measure() {
        DisplayMetrics m = new DisplayMetrics();
        getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
        dpi = m.densityDpi;
        int sw = srcW > 0 ? srcW : m.widthPixels, sh = srcH > 0 ? srcH : m.heightPixels;
        float k = Math.min(1f, 1280f / Math.max(sw, sh));
        width = Math.max(16, (int) (sw * k) & ~15);
        height = Math.max(16, (int) (sh * k) & ~15);
    }

    private void start(int code, Intent data) throws Exception {
        projection = getSystemService(MediaProjectionManager.class).getMediaProjection(code, data);
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                stop("system");
            }

            @Override
            public void onCapturedContentResize(int w, int h) { // API 34: the "one app" choice changes size as that app rotates
                srcW = w;
                srcH = h;
                resize();
            }
        }, main);
        measure();
        encoder();
        display = projection.createVirtualDisplay("panbehshare", width, height, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, null);
        if (diag) Log.i(TAG, "PBDIAG share started " + width + "x" + height);
        if (diag) main.postDelayed(report, 5000);
    }

    /** A new encoder at width x height into `surface`; the first frame out of it is a key frame with its own SPS/PPS. */
    private void encoder() throws Exception {
        MediaFormat f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        f.setInteger(MediaFormat.KEY_BIT_RATE, 1_500_000);
        f.setInteger(MediaFormat.KEY_FRAME_RATE, 15);
        f.setFloat(MediaFormat.KEY_MAX_FPS_TO_ENCODER, 15f);
        f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
        f.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000); // a still screen still sends
        MediaCodec c = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        c.setCallback(new MediaCodec.Callback() {
            @Override
            public void onInputBufferAvailable(MediaCodec cc, int index) {}

            @Override
            public void onOutputBufferAvailable(MediaCodec cc, int index, MediaCodec.BufferInfo info) {
                if (cc != codec) return;
                ByteBuffer out = cc.getOutputBuffer(index);
                if (out == null) {
                    cc.releaseOutputBuffer(index, false);
                    return;
                }
                byte[] chunk = new byte[info.size];
                out.position(info.offset);
                out.get(chunk);
                cc.releaseOutputBuffer(index, false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                    config = chunk;
                    return;
                }
                boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                captured++;
                ByteBuffer msg = ByteBuffer.allocate(9 + (key ? config.length : 0) + chunk.length);
                msg.put((byte) (key ? 1 : 0)).putLong(info.presentationTimeUs);
                if (key) msg.put(config);
                msg.put(chunk);
                if (page != null) page.postMessage(msg.array());
            }

            @Override
            public void onError(MediaCodec cc, MediaCodec.CodecException e) {
                if (cc != codec) return;
                Log.i(TAG, "PBDIAG share encoder error " + e.getDiagnosticInfo());
                stop("error");
            }

            @Override
            public void onOutputFormatChanged(MediaCodec cc, MediaFormat format) {}
        }, main);
        Surface s;
        try {
            c.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            s = c.createInputSurface();
            c.start();
        } catch (Exception e) {
            c.release();
            throw e;
        }
        MediaCodec oldCodec = codec;
        Surface oldSurface = surface;
        codec = c;
        surface = s;
        config = new byte[0];
        if (display != null) display.setSurface(s);
        if (oldCodec != null) oldCodec.release();
        if (oldSurface != null) oldSurface.release();
    }

    /** New size (rotation, or the captured app turned): a new encoder, the projection and its display stay. */
    private void resize() {
        if (stopped || projection == null || display == null) return;
        int w = width, h = height;
        measure();
        if (w == width && h == height) return;
        try {
            display.resize(width, height, dpi);
            encoder();
        } catch (Exception e) {
            Log.i(TAG, "PBDIAG share resize failed: " + e);
            stop("error");
        }
    }

    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        resize();
    }

    /** The one way out: everything released, the page told once (reason null: it asked, no event). */
    private void stop(String reason) {
        if (stopped) return;
        stopped = true;
        if (live == this) live = null;
        main.removeCallbacks(report);
        if (display != null) display.release();
        if (codec != null) {
            MediaCodec c = codec;
            codec = null;
            try { c.release(); } catch (Exception ignored) {}
        }
        if (surface != null) surface.release();
        if (projection != null) projection.stop();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        if (diag) Log.i(TAG, "PBDIAG share stopped " + reason);
        if (reason != null) PanbehPlugin.deliver("screenShareStopped", new JSObject().put("reason", reason));
    }

    @Override
    public void onDestroy() {
        stop("system"); // killed some other way: a no-op after stop()
    }
}
