// The key the saved chats (chatStore.ts) are encrypted with. It's kept only wrapped by a key this code never sees:
// Android's Keystore, or the desktop's keychain. Where there's neither (the website, a Linux desktop without a keychain)
// the browser keeps it, marked as not to be read out: less, since someone who copies the whole profile has it too.
import { unwrapKey as nativeUnwrap, wrapKey as nativeWrap, isNative } from "./native.ts";
import { isDesktop, unwrapKey as desktopUnwrap, wrapKey as desktopWrap } from "./desktop.ts";

export type KeyRow = { id: "key"; wrapped?: string; key?: CryptoKey };
const AES = { name: "AES-GCM", length: 256 } as const, USE: KeyUsage[] = ["encrypt", "decrypt"];
const wrap = (raw: Uint8Array) => (isNative ? nativeWrap(raw) : isDesktop ? desktopWrap(raw) : Promise.resolve(null));
const unwrap = (s: string) => (isNative ? nativeUnwrap(s) : isDesktop ? desktopUnwrap(s) : Promise.resolve(null));
const ours = (raw: Uint8Array) => crypto.subtle.importKey("raw", raw as Uint8Array<ArrayBuffer>, AES, false, USE).finally(() => raw.fill(0));

export async function makeKey(): Promise<{ row: KeyRow; key: CryptoKey }> {
  const raw = crypto.getRandomValues(new Uint8Array(32)), wrapped = await wrap(raw);
  const key = await ours(raw);
  return { key, row: wrapped ? { id: "key", wrapped } : { id: "key", key } };
}
/** null: it can't be had any more (the phone's keys were reset, another computer's profile): what it sealed is lost. */
export async function openKey(row: KeyRow): Promise<CryptoKey | null> {
  if (row.key) return row.key;
  const raw = row.wrapped ? await unwrap(row.wrapped) : null;
  return raw?.length === 32 ? ours(raw) : null;
}
