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

/** Voice typing in the composer (src/speech.ts): Speech.java's model download and recognizer for the page.
 *  Events: "speechProgress" { percent } while downloading; "speech" { json, level } while listening, json being
 *  tinyasr's event array; "speechEnd" { error? } when a recording ends. */
@CapacitorPlugin(name = "PanbehSpeech", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class SpeechPlugin extends Plugin {
    private PluginCall stopping; // stop() resolves once the last words are out

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(new JSObject()
            .put("available", Speech.AVAILABLE)
            .put("downloaded", Speech.AVAILABLE && Speech.downloaded(getContext()))
            .put("downloading", Speech.downloading)
            .put("bytes", Speech.downloadBytes(getContext()))
            .put("disk", Speech.diskBytes(getContext()))
            .put("listening", Speech.recording()));
    }

    @PluginMethod
    public void download(PluginCall call) {
        if (!Speech.AVAILABLE) { call.reject("unavailable"); return; }
        if (Speech.downloading) { call.reject("busy"); return; }
        Speech.downloadAsync(getContext(), (p) -> notifyListeners("speechProgress", new JSObject().put("percent", p)), new Speech.Listener() {
            @Override public void onEvents(String json, float level) {}
            @Override public void onListening() {}
            @Override public void onDone(String error) {
                if (error == null) call.resolve();
                else call.reject(error);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        Speech.cancelDownload();
        call.resolve();
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        if (Speech.recording() || Speech.downloading) { call.reject("busy"); return; }
        Speech.delete(getContext(), call::resolve);
    }

    /** { langs, startLang, detect }: resolves once the microphone is on (the first time, after loading the model).
     *  detect: tell which of langs is spoken and switch to it. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!Speech.AVAILABLE) { call.reject("unavailable"); return; }
        if (!Speech.downloaded(getContext())) { call.reject("no model"); return; }
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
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
        boolean ok = Speech.start(getContext(), langs, startLang, detect, new Speech.Listener() {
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

    /** { lang }: goes on in this language (detection stops), recognizing what was said so far again in it. */
    @PluginMethod
    public void setLanguage(PluginCall call) {
        Speech.setLanguage(call.getString("lang", "fa"));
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

    /** Leaving the app: Android cuts a background app's microphone off anyway. */
    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (Speech.recording()) Speech.stop();
    }
}
