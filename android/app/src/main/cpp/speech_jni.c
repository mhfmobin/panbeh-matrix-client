// JNI bridge to tinyasr (on-device speech recognition) and tinylid (spoken language identification), both
// GPL-3.0-or-later, for voice typing in the composer.
// The Java side (Speech.java) calls every session function from one thread: sessionNew pins that thread to the big
// cores and gives the engine that many threads, as tinyasr.h recommends for phones.
#define _GNU_SOURCE
#include <jni.h>
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include "tinyasr.h"
#include "tinylid.h"

#define CLASS(name) Java_ir_panbeh_app_Speech_##name

static void throw_io(JNIEnv *env, const char *msg) {
    jclass c = (*env)->FindClass(env, "java/io/IOException");
    if (c) (*env)->ThrowNew(env, c, msg);
}

// The file, read-only and mapped: tinyasr_load copies what it needs, so this is unmapped right after.
static const uint8_t *map_file(const char *path, size_t *len) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size <= 0) { close(fd); return NULL; }
    void *p = mmap(NULL, (size_t)st.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (p == MAP_FAILED) return NULL;
    *len = (size_t)st.st_size;
    return p;
}

JNIEXPORT jint JNICALL CLASS(nativeVersion)(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    return (jint)tinyasr_version();
}

JNIEXPORT jlong JNICALL CLASS(nativeLoad)(JNIEnv *env, jclass cls, jstring asrPath, jstring vadPath) {
    (void)cls;
    const char *ap = (*env)->GetStringUTFChars(env, asrPath, NULL);
    const char *vp = (*env)->GetStringUTFChars(env, vadPath, NULL);
    size_t alen = 0, vlen = 0;
    const uint8_t *a = ap ? map_file(ap, &alen) : NULL;
    const uint8_t *v = vp ? map_file(vp, &vlen) : NULL;
    if (ap) (*env)->ReleaseStringUTFChars(env, asrPath, ap);
    if (vp) (*env)->ReleaseStringUTFChars(env, vadPath, vp);
    tinyasr_models *m = NULL;
    char err[256] = "can't read the model files";
    if (a && v) m = tinyasr_load(a, alen, v, vlen, err, sizeof err);
    if (a) munmap((void *)a, alen);
    if (v) munmap((void *)v, vlen);
    if (!m) { throw_io(env, err); return 0; }
    return (jlong)(intptr_t)m;
}

JNIEXPORT void JNICALL CLASS(nativeFree)(JNIEnv *env, jclass cls, jlong m) {
    (void)env; (void)cls;
    tinyasr_free((tinyasr_models *)(intptr_t)m);
}

// Pins the calling thread to the biggest cores (cpu_capacity within 90% of the largest); returns how many, 0: unknown.
static int pin_to_big_cores(void) {
#ifdef __linux__
    int cap[CPU_SETSIZE], n = 0, max = 0, big = 0;
    for (; n < CPU_SETSIZE; n++) {
        char path[64];
        snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
        FILE *f = fopen(path, "r");
        if (f == NULL) break;
        if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
        fclose(f);
        if (cap[n] > max) max = cap[n];
    }
    cpu_set_t set;
    CPU_ZERO(&set);
    for (int i = 0; i < n; i++) if (max > 0 && cap[i] * 10 >= max * 9) { CPU_SET(i, &set); big++; }
    if (big > 0) sched_setaffinity(0, sizeof set, &set);
    return big;
#else
    return 0;
#endif
}

static double mono_clock(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

// Pins the calling thread to the big cores and gives the engine that many threads (for a session or a file).
static void use_big_cores(tinyasr_models *models) {
    int big = pin_to_big_cores();
    if (big <= 0) {
        long cores = sysconf(_SC_NPROCESSORS_ONLN);
        big = cores >= 4 ? 4 : cores > 0 ? (int)cores : 1;
    }
    tinyasr_set_threads(models, (uint32_t)big);
}

// From here on, every call for this session must come from the thread that made it.
JNIEXPORT jlong JNICALL CLASS(nativeSessionNew)(JNIEnv *env, jclass cls, jlong m, jstring langs, jstring startLang) {
    (void)cls;
    tinyasr_models *models = (tinyasr_models *)(intptr_t)m;
    if (!models) return 0;
    use_big_cores(models);
    const char *l = langs ? (*env)->GetStringUTFChars(env, langs, NULL) : NULL;
    const char *s = startLang ? (*env)->GetStringUTFChars(env, startLang, NULL) : NULL;
    tinyasr_session *ses = tinyasr_session_new(models, l, s, mono_clock, 0, 0);
    if (l) (*env)->ReleaseStringUTFChars(env, langs, l);
    if (s) (*env)->ReleaseStringUTFChars(env, startLang, s);
    return (jlong)(intptr_t)ses;
}

// As UTF-8 bytes: NewStringUTF reads "modified UTF-8", which garbles characters outside the BMP (emoji).
static jbyteArray json_bytes(JNIEnv *env, const char *json) {
    if (!json) return NULL;
    jsize n = (jsize)strlen(json);
    jbyteArray a = (*env)->NewByteArray(env, n);
    if (a) (*env)->SetByteArrayRegion(env, a, 0, n, (const jbyte *)json);
    return a;
}

// pcm: mono 16-bit samples at 16 kHz, as AudioRecord gives them.
JNIEXPORT jbyteArray JNICALL CLASS(nativeSessionPush)(JNIEnv *env, jclass cls, jlong s, jshortArray pcm, jint n) {
    (void)cls;
    tinyasr_session *ses = (tinyasr_session *)(intptr_t)s;
    if (!ses || n <= 0) return NULL;
    jint len = (*env)->GetArrayLength(env, pcm);
    if (n > len) n = len;
    float *f = malloc(sizeof(float) * (size_t)n);
    if (!f) return NULL;
    jshort *in = (*env)->GetShortArrayElements(env, pcm, NULL);
    if (!in) { free(f); return NULL; }
    for (jint i = 0; i < n; i++) f[i] = (float)in[i] / 32768.0f;
    (*env)->ReleaseShortArrayElements(env, pcm, in, JNI_ABORT);
    const char *json = tinyasr_session_push(ses, f, (size_t)n);
    free(f);
    return json_bytes(env, json);
}

JNIEXPORT jbyteArray JNICALL CLASS(nativeSessionFinish)(JNIEnv *env, jclass cls, jlong s) {
    (void)cls;
    return json_bytes(env, tinyasr_session_finish((tinyasr_session *)(intptr_t)s));
}

JNIEXPORT void JNICALL CLASS(nativeSessionFree)(JNIEnv *env, jclass cls, jlong s) {
    (void)env; (void)cls;
    tinyasr_session_free((tinyasr_session *)(intptr_t)s);
}

// ---------- a whole recording (tinyasr_file): only the full-context pass, much faster than streaming it ----------
// Like a session, a file must be used from the thread that made it.

// pcm: the first n samples (mono 16-bit, 16 kHz). tinyasr copies them. beam 0: its default.
JNIEXPORT jlong JNICALL CLASS(nativeFileNew)(JNIEnv *env, jclass cls, jlong m, jshortArray pcm, jint n, jstring langs) {
    (void)cls;
    tinyasr_models *models = (tinyasr_models *)(intptr_t)m;
    if (!models || n <= 0) return 0;
    jint len = (*env)->GetArrayLength(env, pcm);
    if (n > len) n = len;
    float *f = malloc(sizeof(float) * (size_t)n);
    if (!f) return 0;
    jshort *in = (*env)->GetShortArrayElements(env, pcm, NULL);
    if (!in) { free(f); return 0; }
    for (jint i = 0; i < n; i++) f[i] = (float)in[i] / 32768.0f;
    (*env)->ReleaseShortArrayElements(env, pcm, in, JNI_ABORT);
    use_big_cores(models);
    const char *l = langs ? (*env)->GetStringUTFChars(env, langs, NULL) : NULL;
    tinyasr_file *file = tinyasr_file_new(models, f, (size_t)n, l, 0);
    if (l) (*env)->ReleaseStringUTFChars(env, langs, l);
    free(f);
    return (jlong)(intptr_t)file;
}

// The next piece's final words, a JSON array of {"text","start","end"}; NULL at the end.
JNIEXPORT jbyteArray JNICALL CLASS(nativeFileNext)(JNIEnv *env, jclass cls, jlong f) {
    (void)cls;
    return json_bytes(env, tinyasr_file_next((tinyasr_file *)(intptr_t)f));
}

JNIEXPORT void JNICALL CLASS(nativeFileFree)(JNIEnv *env, jclass cls, jlong f) {
    (void)env; (void)cls;
    tinyasr_file_free((tinyasr_file *)(intptr_t)f);
}

// ---------- tinylid: which language is being spoken ----------

JNIEXPORT jlong JNICALL CLASS(nativeLidLoad)(JNIEnv *env, jclass cls, jstring path) {
    (void)cls;
    const char *p = (*env)->GetStringUTFChars(env, path, NULL);
    size_t len = 0;
    const uint8_t *b = p ? map_file(p, &len) : NULL;
    if (p) (*env)->ReleaseStringUTFChars(env, path, p);
    TinylidModel *m = b ? tinylid_load(b, len) : NULL; // copies what it needs
    if (b) munmap((void *)b, len);
    if (!m) { throw_io(env, "can't read the language model"); return 0; }
    return (jlong)(intptr_t)m;
}

JNIEXPORT void JNICALL CLASS(nativeLidFree)(JNIEnv *env, jclass cls, jlong m) {
    (void)env; (void)cls;
    tinylid_free((TinylidModel *)(intptr_t)m);
}

// The probability of each language in `langs` ("fa,en", in that order) for the first n samples of pcm (16 kHz,
// 16-bit mono). tinylid_restrict hands other languages' share to the listed one closest to them, or to "other", so the
// listed ones can sum to less than 1. NULL on failure.
JNIEXPORT jfloatArray JNICALL CLASS(nativeLidProbs)(JNIEnv *env, jclass cls, jlong lid, jshortArray pcm, jint n, jstring langs) {
    (void)cls;
    const TinylidModel *m = (const TinylidModel *)(intptr_t)lid;
    if (!m || n <= 0) return NULL;
    jint len = (*env)->GetArrayLength(env, pcm);
    if (n > len) n = len;
    uint32_t nl = tinylid_num_languages(m);
    float *f = malloc(sizeof(float) * (size_t)n), *probs = malloc(sizeof(float) * nl);
    jshort *in = f && probs ? (*env)->GetShortArrayElements(env, pcm, NULL) : NULL;
    if (!in) { free(f); free(probs); return NULL; }
    for (jint i = 0; i < n; i++) f[i] = (float)in[i] / 32768.0f;
    (*env)->ReleaseShortArrayElements(env, pcm, in, JNI_ABORT);
    const char *l = (*env)->GetStringUTFChars(env, langs, NULL);
    jfloatArray out = NULL;
    // exact = 0: only the real audio, much faster for the few seconds it hears
    if (l && tinylid_predict(m, f, (size_t)n, 16000, 0, probs) == 0 && tinylid_restrict(m, probs, l, probs) == 0) {
        float want[8];
        int k = 0;
        for (const char *c = l; *c && k < 8;) {
            const char *e = strchr(c, ',');
            size_t cl = e ? (size_t)(e - c) : strlen(c);
            want[k] = 0;
            for (uint32_t i = 0; i < nl; i++) {
                const char *code = tinylid_language(m, i);
                if (strlen(code) == cl && strncmp(code, c, cl) == 0) { want[k] = probs[i]; break; }
            }
            k++;
            c = e ? e + 1 : c + cl;
        }
        out = (*env)->NewFloatArray(env, k);
        if (out) (*env)->SetFloatArrayRegion(env, out, 0, k, want);
    }
    if (l) (*env)->ReleaseStringUTFChars(env, langs, l);
    free(f);
    free(probs);
    return out;
}
