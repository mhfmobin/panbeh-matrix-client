// App lock: a PIN (and on Android fingerprint/face) in front of the UI. It hides the app, it doesn't encrypt storage.
// Device-wide, not per account. The headless page never shows it.
import { useSyncExternalStore } from "react";
import { hashPin, lockDelay } from "./logic.ts";
import { setSecure } from "./native.ts";

/** after: minutes hidden before it locks again (0 = as soon as the app is left). len: the PIN's length, so entry ends by itself. */
export type LockConf = { salt: string; hash: string; iter: number; len: number; after: number; bio: boolean; secure?: boolean };
const KEY = "panbeh.lock", FAILS = "panbeh.lockFails";
// ponytail: a 4-digit PIN can't resist an offline guess whatever the iterations; this only has to keep unlocking quick
const ITER = 100_000;

export const lockConf = (): LockConf | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { return null; } };
// cached so useLockConf's snapshot is the same object until the conf changes (save is the only writer)
let conf = lockConf();
const confSubs = new Set<() => void>();
const save = (c: LockConf | null) => {
  if (c) localStorage.setItem(KEY, JSON.stringify(c)); else localStorage.removeItem(KEY);
  conf = c;
  confSubs.forEach((f) => f());
};
export const onConfChange = (f: () => void) => { confSubs.add(f); return () => { confSubs.delete(f); }; };
export const useLockConf = () => useSyncExternalStore(onConfChange, () => conf);

// off: unlocked; on: covering the app; leaving: unlocked, the cover is sliding away
type Phase = "off" | "on" | "leaving";
const LEAVE_MS = 340; // 120 ms beat + 220 ms fade, see .lock-screen.leaving
let phase: Phase = conf ? "on" : "off"; // starting up locks
// "now": locked by the user from the menu (the cover animates in); "cold": startup or came back after hiding
let entry: "now" | "cold" = "cold";
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
const subs = new Set<() => void>();
const setPhase = (v: Phase) => { phase = v; subs.forEach((f) => f()); };
// counts each time the cover comes (back) up: the LockScreen's key, so a lock landing while one is still leaving gets a fresh keypad
let seq = 0;
export const lockSeq = () => seq;
const setLocked = (v: boolean) => {
  clearTimeout(leaveTimer);
  if (v) { if (phase !== "on") seq++; return setPhase("on"); }
  entry = "cold";
  setPhase("leaving");
  leaveTimer = setTimeout(() => setPhase("off"), LEAVE_MS);
};
export const isLocked = () => phase === "on";
export const onLockChange = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useLocked = () => useSyncExternalStore(onLockChange, isLocked);
export const useLockPhase = () => useSyncExternalStore(onLockChange, () => phase);
export const lockEntry = () => entry;
// The app's shortcuts (Ctrl+K, Enter in the photo editor…) don't run behind the cover: while locked a key goes to the lock
// screen's pad and nowhere else. Escape from inside the cover passes, so the forgot card can close.
let padKeys: ((e: KeyboardEvent) => void) | null = null;
export const setPadKeys = (f: (e: KeyboardEvent) => void) => { padKeys = f; return () => { if (padKeys === f) padKeys = null; }; };
addEventListener("keydown", (e) => {
  if (!isLocked() || (e.key === "Escape" && (e.target as Element).closest?.(".lock-screen"))) return;
  e.stopImmediatePropagation(); // the key's own default (Tab, Space on a focused button) still happens
  padKeys?.(e);
}, true);
/** Locks right away (menu button); nothing to lock without a PIN. */
export function lockNow() { if (!conf) return; entry = "now"; setLocked(true); }

let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  const c = conf;
  if (!c) return;
  if (document.hidden) { hiddenAt = Date.now(); if (c.after === 0) setLocked(true); }
  else if (hiddenAt && Date.now() - hiddenAt >= c.after * 60_000) setLocked(true);
});

// wrong tries survive a reload, so reloading doesn't reset the wait
type Fails = { n: number; last: number };
const fails = (): Fails => { try { return JSON.parse(localStorage.getItem(FAILS) ?? "null") ?? { n: 0, last: 0 }; } catch { return { n: 0, last: 0 }; } };
/** ms until the next try is allowed. */
export const waitLeft = () => { const f = fails(); return Math.max(0, f.last + lockDelay(f.n) - Date.now()); };

/** Whether `pin` is the PIN; wrong ones count toward the wait. */
export async function checkPin(pin: string) {
  const c = lockConf();
  if (!c) return true;
  if (waitLeft() > 0) return false;
  if ((await hashPin(pin, c.salt, c.iter)) === c.hash) { localStorage.removeItem(FAILS); return true; }
  const f = fails();
  localStorage.setItem(FAILS, JSON.stringify({ n: f.n + 1, last: Date.now() }));
  return false;
}

export async function unlock(pin: string) {
  const ok = await checkPin(pin);
  if (ok) setLocked(false);
  return ok;
}
export const unlockedByBiometric = () => { localStorage.removeItem(FAILS); setLocked(false); };

/** Sets (or changes) the PIN; other settings stay. */
export async function setPin(pin: string) {
  const c = lockConf(), salt = crypto.randomUUID();
  save({ salt, hash: await hashPin(pin, salt, ITER), iter: ITER, len: pin.length, after: c?.after ?? 5, bio: c?.bio ?? false, secure: c?.secure });
}
export const setLockOpts = (p: Partial<Pick<LockConf, "after" | "bio" | "secure">>) => { const c = conf; if (c) save({ ...c, ...p }); if (p.secure !== undefined) void setSecure(p.secure); };
/** keepLocked: the PIN is forgotten and every account is being signed out; the app stays covered until the reload. */
export function removeLock(keepLocked = false) {
  save(null);
  void setSecure(false); // the flag only lives with a PIN
  localStorage.removeItem(FAILS);
  if (!keepLocked) { clearTimeout(leaveTimer); entry = "cold"; setPhase("off"); } // no slide: nothing is left to cover
}
