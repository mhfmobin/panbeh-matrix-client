#!/bin/bash
# Installs Panbeh on your own iPhone and iPad, signed with your own Apple ID, and can keep it there: a free account's
# signature lasts 7 days, and this signs and installs the app again before that. The chats stay. See IOS.md.
#
#   ios/renew.sh             build what is in ios/ now and install it on your devices
#   ios/renew.sh --auto      sign and install the same version again where less than 3 days are left
#   ios/renew.sh --status    until when each device is good
#   ios/renew.sh --devices   your teams and paired devices, for renew.conf
#   ios/renew.sh --agent-on  run --auto every hour (launchd); --agent-off stops it
#
# Your settings are in ios/renew.conf and everything it makes is in ios/.renew/, both ignored by git.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
ROOT=$PWD
WORK="$ROOT/.renew" LABEL=ir.panbeh.renew
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PROFILES="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
APP="$WORK/dd/Build/Products/Release-iphoneos/App.app"
DUE=72 URGENT=36 FRESH=144 # hours left: renew below DUE, speak up below URGENT, no new signature needed above FRESH

log() { echo "$(date '+%F %T') $*"; }
notify() { osascript -e 'on run a' -e 'display notification (item 1 of a) with title "Panbeh"' -e 'end run' "$1" >/dev/null 2>&1; }
limit() { perl -e 'alarm shift; exec @ARGV' "$@"; } # seconds command...: nothing may hang forever
hours() { echo $(( (${1:-0} - $(date +%s)) / 3600 )); }
left() { hours "$(cat "$WORK/devices/$1" 2>/dev/null)"; }
expiry() { # of a profile, in seconds
  local x; x=$(security cms -D -i "$1" 2>/dev/null) || return
  date -juf '%Y-%m-%dT%H:%M:%SZ' "$(plutil -extract ExpirationDate raw - <<<"$x")" +%s
}
signed() { hours "$(expiry "$APP/embedded.mobileprovision")"; }
# the app's, or its share extension's
ours() { security cms -D -i "$1" 2>/dev/null | plutil -extract Entitlements.application-identifier raw - 2>/dev/null | grep -qxF -e "$TEAM.$BUNDLE" -e "$TEAM.$BUNDLE.share"; }
# With the screen locked Xcode can't read its Apple account from the Keychain
locked() { ioreg -n Root -d1 -a 2>/dev/null | tr -d ' \t\n' | grep -q '<key>CGSSessionScreenIsLocked</key><true/>'; }
open_on() { limit 60 xcrun devicectl device info processes --device "$1" 2>/dev/null | grep -q '/App\.app/App'; }
paired() { # "UDID name" of every iPhone and iPad paired with this Mac
  local f; f=$(mktemp)
  limit 60 xcrun devicectl list devices --json-output "$f" >/dev/null 2>&1
  python3 - "$f" <<'PY' 2>/dev/null
import json, sys
for d in json.load(open(sys.argv[1]))["result"]["devices"]:
    h = d.get("hardwareProperties", {})
    if h.get("reality") == "physical" and h.get("deviceType") in ("iPhone", "iPad"):
        print(h["udid"], h.get("marketingName", h["deviceType"]))
PY
  rm -f "$f"
}

# A new profile, so its full time, and the app signed with it. The old profiles come back if it fails.
build() {
  local f old="$WORK/old-profiles"
  rm -rf "$old"; mkdir -p "$old"
  for f in "$PROFILES"/*.mobileprovision; do ours "$f" && mv "$f" "$old/"; done
  if limit 1800 xcodebuild -project "$WORK/ios/App/App.xcodeproj" -scheme App -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath "$WORK/dd" -packageAuthorizationProvider netrc -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM" PANBEH_BUNDLE_ID="$BUNDLE" build > "$WORK/build.log" 2>&1; then
    log "signed until $(date -r "$(expiry "$APP/embedded.mobileprovision")" '+%F %H:%M')"
    return 0
  fi
  mv -n "$old"/* "$PROFILES/" 2>/dev/null
  rm -rf "$APP" # may be half built
  log "build failed: $(grep -m1 'error:' "$WORK/build.log" || echo "see $WORK/build.log")"
  return 1
}

# The version to install is a copy of ios/, so work going on in the repository never reaches your devices by itself.
# A version that doesn't build doesn't replace the one before.
take() {
  rm -rf "$WORK/previous"; [[ -d $WORK/ios ]] && mv "$WORK/ios" "$WORK/previous"
  mkdir -p "$WORK/ios" && cp -R App debug.xcconfig "$WORK/ios/" && ln -sfn ../../node_modules "$WORK/node_modules" && build && return 0
  rm -rf "$WORK/ios"; [[ -d $WORK/previous ]] && mv "$WORK/previous" "$WORK/ios"
  return 1
}

MODE=${1:-now}
case "$MODE" in
  now | --auto | --status | --agent-on) ;;
  --devices)
    echo "Teams of the Apple accounts in Xcode:"
    defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2>/dev/null | sed -nE 's/^ *(teamID|teamType) = "?([^";]*)"?;/  \2/p' | paste -d' ' - -
    echo "Paired devices:"; paired | sed 's/^/  /'
    exit 0 ;;
  --agent-off)
    launchctl bootout "gui/$UID/$LABEL" 2>/dev/null
    rm -f "$PLIST"; echo "automatic: off"; exit 0 ;;
  *) echo "unknown option $MODE (see the top of ios/renew.sh)"; exit 2 ;;
esac

TEAM="" BUNDLE="" DEVICES=""
# shellcheck source=/dev/null
[[ -f renew.conf ]] && source ./renew.conf
if [[ -z $TEAM || -z $BUNDLE || -z $DEVICES ]]; then
  cat <<'TXT'
Write your own values in ios/renew.conf (ios/renew.sh --devices lists your teams and devices):

TEAM=ABCDE12345
BUNDLE=com.yourname.panbeh
DEVICES="00008150-000000000000001C 00008132-000000000000001C"
TXT
  exit 2
fi
if [[ $BUNDLE == ir.panbeh.app ]]; then echo "BUNDLE: use an identifier of your own; ir.panbeh.app is the project's"; exit 2; fi
mkdir -p "$WORK/devices"

case "$MODE" in
  --status)
    for d in $DEVICES; do
      e=$(cat "$WORK/devices/$d" 2>/dev/null)
      [[ -n $e ]] && echo "$d: until $(date -r "$e" '+%F %H:%M') ($(hours "$e") h left)" || echo "$d: not installed yet"
    done
    [[ -f $PLIST ]] && echo "automatic: on" || echo "automatic: off"
    exit 0 ;;
  --agent-on)
    [[ -d $WORK/ios ]] || { echo "install it once first: ios/renew.sh"; exit 1; }
    mkdir -p "${PLIST%/*}"
    cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$LABEL</string>
	<key>ProgramArguments</key>
	<array><string>/bin/bash</string><string>$ROOT/renew.sh</string><string>--auto</string></array>
	<key>StartInterval</key><integer>3600</integer>
	<key>ProcessType</key><string>Background</string>
	<key>StandardOutPath</key><string>$WORK/renew.log</string>
	<key>StandardErrorPath</key><string>$WORK/renew.log</string>
</dict>
</plist>
XML
    launchctl bootout "gui/$UID/$LABEL" 2>/dev/null
    launchctl bootstrap "gui/$UID" "$PLIST" && echo "automatic: on (log: ios/.renew/renew.log)"
    exit ;;
esac

due=""
for d in $DEVICES; do [[ $MODE == now || ( -f $WORK/devices/$d && $(left "$d") -lt $DUE ) ]] && due="$due $d"; done
[[ -z $due ]] && exit 0
if [[ -f $WORK/lock ]] && kill -0 "$(cat "$WORK/lock")" 2>/dev/null; then log "another run is active"; exit 1; fi
echo $$ > "$WORK/lock"; trap 'rm -f "$WORK/lock"' EXIT

if [[ $MODE == now ]]; then
  [[ -f App/App/public/index.html ]] || { echo "build the web app first: npm run build && npx cap sync ios"; exit 1; }
  take || exit 1
fi
names=$(paired) rc=0
for d in $due; do
  name=$(sed -n "s/^$d //p" <<<"$names"); name=${name:-$d}
  if ! limit 60 xcrun devicectl device info apps --device "$d" >/dev/null 2>&1; then why="not reachable"
  elif [[ $MODE == --auto && $(left "$d") -ge $URGENT ]] && open_on "$d"; then why="Panbeh is open there"
  elif [[ $(signed) -lt $FRESH ]] && locked; then why="the Mac's screen is locked"
  elif [[ $(signed) -lt $FRESH ]] && ! build; then why="no new signature"
  elif ! limit 300 xcrun devicectl device install app --device "$d" "$APP" > "$WORK/install.log" 2>&1; then
    why="install failed: $(grep -m1 -i error "$WORK/install.log")"
  else
    expiry "$APP/embedded.mobileprovision" > "$WORK/devices/$d"
    log "$name: installed, until $(date -r "$(cat "$WORK/devices/$d")" '+%F %H:%M')"
    continue
  fi
  rc=1; log "$name: $why"
  # speaks up only when the app is about to stop opening, once a day
  if [[ $MODE == --auto && $(left "$d") -lt $URGENT && -z $(find "$WORK/told-$d" -mtime -1 2>/dev/null) ]]; then
    touch "$WORK/told-$d"
    notify "Couldn't renew Panbeh on $name. Put it on this Mac's Wi-Fi and unlock the Mac; if that doesn't help, check your Apple account in Xcode."
  fi
done
exit $rc
