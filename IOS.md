# Panbeh for iPhone and iPad

The iOS app is the same web app inside a WKWebView, built with [Capacitor](https://capacitorjs.com), like the Android
one. The code in `src/` serves both; `src/native.ts`, `src/gallery.ts` and `src/speech.ts` talk to the phone, with
`isIOS` where the two differ, and `ios/App/App/` holds the Swift code. It needs iOS or iPadOS 15.

## What stays away from Apple

Panbeh sends nothing to Apple itself, and closes the ways iOS would do it for us:

- **No push.** APNs passes every notification through Apple's servers, so the app doesn't register for it.
  Notifications are local: the app's own client sees the message and asks iOS to show it, on the device only.
- **Notifications say only «پیام تازه»** (New message) until the user picks more in Settings → اعلان‌ها → «محتوای اعلان».
- **No backup.** Everything the app stores (sessions, keys, the cache, saved files) is marked to stay out of iCloud and
  computer backups, as Android's `allowBackup="false"` does. After a new phone, sign in again and use the recovery key.
- **Keys** are in the Keychain as "this device only", so iCloud Keychain doesn't sync them.
- **Text:** Look Up, Translate and Writing Tools are off in the page, since they can send the text to Apple.
- **Login** opens in a private sheet that shares nothing with Safari. **Locations** open in Neshan or Google Maps, not
  Apple Maps. **Saved files** go to the app's folder or one the user picks, never by themselves to Photos.

What the app can't decide: the system's own keyboard and its dictation (Panbeh's voice typing runs on the device),
the system's location service, a folder in iCloud Drive if the user saves there, the share sheet, and, for a copy from the App Store or
TestFlight, that the Apple account has the app, plus crash reports if the user shares them with developers.

## Notifications and calls

iOS stops an app soon after it goes to the background, and only a push could wake it. Without one, messages and calls
arrive only while the app is open and for a short time after; the rest comes in when it's opened again. A call that has
started goes on in the background (the `audio` background mode).

## Building

You need Node 22 and Xcode (last built with 27.3).

```sh
npm ci && npm run build && npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -packageAuthorizationProvider netrc build
```

Or open `ios/App/App.xcodeproj` in Xcode and press Run. For a real device, pick your team under Signing & Capabilities.
Run `npm run build && npx cap sync ios` again after every change to the web code.
`-packageAuthorizationProvider netrc` keeps xcodebuild from waiting for Keychain access it doesn't need: the packages
are public. Before an upload to App Store Connect, answer its export compliance question: Panbeh has end-to-end encryption.

## Different from Android

- Not here: messages in the background, the system's call screen (CallKit), sharing into Panbeh from other apps,
  `matrix.to` links opening in the app, blocking screenshots, avatars in notifications.
- Back is a swipe from the edge the back arrow is on: right in Persian, left in English.
- Voice typing uses the WebAssembly engine, as on the web (see DESKTOP.md). It's GPL-3.0-or-later, whose terms and the App Store's
  are widely held to conflict: settle that before publishing there.
- Videos from the gallery are sent as 1080p H.264 MP4, also when sent as a file.
