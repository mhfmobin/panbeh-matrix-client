import { lang, t } from "../i18n.ts";
import { useState, type ReactNode } from "react";
import { SystemBars, SystemBarsStyle } from "@capacitor/core";
import { Icon, type IconName } from "../icons.tsx";
import { Select } from "./common.tsx";
import { Row as FrameRow } from "./InfoFrame.tsx";
import { CACHE_MB_DEFAULT } from "../mediaCache.ts";
import { mergeAutoDl, num, textScale, TEXT_SIZE, type AutoDl, type DlKind } from "../logic.ts";
import { downloadUpdate, installUpdate, isDesktop, useUpdate, type Update } from "../desktop.ts";
import { isBazaar, isNative, sysFontScale } from "../native.ts";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import NOTES from "../releaseNotes.json";

export type Prefs = { theme: "system" | "light" | "dark"; accent: string; wallpaper: string; notify: boolean; notifyDMs: boolean; notifyGroups: boolean; notifyPreview: "all" | "name" | "none"; previews: boolean; previewsEncrypted: boolean; shareLastSeen: boolean; strictDevices: boolean; searchIndex: boolean; dev: boolean; legacyCalls: boolean; enterSends: boolean; askSave: boolean;
  camQuality: "360" | "540" | "720" | "1080"; screenQuality: "720" | "1080" | "1080hi"; audioQuality: "low" | "normal" | "high";
  lowData: "off" | "auto" | "on";
  cacheMB: number; autoDl: AutoDl;
  recordMode: "voice" | "video"; noteQuality: "384" | "480" | "640"; textSize: number }; // the mic button records voice or round video; video message size (px) // media kept on the device (mediaCache.ts reads it from localStorage too) // calls: everyone's video at its lowest layer (auto = while our connection is poor)
export const ACCENTS = ["#007ded", "#8774e1", "#40a7a0", "#e5864a", "#e0578b", "#4fae4e"];

// the Android app defaults to notifying: it asks for permission on first start. The desktop app needs no permission.
export const loadPrefs = (): Prefs => migrate({ theme: "system", accent: ACCENTS[0], wallpaper: "doodle", notify: isNative || isDesktop, notifyDMs: true, notifyGroups: true, notifyPreview: "all", previews: true, previewsEncrypted: false, shareLastSeen: true, strictDevices: false, searchIndex: true, dev: false, legacyCalls: false, enterSends: true, askSave: false, camQuality: "720", screenQuality: "1080hi", audioQuality: "high", lowData: "off", cacheMB: CACHE_MB_DEFAULT, recordMode: "voice", noteQuality: "640", textSize: TEXT_SIZE.base, ...JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}") });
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

export const NETS = ["mobile", "wifi"] as const, KINDS: DlKind[] = ["photos", "videos", "files", "gifs", "voice"];
export type View = "main" | "chats" | "notify" | "privacy" | "data" | "account" | "app"
  | "devices" | "password" | "keys" | "blocked" | "deactivate" | "link" | "lock" | "emoji"
  | "language" | "devices-main" | "link-main" | "autodl" | `autodl-${typeof NETS[number]}` | `autodl-${typeof NETS[number]}-${DlKind}`;
/** Opens Settings from anywhere (main.tsx owns it). */
export let openSettings = (_v: View) => {};
export const setSettingsOpener = (f: (v: View) => void) => { openSettings = f; };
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

export const VERSION = import.meta.env.VITE_APP_VERSION ?? "dev";

// ---------- release notes (src/releaseNotes.json, by version) ----------
const ALL_NOTES = NOTES as Record<string, Record<string, string[]>>;
export const BARE = VERSION.replace(/^v/, "");
export const notes: string[] | undefined = ALL_NOTES[BARE]?.[lang];
const NOTES_SEEN = "panbeh.notesSeen";
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
/** The notes of every version after `seen` up to this one, newest first; just this one's with nothing to compare. */
export const showNotes = (seen = "") => {
  const vs = seen ? Object.keys(ALL_NOTES).filter((v) => newer(v, seen) && !newer(v, BARE) && ALL_NOTES[v][lang]).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) : [BARE];
  if (notes) alertDialog(t("notes.title", { v: ver(BARE) }), { body: vs.map((v) => <section key={v} className="notes">
    <h2>{t("notes.title", { v: ver(v) })}</h2>
    <ul dir="auto">{ALL_NOTES[v][lang].map((n, i) => <li key={i}>{n}</li>)}</ul>
  </section>) });
};
/** A new install has nothing to compare with: its version's notes count as read. */
export const skipNotes = () => { try { localStorage.setItem(NOTES_SEEN, VERSION); } catch { /* no storage */ } };
/** After an update, once: what's new in every version since the last one opened. */
export function notesAfterUpdate() {
  let seen;
  try {
    seen = localStorage.getItem(NOTES_SEEN);
    if (!notes || seen === VERSION) return;
    localStorage.setItem(NOTES_SEEN, VERSION);
  } catch { return; } // no storage: they'd show on every start
  showNotes(seen?.replace(/^v/, ""));
}

/** "0.2.0" in the language's digits. */
export const ver = (v = "") => v.replace(/\d+/g, (d) => num(+d));

/** What clicking an update offer does: download, or restart into the new version, each asked first. False if declined. */
export async function actOnUpdate(u: Update) {
  if (isBazaar) { downloadUpdate(); return false; } // opens Bazaar's update sheet, which asks; the banner then waits until restart
  const yes = u.status === "available" ? await confirmDialog(t("update.downloadQ", { v: ver(u.version) }), { ok: t("update.download") })
    : !isDesktop ? await confirmDialog(t("update.installQ", { v: ver(u.version) }), { ok: t("update.install") })
    : await confirmDialog(t("update.restartQ", { v: ver(u.version) }), { ok: t("update.restart") });
  if (!yes) return false;
  if (u.status === "available") downloadUpdate();
  else void installUpdate().then((err) => { if (err) void alertDialog(t("update.installFailed", { err })); });
  return true;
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
