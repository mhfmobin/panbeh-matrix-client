package ir.panbeh.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Size;
import android.webkit.WebResourceResponse;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;

/** The in-app gallery behind the media sheet: lists photos and videos from MediaStore (src/gallery.ts), and serves
 *  thumbnails and files to the WebView through the app's own origin (serve, called from MainActivity's WebViewClient). */
@CapacitorPlugin(
    name = "Media",
    permissions = {
        @Permission(strings = {Manifest.permission.READ_MEDIA_IMAGES}, alias = "images"),
        @Permission(strings = {Manifest.permission.READ_MEDIA_VIDEO}, alias = "video"),
        @Permission(strings = {"android.permission.READ_MEDIA_VISUAL_USER_SELECTED"}, alias = "selected"),
        @Permission(strings = {Manifest.permission.READ_EXTERNAL_STORAGE}, alias = "legacy")
    }
)
public class MediaPlugin extends Plugin {
    private static final String SELECTED = "android.permission.READ_MEDIA_VISUAL_USER_SELECTED";
    private static final String PREFS = "media";
    private static final String[] NONE = new String[0];

    private static boolean has(Context c, String p) {
        return ContextCompat.checkSelfPermission(c, p) == PackageManager.PERMISSION_GRANTED;
    }

    /** The aliases to ask for on this Android version (34+ asks all three, which is what shows "select photos"). */
    private static String[] aliases() {
        if (Build.VERSION.SDK_INT >= 34) return new String[] {"images", "video", "selected"};
        if (Build.VERSION.SDK_INT >= 33) return new String[] {"images", "video"};
        return new String[] {"legacy"};
    }

    private String state() {
        Context c = getContext();
        boolean full, part = false;
        String main;
        if (Build.VERSION.SDK_INT >= 33) {
            main = Manifest.permission.READ_MEDIA_IMAGES;
            full = has(c, main) || has(c, Manifest.permission.READ_MEDIA_VIDEO);
            part = Build.VERSION.SDK_INT >= 34 && has(c, SELECTED);
        } else {
            main = Manifest.permission.READ_EXTERNAL_STORAGE;
            full = has(c, main);
        }
        if (full) return "granted";
        if (part) return "partial";
        if (!c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("asked", false)) return "unasked";
        // denied for good (or twice): the system no longer shows the dialog
        return getActivity() != null && !ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), main) ? "blocked" : "denied";
    }

    private void resolveState(PluginCall call) {
        JSObject r = new JSObject();
        r.put("state", state());
        call.resolve(r);
    }

    @PluginMethod
    public void status(PluginCall call) {
        resolveState(call);
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (state().equals("granted")) {
            resolveState(call);
            return;
        }
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("asked", true).apply();
        requestPermissionForAliases(aliases(), call, "asked");
    }

    @PermissionCallback
    private void asked(PluginCall call) {
        resolveState(call);
    }

    /** Android 14+: asking again reopens the "select more photos" sheet; before that there is nothing to pick. */
    @PluginMethod
    public void pickMore(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) request(call);
        else resolveState(call);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("settings: " + e.getMessage());
        }
    }

    private static final Uri FILES = MediaStore.Files.getContentUri("external");
    private static final String KINDS = MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (1,3)"; // image, video

    @PluginMethod
    public void albums(PluginCall call) {
        // ponytail: one pass over every row to group by bucket; fine for tens of thousands, SQL GROUP BY is not allowed on newer Android
        try (Cursor q = getContext().getContentResolver().query(FILES,
            new String[] {"_id", MediaStore.Images.Media.BUCKET_ID, MediaStore.Images.Media.BUCKET_DISPLAY_NAME}, KINDS, null, "date_added DESC, _id DESC")) {
            Map<String, JSObject> m = new LinkedHashMap<>();
            while (q != null && q.moveToNext()) {
                String b = String.valueOf(q.getString(1));
                JSObject a = m.get(b);
                if (a == null) {
                    a = new JSObject();
                    a.put("id", b);
                    a.put("name", q.getString(2) == null ? "" : q.getString(2));
                    a.put("count", 0);
                    a.put("cover", String.valueOf(q.getLong(0))); // newest first, so the first row is the cover
                    m.put(b, a);
                }
                a.put("count", a.optInt("count") + 1);
            }
            JSArray arr = new JSArray();
            for (JSObject a : m.values()) arr.put(a);
            JSObject r = new JSObject();
            r.put("albums", arr);
            call.resolve(r);
        } catch (RuntimeException e) {
            call.reject("albums: " + e.getMessage());
        }
    }

    private static Long num(PluginCall call, String key) {
        Object o = call.getData().opt(key);
        if (o instanceof Number) return ((Number) o).longValue();
        if (o instanceof String && ((String) o).matches("[0-9]{1,18}")) return Long.parseLong((String) o); // ids travel as strings
        return null;
    }

    @PluginMethod
    public void list(PluginCall call) {
        String album = call.getString("album");
        // JSON numbers arrive as Integer or Long; PluginCall.getLong/getInt only accept their exact type
        Long before = num(call, "before");
        Long beforeId = num(call, "beforeId");
        Long lim = num(call, "limit");
        int limit = (int) Math.max(1, Math.min(lim == null ? 60 : lim, 500));
        StringBuilder sel = new StringBuilder(KINDS);
        java.util.ArrayList<String> args = new java.util.ArrayList<>();
        if (album != null) {
            sel.append(" AND ").append(MediaStore.Images.Media.BUCKET_ID).append(" = ?");
            args.add(album);
        }
        if (before != null && beforeId != null) { // (date, id) cursor: items sharing a second don't fall between pages
            sel.append(" AND (date_added < ? OR (date_added = ? AND _id < ?))");
            args.add(String.valueOf(before));
            args.add(String.valueOf(before));
            args.add(String.valueOf(beforeId));
        } else if (before != null) {
            sel.append(" AND date_added < ?");
            args.add(String.valueOf(before));
        }
        boolean dur = Build.VERSION.SDK_INT >= 29; // MediaColumns.DURATION
        String[] proj = dur
            ? new String[] {"_id", "media_type", "mime_type", "date_added", "width", "height", "_display_name", "duration"}
            : new String[] {"_id", "media_type", "mime_type", "date_added", "width", "height", "_display_name"};
        try (Cursor q = getContext().getContentResolver().query(FILES, proj, sel.toString(), args.toArray(NONE), "date_added DESC, _id DESC")) {
            JSArray items = new JSArray();
            // the cursor is lazy, so stopping at `limit` rows doesn't read the rest of a 5000-photo library
            while (q != null && items.length() < limit && q.moveToNext()) {
                boolean video = q.getInt(1) == 3;
                JSObject o = new JSObject();
                o.put("id", String.valueOf(q.getLong(0)));
                o.put("kind", video ? "video" : "image");
                o.put("mime", q.getString(2) == null ? (video ? "video/mp4" : "image/jpeg") : q.getString(2));
                o.put("date", q.getLong(3)); // seconds, the unit `before` pages by
                o.put("w", q.getInt(4));
                o.put("h", q.getInt(5));
                o.put("name", q.getString(6) == null ? "" : q.getString(6));
                if (dur && video) o.put("duration", q.getLong(7));
                items.put(o);
            }
            JSObject r = new JSObject();
            r.put("items", items);
            call.resolve(r);
        } catch (RuntimeException e) {
            call.reject("list: " + e.getMessage());
        }
    }

    private static WebResourceResponse status(int code, String why) {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "utf-8", code, why, h, new ByteArrayInputStream(new byte[0]));
    }

    /** /_media/thumb/<id>?s=<px> and /_media/file/<id> on the app's own origin; null for any other path.
     *  Only ids MediaStore returns under the current grant resolve, everything else is a 404. */
    static WebResourceResponse serve(Context ctx, Uri url) {
        String p = url.getPath();
        if (p == null || !p.startsWith("/_media/")) return null;
        try {
            String[] seg = p.split("/"); // "", "_media", kind, id
            if (seg.length != 4 || !seg[3].matches("[0-9]{1,18}")) return status(404, "Not Found");
            boolean thumb = seg[2].equals("thumb");
            if (!thumb && !seg[2].equals("file")) return status(404, "Not Found");
            long id = Long.parseLong(seg[3]);
            ContentResolver cr = ctx.getContentResolver();
            boolean video;
            String mime;
            try (Cursor q = cr.query(FILES, new String[] {"media_type", "mime_type"}, "_id = ? AND " + KINDS, new String[] {String.valueOf(id)}, null)) {
                if (q == null || !q.moveToFirst()) return status(404, "Not Found");
                video = q.getInt(0) == 3;
                mime = q.getString(1) == null ? "application/octet-stream" : q.getString(1);
            }
            Uri item = ContentUris.withAppendedId(video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
            Map<String, String> h = new HashMap<>();
            if (thumb) {
                int s = 256;
                try {
                    s = Integer.parseInt(url.getQueryParameter("s"));
                } catch (RuntimeException e) {
                    // default size
                }
                s = Math.max(64, Math.min(s, 512));
                Bitmap b;
                if (Build.VERSION.SDK_INT >= 29) b = cr.loadThumbnail(item, new Size(s, s), null);
                else if (video) b = MediaStore.Video.Thumbnails.getThumbnail(cr, id, MediaStore.Video.Thumbnails.MINI_KIND, null);
                else b = MediaStore.Images.Thumbnails.getThumbnail(cr, id, MediaStore.Images.Thumbnails.MINI_KIND, null);
                if (b == null) return status(404, "Not Found");
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                b.compress(Bitmap.CompressFormat.JPEG, 90, o);
                h.put("Cache-Control", "max-age=86400");
                return new WebResourceResponse("image/jpeg", null, 200, "OK", h, new ByteArrayInputStream(o.toByteArray()));
            }
            AssetFileDescriptor fd = cr.openAssetFileDescriptor(item, "r");
            if (fd == null) return status(404, "Not Found");
            long len = fd.getLength(); // the real length; MediaStore's _size can be stale
            if (len >= 0) h.put("Content-Length", String.valueOf(len));
            return new WebResourceResponse(mime, null, 200, "OK", h, new AssetFileDescriptor.AutoCloseInputStream(fd));
        } catch (Exception e) {
            return status(500, "Error");
        }
    }
}
