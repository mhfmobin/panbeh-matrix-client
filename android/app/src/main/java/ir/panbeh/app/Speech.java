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

/** Voice typing: on-device speech recognition with tinyasr, and tinylid to tell which language is spoken
 *  (libpanbehspeech.so, src/main/cpp), both GPL-3.0-or-later. The models aren't in the APK: download() fetches it on first use into files/tinyasr (res/values/speech.xml says from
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
    static native long nativeFileNew(long models, short[] pcm, int n, String langs);
    static native byte[] nativeFileNext(long file);
    static native void nativeFileFree(long file);
    static native long nativeLidLoad(String path) throws IOException;
    static native void nativeLidFree(long lid);
    static native float[] nativeLidProbs(long lid, short[] pcm, int n, String langs);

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
    private static long models, lid; // engine thread only
    private static ScheduledFuture<?> unload;
    private static volatile boolean recording, stopRequested;
    /** The recording is a voice message's audio, fed (feed()) instead of heard from the microphone. */
    private static volatile boolean fromFile;
    /** cancel(): a file recording is thrown away, what's still queued included. */
    private static volatile boolean discard;
    /** A file recording's audio not recognized yet, as fed. */
    /** How long a file recording waits for more audio before it gives up on the page that started it. */
    private static final long FEED_WAIT_MS = 30_000;
    private static final java.util.concurrent.LinkedBlockingQueue<short[]> fed = new java.util.concurrent.LinkedBlockingQueue<>();
    private static volatile String forced; // setLanguage(): the language to go on in, from the next 100 ms
    /** Packs being downloaded or waiting their turn (one at a time), and those asked to stop. */
    static final java.util.Set<String> downloading = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static final java.util.Set<String> cancelled = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private Speech() {}

    // ---------- the model files ----------

    /** The packs, each downloaded and deleted on its own: VOICE is the recognizer (the speech model and the voice
     *  detector it needs, loaded together), LID tells Persian from English (optional: without it, the switch does). */
    static final String VOICE = "voice", LID = "lid";
    static final String[] PACKS = { VOICE, LID };

    static final class Part {
        final String name, sha256;
        final long gzBytes;
        Part(String name, String sha256, long gzBytes) { this.name = name; this.sha256 = sha256; this.gzBytes = gzBytes; }
    }

    static Part[] parts(Context c, String pack) {
        Resources r = c.getResources();
        if (LID.equals(pack)) return new Part[] {
            new Part(r.getString(R.string.speech_lid_name), r.getString(R.string.speech_lid_sha256), r.getInteger(R.integer.speech_lid_gz_bytes)),
        };
        if (VOICE.equals(pack)) return new Part[] {
            new Part(r.getString(R.string.speech_asr_name), r.getString(R.string.speech_asr_sha256), r.getInteger(R.integer.speech_asr_gz_bytes)),
            new Part(r.getString(R.string.speech_vad_name), r.getString(R.string.speech_vad_sha256), r.getInteger(R.integer.speech_vad_gz_bytes)),
        };
        throw new IllegalArgumentException("no pack " + pack);
    }

    static File dir(Context c) { return new File(c.getFilesDir(), "tinyasr"); }

    static boolean downloaded(Context c, String pack) {
        for (Part p : parts(c, pack)) if (!new File(dir(c), p.name).isFile()) return false;
        return true;
    }

    static long downloadBytes(Context c, String pack) {
        long n = 0;
        for (Part p : parts(c, pack)) n += p.gzBytes;
        return n;
    }

    /** What the downloaded pack takes on the phone (unpacked); 0 when it isn't there. */
    static long diskBytes(Context c, String pack) {
        long n = 0;
        for (Part p : parts(c, pack)) n += new File(dir(c), p.name).length();
        return n;
    }

    interface Progress { void percent(int p); }

    /** Fetches the pack's missing files, each checked against its SHA-256 before it's kept. Blocks; call off the main thread. */
    static void download(Context c, String pack, Progress progress) throws IOException {
        String base = c.getString(R.string.speech_model_base_url);
        Part[] parts = parts(c, pack);
        File d = dir(c);
        if (!d.isDirectory() && !d.mkdirs()) throw new IOException("can't create " + d);
        long total = downloadBytes(c, pack), done = 0;
        int last = -1;
        for (Part p : parts) {
            if (cancelled.contains(pack)) throw new IOException("cancelled");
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
                        if (cancelled.contains(pack)) throw new IOException("cancelled");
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

    /** Stops the pack's download, or drops it from the queue. */
    static void cancelDownload(String pack) { if (downloading.contains(pack)) cancelled.add(pack); }

    /** Queues a pack's download (one at a time, on its own thread); the callbacks come from that thread. False if it's
     *  already downloading or queued. */
    static boolean downloadAsync(Context c, String pack, Progress progress, Listener done) {
        if (!downloading.add(pack)) return false;
        cancelled.remove(pack);
        net.execute(() -> {
            String err = null;
            try {
                download(c, pack, progress);
            } catch (IOException | RuntimeException e) {
                err = e.getMessage() == null ? e.toString() : e.getMessage();
            } finally {
                downloading.remove(pack);
                cancelled.remove(pack);
            }
            done.onDone(err);
        });
        return true;
    }

    /** Deletes the pack's files (after unloading its model), and any half-downloaded leftovers of it. */
    static void delete(Context c, String pack, Runnable done) {
        Part[] parts = parts(c, pack);
        engine.execute(() -> {
            freeModels();
            for (Part p : parts) {
                new File(dir(c), p.name).delete();
                new File(dir(c), p.name + ".part").delete();
            }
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
    /** A voice message is being recognized (not the microphone). */
    static boolean fromFile() { return recording && fromFile; }

    /** Starts recording and recognizing on the engine thread. The caller has the RECORD_AUDIO permission (unless file).
     *  langs: comma-separated codes ("fa", "fa,en"); startLang the one to begin in. detect: listen for which of langs
     *  is spoken (tinylid) and switch to it; without, it stays in startLang. file: the audio comes from feed(). */
    static synchronized boolean start(Context c, String langs, String startLang, boolean detect, boolean file, Listener l) {
        if (recording) return false;
        recording = true;
        stopRequested = false;
        discard = false;
        forced = null;
        fromFile = file;
        fed.clear();
        if (unload != null) unload.cancel(false);
        Listener to = file ? new Batched(l) : l;
        engine.execute(() -> {
            if (file) runFile(c.getApplicationContext(), langs, startLang, detect, to);
            else run(c.getApplicationContext(), langs, startLang, detect, to);
        });
        return true;
    }

    /** A file recording's next audio (16 kHz mono), recognized in order after what came before. False when no file
     *  recording is on, or it's ending. */
    static synchronized boolean feed(short[] pcm) {
        if (!recording || !fromFile || stopRequested) return false;
        fed.add(pcm);
        return true;
    }

    /** Ends the recording; the last words come in onEvents before onDone. A file recording is recognized only now,
     *  all at once, after all that was fed. */
    static synchronized void stop() { stopRequested = true; }

    /** Drops a file recording: stop() would first recognize all that's queued, which for a long message is most of it.
     *  Takes effect between two pieces of the file (or at once while its audio is still coming). Voice typing isn't touched. */
    static synchronized void cancel() {
        if (!recording || !fromFile) return;
        discard = true;
        stopRequested = true;
        fed.clear();
    }

    /** The longest voice message recognized (the page stops at 10 minutes; this is only a guard). */
    private static final int FILE_MAX = RATE * 60 * 15;

    /** A voice message: all of its audio is fed first (stop() comes after the last feed()), then recognized as one
     *  file (tinyasr_file: only the full-context pass, far faster than streaming it through a session as voice typing
     *  does). Language detection hears the first 10 s of speech once, before recognizing, so nothing is recognized twice. */
    private static void runFile(Context c, String langs, String startLang, boolean detect, Listener l) {
        Run r = new Run(l, langs, startLang, detect && langs.contains(","));
        String error = null;
        long file = 0;
        try {
            load(c, r);
            l.onListening();
            if (r.detect) l.onEvents(DETECTING_ON, 0);
            short[] pcm = new short[RATE * 10];
            int n = 0;
            long lastAudio = android.os.SystemClock.elapsedRealtime();
            for (;;) {
                if (discard) break;
                short[] b = next();
                if (b == null) {
                    if (stopRequested && fed.isEmpty()) break;
                    // the page went away mid-message and nothing will feed or stop it: end, so the engine is free
                    if (!stopRequested && android.os.SystemClock.elapsedRealtime() - lastAudio > FEED_WAIT_MS) throw new IOException("no audio");
                    continue;
                }
                lastAudio = android.os.SystemClock.elapsedRealtime();
                if (n + b.length > FILE_MAX) throw new IOException("too long");
                if (n + b.length > pcm.length) pcm = java.util.Arrays.copyOf(pcm, Math.max(pcm.length * 2, n + b.length));
                System.arraycopy(b, 0, pcm, n, b.length);
                n += b.length;
            }
            if (!discard && n > 0) {
                String lang = r.lang;
                if (r.detect) {
                    short[] sp = speechOnly(pcm, n);
                    int len = Math.min(sp.length, RATE * 10);
                    Verdict v = len >= RATE / 2 ? verdict(r, sp, len) : null;
                    if (v != null && v.p >= 0.6) lang = v.lang;
                    l.onEvents("[{\"type\":\"detected\",\"lang\":\"" + lang + "\"}]", 0); // also ends "detecting"
                }
                file = nativeFileNew(models, pcm, n, lang);
                if (file == 0) throw new IOException("can't start recognizing");
                pcm = null;
                while (!discard) {
                    byte[] w = nativeFileNext(file);
                    if (w == null) break;
                    String words = new String(w, StandardCharsets.UTF_8).trim();
                    if (words.length() <= 2) continue; // "[]"
                    l.onEvents("[{\"type\":\"commit\",\"words\":" + words + "}]", 0);
                    ((Batched) l).flush();
                }
            }
        } catch (IOException | RuntimeException e) {
            error = e.getMessage() == null ? e.toString() : e.getMessage();
        } finally {
            if (file != 0) nativeFileFree(file);
            fed.clear();
            recording = false;
            unload = engine.schedule(Speech::freeModels, IDLE_MS, TimeUnit.MILLISECONDS);
        }
        l.onDone(error);
    }

    /** Loads the recognizer, and the language detector when it's wanted (engine thread). */
    private static void load(Context c, Run r) throws IOException {
        File d = dir(c);
        Part[] p = parts(c, VOICE);
        if (models == 0) models = nativeLoad(new File(d, p[0].name).getPath(), new File(d, p[1].name).getPath());
        if (r.detect && !downloaded(c, LID)) r.detect = false; // no detection pack: the switch decides
        if (r.detect && lid == 0) {
            try { lid = nativeLidLoad(new File(d, parts(c, LID)[0].name).getPath()); } catch (IOException e) { r.detect = false; } // recognizing still works
        }
    }

    /** A file's events, sent on together about twice a second: it's recognized far faster than it was spoken, and an
     *  event for every 100 ms of it would flood the bridge to the page. The order stays as it was. */
    private static final class Batched implements Listener {
        private final Listener l;
        private final StringBuilder out = new StringBuilder("[");
        private long last = android.os.SystemClock.uptimeMillis();
        Batched(Listener l) { this.l = l; }
        @Override public void onEvents(String json, float level) {
            append(out, json);
            if (android.os.SystemClock.uptimeMillis() - last >= 500) flush();
        }
        void flush() {
            last = android.os.SystemClock.uptimeMillis();
            if (out.length() <= 1) return;
            l.onEvents(out.append(']').toString(), 0);
            out.setLength(0);
            out.append('[');
        }
        @Override public void onListening() { l.onListening(); }
        @Override public void onDone(String error) { flush(); l.onDone(error); }
    }

    /** Goes on in this language (the user's pick: detection stops), recognizing what was said so far again in it. */
    static void setLanguage(String lang) { if (recording) forced = lang; }

    // Language detection, as tinyasr's web demo does it: tinylid hears only the speech (pauses don't count), once
    // there's this much of it (s), and its answer counts when this sure. Later checks hear more and can still correct
    // an earlier one. Persian vs English only: the two languages' share of the probability is what's compared.
    private static final double[][] LID_AT = { { 1, 0.85 }, { 2, 0.75 }, { 5, 0.6 }, { 10, 0.6 } };
    /** A language already confirmed only moves on an answer at least this sure (no flip-flopping). */
    private static final double LID_MOVE = 0.8;
    /** Events for the language switch's "detecting" dots (Panbeh's own; a "detected" or "restart" also ends them). */
    private static final String DETECTING_ON = "[{\"type\":\"detecting\",\"on\":true}]", DETECTING_OFF = "[{\"type\":\"detecting\",\"on\":false}]";
    /** The recording kept for a switch (recognizing it again in the other language): 2 minutes. */
    private static final int KEEP = RATE * 120;

    /** The recording so far (up to KEEP), for detection and for recognizing it again after a switch. */
    private static final class Audio {
        short[] pcm = new short[RATE * 10];
        int n;
        boolean full; // past KEEP: no longer kept (and no more detection)
        void add(short[] b, int k) {
            if (full) return;
            if (n + k > KEEP) { full = true; pcm = null; return; }
            if (n + k > pcm.length) pcm = java.util.Arrays.copyOf(pcm, Math.min(KEEP, Math.max(pcm.length * 2, n + k)));
            System.arraycopy(b, 0, pcm, n, k);
            n += k;
        }
    }

    /** The engine's state while recording: the session, its language, and what detection has decided. */
    private static final class Run {
        final Listener l;
        final String langs;
        long session;
        String lang;
        boolean detect, confirmed;
        int step; // the next LID_AT check
        int lookAt; // the recording's length (samples) at which to look for speech again: every half second
        Run(Listener l, String langs, String lang, boolean detect) { this.l = l; this.langs = langs; this.lang = lang; this.detect = detect; }
    }

    @SuppressLint("MissingPermission") // checked by SpeechPlugin before start
    private static void run(Context c, String langs, String startLang, boolean detect, Listener l) {
        AudioRecord rec = null;
        Run r = new Run(l, langs, startLang, detect && langs.contains(","));
        Audio audio = new Audio();
        String error = null;
        try {
            load(c, r);
            int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (min <= 0) throw new IOException("the microphone can't record at 16 kHz");
            // room for 10 s: a slow phone (or recognizing the recording again after a switch) catches up instead of losing audio
            rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(min, RATE * 2 * 10));
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IOException("the microphone is busy");
            r.session = nativeSessionNew(models, r.lang, r.lang);
            if (r.session == 0) throw new IOException("can't start recognizing");
            if (rec != null) {
                rec.startRecording();
                if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IOException("the microphone is busy");
            }
            l.onListening();
            if (r.detect) l.onEvents(DETECTING_ON, 0);
            short[] buf = new short[CHUNK];
            for (;;) {
                int n = 0;
                if (stopRequested) break;
                while (n < CHUNK && !stopRequested) {
                    int k = rec.read(buf, n, CHUNK - n);
                    if (k < 0) throw new IOException("the microphone stopped (" + k + ")");
                    n += k;
                }
                if (n == 0) continue;
                audio.add(buf, n);
                if (r.detect && !r.confirmed && audio.full) { r.detect = false; l.onEvents(DETECTING_OFF, 0); } // 2 minutes and still unsure: it stays
                byte[] ev = nativeSessionPush(r.session, buf, n);
                l.onEvents(ev == null ? "[]" : new String(ev, StandardCharsets.UTF_8), level(buf, n));
                String f = forced;
                if (f != null) {
                    forced = null;
                    if (r.detect && !r.confirmed) l.onEvents(DETECTING_OFF, 0);
                    r.detect = false; // the user's pick stands
                    r.confirmed = true;
                    if (!f.equals(r.lang)) switchTo(r, f, audio, 1);
                } else if (r.detect) detectStep(r, audio);
            }
            if (rec != null) rec.stop();
            if (!discard) {
                if (r.detect && !r.confirmed) finalCheck(r, audio);
                byte[] ev = nativeSessionFinish(r.session);
                l.onEvents(ev == null ? "[]" : new String(ev, StandardCharsets.UTF_8), 0);
            }
        } catch (IOException | RuntimeException e) {
            error = e.getMessage() == null ? e.toString() : e.getMessage();
        } finally {
            if (rec != null) rec.release();
            if (r.session != 0) nativeSessionFree(r.session);
            fed.clear();
            recording = false;
            unload = engine.schedule(Speech::freeModels, IDLE_MS, TimeUnit.MILLISECONDS);
        }
        l.onDone(error);
    }

    /** A file recording's next fed audio, or null after waiting a little for it. */
    private static short[] next() throws IOException {
        try {
            return fed.poll(100, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrupted");
        }
    }

    /** The next LID_AT check, once there's that much speech. */
    private static void detectStep(Run r, Audio a) throws IOException {
        if (r.step >= LID_AT.length || a.full) return;
        double sec = LID_AT[r.step][0];
        if (a.n < sec * RATE || a.n < r.lookAt) return;
        r.lookAt = a.n + RATE / 2;
        short[] sp = speechOnly(a.pcm, a.n);
        int need = (int) (sec * RATE);
        if (sp.length < need) return; // not that much speech yet
        r.step++;
        Verdict v = verdict(r, sp, need);
        if (v == null || v.p < LID_AT[r.step - 1][1]) return; // not sure: keep listening
        if (v.lang.equals(r.lang)) {
            if (!r.confirmed) r.l.onEvents("[{\"type\":\"detected\",\"lang\":\"" + v.lang + "\"}]", 0);
            r.confirmed = true;
            return;
        }
        if (r.confirmed && v.p < LID_MOVE) return;
        r.confirmed = true;
        switchTo(r, v.lang, a, v.p);
    }

    /** At stop, when no check was sure: tinylid on all the speech (0.5 to 30 s), at the last check's bar. */
    private static void finalCheck(Run r, Audio a) throws IOException {
        if (a.full || a.n == 0) return;
        short[] sp = speechOnly(a.pcm, a.n);
        if (sp.length < RATE / 2 || sp.length > RATE * 30) return;
        Verdict v = verdict(r, sp, sp.length);
        if (v == null || v.p < 0.6) return;
        if (!v.lang.equals(r.lang)) switchTo(r, v.lang, a, v.p);
        else r.l.onEvents("[{\"type\":\"detected\",\"lang\":\"" + v.lang + "\"}]", 0);
    }

    private static final class Verdict {
        final String lang;
        final double p;
        Verdict(String lang, double p) { this.lang = lang; this.p = p; }
    }

    /** Which of r.langs the first n samples of sp sound like, and its share of the listed languages' probability;
     *  null when tinylid hears hardly any of them (noise). */
    private static Verdict verdict(Run r, short[] sp, int n) {
        float[] pr = nativeLidProbs(lid, sp, n, r.langs);
        if (pr == null || pr.length == 0) return null;
        String[] ls = r.langs.split(",");
        double sum = 0;
        int best = 0;
        for (int i = 0; i < pr.length; i++) { sum += pr[i]; if (pr[i] > pr[best]) best = i; }
        if (sum < 0.05 || best >= ls.length) return null;
        return new Verdict(ls[best], pr[best] / sum);
    }

    /** Recognizes the recording so far again in lang, in a new session: the text so far is replaced by what that gives.
     *  With the recording no longer kept (over 2 minutes), the text so far stays and the new language goes on from here. */
    private static void switchTo(Run r, String lang, Audio a, double p) throws IOException {
        long next = nativeSessionNew(models, lang, lang);
        if (next == 0) throw new IOException("can't start recognizing");
        StringBuilder out = new StringBuilder("[");
        if (a.full) {
            append(out, nativeSessionFinish(r.session)); // the old session's last words stay
            append(out, "{\"type\":\"restart\",\"lang\":\"" + lang + "\",\"keep\":true}");
        } else append(out, "{\"type\":\"restart\",\"lang\":\"" + lang + "\",\"keep\":false}");
        nativeSessionFree(r.session);
        r.session = next;
        r.lang = lang;
        if (!a.full) {
            short[] chunk = new short[CHUNK];
            for (int i = 0; i < a.n && !discard; i += CHUNK) {
                int k = Math.min(CHUNK, a.n - i);
                System.arraycopy(a.pcm, i, chunk, 0, k);
                append(out, nativeSessionPush(next, chunk, k));
            }
        }
        out.append(']');
        r.l.onEvents(out.toString(), 0);
    }

    /** Adds a JSON array's items (or one item) to the array being built in out. */
    private static void append(StringBuilder out, byte[] json) {
        if (json != null) append(out, new String(json, StandardCharsets.UTF_8));
    }
    private static void append(StringBuilder out, String json) {
        String items = json.trim();
        if (items.startsWith("[")) items = items.substring(1, items.length() - 1).trim();
        if (items.isEmpty()) return;
        if (out.length() > 1) out.append(',');
        out.append(items);
    }

    /** Only the speech, as tinyasr's demo gives tinylid: 30 ms frames louder than the microphone's own noise floor
     *  (+12 dB, at least -55 dBFS), with 200 ms around them. */
    static short[] speechOnly(short[] a, int len) {
        int hop = 480, nf = len / hop;
        if (nf == 0) return new short[0];
        double[] db = new double[nf];
        for (int f = 0; f < nf; f++) {
            double e = 0;
            for (int i = f * hop; i < (f + 1) * hop; i++) { double x = a[i] / 32768.0; e += x * x; }
            db[f] = 10 * Math.log10(e / hop + 1e-12);
        }
        double[] sorted = db.clone();
        java.util.Arrays.sort(sorted);
        double thr = Math.max(sorted[(int) (nf * 0.1)] + 12, -55);
        int pad = (int) Math.round(0.2 / 0.03), kept = 0;
        boolean[] keep = new boolean[nf];
        for (int f = 0; f < nf; f++) if (db[f] > thr) for (int g = Math.max(0, f - pad); g <= Math.min(nf - 1, f + pad); g++) keep[g] = true;
        for (boolean k : keep) if (k) kept++;
        short[] out = new short[kept * hop];
        int o = 0;
        for (int f = 0; f < nf; f++) if (keep[f]) { System.arraycopy(a, f * hop, out, o, hop); o += hop; }
        return out;
    }

    /** Engine thread only. */
    private static void freeModels() {
        if (recording) return;
        if (models != 0) nativeFree(models);
        if (lid != 0) nativeLidFree(lid);
        models = lid = 0;
    }

    /** Loudness for the button's pulse: RMS, scaled so ordinary speech reaches ~1. */
    private static float level(short[] b, int n) {
        double s = 0;
        for (int i = 0; i < n; i++) s += (double) b[i] * b[i];
        return (float) Math.min(1, Math.sqrt(s / n) / 3000);
    }
}
