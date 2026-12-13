package ir.panbeh.app;

import android.Manifest;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Voice typing in the composer, and voice messages as text (src/speech.ts): Speech.java's packs (download, delete)
 *  and recognizer for the page. Events: "speechProgress" { pack, percent } while downloading; "speech" { json, level }
 *  while listening, json being tinyasr's event array; "speechEnd" { error? } when a recording ends. */
@CapacitorPlugin(name = "PanbehSpeech", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class SpeechPlugin extends Plugin {
    private PluginCall stopping; // stop() resolves once the last words are out

    /** { available, listening, packs: [{ id, bytes, disk, downloaded, downloading }] }: bytes is the download's size,
     *  disk what the pack takes once downloaded (0 before). */
    @PluginMethod
    public void status(PluginCall call) {
        com.getcapacitor.JSArray packs = new com.getcapacitor.JSArray();
        for (String id : Speech.PACKS) packs.put(new JSObject()
            .put("id", id)
            .put("bytes", Speech.downloadBytes(getContext(), id))
            .put("disk", Speech.diskBytes(getContext(), id))
            .put("downloaded", Speech.AVAILABLE && Speech.downloaded(getContext(), id))
            .put("downloading", Speech.downloading.contains(id)));
        call.resolve(new JSObject()
            .put("available", Speech.AVAILABLE)
            .put("listening", Speech.recording())
            .put("packs", packs));
    }

    /** The call's pack, or null (rejected) when it names none we have. */
    private String pack(PluginCall call) {
        String id = call.getString("pack", "");
        for (String p : Speech.PACKS) if (p.equals(id)) return p;
        call.reject("no pack " + id);
        return null;
    }

    /** { pack }: resolves once it's downloaded (packs download one at a time: a second one waits its turn). */
    @PluginMethod
    public void download(PluginCall call) {
        if (!Speech.AVAILABLE) { call.reject("unavailable"); return; }
        String id = pack(call);
        if (id == null) return;
        boolean queued = Speech.downloadAsync(getContext(), id,
            (p) -> notifyListeners("speechProgress", new JSObject().put("pack", id).put("percent", p)), new Speech.Listener() {
            @Override public void onEvents(String json, float level) {}
            @Override public void onListening() {}
            @Override public void onDone(String error) {
                if (error == null) call.resolve();
                else call.reject(error);
            }
        });
        if (!queued) call.reject("busy");
    }

    /** { pack } */
    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String id = pack(call);
        if (id == null) return;
        Speech.cancelDownload(id);
        call.resolve();
    }

    /** { pack } */
    @PluginMethod
    public void deleteModel(PluginCall call) {
        String id = pack(call);
        if (id == null) return;
        if (Speech.recording() || Speech.downloading.contains(id)) { call.reject("busy"); return; }
        Speech.delete(getContext(), id, call::resolve);
    }

    /** { langs, startLang, detect, file? }: resolves once the microphone is on (the first time, after loading the
     *  model). detect: tell which of langs is spoken and switch to it. file: no microphone; the audio comes from feed(). */
    @PluginMethod
    public void start(PluginCall call) {
        if (!Speech.AVAILABLE) { call.reject("unavailable"); return; }
        if (!Speech.downloaded(getContext(), Speech.VOICE)) { call.reject("no model"); return; }
        if (!Boolean.TRUE.equals(call.getBoolean("file", false)) && getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micAllowed");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void micAllowed(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) begin(call);
        else call.reject("no microphone");
    }

    private void begin(PluginCall call) {
        String langs = call.getString("langs", "fa");
        String startLang = call.getString("startLang", "fa");
        boolean detect = Boolean.TRUE.equals(call.getBoolean("detect", false));
        boolean file = Boolean.TRUE.equals(call.getBoolean("file", false));
        boolean ok = Speech.start(getContext(), langs, startLang, detect, file, new Speech.Listener() {
            private boolean listening;
            @Override public void onEvents(String json, float level) {
                notifyListeners("speech", new JSObject().put("json", json).put("level", level));
            }
            @Override public void onListening() {
                listening = true;
                call.resolve();
            }
            @Override public void onDone(String error) {
                if (!listening) call.reject(error == null ? "stopped" : error);
                JSObject end = new JSObject();
                if (error != null) end.put("error", error);
                notifyListeners("speechEnd", end);
                PluginCall s;
                synchronized (SpeechPlugin.this) { s = stopping; stopping = null; }
                if (s != null) s.resolve();
            }
        });
        if (!ok) call.reject("busy");
    }

    /** { pcm }: a file recording's next audio, 16 kHz mono 16-bit little-endian samples as base64. */
    @PluginMethod
    public void feed(PluginCall call) {
        byte[] b;
        try {
            b = android.util.Base64.decode(call.getString("pcm", ""), android.util.Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("bad audio");
            return;
        }
        short[] pcm = new short[b.length / 2];
        java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcm);
        if (Speech.feed(pcm)) call.resolve();
        else call.reject("not recording");
    }

    /** { lang }: goes on in this language (detection stops), recognizing what was said so far again in it. */
    @PluginMethod
    public void setLanguage(PluginCall call) {
        Speech.setLanguage(call.getString("lang", "fa"));
        call.resolve();
    }

    /** Throws a voice message's recognition away; "speechEnd" follows. */
    @PluginMethod
    public void cancel(PluginCall call) {
        Speech.cancel();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (!Speech.recording()) { call.resolve(); return; }
        synchronized (this) {
            if (stopping != null) stopping.resolve();
            stopping = call;
        }
        Speech.stop();
        if (!Speech.recording()) { // it ended meanwhile, past onDone's look
            synchronized (this) { if (stopping == call) stopping = null; else return; }
            call.resolve();
        }
    }

    /** Leaving the app: Android cuts a background app's microphone off anyway. A voice message goes on. */
    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (Speech.recording() && !Speech.fromFile()) Speech.stop();
    }
}
