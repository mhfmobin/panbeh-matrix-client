package ir.panbeh.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.Resources;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;

/** Voice typing: on-device speech recognition with tinyasr (libpanbehspeech.so, src/main/cpp), GPL-3.0-or-later.
 *  The model isn't in the APK: download() fetches it on first use into files/tinyasr (res/values/speech.xml says from
 *  where). Every native call runs on one engine thread, which the bridge pins to the phone's big cores. */
final class Speech {
    /** libpanbehspeech.so is in this build: a build without android/tinyasr/build.sh has none. */
    static final boolean AVAILABLE;
    static {
        boolean ok;
        try {
            System.loadLibrary("panbehspeech");
            ok = true;
        } catch (UnsatisfiedLinkError e) {
            ok = false;
        }
        AVAILABLE = ok;
    }

    static native int nativeVersion();
    static native long nativeLoad(String asrPath, String vadPath) throws IOException;
    static native void nativeFree(long models);
    static native long nativeSessionNew(long models, String langs, String startLang);
    static native byte[] nativeSessionPush(long session, short[] pcm, int n);
    static native byte[] nativeSessionFinish(long session);
    static native void nativeSessionFree(long session);

    interface Listener {
        /** The engine's events, a JSON array (see tinyasr.h), and the input level 0..1 of the last 100 ms. */
        void onEvents(String json, float level);
        /** Recording has started (after loading the model, the first time). */
        void onListening();
        /** Ended: by stop() (error null), or by a failure. */
        void onDone(String error);
    }

    static final int RATE = 16000;
    private static final int CHUNK = RATE / 10; // 100 ms
    /** Unloads the model (~50 MB of memory) after this long without voice typing. */
    private static final long IDLE_MS = 2 * 60_000;

    private static final ScheduledExecutorService engine = Executors.newSingleThreadScheduledExecutor(r -> new Thread(r, "speech"));
    private static final ExecutorService net = Executors.newSingleThreadExecutor(r -> new Thread(r, "speech-download"));
    private static long models; // engine thread only
    private static ScheduledFuture<?> unload;
    private static volatile boolean recording, stopRequested, cancelDownload;
    static volatile boolean downloading;

    private Speech() {}

    // ---------- the model files ----------

    static final class Part {
        final String name, sha256;
        final long gzBytes;
        Part(String name, String sha256, long gzBytes) { this.name = name; this.sha256 = sha256; this.gzBytes = gzBytes; }
    }

    static Part[] parts(Context c) {
        Resources r = c.getResources();
        return new Part[] {
            new Part(r.getString(R.string.speech_asr_name), r.getString(R.string.speech_asr_sha256), r.getInteger(R.integer.speech_asr_gz_bytes)),
            new Part(r.getString(R.string.speech_vad_name), r.getString(R.string.speech_vad_sha256), r.getInteger(R.integer.speech_vad_gz_bytes)),
        };
    }

    static File dir(Context c) { return new File(c.getFilesDir(), "tinyasr"); }

    static boolean downloaded(Context c) {
        for (Part p : parts(c)) if (!new File(dir(c), p.name).isFile()) return false;
        return true;
    }

    static long downloadBytes(Context c) {
        long n = 0;
        for (Part p : parts(c)) n += p.gzBytes;
        return n;
    }

    /** What the downloaded model takes on the phone (unpacked); 0 when it isn't there. */
    static long diskBytes(Context c) {
        long n = 0;
        for (Part p : parts(c)) n += new File(dir(c), p.name).length();
        return n;
    }

    interface Progress { void percent(int p); }

    /** Fetches the missing files, each checked against its SHA-256 before it's kept. Blocks; call off the main thread. */
    static void download(Context c, Progress progress) throws IOException {
        String base = c.getString(R.string.speech_model_base_url);
        Part[] parts = parts(c);
        File d = dir(c);
        if (!d.isDirectory() && !d.mkdirs()) throw new IOException("can't create " + d);
        long total = downloadBytes(c), done = 0;
        int last = -1;
        cancelDownload = false;
        for (Part p : parts) {
            File out = new File(d, p.name);
            if (out.isFile()) { done += p.gzBytes; continue; }
            File part = new File(d, p.name + ".part");
            MessageDigest sha;
            try { sha = MessageDigest.getInstance("SHA-256"); } catch (NoSuchAlgorithmException e) { throw new IOException(e); }
            HttpURLConnection conn = (HttpURLConnection) new URL(base + p.name + ".gz").openConnection();
            conn.setConnectTimeout(15_000);
            conn.setReadTimeout(30_000);
            // the .gz as it is: a server that gzips it again on the way would change what we check
            conn.setRequestProperty("Accept-Encoding", "identity");
            try {
                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException("HTTP " + conn.getResponseCode());
                CountingStream raw = new CountingStream(conn.getInputStream());
                try (DigestInputStream hashed = new DigestInputStream(raw, sha);
                     InputStream in = new GZIPInputStream(hashed, 64 * 1024);
                     OutputStream o = new FileOutputStream(part)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        if (cancelDownload) throw new IOException("cancelled");
                        o.write(buf, 0, n);
                        int pc = (int) Math.min(99, (done + raw.count) * 100 / total);
                        if (pc != last) progress.percent(last = pc);
                    }
                    // the gzip stream can end before the file does; the hash covers all of it
                    while (hashed.read(buf) > 0) { /* drain */ }
                }
                if (!hex(sha.digest()).equalsIgnoreCase(p.sha256)) throw new IOException("the downloaded model is damaged (" + p.name + ")");
                if (!part.renameTo(out)) throw new IOException("can't save " + p.name);
                done += p.gzBytes;
            } catch (IOException | RuntimeException e) {
                part.delete();
                throw e;
            } finally {
                conn.disconnect();
            }
        }
        progress.percent(100);
    }

    static void cancelDownload() { cancelDownload = true; }

    /** Runs a download on its own thread; the callbacks come from that thread. */
    static void downloadAsync(Context c, Progress progress, Listener done) {
        downloading = true;
        net.execute(() -> {
            String err = null;
            try {
                download(c, progress);
            } catch (IOException | RuntimeException e) {
                err = e.getMessage() == null ? e.toString() : e.getMessage();
            } finally {
                downloading = false;
            }
            done.onDone(err);
        });
    }

    /** Deletes the model files (after unloading them). */
    static void delete(Context c, Runnable done) {
        engine.execute(() -> {
            freeModels();
            File[] fs = dir(c).listFiles();
            if (fs != null) for (File f : fs) f.delete();
            done.run();
        });
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    private static final class CountingStream extends java.io.FilterInputStream {
        long count;
        CountingStream(InputStream in) { super(in); }
        @Override public int read() throws IOException { int b = super.read(); if (b >= 0) count++; return b; }
        @Override public int read(byte[] b, int off, int len) throws IOException { int n = super.read(b, off, len); if (n > 0) count += n; return n; }
    }

    // ---------- recognition ----------

    static boolean recording() { return recording; }

    /** Starts recording and recognizing on the engine thread. The caller has the RECORD_AUDIO permission.
     *  langs: comma-separated codes ("fa", "fa,en"), startLang the one to begin in. */
    static synchronized boolean start(Context c, String langs, String startLang, Listener l) {
        if (recording) return false;
        recording = true;
        stopRequested = false;
        if (unload != null) unload.cancel(false);
        engine.execute(() -> run(c.getApplicationContext(), langs, startLang, l));
        return true;
    }

    /** Ends the recording; the last words come in onEvents before onDone. */
    static void stop() { stopRequested = true; }

    @SuppressLint("MissingPermission") // checked by SpeechPlugin before start
    private static void run(Context c, String langs, String startLang, Listener l) {
        AudioRecord rec = null;
        long session = 0;
        String error = null;
        try {
            if (models == 0) {
                File d = dir(c);
                Part[] p = parts(c);
                models = nativeLoad(new File(d, p[0].name).getPath(), new File(d, p[1].name).getPath());
            }
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) throw new IOException("the microphone can't record at 16 kHz");
            // a few seconds of room: a slow phone catches up instead of losing audio
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(min, RATE * 2 * 4));
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("the microphone is busy");
            session = nativeSessionNew(models, langs, startLang);
            if (session == 0) throw new IOException("can't start recognizing");
            rec.startRecording();
            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IOException("the microphone is busy");
            l.onListening();
            short[] buf = new short[CHUNK];
            while (!stopRequested) {
                int n = 0;
                while (n < CHUNK && !stopRequested) {
                    int r = rec.read(buf, n, CHUNK - n);
                    if (r < 0) throw new IOException("the microphone stopped (" + r + ")");
                    n += r;
                }
                if (n == 0) continue;
                byte[] ev = nativeSessionPush(session, buf, n);
                l.onEvents(ev == null ? "[]" : new String(ev, StandardCharsets.UTF_8), level(buf, n));
            }
            rec.stop();
            byte[] ev = nativeSessionFinish(session);
            l.onEvents(ev == null ? "[]" : new String(ev, StandardCharsets.UTF_8), 0);
        } catch (IOException | RuntimeException e) {
            error = e.getMessage() == null ? e.toString() : e.getMessage();
        } finally {
            if (rec != null) rec.release();
            if (session != 0) nativeSessionFree(session);
            recording = false;
            unload = engine.schedule(Speech::freeModels, IDLE_MS, TimeUnit.MILLISECONDS);
        }
        l.onDone(error);
    }

    /** Engine thread only. */
    private static void freeModels() {
        if (recording || models == 0) return;
        nativeFree(models);
        models = 0;
    }

    /** Loudness for the button's pulse: RMS, scaled so ordinary speech reaches ~1. */
    private static float level(short[] b, int n) {
        double s = 0;
        for (int i = 0; i < n; i++) s += (double) b[i] * b[i];
        return (float) Math.min(1, Math.sqrt(s / n) / 3000);
    }
}
