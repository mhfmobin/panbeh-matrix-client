# Panbeh for Android

The Android app is the same web app inside a WebView, built with [Capacitor](https://capacitorjs.com).
The code in `src/` serves both; `src/native.ts` is the only Android-specific part on the web side,
and `android/app/src/main/java/ir/panbeh/app/` holds the native code.

## Notifications

There is no Firebase and no push server. While notifications are on, a foreground service
(`SyncService`) keeps the app running so its Matrix client keeps syncing, and new messages become
Android notifications. Since our own client sees the messages, encrypted ones show their real text.

- While the app is open or in the background, its own WebView syncs.
- After the app is swiped away, killed, or the phone restarts, the service runs the same web bundle in
  an invisible WebView (`/?headless=1`) that only syncs and notifies. When you open the app again,
  that one is stopped first, so there are never two clients on the same device.
- Android requires a permanent "Panbeh متصل است" notification for this. You can hide it under
  App info → Notifications → «اتصال پس‌زمینه».
- In Settings → اعلان‌ها, tap «اجرای بدون محدودیت در پس‌زمینه» so Doze doesn't delay messages.
  Some phones (Xiaomi, Huawei, Samsung, …) have their own extra battery killers. If notifications stop
  after a while, allow Panbeh to autostart / run unrestricted in the phone's battery settings
  (see https://dontkillmyapp.com).
- Background syncing shows you as "away", not "online".
- The permanent notification shows the connection: «پنبه متصل است» (connected), «در حال اتصال…» (connecting), or
  «اتصال قطع است؛ تلاش دوباره…» (disconnected, retrying). When Android reports the network is back, the service tells the page
  to reconnect at once. It also nudges the page every minute while the phone is awake, and the page abandons a `/sync`
  that has hung for more than 50 s, because its socket died while the phone slept.
- Settings → اعلان‌ها → «دریافت پیام در پس‌زمینه»:
  - **فوری** (real-time, the default) keeps the CPU awake with a partial wake lock, so messages arrive at once. This costs
    battery, and Doze only honours the lock with the battery exemption on.
  - **هر ۱، ۲، ۵، ۱۰، ۱۵، ۳۰ دقیقه یا هر ساعت** (every 1, 2, 5, 10, 15 or 30 minutes, or hourly) wakes the phone with an alarm, catches up, and lets it sleep again. In deep Doze Android
    allows such alarms only about every 9–15 minutes, so short intervals are exact only while the phone isn't dozing.
- The invisible background page syncs without presence or typing notifications, to save data.

### Data usage and debugging

Turn on Settings → گزینه‌های توسعه‌دهنده. Each page then logs one line per minute with requests and KB per endpoint, e.g.
`[net] sync 31× 412KB, keys 2× 3KB`. `~` means the server sent no Content-Length, so the size shown is uncompressed.

```sh
adb logcat -s PanbehSync   # both the app's page and the background page
```

If `/sync` is large, check whether the homeserver compresses it:

```sh
curl https://HS/_matrix/federation/v1/version   # which server software
curl -s -o /dev/null -w '%{size_download}\n' --compressed -H 'Authorization: Bearer TOKEN' 'https://HS/_matrix/client/v3/sync?timeout=0'
curl -s -o /dev/null -w '%{size_download}\n'              -H 'Authorization: Bearer TOKEN' 'https://HS/_matrix/client/v3/sync?timeout=0'
```

If both numbers are the same, nothing is compressing it. Turn on `gzip on; gzip_types application/json;` in the reverse
proxy, or `gzip_compression = true` on Conduwuit/Tuwunel/Continuwuity.

## Getting the APK

Pushing a tag `v1.0.0` builds `Panbeh-v1.0.0.apk` and attaches it to a GitHub release. To build a branch
(e.g. a PR's): Actions tab → *Android APK* → *Run workflow*, pick the branch, and download `Panbeh.apk`
from the run's artifacts.

### Signing key (do this once)

Without a key, CI signs with a throwaway debug key, and each build then has to be uninstalled before
the next one will install. To get updates that install over each other, create a key once and keep it safe:

```sh
keytool -genkeypair -v -keystore panbeh.jks -alias panbeh -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 panbeh.jks   # macOS: base64 -i panbeh.jks
```

Then go to GitHub → repo Settings → Secrets and variables → Actions and add:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the base64 output |
| `ANDROID_KEYSTORE_PASSWORD` | the keystore password |
| `ANDROID_KEY_ALIAS` | `panbeh` |
| `ANDROID_KEY_PASSWORD` | the key password (same as the keystore password, unless you set another) |

If you lose the key, existing installs can't be updated: you'll have to uninstall and reinstall.

### Cafe Bazaar

A tag also builds `Panbeh-bazaar-v1.0.0.apk`. It shows up only in the run's artifacts, never in the release.
The job sends it to Bazaar through the Pishkhan API, using the `BAZAAR_API_TOKEN` secret (Pishkhan › your app ›
«API پیشخان بازار»). It deletes any uncommitted draft, creates a release with the APK and the version's
`src/releaseNotes.json` entry as the changelog, and sends it for review at 100%. Once approved, it publishes
itself. If the upload fails, the GitHub release still goes out. Bazaar doesn't allow apps that install their own updates, so this
build has no `REQUEST_INSTALL_PACKAGES`. Instead it asks the Bazaar app whether a newer version is out, and its
update button opens Bazaar. Settings also has a switch for Bazaar's own auto-update.

It's signed with the same key. The GitHub builds' versionCode is the run number plus 1,000,000, while
Bazaar's is the plain run number. That way Bazaar never thinks it has a newer version than a GitHub install,
so it leaves those alone. You can install a GitHub APK over a Bazaar one, but going the other way means
uninstalling first.

## Building locally

You need Node 22, JDK 21 and the Android SDK (Android Studio).

```sh
npm ci && npm run build && npx cap sync android
cd android && ./gradlew assembleDebug   # → app/build/outputs/apk/debug/app-debug.apk
```

Or open the `android/` folder in Android Studio and press Run. Run `npm run build && npx cap sync android`
again after every change to the web code.

For voice typing, also run `android/tinyasr/build.sh` once (needs `rustup`; see below). Without it the app builds as
before and has no voice-typing button.

## Voice typing (offline speech to text)

The waveform button in the composer's text field turns Persian or English speech into text on the phone, with no
server. It tells which of the two is spoken and switches to it, recognizing what was said so far again; the next
dictation starts in the last language. While it listens, the فا/EN chip above the button shows the language, and a tap
overrides the detection. It uses [tinyasr](https://github.com/dkaraush/tinyasr), the engine Telegram uses for its
offline dictation, and [tinylid](https://github.com/dkaraush/tinylid) to tell the language.

- **Engine:** `android/tinyasr/build.sh` fetches tinyasr and tinylid at pinned commits and builds them with Rust for
  arm64-v8a, armeabi-v7a and x86_64, as one library (`android/tinyasr/engine/`, `libspeech.a`), into
  `android/app/src/main/cpp/tinyasr/`. Gradle then links it with the JNI bridge (`src/main/cpp/speech_jni.c`) into
  `libpanbehspeech.so`. CI runs the script before the build, only when GitHub's cache doesn't already hold its result
  for the same `build.sh` and `engine/` (the "Restore speech engine" step in `.github/workflows/android.yml`).
- **Language detection:** as tinyasr's web demo does it. tinylid hears only the speech (pauses don't count) at 1, 2, 5
  and 10 s of it, and its answer counts when it's 85%, 75% or 60% sure (Persian against English). A different answer
  starts a new session in that language and recognizes the recording so far again; a language already confirmed moves
  only on an 80% answer. At stop, a recording no check was sure about gets one last check on all its speech.
- **Packs:** not in the APK. Two packs, each downloaded, cancelled and deleted on its own in Settings → Offline packs
  (the page shows only where the engine is; an emoji pack is to come there): **speech** (the Persian and English model
  `en-fa.tzf`, about 30 MB, and the voice detector `silero_vad.onnx`, about 2 MB, which tinyasr loads together) and
  **language detection** (`tinylid.bin`, about 4 MB, optional: without it the فا/EN chip picks the language, and the
  chip shows no dots). Otherwise the first tap asks, offering both or the speech alone. They go into the app's private
  files, each checked against its SHA-256.
  The address is `speech_model_base_url` in `android/app/src/main/res/values/speech.xml`; to host the files on your
  own server, copy the three `.gz` files there unchanged and change only that URL.
- **Detecting:** while detection hasn't decided, the chip shows its guess with three dots fading in turn (Panbeh's own
  `detecting` event; a `detected` or `restart` ends it).
- **Web and desktop:** the same engine as WebAssembly (tinyasr's own browser builds), see `src/speechWeb.ts`.
- **Code:** `Speech.java` (download, recording at 16 kHz, the engine thread), `SpeechPlugin.java` (the page's API),
  `src/speech.ts` and the button in `src/ui/Composer.tsx`. The model is unloaded after 2 minutes unused (about 50 MB of
  memory while loaded).
- **License:** tinyasr, tinylid and their models are GPL-3.0-or-later. An APK that includes them has to be distributed with its
  complete source under GPL-compatible terms.

### Voice messages as text

The button at the end of a voice message turns it into text with the same engine (`src/ui/VoiceText.tsx`). The text is
kept on the device (`src/voiceTextStore.ts`, IndexedDB `panbeh-voicetext:<user>`, removed on sign-out and when the
message is deleted), so it isn't worked out again after a restart and chat and message search find it. Like the search
index, it keeps encrypted chats' words in plain form on the device; it's never sent anywhere. The message's menu works
it out again in Persian or English, for when the language was taken for the other.

Settings → Chats → «تبدیل خودکار پیام‌های صوتی به متن» turns others' voice messages up to 5 minutes into text by
themselves, and each chat's info can say always, never or as Settings says (both kept on this device only). It runs
one message at a time, newest first, only while the app is open and on screen (never in the background page), waits
while voice typing listens or the battery is under 20% and not charging, and a tap on another message goes first.

## OAuth login (MAS)

On Android, login opens in the browser and comes back to the app through `ir.panbeh.app:/oauth`.
The app registers itself as a native client with `client_uri` `https://app.panbeh.ir/` (MAS wants the
redirect scheme to be that host reversed). If you'd rather use a domain of your own, change
`NATIVE_REDIRECT` / `NATIVE_CLIENT_URI` in `src/matrix.ts`, the `data android:scheme` in
`AndroidManifest.xml`, and the scheme check in `PanbehPlugin.java` to match.

## Links

`matrix:` URIs and `https://matrix.to/…` links open in Panbeh (VIEW intent filters on `MainActivity`). Android can't verify `matrix.to` for us, so there is no `autoVerify`: the first time, the system offers a chooser. Test with `adb shell am start -a android.intent.action.VIEW -d "matrix:u/user:server"`, both with the app closed and running.
