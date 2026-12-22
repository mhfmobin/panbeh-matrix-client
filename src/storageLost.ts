// iOS ends the process that holds the page's databases while the app sleeps. Every open connection is closed for good then,
// the encryption keys' too: new messages stayed unreadable and nothing was saved until the app was started again. A
// connection of our own tells when that happens, and the page is loaded anew: it reopens on the same chat, and drafts and
// unsent messages are kept in localStorage.
import { getCall } from "./call.ts";

const AT = "panbeh.storageLost"; // when it was last loaded anew for this: not over and over
const reload = () => {
  if (document.visibilityState !== "visible") return void document.addEventListener("visibilitychange", reload, { once: true });
  if (getCall().active) return void setTimeout(reload, 5000); // after the call
  if (Date.now() - Number(sessionStorage.getItem(AT) ?? 0) < 60_000) return;
  sessionStorage.setItem(AT, String(Date.now()));
  location.reload();
};

let held: IDBDatabase | undefined; // a connection nobody holds is collected, and tells nothing

export function watchStorage() {
  const r = indexedDB.open("panbeh-alive", 1);
  r.onsuccess = () => { held = r.result; held.onclose = reload; };
}
