# Panbeh for iPhone and iPad

The iOS app is the same web app inside a WKWebView, built with [Capacitor](https://capacitorjs.com), like the Android
one. The code in `src/` serves both; `src/native.ts`, `src/gallery.ts` and `src/speech.ts` talk to the phone, with
`isIOS` where the two differ, and `ios/App/App/` holds the Swift code. It needs iOS or iPadOS 15.

## What stays away from Apple

Panbeh sends nothing to Apple itself, and closes the ways iOS would do it for us:

- **No push.** APNs passes every notification through Apple's servers, so the app doesn't register for it.
  Notifications are local: the app's own client sees the message and asks iOS to show it, on the device only.
- **Notifications say only «پیام تازه»** (New message) until the user picks more in Settings → اعلان‌ها → «محتوای اعلان».
  With more, the name and the text are still made on the device and never pass through a push service, and iOS hides the
  text on the lock screen until the phone is unlocked (its «Show Previews» setting). But iOS 27 reads every notification,
  local ones too: its log shows the title and the text going into Spotlight's index and to its notification intelligence.
  There's no API to keep an app out of that, and we can't see what the system does with it, so it's the user's choice.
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

The page is told to connect again when the app comes back or the network changes (`window.panbehKick`): connections that
died while it slept give no sign of it. If iOS ended the process that holds the page's databases, the page is loaded anew
(`src/storageLost.ts`).

## Sharing into Panbeh

`ios/App/Share` puts Panbeh in the share sheet for photos, videos, files, text and links. It has no login and no keys and
sends nothing: it copies what was shared into a folder that only it and the app can read (an app group), opens the app, and
the app asks for the chat and empties the folder. A shared photo may carry its location; the share sheet's Options can leave
it out.

## Building

You need Node 22 and Xcode (last built with 27.3).

```sh
npm ci && npm run build && npx cap sync ios
xcodebuild -project ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -packageAuthorizationProvider netrc build
```

Or open `ios/App/App.xcodeproj` in Xcode and press Run.
The app uses the system's typeface. For one of your own, put `Name-Regular.ttf`, `-Medium`, `-Bold` and `-Heavy` in `fonts/`
before the build; git ignores the folder, as most licences don't allow passing the files on.
Run `npm run build && npx cap sync ios` again after every change to the web code.
`-packageAuthorizationProvider netrc` keeps xcodebuild from waiting for Keychain access it doesn't need: the packages
are public. Before an upload to App Store Connect, answer its export compliance question: Panbeh has end-to-end encryption.

## Installing it on your own iPhone or iPad

There is no App Store or TestFlight version: everyone builds the app on a Mac and signs it with their own Apple ID. A free
one will do.

1. Run `npm ci && npm run build && npx cap sync ios`, then open `ios/App/App.xcodeproj` in Xcode.
2. In Xcode's settings, under Apple Accounts, sign in with your Apple ID.
3. In the App project's Build Settings, under User-Defined, change `PANBEH_BUNDLE_ID` to an identifier of your own, such as
   `com.yourname.panbeh`; the share extension and the folder it shares with the app are named after it. Leave `ir.panbeh.app`
   to the project: an identifier belongs to the first team that registers it. Then pick your team under Signing &
   Capabilities, for the App target and for Share. Don't commit any of it.
4. Connect the device, turn on Developer Mode on it (Settings → Privacy & Security), choose it in Xcode and press Run.
5. If iOS says the developer isn't trusted, trust your Apple ID under Settings → General → VPN & Device Management.

With a free Apple ID the app stops opening after 7 days; press Run again to renew it, or let `ios/renew.sh` do it (below).
Your chats stay. With a paid developer account it lasts a year. Signing tells Apple your Apple ID, the device's identifier
and the app's, nothing from inside the app.

### Renewing it by itself

`ios/renew.sh` builds, signs and installs the app without Xcode's window, and can do it again before the 7 days are over.
It's off until you turn it on. After steps 1 and 2 above, with Developer Mode on:

1. `ios/renew.sh --devices` lists your teams and the devices paired with the Mac.
2. Put your own values in `ios/renew.conf`, which git ignores:

   ```sh
   TEAM=ABCDE12345
   BUNDLE=com.yourname.panbeh
   DEVICES="00008150-000000000000001C 00008132-000000000000001C"
   ```
3. `ios/renew.sh` installs the app on them. After an update, run step 1 of the list above and this again.
4. `ios/renew.sh --agent-on` checks every hour and, when less than 3 days are left, signs and installs the same version
   again. `--agent-off` stops it and `--status` shows how long each device has.

For a renewal the Mac has to be on with its screen unlocked (Xcode can't read your Apple account otherwise), and the
device on the same Wi-Fi or a cable. It tries every hour and shows a notification on the Mac if less than 36 hours are left.

## Different from Android

- Not here: messages in the background, the system's call screen (CallKit),
  `matrix.to` links opening in the app, blocking screenshots, avatars in notifications.
- Back is a swipe from the edge the back arrow is on: right in Persian, left in English.
- Voice typing uses the WebAssembly engine, as on the web (see DESKTOP.md). It's GPL-3.0-or-later, whose terms and the App Store's
  are widely held to conflict: settle that before publishing there.
- Videos from the gallery are sent as 1080p H.264 MP4, also when sent as a file.
