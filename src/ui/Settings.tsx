import { LANGS, LOCALE, lang, rtl, setLang, t } from "../i18n.ts";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { ClientEvent, PushRuleActionName, PushRuleKind, RuleId, TweakName, type PushRuleAction } from "matrix-js-sdk";
import { CryptoEvent, type DeviceVerificationStatus } from "matrix-js-sdk/lib/crypto-api/index.js";
import { accountManageUrl, addAccount, client, sessions, switchAccount, deleteDevices, deviceManageUrl, isOAuth, logout, NeedsPassword, quickReaction, readyCrypto, recoveryState, setBlocked, setMyAvatar, setQuickReaction, setShareLastSeen, applyIsolation, setupRecovery, unlock, withPassword, type Quick } from "../matrix.ts";
import { useTick } from "../hooks.ts";
import { Icon, type IconName } from "../icons.tsx";
import { copyText, toast, Avatar, errText, formatSize, me, Select } from "./common.tsx";
import { Bar, FramePage, FrameStack, Item, Row as FrameRow, Scroll, useMenu, type FrameNav } from "./InfoFrame.tsx";
import { useDismiss } from "./useDismiss.ts";
import { CACHE_MB_DEFAULT, cacheClear, cacheSize, cacheTrim } from "../mediaCache.ts";
import { dropIndex, indexLoaded } from "../searchIndex.ts";
import { keepLoaded } from "../chatCache.ts";
import { dropChatCache } from "../chatStore.ts";
import { LockSettings } from "./Lock.tsx";
import { lockConf } from "../lock.ts";
import { clock, DL_STEPS, dlOn, dlStep, devicePlatform, mergeAutoDl, num, setDlKind, stamp, textScale, TEXT_SIZE, viewChain, type AutoDl, type DlKind } from "../logic.ts";
import { decryptKeyFile, encryptKeyFile } from "../keyfile.ts";
import { showVerification } from "./Verify.tsx";
import { appVersion, canUpdate, checkUpdate, downloadUpdate, getAutostart, getAutoUpdate, installUpdate, isDesktop, setAutostart, setAutoUpdate, useUpdate, type Update } from "../desktop.ts";
import { isBazaar, isIOS, isNative, nativeCancelAll, nativeStatus, openNotifySettings, requestBatteryExemption, requestFullScreen, requestNotifyPermission, saveFile, setBackgroundInterval, setBackgroundService, sysFontScale } from "../native.ts";
import { alertDialog, choiceDialog, confirmDialog, editAvatar } from "./dialog.tsx";
import { LinkSheet } from "./LinkSheet.tsx";
import { openScanner } from "./ScanLink.tsx";
import { EmojiManager, PackPage, type PackRef } from "./Packs.tsx";
import { EmojiPanel, ReactionKey } from "./Emoji.tsx";
import { pickerAt } from "./Message.tsx";
import { matrixToLink } from "../uri.ts";
import NOTES from "../releaseNotes.json";
import { hasCard, showsCard } from "../releaseCard.ts";
import { showReleaseCard } from "./ReleaseCard.tsx";
import { prefsChanged, type SpaceLayout } from "../layoutPref.ts";
import { AUTO_MAX_MINUTES, ensureVoiceTextPack } from "./VoiceText.tsx";
import { autoVoiceTextChanged } from "../voiceTextStore.ts";
import { cancelEmojiPack, deleteEmojiPack, downloadEmojiPack, emojiPackPercent, emojiPackStatus, emojiPackSupported, watchEmojiPack, type EmojiPack } from "../emojiPack.ts";
import { cancelSpeechDownload, deleteSpeechPack, downloadSpeech, packOf, speechDownloadPercent, speechStatus, watchSpeechDownload, type SpeechPack, type SpeechStatus } from "../speech.ts";

type Prefs = { theme: "system" | "light" | "dark"; accent: string; wallpaper: string; notify: boolean; notifyDMs: boolean; notifyGroups: boolean; notifyPreview: "all" | "name" | "none"; previews: boolean; previewsEncrypted: boolean; shareLastSeen: boolean; strictDevices: boolean; searchIndex: boolean; keepChats: boolean; dev: boolean; legacyCalls: boolean; enterSends: boolean; askSave: boolean; voiceTextAuto: boolean;
  camQuality: "360" | "540" | "720" | "1080"; screenQuality: "720" | "1080" | "1080hi"; audioQuality: "low" | "normal" | "high";
  lowData: "off" | "auto" | "on";
  cacheMB: number; autoDl: AutoDl;
  recordMode: "voice" | "video"; noteQuality: "384" | "480" | "640"; textSize: number; spaceLayout: SpaceLayout }; // the mic button records voice or round video; video message size (px) // media kept on the device (mediaCache.ts reads it from localStorage too) // calls: everyone's video at its lowest layer (auto = while our connection is poor)
const ACCENTS = ["#007ded", "#8774e1", "#40a7a0", "#e5864a", "#e0578b", "#4fae4e"];
const WALLPAPERS = { doodle: t("set.wpDoodle"), gradient: t("set.wpGradient"), plain: t("set.wpPlain") };
const THEMES = { system: t("set.themeSystem"), light: t("set.themeLight"), dark: t("set.themeDark") };
/** "1080p": a resolution, so no thousands separator. */
const res = (n: number) => n.toLocaleString(LOCALE, { useGrouping: false }) + "p";
const CAM_Q: [Prefs["camQuality"], string][] = [["360", res(360)], ["540", res(540)], ["720", res(720)], ["1080", res(1080)]];
const SCREEN_Q: [Prefs["screenQuality"], string][] = [["720", t("set.fps", { res: res(720), fps: 15 })], ["1080", t("set.fps", { res: res(1080), fps: 15 })], ["1080hi", t("set.fps", { res: res(1080), fps: 30 })]];
const NOTE_Q: [Prefs["noteQuality"], string][] = [["384", res(384)], ["480", res(480)], ["640", res(640)]];
const AUDIO_Q: [Prefs["audioQuality"], string][] = [["low", t("set.qLow")], ["normal", t("set.qNormal")], ["high", t("set.qHigh")]];
const CACHE_MB: [number, string][] = [[250, formatSize(250 << 20)], [500, formatSize(500 << 20)], [1024, formatSize(1 << 30)], [2048, formatSize(2 * 2 ** 30)], [5120, formatSize(5 * 2 ** 30)]];
const LOW_DATA: [Prefs["lowData"], string][] = [["off", t("common.off")], ["auto", t("set.lowDataAuto")], ["on", t("packs.tintAlways")]];

// the Android app defaults to notifying: it asks for permission on first start. The desktop app needs no permission.
// iOS: a notification says only "New message" until the user wants more: the system reads even a local one's text, for its
// search and its own intelligence, and an app can't opt out (IOS.md).
export const loadPrefs = (): Prefs => migrate({ theme: "system", accent: ACCENTS[0], wallpaper: "doodle", notify: isNative || isDesktop, notifyDMs: true, notifyGroups: true, notifyPreview: isIOS ? "none" : "all", previews: true, previewsEncrypted: false, shareLastSeen: true, strictDevices: false, searchIndex: true, keepChats: true, dev: false, legacyCalls: false, enterSends: true, askSave: false, voiceTextAuto: false, camQuality: "720", screenQuality: "1080hi", audioQuality: "high", lowData: "off", cacheMB: CACHE_MB_DEFAULT, recordMode: "voice", noteQuality: "640", textSize: TEXT_SIZE.base, spaceLayout: "rail", ...JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}") });
const migrate = (p: Prefs): Prefs => ({ ...p, autoDl: mergeAutoDl(p.autoDl), // nested: kinds added later get their defaults
  accent: p.accent === "#3390ec" ? ACCENTS[0] : p.accent }); // the old default blue

/** Enter (or Ctrl/⌘+Enter when Enter is set to a new line) sends. */
export const isSendKey = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; nativeEvent: { isComposing: boolean } }) =>
  e.key === "Enter" && !e.nativeEvent.isComposing && (loadPrefs().enterSends ? !e.shiftKey : e.ctrlKey || e.metaKey);

/** Answering legacy m.call.* calls: developer options only. */
export const legacyCallsOn = () => { const p = loadPrefs(); return p.dev && p.legacyCalls; };

let look = ""; // the colours last applied
export function applyPrefs(p = loadPrefs()) {
  const root = document.documentElement, next = [p.theme, p.accent, p.wallpaper].join();
  if (look && look !== next) { // colours fade between themes instead of snapping
    root.classList.add("theme-switching");
    setTimeout(() => root.classList.remove("theme-switching"), 350);
  }
  look = next;
  const scale = String(textScale(p.textSize, sysFontScale()));
  if (root.style.getPropertyValue("--text-scale") !== scale) {
    dispatchEvent(new Event("panbeh-textsize")); // first: the timeline notes its place before the rows resize
    root.style.setProperty("--text-scale", scale);
  }
  if (p.theme === "system") delete root.dataset.theme; else root.dataset.theme = p.theme;
  root.dataset.wallpaper = p.wallpaper;
  root.style.setProperty("--accent", p.accent);
  // status-bar icons follow the app's theme, not just the phone's
  if (isNative) SystemBars.setStyle({ style: { system: SystemBarsStyle.Default, light: SystemBarsStyle.Light, dark: SystemBarsStyle.Dark }[p.theme] }).catch(() => {});
}

const NETS = ["mobile", "wifi"] as const, KINDS: DlKind[] = ["photos", "videos", "files", "gifs", "voice"];
export type View = "main" | "chats" | "notify" | "privacy" | "data" | "offline" | "account" | "app"
  | "devices" | "password" | "keys" | "blocked" | "deactivate" | "link" | "lock" | "emoji"
  | `pack:${string}` | "language" | "devices-main" | "link-main" | "autodl" | `autodl-${typeof NETS[number]}` | `autodl-${typeof NETS[number]}-${DlKind}`;
/** Opens Settings from anywhere (main.tsx owns it). */
export let openSettings = (_v: View) => {};
export const setSettingsOpener = (f: (v: View) => void) => { openSettings = f; };
/** Where a page's back goes; the rest go to the main page. `devices-main` and `link-main` are the same pages opened from the main page, so back returns there. */
const PARENT: Partial<Record<View, View>> = { lock: "privacy", blocked: "privacy", keys: "privacy", devices: "privacy", autodl: "data", emoji: "chats", link: "account", password: "account", deactivate: "account",
  ...Object.fromEntries(NETS.flatMap((n) => [[`autodl-${n}`, "data"], ...KINDS.map((k) => [`autodl-${n}-${k}`, `autodl-${n}`])])) };

/** A pack page's view: `pack:me-emoticon`, `pack:me-sticker` or `pack:<roomId>|<stateKey>`. */
const packView = (r: PackRef): View => "mine" in r ? `pack:me-${r.mine}` : `pack:${r.roomId}|${r.stateKey}`;
const packRefOf = (v: View): PackRef => {
  const k = v.slice(5);
  if (k.startsWith("me-")) return { mine: k.slice(3) as "emoticon" | "sticker" };
  const i = k.indexOf("|");
  return { roomId: k.slice(0, i), stateKey: k.slice(i + 1) };
};

/** A row that opens another page of settings. */
const Row = ({ icon, label, hint, onClick }: { icon: IconName; label: string; hint?: string; onClick: () => void }) => <FrameRow icon={icon} title={label} sub={hint} onClick={onClick} />;

/** A row whose current value shows as accent text at the end; the whole row is the button. */
export const ValueRow = ({ icon, title, sub, value, onClick }: { icon?: IconName; title: ReactNode; sub?: ReactNode; value: ReactNode; onClick: (e: React.MouseEvent) => void }) =>
  <FrameRow icon={icon} title={title} sub={sub} onClick={onClick} end={<em>{value}</em>} />;

/** A choice row: the value as accent text at the end. The row is one control (the Select's button, stretched over it), so tapping anywhere,
 *  or Enter/Space on it, opens the popup. */
export function SelectRow<T extends string | number>({ icon, title, sub, value, options, onChange, disabled }:
  { icon?: IconName; title: string; sub?: ReactNode; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className={"ti-row st-pick" + (disabled ? " off" : "")}>
      {icon && <Icon name={icon} size={22} />}<span><b>{title}</b>{sub && <small>{sub}</small>}</span>
      <Select plain label={title} value={value} options={options} onChange={onChange} disabled={disabled} />
    </div>
  );
}

/** A switch row: today's `label` (tapping the text toggles), card style. */
export const SwitchRow = ({ icon, title, sub, checked, disabled, onChange }:
  { icon?: IconName; title: ReactNode; sub?: ReactNode; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) => (
  <label className={"ti-row st-switch" + (disabled ? " off" : "")}>
    {icon && <Icon name={icon} size={22} />}<span><b>{title}</b>{sub && <small>{sub}</small>}</span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
  </label>
);

const VERSION = import.meta.env.VITE_APP_VERSION ?? "dev";

// ---------- release notes (src/releaseNotes.json, by version) ----------
const ALL_NOTES = NOTES as Record<string, Record<string, string[]>>;
const BARE = VERSION.replace(/^v/, "");
const notes: string[] | undefined = ALL_NOTES[BARE]?.[lang];
const NOTES_SEEN = "panbeh.notesSeen";
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
/** The notes of every version after `seen` up to this one, newest first; just this one's with nothing to compare. */
const showNotes = (seen = "") => {
  const vs = seen ? Object.keys(ALL_NOTES).filter((v) => newer(v, seen) && !newer(v, BARE) && ALL_NOTES[v][lang]).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [BARE];
  if (notes) alertDialog(t("notes.title", { v: ver(BARE) }), { body: vs.map((v) => <section key={v} className="notes">
    <h2>{t("notes.title", { v: ver(v) })}</h2>
    <ul dir="auto">{ALL_NOTES[v][lang].map((n, i) => <li key={i}>{n}</li>)}</ul>
  </section>) });
};
/** A new install has nothing to compare with: its version's notes count as read (except exactly 1.0.0, whose card greets new installs too). */
export const skipNotes = () => { if (hasCard(VERSION)) return; try { localStorage.setItem(NOTES_SEEN, VERSION); } catch { /* no storage */ } };
/** After an update, once: what's new in every version since the last one opened. */
export function notesAfterUpdate() {
  let seen;
  try {
    seen = localStorage.getItem(NOTES_SEEN);
    if ((!notes && !showsCard(VERSION, seen)) || seen === VERSION) return;
    localStorage.setItem(NOTES_SEEN, VERSION);
  } catch { return; } // no storage: they'd show on every start
  if (showsCard(VERSION, seen)) showReleaseCard(); // crossing into 1.x: its own card, once, instead of the long list
  else showNotes(seen?.replace(/^v/, ""));
}

export function Settings({ start = "main", security, onClose, onSecurityChange }: { start?: View; security: string; onClose: () => void; onSecurityChange: () => void }) {
  const [prefs, setPrefs] = useState(loadPrefs);
  const set = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    localStorage.setItem("panbeh.prefs", JSON.stringify(next));
    applyPrefs(next);
    prefsChanged();
  };
  const [quick, setQuick] = useState(quickReaction); // synced (account data), not a pref
  const [quickPick, setQuickPick] = useState<DOMRect | null>(null); // the row that opened the picker
  const saveQuick = (q: Quick) => {
    setQuick(q);
    setQuickReaction(q).catch((e) => { setQuick(quickReaction()); void alertDialog(errText(e)); });
  };

  const [view, setView] = useState<View>(start);
  const u = useUpdate();
  const profile = useProfile();
  const [menu, menuUi] = useMenu();
  const [closing, close] = useDismiss(onClose, 300);
  const chain = viewChain(view, view.startsWith("pack:") ? { ...PARENT, [view]: "emoji" } : PARENT, "main");
  const settled = useRef(chain.slice(1, -1)); // opened deep: the pages under the top one are already in place, not sliding in
  settled.current = settled.current.filter((v) => chain.includes(v)); // a page that has left the stack slides in again next time
  useTick(client, [ClientEvent.AccountData]); // the blocked count
  // what the offline packs page has here: voice typing's packs (and the emoji one), or only the Emojis pack
  const [offline, setOffline] = useState<"speech" | "emoji" | null>(null);
  useEffect(() => { speechStatus().then((s) => setOffline(s ? "speech" : emojiPackSupported() ? "emoji" : null)); }, []);
  const [devCount, setDevCount] = useState<number | null>(null);
  useEffect(() => { if (view === "privacy") client.getDevices().then((r) => setDevCount(r.devices.length), () => {}); }, [view]); // every return to Privacy (e.g. after signing a device out)
  // one page of the stack; `back` is the page's own (slide out, then its parent; the main page closes everything)
  const render = (v: View, back: () => void): ReactNode => {
    const nav: FrameNav = { back };
    const page = (title: string, body: ReactNode, o?: { end?: ReactNode; back?: () => void }) => <SubPage nav={o?.back ? { ...nav, back: o.back } : nav} title={title} end={o?.end}>{body}</SubPage>;
    if (v.startsWith("autodl")) {
      const [, n = "mobile", kind] = v.split("-") as [string, keyof AutoDl | undefined, DlKind | undefined];
      return kind ? page(DL_NAMES[kind], <DlKindPage prefs={prefs} set={set} net={n} kind={kind} />)
        : page(t(`dl.net.${n}`), <DlNetPage prefs={prefs} set={set} net={n} go={setView} />);
    }
    if (v === "language") return page(t("settings.language"), <Card>{LANGS.map(([l, own]) => (
      <label key={l} className="ti-row st-radio">
        <input type="radio" name="lang" checked={l === lang} onChange={() => l !== lang && setLang(l)} />
        <span><b>{own}</b><small>{t(`lang.${l}`)}</small></span>
      </label>))}</Card>);
    if (v === "emoji") return page(t("packs.manager"), <EmojiManager open={(r) => setView(packView(r))} />);
    if (v.startsWith("pack:")) return <PackPage pack={packRefOf(v)} nav={nav} />;
    if (v === "devices" || v === "devices-main") return page(t("set.devices"), <Devices />);
    if (v === "password") return page(t("set.changePassword"), isOAuth() ? <AccountPage action="org.matrix.profile" /> : <ChangePassword />);
    if (v === "link" || v === "link-main") return page(t("set.myLink"), <LinkSheet who={{ id: me(), name: profile.profile.displayname || me(), sub: me(), mxc: profile.profile.avatar_url }} link={matrixToLink(me())}
      onScan={() => openScanner((id, space) => { location.hash = space ? "" : id; close(); })} />);
    if (v === "lock") return <LockSettings onClose={back} frame={(title, body, o) => page(title, body, o)} />;
    if (v === "keys") return page(t("set.keys"), <Keys />);
    if (v === "blocked") return page(t("set.blocked"), <Blocked />);
    if (v === "deactivate") return page(t("set.deactivate"), isOAuth() ? <AccountPage action="org.matrix.account_deactivate" /> : <Deactivate />);

    if (v === "chats") return page(t("set.chats"), <>
      <Card title={t("set.listLayout")} hint={t("set.listLayoutHint")}>
        <div className="st-themes" role="radiogroup" aria-label={t("set.listLayout")}>
          {(["rail", "tabs"] as const).map((k) => (
            <button key={k} role="radio" aria-checked={prefs.spaceLayout === k} className={"st-th" + (prefs.spaceLayout === k ? " on" : "")} onClick={() => set({ spaceLayout: k })}>
              <span className={"pv lay " + k} aria-hidden>
                {k === "rail" && <i className="lay-rail"><b /><b /><b /><b /></i>}
                <i className="lay-list"><s>{Array.from({ length: k === "rail" ? 3 : 6 }, (_, i) => <em key={i} />)}</s><u /><u /><u /><u /></i>
              </span>
              {k === "rail" ? t("set.layoutRail") : t("set.layoutTabs")}
            </button>
          ))}
        </div>
      </Card>
      <Card title={t("set.appearance")} pad>
        <TextSize value={prefs.textSize} onChange={(v) => set({ textSize: v })} />
      </Card>
      <Card>
        <div className="st-themes" role="radiogroup" aria-label={t("set.appearance")}>
          {(Object.keys(THEMES) as Prefs["theme"][]).map((k) => (
            <button key={k} role="radio" aria-checked={prefs.theme === k} className={"st-th" + (prefs.theme === k ? " on" : "")} onClick={() => set({ theme: k })}>
              <span className="pv" aria-hidden>
                {k === "system" ? <><i className="h l"><u /><u /><u /></i><i className="h d half"><u /><u /><u /></i></>
                  : <i className={"h " + (k === "light" ? "l" : "d")}><u /><u /><u /></i>}
              </span>
              {THEMES[k]}
            </button>
          ))}
        </div>
        <div className="swatches" role="radiogroup" aria-label={t("set.accent")}>
          {ACCENTS.map((a) => (
            <button key={a} role="radio" aria-checked={prefs.accent === a} aria-label={a} className={prefs.accent === a ? "on" : ""} style={{ background: a }} onClick={() => set({ accent: a })} />
          ))}
        </div>
        <div className="wallpapers st-wp">
          {Object.entries(WALLPAPERS).map(([w, label]) => (
            <button key={w} data-wallpaper={w} className={"wallpaper-thumb" + (prefs.wallpaper === w ? " on" : "")} onClick={() => set({ wallpaper: w })}>
              <span>{label}</span>
            </button>
          ))}
        </div>
      </Card>
      <Card title={t("chats")}>
        <SwitchRow title={t("set.previews")} sub={t("set.previewsHint")} checked={prefs.previews} onChange={(on) => set({ previews: on })} />
        <SwitchRow title={t("set.previewsEncrypted")} sub={t("set.previewsEncryptedHint")} disabled={!prefs.previews} checked={prefs.previews && prefs.previewsEncrypted} onChange={(on) => set({ previewsEncrypted: on })} />
        <SwitchRow title={t("set.enterSends")} sub={t("set.enterSendsHint")} checked={prefs.enterSends} onChange={(on) => set({ enterSends: on })} />
        {isNative && <SwitchRow title={t("set.askSave")} sub={t(isIOS ? "set.askSaveHintIos" : "set.askSaveHint")} checked={prefs.askSave} onChange={(on) => set({ askSave: on })} />}
        <SwitchRow title={t("set.quickReact")} sub={t("set.quickReactHint")} checked={!quick.off} onChange={(on) => saveQuick({ ...quick, off: !on })} />
        {!quick.off && <ValueRow title={t("set.quickReactEmoji")} value={<span className="quick-emoji"><ReactionKey k={quick.key} /></span>} onClick={(e) => setQuickPick(e.currentTarget.getBoundingClientRect())} />}
      </Card>
      {quickPick && createPortal(
        <div className="react-picker over-sheet" style={pickerAt(quickPick)}>
          <EmojiPanel onEmoji={(k, custom) => { saveQuick(custom ? { key: custom.img.url, shortcode: k } : { key: k }); setQuickPick(null); }} onClose={() => setQuickPick(null)} />
        </div>,
        document.body)}
      {offline === "speech" && <Card title={t("voiceText.card")}>
        <SwitchRow title={t("set.voiceTextAuto")} sub={t("set.voiceTextAutoHint", { min: AUTO_MAX_MINUTES })} checked={prefs.voiceTextAuto} onChange={async (on) => {
          if (on && !await ensureVoiceTextPack()) return; // by itself it never asks: the pack comes now
          set({ voiceTextAuto: on });
          autoVoiceTextChanged();
        }} />
      </Card>}
      <Card title={t("packs.both")}>
        <Row icon="smile" label={t("packs.both")} hint={t("set.emojiHint")} onClick={() => setView("emoji")} />
      </Card>
    </>);

    if (v === "notify") return page(t("notify.title"), <>
      <Notifications prefs={prefs} set={set} />
      <PushRules />
    </>);

    if (v === "privacy") return page(t("set.privacy"), <>
      <Card title={t("set.security")}>
        <ValueRow icon="lock" title={t("lock.title")} value={lockConf() ? t("mute.on") : t("common.off")} onClick={() => setView("lock")} />
        <ValueRow icon="hand" title={t("set.blocked")} value={num(client.getIgnoredUsers().length)} onClick={() => setView("blocked")} />
        <Row icon="file" label={t("set.keys")} onClick={() => setView("keys")} />
        <ValueRow icon="screen" title={t("set.devices")} value={devCount === null ? "" : num(devCount)} onClick={() => setView("devices")} />
      </Card>
      <Card title={t("set.privacyH")}>
        <SwitchRow title={t("set.lastSeen")} sub={t("set.lastSeenHint")} checked={prefs.shareLastSeen} onChange={(on) => { set({ shareLastSeen: on }); void setShareLastSeen(on); }} />
        <SwitchRow title={t("set.keepChats")} sub={t("set.keepChatsHint")} checked={prefs.keepChats} onChange={(on) => { set({ keepChats: on }); if (on) keepLoaded(); else void dropChatCache(me()); }} />
        <SwitchRow title={t("set.searchIndex")} sub={t("set.searchIndexHint")} checked={prefs.searchIndex} onChange={(on) => { set({ searchIndex: on }); if (on) indexLoaded(); else void dropIndex(); }} />
      </Card>
      <Encryption onChange={onSecurityChange}>
        <SwitchRow title={t("set.signedOnly")} sub={t("set.signedOnlyHint")} checked={prefs.strictDevices} onChange={async (on) => {
          if (on) { // the SDK refuses to encrypt from an unverified device in this mode
            const mine = await client.getCrypto()?.getDeviceVerificationStatus(me(), client.getDeviceId()!);
            if (!mine?.signedByOwner) return void alertDialog(t("set.signedOnlyVerifyFirst"));
            if (!await confirmDialog(t("set.signedOnlyOnQ"), { ok: t("common.on") })) return;
          }
          set({ strictDevices: on });
          applyIsolation(on);
          if (on) void dropChatCache(me()).then(keepLoaded); // what this mode hides mustn't show from there
        }} />
      </Encryption>
    </>);

    if (v === "data") return page(t("set.data"), <>
      <Card title={t("set.storage")} hint={t("set.cacheHint")}><Storage prefs={prefs} set={set} /></Card>
      <Card title={t("dl.card")}>
        {NETS.map((n) => <Row key={n} icon={n === "mobile" ? "phone" : "globe"} label={t(`dl.net.${n}`)} hint={dlSummary(prefs.autoDl[n])} onClick={() => setView(`autodl-${n}`)} />)}
      </Card>
      <Card title={t("set.quality")} hint={t("set.qualityHint")}>
        <SelectRow title={t("set.camQ")} value={prefs.camQuality} options={CAM_Q} onChange={(v) => set({ camQuality: v })} />
        {!isNative && <SelectRow title={t("call.share")} value={prefs.screenQuality} options={SCREEN_Q} onChange={(v) => set({ screenQuality: v })} />}
        <SelectRow title={t("voice.videoMessage")} value={prefs.noteQuality} options={NOTE_Q} onChange={(v) => set({ noteQuality: v })} />
        <SelectRow title={t("set.audioQ")} value={prefs.audioQuality} options={AUDIO_Q} onChange={(v) => set({ audioQuality: v })} />
      </Card>
      <Card title={t("calls.title")} hint={t("set.lowDataHint")}>
        <SelectRow title={t("set.lowData")} value={prefs.lowData} options={LOW_DATA} onChange={(v) => set({ lowData: v })} />
      </Card>
    </>);

    if (v === "offline") return page(t("offline.title"), <OfflinePacks />);

    if (v === "account") return <AccountView nav={nav} profile={profile} go={setView} />;

    if (v === "app") return page(t("set.app"), <>
      {(isDesktop || canUpdate || notes) && <Card>
        {isDesktop && <Autostart />}
        {canUpdate && <Updates />}
        {notes && <Row icon="info" label={t("notes.row")} onClick={() => showNotes()} />}
      </Card>}
      {!canUpdate && <p className="ti-note">{t("app.name")} <span dir="ltr">{VERSION}</span></p>}
      <Card title={t("set.dev")}>
        <SwitchRow title={t("set.dev")} sub={t("set.devHint")} checked={prefs.dev} onChange={(on) => set({ dev: on })} />
        {prefs.dev && <SwitchRow title={t("set.legacyCalls")} sub={t("set.legacyCallsHint")} checked={prefs.legacyCalls} onChange={(on) => set({ legacyCalls: on })} />}
      </Card>
    </>);

    return <MainPage nav={nav} profile={profile} menu={menu} go={setView} offline={offline} hint={{ chats: t("set.chatsHint", { theme: THEMES[prefs.theme] }), notify: prefs.notify ? t("mute.on") : t("common.off"),
      privacy: security === "unlock" ? t("set.unverified") : security === "setup" ? t("set.noRecovery") : t("set.privacyHint"),
      app: u.status === "available" || u.status === "ready" || u.status === "downloading" ? t("update.newIs", { v: ver(u.version) }) : t("app.name") + " " + ver(VERSION.replace(/^v/, "")) }} />;
  };
  return (
    <>
    {createPortal(<div className={"st-backdrop" + (closing ? " closing" : "")} onClick={async () => { if (!unsavedName || await unsavedName()) close(); }} />, document.body)}
    <FrameStack closing={closing} className="st">
      {chain.map((v, i) => (
        <FramePage key={v} top={i === chain.length - 1} first={i === 0} still={settled.current.includes(v)} onBack={i === 0 ? close : () => setView(v.startsWith("pack:") ? "emoji" : PARENT[v] ?? "main")}>
          {(back) => render(v, back)}
        </FramePage>
      ))}
      {menuUi}
    </FrameStack>
    </>
  );
}

/** Text size: a slider (sizes grow toward the page's end) over a live preview — a chat-list row above the real bubbles on the wallpaper.
 *  The slider comes first: the preview grows under it, not under the finger. */
function TextSize({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const v = Math.round(textScale(value) * TEXT_SIZE.base); // what's stored may be junk
  const shown = v === TEXT_SIZE.base ? t("set.textSizeDefault", { n: num(v) }) : num(v);
  const time = clock(Date.now());
  const bubble = (mine: boolean, text: string) => (
    <div className={`msg ${mine ? "mine" : "theirs"} first last`}><div className="msg-col"><div className="bubble" dir="auto">
      <p className="msg-text" dir={rtl ? "rtl" : "ltr"}>{text}</p>
      <span className="msg-meta" dir={rtl ? "rtl" : "ltr"}><span>{time}</span>{mine && <span className="tick read"><Icon name="checks" size={15} /></span>}</span>
    </div></div></div>
  );
  return <>
    <label className="text-size">
      <span>{t("set.textSize")}<b>{shown}</b></span>
      <span className="text-size-row">
        <span className="a-small" aria-hidden>A</span>
        <input type="range" min={TEXT_SIZE.min} max={TEXT_SIZE.max} step={1} value={v} aria-valuetext={shown}
          style={{ "--p": ((v - TEXT_SIZE.min) / (TEXT_SIZE.max - TEXT_SIZE.min)) * 100 + "%" } as CSSProperties}
          onChange={(e) => {
            const el = e.currentTarget, at = el.getBoundingClientRect().top;
            onChange(+el.value); // the whole app resizes at once (applyPrefs), this page's headings above too
            const sheet = el.closest(".ti-scroll");
            if (sheet) sheet.scrollTop += el.getBoundingClientRect().top - at; // keep the slider under the finger
          }} />
        <span className="a-big" aria-hidden>A</span>
      </span>
    </label>
    <div className="text-size-preview wallpaper" aria-hidden inert>
      <div className="room-item">
        <Avatar name={t("set.textSizeName")} id="@preview" size={50} />
        <div className="room-item-body">
          <div className="room-item-top"><span className="room-name">{t("set.textSizeName")}</span>
            <span className="room-time"><span className="tick read"><Icon name="checks" size={15} /></span>{time}</span></div>
          <div className="room-item-bottom"><span className="room-preview">{t("common.you")}: {t("set.textSizeMine")}</span></div>
        </div>
      </div>
      {bubble(false, t("set.textSizeTheirs"))}
      {bubble(true, t("set.textSizeMine"))}
    </div>
  </>;
}

function Notifications(props: { prefs: Prefs; set: (p: Partial<Prefs>) => void }) {
  return isNative ? <AppNotifications {...props} /> : <WebNotifications {...props} />;
}

/** "Chats": which chats notify and what the notification shows; only while notifications are on. */
const KindCard = ({ prefs, set }: { prefs: Prefs; set: (p: Partial<Prefs>) => void }) => (
  <Card title={t("chats")}>
    <SwitchRow icon="user" title={t("set.dms")} checked={prefs.notifyDMs} onChange={(on) => set({ notifyDMs: on })} />
    <SwitchRow icon="group" title={t("folder.groups")} sub={t("set.groupsHint")} checked={prefs.notifyGroups} onChange={(on) => set({ notifyGroups: on })} />
    <SelectRow title={t("set.notifyContent")} sub={isIOS && t("set.notifyIosHint")} value={prefs.notifyPreview} options={PREVIEWS} onChange={(v) => set({ notifyPreview: v })} />
  </Card>
);
const PREVIEWS: [Prefs["notifyPreview"], string][] = [["all", t("set.pvAll")], ["name", t("set.pvName")], ["none", t("set.pvNone")]];

/** Background check modes: minutes between checks, 0 = real-time. */
const INTERVALS: [number, string][] = [[0, t("set.realtime")], ...[1, 2, 5, 10, 15, 30].map((m): [number, string] => [m, t("set.everyMin", { count: m })]), [60, t("set.everyHour")]];

/** In the app: system notifications. Android's are delivered by a background service that keeps the client syncing; iOS has
 *  no such thing, so there they come only while the app runs. */
function AppNotifications({ prefs, set }: { prefs: Prefs; set: (p: Partial<Prefs>) => void }) {
  const [st, setSt] = useState<Awaited<ReturnType<typeof nativeStatus>>>();
  useEffect(() => { // re-read after coming back from Android's settings screens
    const refresh = () => { if (document.visibilityState === "visible") nativeStatus().then(setSt, () => {}); };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  if (!st) return null;
  const toggle = async (want: boolean) => {
    if (want) {
      const p = await requestNotifyPermission();
      setSt({ ...st, permission: p });
      if (p !== "granted") return;
    } else nativeCancelAll();
    set({ notify: want });
    setBackgroundService(want);
  };
  const on = prefs.notify && st.permission === "granted";
  return (
    <>
      <Card title={t("notify.title")} hint={!on && st.permission === "denied" ? t(isIOS ? "set.notifyDeniedIos" : "set.notifyDeniedAndroid") : undefined}>
        <SwitchRow title={t("set.notifyNew")} sub={t(isIOS ? "set.notifyNewIos" : "set.notifyNewAndroid")} checked={on} onChange={toggle} />
      </Card>
      {on && <KindCard prefs={prefs} set={set} />}
      {on && isIOS && <Card><Row icon="bell" label={t("set.sound")} hint={t("set.soundHintIos")} onClick={() => void openNotifySettings()} /></Card>}
      {on && !isIOS && <Card title={t("notify.delivery")} hint={t("set.bgHint")}>
        <Row icon="bell" label={t("set.sound")} hint={t("set.soundHint")} onClick={() => void openNotifySettings()} />
        <SelectRow title={t("set.bg")} value={st.interval} options={INTERVALS} onChange={(m) => { setSt({ ...st, interval: m }); void setBackgroundInterval(m); }} />
        {st.batteryOptimized && <Row icon="info" label={t("set.battery")} hint={t("set.batteryHint")} onClick={() => requestBatteryExemption()} />}
        {!st.fullScreen && <Row icon="phone" label={t("set.fullScreen")} hint={t("set.fullScreenHint")} onClick={() => requestFullScreen()} />}
      </Card>}
    </>
  );
}

function WebNotifications({ prefs, set }: { prefs: Prefs; set: (p: Partial<Prefs>) => void }) {
  const supported = "Notification" in window;
  const [perm, setPerm] = useState(supported ? Notification.permission : "denied");
  if (!supported) return <p className="ti-note">{t("set.noNotify")}</p>;
  const toggle = async (want: boolean) => {
    if (want && perm !== "granted") {
      const p = await Notification.requestPermission(); // must run inside the click
      setPerm(p);
      if (p !== "granted") return;
    }
    set({ notify: want });
  };
  const on = prefs.notify && perm === "granted";
  return (
    <>
      <Card title={t("notify.title")} hint={perm === "denied" ? t("set.notifyDeniedWeb") : undefined}>
        <SwitchRow title={t("set.notifyNew")} sub={isDesktop ? t("set.notifyNewDesktop") : t("set.notifyNewWeb")} checked={on} onChange={toggle} />
      </Card>
      {/* local only: turning the server's message rules off would also zero the unread badges */}
      {on && <KindCard prefs={prefs} set={set} />}
    </>
  );
}

/** Downloaded media kept on the device: how much is used (and emptying it), and how much to keep. */
function Storage({ prefs, set }: { prefs: Prefs; set: (p: Partial<Prefs>) => void }) {
  const [used, setUsed] = useState<number>();
  const refresh = () => { cacheSize().then(setUsed, () => {}); };
  useEffect(refresh, []);
  return (
    <>
      <FrameRow icon="trash" title={t("set.clearCache")} end={<em>{used === undefined ? "…" : formatSize(used)}</em>} disabled={!used}
        onClick={() => confirmDialog(t("set.clearCacheQ")).then((y) => { if (y) void cacheClear().then(refresh); })} />
      <SelectRow title={t("set.cache")} value={prefs.cacheMB} options={CACHE_MB} onChange={(v) => { set({ cacheMB: v }); void cacheTrim().then(refresh); }} />
    </>
  );
}

const DL_NAMES: Record<DlKind, string> = { photos: t("dl.photos"), videos: t("dl.videos"), files: t("dl.files"), gifs: t("dl.gifs"), voice: t("dl.voice") };
const DL_ICONS: Record<DlKind, IconName> = { photos: "image", videos: "video", files: "file", gifs: "smile", voice: "mic" };
const mbText = (mb: number, mid = false) => mb ? t(mid ? "dl.upToMid" : "dl.upTo", { size: formatSize(mb << 20) }) : t(mid ? "dl.noLimitMid" : "dl.noLimit"); // mid: inside a sentence
/** "Photos, voice messages" for the data page; "Off" when nothing downloads by itself. */
const dlSummary = (r: AutoDl[keyof AutoDl]) => KINDS.filter((k) => dlOn(r[k])).map((k) => DL_NAMES[k]).join(t("dl.sep")) || t("dl.sumOff");
/** "Personal chats and groups, up to 10 MB" for one kind. */
function kindSummary(r: AutoDl[keyof AutoDl][DlKind]) {
  if (!dlOn(r)) return t("dl.sumOff");
  const who = t(r.dm && r.group ? "dl.sumBoth" : r.dm ? "dl.sumDm" : "dl.sumGroup");
  return "maxMB" in r ? t("dl.sumLimit", { who, size: mbText(r.maxMB, true) }) : who;
}
type DlProps = { prefs: Prefs; set: (p: Partial<Prefs>) => void; net: keyof AutoDl };
const putDl = ({ prefs, set, net }: DlProps, kind: DlKind, patch: Parameters<typeof setDlKind>[3]) => set({ autoDl: setDlKind(prefs.autoDl, net, kind, patch) });

/** One network: a row per kind. The switch is Telegram's: on while DMs or groups download; flipping it sets both; the size limit stays. */
function DlNetPage({ go, ...p }: DlProps & { go: (v: View) => void }) {
  const { prefs, net } = p;
  return (
    <Card hint={<>{t("dl.rest")}{net === "wifi" && isNative ? " " + t(isIOS ? "dl.meteredIos" : "dl.meteredAndroid") : ""}{!isNative ? " " + t("dl.desktopWifi") : ""}</>}>
      {KINDS.map((kind) => {
        const r = prefs.autoDl[net][kind];
        return (
          <div key={kind} className="ti-row st-sr">
            <button className="st-mn" onClick={() => go(`autodl-${net}-${kind}`)}>
              <Icon name={DL_ICONS[kind]} size={22} /><span><b>{DL_NAMES[kind]}</b><small>{kindSummary(r)}</small></span>
            </button>
            <i className="vd" />
            <input type="checkbox" role="switch" aria-label={DL_NAMES[kind]} checked={dlOn(r)} onChange={(e) => putDl(p, kind, { dm: e.target.checked, group: e.target.checked })} />
          </div>
        );
      })}
    </Card>
  );
}

/** One kind on one network: who it downloads for, and for videos and files the size limit on a stepped slider. */
function DlKindPage(p: DlProps & { kind: DlKind }) {
  const { prefs, net, kind } = p, r = prefs.autoDl[net][kind];
  const step = "maxMB" in r ? dlStep(r.maxMB) : 0, shown = "maxMB" in r ? mbText(DL_STEPS[step]) : "";
  return (
    <>
      <Card>
        <SwitchRow title={t("set.dms")} checked={r.dm} onChange={(dm) => putDl(p, kind, { dm })} />
        <SwitchRow title={t("folder.groups")} checked={r.group} onChange={(group) => putDl(p, kind, { group })} />
      </Card>
      {"maxMB" in r && <Card hint={t("dl.rest")}>
        <div className="ti-row st-sz">
          <label className="text-size">
            <span>{t("dl.maxSize")}<b>{shown}</b></span>
            <span className="text-size-row">
              <input type="range" min={0} max={DL_STEPS.length - 1} step={1} value={step} aria-valuetext={shown}
                style={{ "--p": (step / (DL_STEPS.length - 1)) * 100 + "%" } as CSSProperties}
                onChange={(e) => putDl(p, kind, { maxMB: DL_STEPS[+e.target.value] })} />
            </span>
          </label>
          <div className="st-ticks" aria-hidden>{DL_STEPS.map((mb) => <span key={mb}>{mb ? num(mb) : "∞"}</span>)}</div>
        </div>
      </Card>}
    </>
  );
}

/** Offline packs: what's kept on the device so features work in an internet shutdown: voice typing's packs where it works
 *  (an Android build with it, a browser or desktop app that can run it), then the Emojis pack, each downloaded and deleted
 *  on its own (download, cancel, delete). The 96px emoji without a skin tone ship inside the app. */
function OfflinePacks() {
  const [s, setS] = useState<SpeechStatus | null | undefined>();
  const [emoji, setEmoji] = useState<EmojiPack | null | undefined>();
  const refresh = () => {
    speechStatus().then(setS, () => setS(null));
    if (emojiPackSupported()) emojiPackStatus().then(setEmoji, () => setEmoji(null)); else setEmoji(null);
  };
  useEffect(() => {
    refresh();
    const a = watchSpeechDownload((_, p) => { if (p === null) refresh(); }), b = watchEmojiPack((p) => { if (p === null) refresh(); });
    return () => { a(); b(); };
  }, []);
  if (s === undefined || emoji === undefined) return null;
  const disk = (s?.packs.reduce((n, p) => n + p.disk, 0) ?? 0) + (emoji?.disk ?? 0);
  return (
    <>
      <Card hint={t("offline.intro")}>
        <div className="ti-row st-pack-sum">
          <i className="st-sq" style={{ "--c": "#d6457b" } as CSSProperties}><Icon name="box" size={28} /></i>
          <span><b>{disk ? formatSize(disk) : t("offline.none")}</b><small>{disk ? t("offline.used") : t("offline.noneHint")}</small></span>
        </div>
      </Card>
      {s && <Card title={t("dictate.start")}>
        <PackRow pack={packOf(s, "voice")} icon="dictate" title={t("offline.speech")} about={t("offline.voiceNote")} del={t("offline.speechDelete")} delQ={t("offline.speechDeleteQ")} refresh={refresh} />
        <PackRow pack={packOf(s, "lid")} icon="globe" title={t("offline.lid")} about={t("offline.lidAbout")} del={t("offline.lidDelete")} delQ={t("offline.lidDeleteQ")} refresh={refresh} />
      </Card>}
      {emoji && <Card>
        <EmojiPackRow pack={emoji} refresh={refresh} />
      </Card>}
    </>
  );
}

/** The Emojis pack: its size or progress, and download, cancel or delete, as a voice typing pack's row. */
function EmojiPackRow({ pack, refresh }: { pack: EmojiPack; refresh: () => void }) {
  const [pct, setPct] = useState(emojiPackPercent);
  const [failed, setFailed] = useState(false);
  useEffect(() => watchEmojiPack(setPct), []);
  const get = () => {
    setFailed(false);
    downloadEmojiPack().catch((e: Error) => { if (e?.message !== "cancelled") setFailed(true); });
  };
  const remove = async () => {
    if (!await confirmDialog(t("offline.emojiDeleteQ"), { ok: t("common.delete"), danger: true })) return;
    await deleteEmojiPack().catch((e) => alertDialog(errText(e)));
    refresh();
  };
  return <PackLine icon="smile" title={t("offline.emoji")} about={t("offline.emojiAbout")} del={t("offline.emojiDelete")} pct={pct} failed={failed}
    downloaded={pack.downloaded} disk={pack.disk} bytes={pack.bytes} get={get} cancel={cancelEmojiPack} remove={() => void remove()} />;
}

/** One pack: its size or progress, and download, cancel or delete. */
function PackRow({ pack, icon, title, about, del, delQ, refresh }: { pack: SpeechPack; icon: IconName; title: string; about?: string; del: string; delQ: string; refresh: () => void }) {
  const [pct, setPct] = useState(() => speechDownloadPercent(pack.id));
  const [failed, setFailed] = useState(false);
  useEffect(() => watchSpeechDownload((id, p) => { if (id === pack.id) setPct(p); }), [pack.id]);
  const get = () => {
    setFailed(false);
    downloadSpeech(pack.id).catch((e: Error) => { if (e?.message !== "cancelled") setFailed(true); });
  };
  const remove = async () => {
    if (!await confirmDialog(delQ, { ok: t("common.delete"), danger: true })) return;
    await deleteSpeechPack(pack.id).catch((e) => alertDialog(errText(e)));
    refresh();
  };
  return <PackLine icon={icon} title={title} about={about} del={del} pct={pct} failed={failed} downloaded={pack.downloaded} disk={pack.disk} bytes={pack.bytes}
    get={get} cancel={() => void cancelSpeechDownload(pack.id)} remove={() => void remove()} />;
}

/** A pack's row: its size or progress, and download, cancel or delete. */
function PackLine({ icon, title, about, del, pct, failed, downloaded, disk, bytes, get, cancel, remove }: { icon: IconName; title: string; about?: string; del: string;
  pct: number | null; failed: boolean; downloaded: boolean; disk: number; bytes: number; get: () => void; cancel: () => void; remove: () => void }) {
  const sub = pct !== null ? t("offline.speechLoading", { pct: t("poll.pct", { n: num(pct) }) })
    : failed ? t("offline.speechFailed")
    : downloaded ? t("offline.speechReady", { size: formatSize(disk) })
    : t("offline.speechGet", { size: formatSize(bytes) });
  return (
    <div className="ti-row st-pack">
      <i className="st-sq" style={{ "--c": "var(--accent)" } as CSSProperties}><Icon name={icon} size={19} /></i>
      <span>
        <b>{title}</b><small className={failed && pct === null ? "bad" : undefined}>{sub}</small>
        {pct !== null && <span className="speech-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: pct + "%" }} /></span>}
      </span>
      {about && <About title={title} text={about} />}
      {pct !== null ? <button className="icon-btn" title={t("common.cancel")} aria-label={t("common.cancel")} onClick={cancel}><Icon name="close" /></button>
        : downloaded ? <button className="icon-btn del" title={del} aria-label={del} onClick={remove}><Icon name="trash" /></button>
        : <button className="small-btn" onClick={get}>{t("dictate.download")}</button>}
    </div>
  );
}

/** A pack's "i": what it is, in a dialog, so the row stays one line of title and status. */
function About({ title, text }: { title: string; text: string }) {
  return (
    <button className="icon-btn st-about" title={t("offline.about")} aria-label={t("offline.about") + ": " + title}
      onClick={() => alertDialog(title, { body: <><b dir="auto">{title}</b><p dir="auto">{text}</p></> })}><Icon name="info" /></button>
  );
}

/** The desktop app starts with the system, into the tray. */
function Autostart() {
  const [on, setOn] = useState<boolean>();
  useEffect(() => { getAutostart().then(setOn, () => {}); }, []);
  return on !== undefined && (
    <SwitchRow title={t("set.autostart")} sub={t("set.autostartHint")} checked={on} onChange={(v) => setAutostart(v).then(setOn, (err) => alertDialog(errText(err)))} />
  );
}

/** "0.2.0" in the language's digits. */
const ver = (v = "") => v.replace(/\d+/g, (d) => num(+d));

/** What clicking an update offer does: download, or restart into the new version, each asked first. False if declined. */
async function actOnUpdate(u: Update) {
  if (isBazaar) { downloadUpdate(); return false; } // opens Bazaar's update sheet, which asks; the banner then waits until restart
  const yes = u.status === "available" ? await confirmDialog(t("update.downloadQ", { v: ver(u.version) }), { ok: t("update.download") })
    : !isDesktop ? await confirmDialog(t("update.installQ", { v: ver(u.version) }), { ok: t("update.install") })
    : await confirmDialog(t("update.restartQ", { v: ver(u.version) }), { ok: t("update.restart") });
  if (!yes) return false;
  if (u.status === "available") downloadUpdate();
  else void installUpdate().then((err) => { if (err) void alertDialog(t("update.installFailed", { err })); });
  return true;
}

function Updates() {
  const u = useUpdate();
  const [auto, setAuto] = useState<boolean>();
  const [version, setVersion] = useState("");
  useEffect(() => { // auto re-read on coming back: the Bazaar build's switch is set in Bazaar
    const refresh = () => { if (document.visibilityState === "visible") getAutoUpdate().then(setAuto, () => {}); };
    refresh();
    appVersion().then(setVersion);
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  const status: Record<Update["status"], string> = {
    idle: t("update.check"), checking: t("update.checking"), none: t("update.none"),
    available: isBazaar ? t("update.bazaarAvailable") : t("update.available", { v: ver(u.version) }), downloading: t("update.downloading", { v: ver(u.version), pct: t("poll.pct", { n: u.percent ?? 0 }) }),
    ready: t(isDesktop ? "update.readyRestart" : "update.readyInstall", { v: ver(u.version) }), error: t("update.error"),
  };
  const click = () => (u.status === "available" || u.status === "ready" ? void actOnUpdate(u) : checkUpdate());
  return (
    <>
      {auto !== undefined && (
        <SwitchRow title={t(isBazaar ? "update.bazaarAuto" : "update.auto")} sub={t(isBazaar ? "update.bazaarAutoHint" : "update.autoHint")} checked={auto}
          onChange={(on) => setAutoUpdate(on).then(setAuto, (err) => alertDialog(errText(err)))} />
      )}
      <FrameRow icon="download" title={`${t("app.name")} ${ver(version)}`} sub={status[u.status]} disabled={u.status === "checking" || u.status === "downloading"} onClick={click} />
    </>
  );
}

/** Above the chat list: a new version found (auto-update off) or downloading or ready to install. */
export function UpdateBanner() {
  const u = useUpdate();
  const [later, setLater] = useState<string>(); // "not now" for this version, until restart
  if (u.status === "downloading") return (
    <div className="banner update" role="status">
      <Icon name="download" size={16} /> {t("update.downloading", { v: ver(u.version), pct: t("poll.pct", { n: u.percent ?? 0 }) })}
      <i style={{ width: (u.percent ?? 0) + "%" }} />
    </div>
  );
  if ((u.status !== "available" && u.status !== "ready") || later === u.status + u.version) return null;
  const go = async () => { if (!await actOnUpdate(u) && u.status === "available") setLater(u.status + u.version); };
  return (
    <button className="banner" onClick={() => void go()}>
      <Icon name="download" size={16} /> {u.status === "ready" ? t("update.bannerReady", { v: ver(u.version) }) : isBazaar ? t("update.bazaarBanner") : t("update.bannerNew", { v: ver(u.version) })}
    </button>
  );
}

const KEYWORD_ACTIONS: PushRuleAction[] = [PushRuleActionName.Notify, { set_tweak: TweakName.Sound, value: "default" }, { set_tweak: TweakName.Highlight }];

/** Server push rules (shared with the user's other apps): @room mentions and keywords. */
function PushRules() {
  useTick(client, [ClientEvent.AccountData]); // push rules arrive as account data
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); fn().catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };
  const g = client.pushRules?.global;
  const roomRules = (g?.override ?? []).filter((r) => r.rule_id === RuleId.AtRoomNotification || r.rule_id === RuleId.IsRoomMention);
  const keywords = (g?.content ?? []).filter((r) => !r.rule_id.startsWith(".") && r.pattern);
  const add = (e: FormEvent) => {
    e.preventDefault();
    const w = word.trim();
    if (w) act(async () => { await client.addPushRule("global", PushRuleKind.ContentSpecific, w, { actions: KEYWORD_ACTIONS, pattern: w }); setWord(""); });
  };
  return (
    <>
      <Card title={t("notify.keywords")} hint={t("set.keywordsHint")}>
        {roomRules.length > 0 && <SwitchRow title={t("set.roomMention")} sub={t("set.roomMentionHint")} checked={roomRules.some((r) => r.enabled)} disabled={busy}
          onChange={(on) => act(() => Promise.all(roomRules.map((r) => client.setPushRuleEnabled("global", PushRuleKind.Override, r.rule_id, on))))} />}
        {keywords.map((r) => (
          <div key={r.rule_id} className="ti-row">
            <span><b dir="auto">{r.pattern}</b></span>
            <button type="button" className="row-btn" disabled={busy} aria-label={t("set.removeKeyword", { w: r.pattern ?? "" })}
              onClick={() => act(() => client.deletePushRule("global", PushRuleKind.ContentSpecific, r.rule_id))}><Icon name="close" size={18} /></button>
          </div>
        ))}
        <form className="ti-row form-head st-add" onSubmit={add}>
          <input value={word} onChange={(e) => setWord(e.target.value)} placeholder={t("set.newKeyword")} aria-label={t("set.newKeyword")} />
          <button className="primary" disabled={busy || !word.trim()}>{t("common.add")}</button>
        </form>
      </Card>
    </>
  );
}

export type ProfileInfo = { displayname?: string; avatar_url?: string };
const profileKey = (id = me()) => `panbeh.profile:${id}`; // dropped in logout(), like drafts
export const cachedProfile = (id?: string): ProfileInfo => { try { return JSON.parse(localStorage.getItem(profileKey(id)) ?? "{}"); } catch { return {}; } };

/** My name + photo, read from the server (client.getUser can be missing or stale); the last copy shows instantly meanwhile. */
/** The signed-in user's name and photo (cached, refreshed from the server), with the edits. `saveName` is for the Account page. */
function useProfile() {
  const [profile, setProfile] = useState(cachedProfile);
  const [busy, setBusy] = useState(false);
  const keep = (p: ProfileInfo) => { setProfile(p); try { localStorage.setItem(profileKey(), JSON.stringify(p)); } catch { /* not remembered */ } };
  useEffect(() => { client.getProfileInfo(me()).then(keep, () => {}); }, []);
  const act = async (fn: () => Promise<ProfileInfo>) => {
    setBusy(true);
    let ok = true;
    try { keep({ ...profile, ...(await fn()) }); } catch (e) { ok = false; alertDialog(errText(e)); }
    setBusy(false);
    return ok;
  };
  return {
    profile, busy,
    saveName: (n: string) => act(async () => (await client.setDisplayName(n), { displayname: n })),
    changePhoto: (f: File) => editAvatar(f).then((a) => a && act(async () => ({ avatar_url: await setMyAvatar(a) }))),
    removePhoto: () => confirmDialog(t("set.removeAvatarQ"), { danger: true }).then((y) => y && void act(async () => (await client.setAvatarUrl(""), { avatar_url: undefined }))),
  };
}

const signOut = () => void confirmDialog(t("set.signOutQ"), { danger: true }).then((y) => y && void logout());
/** Set by ⋮ → Edit name: the Account page it opens puts the cursor in the name field (opened from the Account row, it doesn't). */
let focusName = false;

/** A main-page row: a coloured rounded square with a white glyph (Telegram), title, optional subtitle. */
function SqRow({ icon, c, title, sub, red, onClick }: { icon: IconName; c: string; title: string; sub?: string; red?: boolean; onClick: () => void }) {
  return (
    <button className={"ti-row st-main" + (red ? " ti-red" : "")} onClick={onClick}>
      <i className="st-sq" style={{ "--c": c } as CSSProperties}><Icon name={icon} size={19} /></i>
      <span><b>{title}</b>{sub && <small>{sub}</small>}</span>
    </button>
  );
}

function MainPage({ nav, profile: pr, menu, go, offline, hint }: { nav: FrameNav; profile: ReturnType<typeof useProfile>; menu: ReturnType<typeof useMenu>[0]; go: (v: View) => void; offline: "speech" | "emoji" | null; hint: Record<"chats" | "notify" | "privacy" | "app", string> }) {
  const { profile } = pr;
  const file = useRef<HTMLInputElement>(null);
  const name = profile.displayname || me();
  const photoMenu = (e: React.MouseEvent) => menu(e, <>
    <Item icon="camera" label={t("info.changePhoto")} onClick={() => file.current?.click()} />
    {profile.avatar_url && <Item icon="trash" danger label={t("info.removePhoto")} onClick={() => void pr.removePhoto()} />}
  </>);
  const more = (e: React.MouseEvent) => menu(e, <>
    <Item icon="edit" label={t("set.editName")} onClick={() => { focusName = true; go("account"); }} />
    <Item icon="camera" label={t("info.changePhoto")} onClick={() => file.current?.click()} />
    <Item icon="plus" label={t("set.addAccount")} onClick={addAccount} />
    <Item icon="logout" danger label={t("set.signOut")} onClick={signOut} />
  </>);
  const mine = client.getUserId();
  return (
    <>
      <Bar nav={nav} title={t("settings.title")}>
        <button className="icon-btn" onClick={() => go("link-main")} title={t("set.myLinkQr")} aria-label={t("set.myLinkQr")}><Icon name="qr" /></button>
        <button className="icon-btn" onClick={more} title={t("info.more")} aria-label={t("info.more")}><Icon name="more" /></button>
      </Bar>
      <Scroll>
        <section className="ti-hero st-hero">
          <div className="ti-av">
            <button onClick={photoMenu} aria-label={t("info.changePhoto")} disabled={pr.busy}>
              <Avatar mxc={profile.avatar_url} name={name} id={me()} size={96} />
              <span className="st-cam"><Icon name="camera" size={18} /></span>
            </button>
            <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pr.changePhoto(f); }} />
          </div>
          <div className="ti-name">
            <h1 dir="auto">{name}</h1>
            <div className="sub" dir="ltr">{me()}</div>
          </div>
        </section>

        <Card title={t("set.accounts")}>
          {sessions().map((a) => {
            const on = a.userId === mine, p = on ? profile : cachedProfile(a.userId);
            return (
              <button key={a.userId} className="ti-row st-acc" disabled={on} onClick={() => switchAccount(a.userId)}>
                <Avatar mxc={p.avatar_url} name={p.displayname || a.userId} id={a.userId} size={40} />
                <span><b dir="auto">{p.displayname || a.userId}</b><small><bdi dir="ltr">{a.userId}</bdi></small></span>
                {on && <Icon name="check" size={22} />}
              </button>
            );
          })}
          <button className="ti-row st-acc accent" onClick={addAccount}>
            <i className="st-sq" style={{ "--c": "var(--accent)" } as CSSProperties}><Icon name="plus" size={19} /></i>
            <span><b>{t("set.addAccount")}</b></span>
          </button>
        </Card>

        <div className="ti-card">
          <SqRow icon="user" c="#3390ec" title={t("set.account")} sub={t("set.accountHint")} onClick={() => go("account")} />
          <SqRow icon="thread" c="#f5922b" title={t("set.chats")} sub={hint.chats} onClick={() => go("chats")} />
          <SqRow icon="lock" c="#3fb950" title={t("set.privacy")} sub={hint.privacy} onClick={() => go("privacy")} />
          <SqRow icon="bell" c="#e5484d" title={t("notify.title")} sub={hint.notify} onClick={() => go("notify")} />
          <SqRow icon="download" c="#6e6ae0" title={t("set.data")} sub={t("set.dataHint")} onClick={() => go("data")} />
          {offline && <SqRow icon="box" c="#d6457b" title={t("offline.title")} sub={t(offline === "speech" ? "offline.hint" : "offline.hintEmoji")} onClick={() => go("offline")} />}
          <SqRow icon="screen" c="#14a8a8" title={t("set.devices")} sub={t("set.devicesHint")} onClick={() => go("devices-main")} />
          <SqRow icon="globe" c="#a45be0" title={t("settings.language")} sub={LANGS.find(([l]) => l === lang)?.[1]} onClick={() => go("language")} />
        </div>
        <div className="ti-card">
          <SqRow icon="info" c="#5b7a99" title={t("set.app")} sub={hint.app} onClick={() => go("app")} />
          <SqRow icon="code" c="var(--st-dark)" title={t("set.github")} sub={t("set.githubHint")} onClick={() => window.open("https://github.com/mhfmobin/panbeh-matrix-client/releases/latest", "_blank", "noopener")} />
        </div>
        <div className="ti-card">
          <SqRow icon="logout" c="#e53935" title={t("set.signOut")} red onClick={signOut} />
        </div>
        <p className="st-ver" dir="auto">{t("set.version", { v: ver(BARE) })}</p>
        <div className="ti-gap" />
      </Scroll>
    </>
  );
}

/** A group of rows: title (accent, above), the rounded card, and a small muted hint under it. `pad`: for loose content (forms, controls) rather than rows. */
export function Card({ title, hint, pad, children }: { title?: string; hint?: ReactNode; pad?: boolean; children: ReactNode }) {
  return (
    <>
      {title && <h3 className="st-h">{title}</h3>}
      <div className={"ti-card" + (pad ? " st-pad" : "")}>{children}</div>
      {hint && <p className="ti-note">{hint}</p>}
    </>
  );
}

/** A sub-page: back circle and a centred title (a frosted pill once scrolled), then cards on the ground. */
function SubPage({ nav, title, children, end }: { nav: FrameNav; title: string; children: ReactNode; end?: ReactNode }) {
  return (
    <>
      <Bar nav={nav} title={title} centred>{end}</Bar>
      <Scroll><div className="st-sub">{children}</div><div className="ti-gap" /></Scroll>
    </>
  );
}

/** Account: the name (with Save in the bar), the Matrix ID, link, password, deactivate, sign out. Leaving with an unsaved name asks first:
 *  every way out (the back circle, Esc / Android back, closing Settings) goes through the bar's back. */
let unsavedName: (() => Promise<boolean>) | null = null; // the Account page's, while it is open
function AccountView({ nav, profile: pr, go }: { nav: FrameNav; profile: ReturnType<typeof useProfile>; go: (v: View) => void }) {
  const saved = pr.profile.displayname ?? "";
  const [name, setName] = useState(saved);
  const edited = useRef(false);
  useEffect(() => { if (!edited.current) setName(saved); }, [saved]); // the server's copy arrives after an empty cache
  const input = useRef<HTMLInputElement>(null);
  const dirty = name.trim() !== "" && name.trim() !== saved;
  const save = () => pr.saveName(name.trim());
  useEffect(() => { // after the frame's own focus of the page, and the menu's return of focus
    if (focusName) setTimeout(() => input.current?.focus(), 350);
    focusName = false;
  }, []);
  const settle = async () => { // true: fine to leave
    if (!dirty) return true;
    const a = await choiceDialog(t("set.saveNameQ"), { ok: t("common.save"), cancel: t("common.discard") });
    if (!a) return false; // dismissed: stay
    return a !== "ok" || !!await save(); // failed: the error is shown, stay with the name
  };
  const back = async () => { if (await settle()) nav.back(); };
  useEffect(() => { unsavedName = settle; return () => { unsavedName = null; }; }); // the backdrop asks the same question

  return (
    <SubPage nav={{ back: () => void back() }} title={t("set.account")}
      end={<button className="icon-btn st-save ti-save" disabled={!dirty || pr.busy} onClick={() => void save()}>{t("common.save")}</button>}>
      <Card title={t("set.yourName")}>
        <label className="ti-row st-input">
          <input ref={input} dir="auto" value={name} maxLength={255} placeholder={t("set.yourName")} aria-label={t("set.yourName")} onChange={(e) => { edited.current = true; setName(e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter" && dirty) { e.preventDefault(); void save(); } }} />
        </label>
      </Card>
      <Card title={t("set.yourInfo")}>
        <FrameRow icon="copy" title={<bdi dir="ltr">{me()}</bdi>} sub={t("set.matrixIdHint")} onClick={() => copyText(me()).then(() => toast(t("msg.copied")), () => alertDialog(t("admin.copyFailed")))} />
        <Row icon="link" label={t("set.myLinkQr")} hint={t("set.myLinkHint")} onClick={() => go("link")} />
      </Card>
      <Card>
        <Row icon="lock" label={t("set.changePassword")} onClick={() => go("password")} />
      </Card>
      <Card>
        <FrameRow className="ti-red" icon="trash" title={t("set.deactivate")} sub={t("set.deactivateHint")} onClick={() => go("deactivate")} />
      </Card>
      <Card>
        <FrameRow className="ti-red" icon="logout" title={t("set.signOut")} onClick={signOut} />
      </Card>
    </SubPage>
  );
}

/** The recovery status / setup / unlock form as a card (the hint, a borderless input row, the button under the card), then `children` (more rows) in the same card. */
function Encryption({ onChange, children }: { onChange: () => void; children?: ReactNode }) {
  const [state, setState] = useState<"ok" | "unlock" | "setup" | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [newKey, setNewKey] = useState("");
  const oauth = isOAuth();

  useEffect(() => {
    const check = () => { recoveryState().then(setState); };
    check();
    // verified from another device: cross-signing and backup secrets arrive by gossip
    client.on(CryptoEvent.KeyBackupDecryptionKeyCached, check);
    client.on(CryptoEvent.UserTrustStatusChanged, check);
    return () => { client.off(CryptoEvent.KeyBackupDecryptionKeyCached, check); client.off(CryptoEvent.UserTrustStatusChanged, check); };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (state === "unlock") await unlock(input);
      else setNewKey(await setupRecovery(input || undefined));
      setInput("");
      setState("ok");
      onChange();
    } catch (err) {
      setError(errText(err));
    }
    setBusy(false);
  }
  const otherDevice = async () => {
    try { showVerification(await (await readyCrypto()).requestOwnUserVerification()); } catch (e) { setError(errText(e)); }
  };

  const form = state === "unlock" || state === "setup";
  return (
    <form id="rec-form" onSubmit={submit}>
      <Card title={t("set.encryption")}>
        {newKey ? <>
          <p className="ti-note">{t("rec.keepKey")}</p>
          <div className="ti-row"><code className="recovery-key" dir="ltr">{newKey}</code></div>
          <button type="button" className="ti-row accent" onClick={() => navigator.clipboard.writeText(newKey)}><span><b>{t("common.copy")}</b></span></button>
        </>
        : !state ? <p className="ti-note">{t("update.checking")}</p>
        : state === "ok" ? <div className="ti-row ti-ok"><Icon name="lock" size={22} /><span><b>{t("rec.ok")}</b></span></div>
        : <>
          <p className="ti-note">{state === "unlock" ? t("rec.unlockHint") : t("rec.setupHint") + (oauth ? "" : " " + t("rec.confirmPassword"))}</p>
          {!(oauth && state === "setup") && <label className="ti-row st-input"><input type={state === "setup" ? "password" : "text"} value={input} onChange={(e) => setInput(e.target.value)}
            placeholder={state === "unlock" ? t("rec.keyPlaceholder") : t("rec.accountPassword")} required autoComplete="off"
            // a key is Latin letters and digits in groups: a phone keyboard's autocorrect turned groups into words, its capitals changed letters
            dir={state === "unlock" ? "auto" : undefined} autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>}
          {error && <p className="ti-note error">{error}</p>}
        </>}
        {children}
      </Card>
      {form && !newKey && <button className="primary" form="rec-form" disabled={busy}>{busy ? t("common.working") : state === "unlock" ? t("rec.unlock") : t("rec.setup")}</button>}
      {state === "unlock" && !newKey && <button type="button" className="secondary" onClick={otherDevice}>{t("rec.otherDevice")}</button>}
    </form>
  );
}

type Device = { device_id: string; display_name?: string; last_seen_ts?: number; last_seen_ip?: string };
const PLAT: Record<ReturnType<typeof devicePlatform>, [IconName, string]> = { android: ["phone", "#3fb950"], ios: ["phone", "#8e8e93"], web: ["globe", "#e0578b"], desktop: ["screen", "#3390ec"], other: ["lock", "#8e8e93"] };
const PlatIcon = ({ d, size = 22 }: { d: Device; size?: number }) => {
  const [icon, c] = PLAT[devicePlatform(d.display_name)];
  return <i className="st-rd" style={{ "--c": c } as CSSProperties}><Icon name={icon} size={size} /></i>;
};

/** A device's details and its Verify / Sign out buttons, as a bottom sheet (portalled to body: the 420px Settings panel doesn't clip it). */
function DeviceSheet({ d, state, busy, onVerify, onSignOut, onClose }: { d: Device; state: ReactNode; busy: boolean; onVerify?: () => void; onSignOut?: () => void; onClose: () => void }) {
  const [closing, close] = useDismiss(onClose, 180);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    addEventListener("keydown", onKey, true); // before the page stack's own Esc handler
    return () => removeEventListener("keydown", onKey, true);
  }, [close]);
  const L = (k: string, v: string) => <div className="ti-row"><span><b>{k}</b></span><em dir="ltr">{v}</em></div>;
  return createPortal(
    <div className={"chat-menu-backdrop st-dev-backdrop" + (closing ? " closing" : "")} onClick={close}>
      <div className="st-sheet" role="dialog" aria-label={d.display_name ?? d.device_id} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        <div className="st-dh"><PlatIcon d={d} /><span><b>{d.display_name ?? d.device_id}</b>{state}</span></div>
        {L(t("dev.id"), d.device_id)}
        {d.last_seen_ip && L(t("dev.ip"), d.last_seen_ip)}
        {d.last_seen_ts ? <div className="ti-row"><span><b>{t("dev.lastSeen")}</b></span><em>{stamp(d.last_seen_ts)}</em></div> : null}
        {(onVerify || onSignOut) && <div className="st-bu">
          {onVerify && <button className="pr" disabled={busy} onClick={() => { close(); onVerify(); }}>{t("dev.verify")}</button>}
          {onSignOut && <button className="dn" disabled={busy} onClick={() => { close(); onSignOut(); }}>{t("common.signOut")}</button>}
        </div>}
      </div>
    </div>,
    document.body);
}

function Devices() {
  const [list, setList] = useState<Device[] | null>(null);
  const [trust, setTrust] = useState<Record<string, DeviceVerificationStatus | null>>({});
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string[] | null>(null); // ids waiting for the account password
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [noUrl, setNoUrl] = useState(false);
  const [sel, setSel] = useState<string | null>(null); // the device whose sheet is open
  const oauth = isOAuth();
  const refresh = () => client.getDevices().then((r) => setList(r.devices), (e) => setError(errText(e)));
  useEffect(() => {
    refresh();
    addEventListener("focus", refresh); // back from the account-management tab
    return () => removeEventListener("focus", refresh);
  }, []);
  // verified badges; re-checked when a verification finishes
  useEffect(() => {
    if (!list) return;
    const check = () => {
      Promise.all(list.map(async (d) => (await readyCrypto()).getDeviceVerificationStatus(me(), d.device_id).catch(() => null)))
        .then((s) => setTrust(Object.fromEntries(list.map((d, i) => [d.device_id, s[i]]))));
    };
    check();
    client.on(CryptoEvent.DevicesUpdated, check);
    client.on(CryptoEvent.UserTrustStatusChanged, check);
    return () => { client.off(CryptoEvent.DevicesUpdated, check); client.off(CryptoEvent.UserTrustStatusChanged, check); };
  }, [list]);

  const manage = async (id?: string) => {
    const url = await deviceManageUrl(id).catch(() => null);
    setNoUrl(!url);
    if (url) window.open(url, "_blank", "noopener");
  };
  const remove = async (ids: string[], pw?: string) => {
    setBusy(true);
    setError("");
    try {
      await deleteDevices(ids, pw);
      setPending(null);
      setPassword("");
    } catch (e) {
      if (e instanceof NeedsPassword) setPending(ids); else setError(errText(e));
    }
    setBusy(false);
    refresh();
  };
  const verify = async (id: string) => {
    try { showVerification(await (await readyCrypto()).requestDeviceVerification(me(), id)); } catch (e) { setError(errText(e)); }
  };

  if (!list) return <p className="muted">{error || t("common.loading")}</p>;
  const mine = list.find((d) => d.device_id === client.getDeviceId());
  const others = list.filter((d) => d !== mine).sort((a, b) => (b.last_seen_ts ?? 0) - (a.last_seen_ts ?? 0));
  const state = (d: Device) => {
    const tr = trust[d.device_id];
    return tr === undefined ? null : <small className={"trust" + (tr?.crossSigningVerified ? " ok" : "")}>{tr?.crossSigningVerified ? t("dev.verified") : tr ? t("dev.unverified") : t("dev.noE2ee")}</small>;
  };
  const row = (d: Device, tap?: boolean) => {
    const inner = <><PlatIcon d={d} /><span><b>{d.display_name ?? d.device_id}</b>{state(d)}<small>{d.last_seen_ts ? stamp(d.last_seen_ts) : ""}</small></span></>;
    return tap ? <button key={d.device_id} className="ti-row st-dev" onClick={() => setSel(d.device_id)}>{inner}</button> : <div key={d.device_id} className="ti-row st-dev">{inner}</div>;
  };
  const open = list.find((d) => d.device_id === sel);
  const isMine = open === mine; // this device: its details only, nothing to verify or sign out here

  return (
    <>
      {mine && <Card title={t("dev.this")}>
        {row(mine, true)}
        {others.length > 0 && (oauth
          ? <FrameRow icon="screen" title={t("dev.manage")} onClick={() => manage()} className="accent st-out" />
          : <FrameRow icon="logout" title={t("dev.signOutOthers")} className="ti-red st-out" disabled={busy} onClick={() => confirmDialog(t("dev.signOutOthersQ"), { danger: true }).then((y) => y && void remove(others.map((d) => d.device_id)))} />)}
      </Card>}
      {!mine && others.length > 0 && (oauth
        ? <Card><FrameRow icon="screen" title={t("dev.manage")} onClick={() => manage()} className="accent st-out" /></Card>
        : <Card><FrameRow icon="logout" title={t("dev.signOutOthers")} className="ti-red st-out" disabled={busy} onClick={() => confirmDialog(t("dev.signOutOthersQ"), { danger: true }).then((y) => y && void remove(others.map((d) => d.device_id)))} /></Card>)}
      {others.length > 0 && <Card title={t("dev.others")}>{others.map((d) => row(d, true))}</Card>}
      {noUrl && <p className="ti-note">{t("dev.noUrl")}</p>}
      {pending && (
        <form className="ti-card st-pad form" onSubmit={(e) => { e.preventDefault(); remove(pending, password); }}>
          <p>{t("dev.enterPassword")}</p>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("rec.accountPassword")} autoComplete="current-password" required autoFocus />
          <button className="primary" disabled={busy}>{t("common.confirm")}</button>
          <button type="button" onClick={() => { setPending(null); setPassword(""); }}>{t("common.cancel")}</button>
        </form>
      )}
      {error && <p className="ti-note error">{error}</p>}
      {open && <DeviceSheet d={open} state={state(open)} busy={busy}
        onVerify={!isMine && trust[open.device_id] && !trust[open.device_id]!.crossSigningVerified ? () => verify(open.device_id) : undefined}
        onSignOut={isMine ? undefined : () => (oauth ? manage(open.device_id) : remove([open.device_id]))} onClose={() => setSel(null)} />}
    </>
  );
}

// ---------- account ----------

/** OAuth accounts change password / deactivate on the auth service's own page. */
function AccountPage({ action }: { action: string }) {
  const [noUrl, setNoUrl] = useState(false);
  const open = async () => {
    const url = await accountManageUrl(action).catch(() => null);
    setNoUrl(!url);
    if (url) window.open(url, "_blank", "noopener");
  };
  return (
    <>
      <Card pad hint={noUrl ? t("acc.noUrl") : undefined}><p>{t("acc.onServer")}</p></Card>
      <button className="primary" onClick={open}>{t("acc.open")}</button>
    </>
  );
}

/** Shared busy/error/done state for the account forms. */
function useForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError("");
    setDone("");
    try { setDone((await fn()) || ""); } catch (e) { setError(e instanceof NeedsPassword ? t("acc.needPassword") : errText(e)); }
    setBusy(false);
  };
  return { busy, error, done, run };
}

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const { busy, error, done, run } = useForm();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (next !== again) throw new Error(t("acc.mismatch"));
      // false: the server would otherwise sign out every other device
      await withPassword((auth) => client.setPassword(auth!, next, false), current);
      setCurrent(""); setNext(""); setAgain("");
      return t("acc.changed");
    });
  };
  return (
    <>
      <form id="pw-form" onSubmit={submit}>
        <Card>
          <label className="ti-row st-input"><input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} placeholder={t("acc.current")} autoComplete="current-password" required /></label>
          <label className="ti-row st-input"><input type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder={t("acc.new")} autoComplete="new-password" required minLength={8} /></label>
          <label className="ti-row st-input"><input type="password" value={again} onChange={(e) => setAgain(e.target.value)} placeholder={t("acc.again")} autoComplete="new-password" required /></label>
          {error && <p className="ti-note error">{error}</p>}
          {done && <div className="ti-row ti-ok"><Icon name="check" size={22} /><span><b>{done}</b></span></div>}
        </Card>
      </form>
      <button className="primary" form="pw-form" disabled={busy}>{busy ? t("common.working") : t("acc.change")}</button>
    </>
  );
}

/** Room keys to/from an Element-compatible file, for moving history to a device without key backup. */
function Keys() {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inPass, setInPass] = useState("");
  const [progress, setProgress] = useState("");
  const ex = useForm(), im = useForm();
  const exportKeys = (e: FormEvent) => {
    e.preventDefault();
    ex.run(async () => {
      if (pass !== again) throw new Error(t("keys.mismatch"));
      const text = await encryptKeyFile(await (await readyCrypto()).exportRoomKeysAsJson(), pass);
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      const saved = await saveFile(url, "element-keys.txt").finally(() => setTimeout(() => URL.revokeObjectURL(url), 1000));
      if (!saved) return;
      setPass(""); setAgain("");
      return saved.where === "downloads" ? t(isIOS ? "keys.savedFiles" : "keys.savedDownloads") : t("keys.saved");
    });
  };
  const importKeys = (e: FormEvent) => {
    e.preventDefault();
    im.run(async () => {
      const json = await decryptKeyFile(await file!.text(), inPass);
      await (await readyCrypto()).importRoomKeysAsJson(json, {
        progressCallback: (p) => { if (p.stage === "load_keys") setProgress(`${num(p.successes + p.failures)} / ${num(p.total)}`); },
      });
      setProgress(""); setInPass("");
      return t("keys.imported", { count: JSON.parse(json).length });
    });
  };
  const pw = (value: string, set: (v: string) => void, placeholder: string, auto: string) =>
    <label className="ti-row st-input"><input type="password" value={value} onChange={(e) => set(e.target.value)} placeholder={placeholder} autoComplete={auto} required /></label>;
  const status = (f: ReturnType<typeof useForm>) => <>
    {f.error && <p className="ti-note error">{f.error}</p>}
    {f.done && <div className="ti-row ti-ok"><Icon name="check" size={22} /><span><b>{f.done}</b></span></div>}
  </>;
  return (
    <>
      <form id="keys-export" onSubmit={exportKeys}>
        <Card title={t("keys.save")} hint={t("keys.about")}>
          {pw(pass, setPass, t("keys.pass"), "new-password")}
          {pw(again, setAgain, t("keys.passAgain"), "new-password")}
          {status(ex)}
        </Card>
      </form>
      <button className="primary" form="keys-export" disabled={ex.busy}>{ex.busy ? t("keys.encrypting") : t("keys.save")}</button>
      <form id="keys-import" onSubmit={importKeys}>
        <Card title={t("keys.import")}>
          {/* the whole row is the label over a hidden file input, so no browser file widget shows */}
          <label className="ti-row"><Icon name="file" size={22} /><span><b>{t("keys.pickFile")}</b></span>
            {file && <em dir="ltr">{file.name}</em>}
            <input type="file" hidden accept=".txt,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label={t("keys.file")} /></label>
          {pw(inPass, setInPass, t("keys.filePass"), "off")}
          {status(im)}
        </Card>
      </form>
      <button className="primary" form="keys-import" disabled={im.busy || !file}>{im.busy ? (progress ? t("keys.importing", { progress }) : t("preview.decrypting")) : t("keys.import")}</button>
    </>
  );
}

function Blocked() {
  useTick(client, [ClientEvent.AccountData]);
  const [busy, setBusy] = useState(false);
  const ids = client.getIgnoredUsers();
  const unblock = (id: string) => { setBusy(true); setBlocked(id, false).catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };
  if (!ids.length) return <p className="ti-note">{t("set.noBlocked")}</p>;
  return <Card>{ids.map((id) => {
    const u = client.getUser(id);
    return (
      <div key={id} className="ti-row">
        <Avatar mxc={u?.avatarUrl} name={u?.displayName ?? id} id={id} size={42} />
        <span><b><bdi>{u?.displayName ?? id}</bdi></b><small dir="ltr">{id}</small></span>
        <button className="row-btn" disabled={busy} onClick={() => unblock(id)}>{t("profile.unblock")}</button>
      </div>
    );
  })}</Card>;
}

function Deactivate() {
  const [password, setPassword] = useState("");
  const { busy, error, run } = useForm();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!(await confirmDialog(t("acc.deactivateQ"), { danger: true }))) return;
    run(async () => {
      await withPassword((auth) => client.deactivateAccount(auth, false), password);
      await logout(); // reloads into the login screen
    });
  };
  return (
    <>
      <form id="deact-form" onSubmit={submit}>
        <Card>
          <p className="ti-note st-warn">{t("acc.deactivateAbout")}</p>
          <label className="ti-row st-input"><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("rec.accountPassword")} autoComplete="current-password" required /></label>
          {error && <p className="ti-note error">{error}</p>}
        </Card>
      </form>
      <button className="danger" form="deact-form" disabled={busy}>{busy ? t("common.working") : t("acc.deactivate")}</button>
    </>
  );
}
