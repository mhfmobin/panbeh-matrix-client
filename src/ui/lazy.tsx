import { lazy, Suspense, type ComponentProps, type ComponentType } from "react";

/* Screens the app can start without: their code loads on first open, or a few seconds after start (warm), whichever is
   first. The 1.8 MB main bundle is parsed before the first frame; these are ~10% of it. */

const pages = () => import("./SettingsPage.tsx"), info = () => import("./ChatInfo.tsx"), qr = () => import("./QrScan.tsx");

function later<C extends ComponentType<any>>(load: () => Promise<C>) {
  const L = lazy(() => load().then((c) => ({ default: c })));
  return (p: ComponentProps<C>) => <Suspense fallback={null}><L {...p} /></Suspense>;
}

export const Settings = later(() => pages().then((m) => m.Settings));
export const RoomInfo = later(() => info().then((m) => m.RoomInfo));
export const UserProfile = later(() => info().then((m) => m.UserProfile));
export const QrScan = later(() => qr().then((m) => m.QrScan));

/** Loads them while the app is idle, so a first open doesn't wait. */
export const warm = () => setTimeout(() => (window.requestIdleCallback ?? setTimeout)(() => { void pages(); void info(); }), 4000);
