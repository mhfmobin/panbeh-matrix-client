import { clearSnapshot } from "./listSnapshot.ts";
import { decodeImage, isHeicBlob, viewable } from "./heic.ts";
import { drawSvg } from "./svg.ts";
import { SVG_AUTO_MAX, SVG_TYPE, isSvgType, looksSvg, looksSvgBytes } from "./svgCore.ts";
import { t } from "./i18n.ts";
import { ClientEvent, RoomStateEvent, createClient, UNSTABLE_MSC4140_DELAYED_EVENTS, Direction, EventTimeline, EventType, Filter, SearchOrderBy, HttpApiEvent, IndexedDBStore, MatrixEvent, Method, OAuth2, Preset, SetPresence, SyncState, Visibility, type ICreateRoomStateEvent, type MatrixClient, type MatrixError, type Room } from "matrix-js-sdk";
import { AllDevicesIsolationMode, CryptoEvent, DecryptionFailureCode, decodeRecoveryKey, deriveRecoveryKeyFromPassphrase, OnlySignedDevicesIsolationMode } from "matrix-js-sdk/lib/crypto-api/index.js";
import { decryptAttachment, encryptAttachment, type IEncryptedFile } from "matrix-encrypt-attachment";
import { blurhashEncode, cleanCode, cleanRecoveryKey, endpointOf, fitSize, fmtSpan, freeCode, handOver, hasGif, isGif, normalizeServer, num, orderPacks, PACK_CAP, packImages, padToRatio, peekJson, roomName, settledAlbums, syncStatusOf, tintOf, withGif, withoutGif, withSticker, withoutSticker, type Gif, type StickerRef, type PackContent, type PackImage, type SyncStatus, type Tint, type Usage, isScheduledType } from "./logic.ts";
import { isHeadless, isIOS, isNative, nativeCancelAll, nativeLog, nativeSyncState, onKick, openAuth, setBackgroundService } from "./native.ts";
import { isDesktop, isWindowVisible, onWindowVisibility, openExternal } from "./desktop.ts";
import { confirmDialog } from "./ui/dialog.tsx";
import { CACHE_MAX_FILE, cacheClear, cacheGet, cacheHas, cachePut } from "./mediaCache.ts";
import { clearStaleBeacons, stopAll } from "./liveLocation.ts";
import { syncDrafts } from "./drafts.ts";
import { calm } from "./calm.ts";
import { chatCacheName, dropChatCache, loadChats } from "./chatStore.ts";
import { cachedEvent, cachedPage, historyName, keepEvent, startHistoryCache } from "./historyCache.ts";
import { trimSaved, trimmedPage } from "./trimReplay.ts";
import { notifiedKey } from "./notifiedCore.ts";
import { unsentKey } from "./unsentReads.ts";

type Session = { baseUrl: string; userId: string; deviceId: string; accessToken: string; refreshToken?: string; oauthClientId?: string; legacy?: boolean; perDevice?: boolean };
// several accounts, one running client at a time; switching reloads the page so every cache starts clean
const SESSIONS_KEY = "panbeh.sessions", ACTIVE_KEY = "panbeh.active", OLD_KEY = "panbeh.session", ADDING_KEY = "panbeh.adding";
if (localStorage.getItem(OLD_KEY)) { // single-account era: keep its original DB names so the crypto keys survive
  const old: Session = JSON.parse(localStorage.getItem(OLD_KEY)!);
  localStorage.setItem(SESSIONS_KEY, JSON.stringify([{ ...old, legacy: true }]));
  localStorage.setItem(ACTIVE_KEY, old.userId);
  localStorage.removeItem(OLD_KEY);
}
export const sessions = (): Session[] => JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "[]");
const setSessions = (l: Session[]) => localStorage.setItem(SESSIONS_KEY, JSON.stringify(l));
const save = (s: Session): Session => { // upsert and make active
  const old = sessions().find((x) => x.userId === s.userId);
  // a new device starts on stores of its own; a refreshed token keeps the ones it has
  const same = old?.deviceId === s.deviceId;
  const saved = { ...s, legacy: same ? old?.legacy : undefined, perDevice: same ? old?.perDevice : true };
  setSessions([...sessions().filter((x) => x.userId !== s.userId), saved]);
  localStorage.setItem(ACTIVE_KEY, s.userId);
  sessionStorage.removeItem(ADDING_KEY);
  return saved;
};
// perDevice: logins since 0.12.2. A sign-out's best-effort delete can leave an old device's stores behind (the background
// page holds them open), and a login on them failed for good ("the account in the store doesn't match")
const dbNames = (s: Session) => s.perDevice ? { sync: `panbeh-sync:${s.userId}:${s.deviceId}`, crypto: `panbeh:${s.userId}:${s.deviceId}` }
  : s.legacy ? { sync: "panbeh-sync", crypto: "panbeh" } : { sync: `panbeh-sync:${s.userId}`, crypto: `panbeh:${s.userId}` };
let current: Session | undefined; // the account the running client belongs to
export const isAdding = () => !!sessionStorage.getItem(ADDING_KEY);
export const addAccount = () => { sessionStorage.setItem(ADDING_KEY, "1"); location.reload(); };
export const cancelAdd = () => { sessionStorage.removeItem(ADDING_KEY); location.reload(); };
export async function switchAccount(userId: string) {
  localStorage.setItem(ACTIVE_KEY, userId);
  // the old account's live-location shares must not outlive its page
  if (client) await Promise.race([stopAll(client), new Promise((r) => setTimeout(r, 3000))]);
  location.hash = "";
  location.reload();
}

export let client: MatrixClient;

/** Who invited us, for invites whose stripped state has no members to name the room after (e.g. Conduit). */
function inviter(room: Room | null) {
  if (room?.getMyMembership() !== "invite") return;
  const id = room.currentState.getStateEvents(EventType.RoomMember, room.myUserId)?.getSender();
  return id && (room.getMember(id)?.name ?? id);
}
// secret-storage key the user just typed/created; handed to the SDK via getSecretStorageKey
let ssKey: [string, Uint8Array<ArrayBuffer>] | null = null;

export const savedSession = (): Session | null => sessions().find((x) => x.userId === localStorage.getItem(ACTIVE_KEY)) ?? null;
export const isOAuth = () => !!savedSession()?.oauthClientId;

// ---------- background sync health ----------

/** Pending incremental /sync requests → when they started. The server answers a long-poll within ~30s. */
const syncs = new Map<(e: Error) => void, number>();
const STALL_MS = 50_000;
/** Per-endpoint requests and bytes this minute, logged with developer options on (adb logcat on Android). */
const net = new Map<string, { n: number; bytes: number; decoded: boolean }>();
// loadPrefs lives in Settings.tsx, which imports this module
const devOn = () => { try { return !!JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}").dev; } catch { return false; } };

function count(url: string, res: Response) {
  const k = endpointOf(url), e = net.get(k) ?? { n: 0, bytes: 0, decoded: false };
  net.set(k, e);
  e.n++;
  const len = +(res.headers.get("content-length") ?? NaN);
  if (len >= 0) e.bytes += len; // what came over the wire, compressed or not
  else { e.decoded = true; res.clone().arrayBuffer().then((b) => { e.bytes += b.byteLength; }, () => {}); } // chunked: uncompressed size
}
setInterval(() => {
  if (!net.size) return;
  nativeLog("[net] " + [...net].sort((a, b) => b[1].bytes - a[1].bytes)
    .map(([k, e]) => `${k} ${e.n}× ${(e.bytes / 1024).toFixed(0)}${e.decoded ? "~" : ""}KB`).join(", "));
  net.clear();
}, 60_000);

/** The SDK's fetch. A /sync whose socket died while the phone slept can hang for minutes (its timeout is a frozen JS
 *  timer), so kick() can fail it, which drops the SDK into its normal reconnect. */
/** Start-up timings, ms since the page started, and how much the saved sync was trimmed: counts only, logged once on
 *  Android (nativeLog) and kept on window.__boot for the start-up benchmark. */
const boot = { t: {} as Record<string, number>, trim: null as null | ReturnType<typeof trimSaved>, mark(k: string) { this.t[k] ??= Math.round(performance.now()); } };
Object.assign(globalThis, { __boot: boot });

const netFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  // paging a chat back: what's kept on the device first (offline too)
  if (!isHeadless && /\/rooms\/[^/]+\/messages\?/.test(url)) { const t = trimmedPage(url); return t ? Promise.resolve(t) : cachedPage(url).then((r) => r ?? plainFetch(url, input, init)); } // a trimmed chat's first pages: on hand
  const ev = url.match(/\/rooms\/([^/]+)\/event\/([^/?]+)/);
  if (ev) {
    const [roomId, id] = [decodeURIComponent(ev[1]), decodeURIComponent(ev[2])];
    const asked = lookups.get(id); // asked for already, with the rest of its sync
    // failed: asked again, unless the cache is still loading (it gave up on a slow network already; once is enough)
    // a 401 is asked again with the SDK's own request: ours may have gone out with a token that expired since
    // (the saved one, on opening), and the SDK took its 401 for a revoked session even after refreshing, and logged out
    if (asked) return asked.then((r) => r.status !== 401 ? r.clone() : eventFetch(roomId, id, url, input, init, true), (e) => firstSyncDone ? eventFetch(roomId, id, url, input, init, true) : Promise.reject(e));
    // while the sync cache loads, from the device (historyCache.ts cachedEvent)
    return eventFetch(roomId, id, url, input, init, firstSyncDone);
  }
  if (/\/_matrix\/client\/versions$/.test(url)) return versionsFetch(url, input, init);
  if (/\/sync\?.*since=/.test(url)) return peekJson(plainFetch(url, input, init), (b: Parameters<typeof askTargets>[2]) => askTargets(url, init, b));
  return plainFetch(url, input, init);
};

/** The server's versions, as it last said: the SDK asks before it loads the sync cache, and a slow network held the
 *  whole start up (chats couldn't open) for an answer that hardly ever changes. The real one is asked for meanwhile. */
const versionsFetch = (url: string, input: RequestInfo | URL, init?: RequestInit) => {
  const key = "panbeh.versions:" + url;
  const fresh = plainFetch(url, input, init).then(async (res) => {
    if (res.ok) try { localStorage.setItem(key, await res.clone().text()); } catch { /* full or blocked: asked again next time */ }
    return res;
  });
  let saved: string | null = null;
  try { saved = localStorage.getItem(key); } catch { /* blocked */ }
  // past the first sync it's the SDK's keepalive asking whether the server is back: only the server can say
  if (!saved || firstSyncDone) return fresh;
  fresh.catch(() => {}); // offline: the saved answer stands
  return Promise.resolve(new Response(saved, { status: 200, headers: { "content-type": "application/json" } }));
};

/** An event by id: from the device first unless `net`, else the server, whose answer is kept for next time. */
const eventFetch = (roomId: string, id: string, url: string, input: RequestInfo | URL, init: RequestInit | undefined, net: boolean) =>
  (net || isHeadless ? Promise.resolve(null) : cachedEvent(id)).then((r) => r ?? limit(plainFetch(url, input, init).then((res) => {
    if (!isHeadless) void keepEvent(roomId, id, res.clone()).catch(() => {});
    return res;
  })));
/** While the sync cache loads, a target the device doesn't keep waits 2 s at most: the SDK then leaves that reaction or
 *  edit out (its target isn't loaded either), and no chat opens until the cache is in. Kept once answered, so once only. */
const limit = (res: Promise<Response>) => firstSyncDone ? res
  : Promise.race([res, new Promise<never>((_, reject) => setTimeout(() => reject(new TypeError("slow event lookup")), 2000))]);

// For each reaction or edit in a sync whose target isn't loaded, the SDK asks the server for that target (to tell whether
// it's in a thread), one at a time, and the rest of the sync, every chat after it, waits (Room.addLiveEvents). Back after
// hours, a phone waited a round trip per reaction before new messages showed. They're all asked for at once as the sync
// arrives, from the device where kept; the SDK's lookups then take these answers.
const lookups = new Map<string, Promise<Response>>();
type SyncEvent = { event_id?: string; content?: { "m.relates_to"?: { rel_type?: string; event_id?: string } } };
function askTargets(syncUrl: string, init: RequestInit | undefined, body: { rooms?: { join?: Record<string, { timeline?: { events?: SyncEvent[] } }> } }) {
  const base = syncUrl.replace(/\/sync\?.*$/, "");
  for (const [roomId, r] of Object.entries(body.rooms?.join ?? {})) {
    const evs = r.timeline?.events ?? [];
    const inSync = new Set(evs.map((e) => e.event_id));
    const room = client.getRoom(roomId);
    for (const e of evs) {
      const rel = e.content?.["m.relates_to"], id = rel?.event_id; // readable on encrypted events too
      if (!id || rel.rel_type === "m.thread" || inSync.has(id) || lookups.has(id) || room?.findEventById(id)) continue;
      const url = `${base}/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(id)}`;
      // anytime from the device: the SDK only reads where the target sits
      const p = eventFetch(roomId, id, url, url, { headers: init?.headers }, false);
      lookups.set(id, p);
      p.catch(() => {}).finally(() => setTimeout(() => lookups.delete(id), 60_000));
    }
  }
}
/** iOS, back in the app: connections may have died meanwhile without WebKit knowing, and it sends the next requests on them.
 *  So each gets a small one: with no answer soon it's aborted, which closes the connection, and what waits goes out on a new
 *  one. Six to a server; those with a token (and the preflight before each) don't share all of theirs with the rest. */
let swept = 0;
const sweep = () => {
  const stop = new AbortController(), token = client.getAccessToken(); // AbortSignal.timeout needs iOS 16
  const ask = (path: string, headers?: HeadersInit) => fetch(client.baseUrl + "/_matrix/client/" + path, { cache: "no-store", credentials: "omit", headers, signal: stop.signal }).catch(() => {});
  for (let i = 0; i < 6; i++) {
    if (token) void ask("v3/account/whoami?n=" + ++swept, { Authorization: "Bearer " + token }); // n: a preflight of its own, as each /sync has
    void ask("versions");
  }
  setTimeout(() => stop.abort(), 1500);
};

const plainFetch = (url: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const sync = /\/sync\?.*since=/.test(url), past = isIOS && /\/rooms\/[^/]+\/(messages|context)\b/.test(url); // a chat's history sleeps with the app too
  const stop = isIOS && (sync || past) ? new AbortController() : null, theirs = init?.signal; // so that kick() closes its connection
  if (stop && theirs) { if (theirs.aborted) stop.abort(theirs.reason); else theirs.addEventListener("abort", () => stop.abort(theirs.reason), { once: true, signal: stop.signal }); }
  const res = fetch(input, stop ? { ...init, signal: stop.signal } : init);
  if (devOn()) res.then((r) => count(url, r), () => {});
  if (!sync && !past) return res; // the initial sync may rightly take minutes
  return new Promise((resolve, reject) => {
    const fail = (e: Error) => { reject(e); stop?.abort(e); };
    syncs.set(fail, Date.now());
    res.then(resolve, reject).finally(() => syncs.delete(fail));
  });
};

/** Past the first sync: live events are new from here on. Unlike isInitialSyncComplete() this stays true while
 *  reconnecting, so the messages a reconnect brings in still notify. */
let firstSyncDone = false;
export const pastFirstSync = () => firstSyncDone;
const later = () => { let resolve!: () => void; const p = new Promise<void>((r) => { resolve = r; }); return { p, resolve }; };
// one each per page (switching accounts reloads it), whichever client gets there: a retried start doesn't strand them
const synced = later(), cryptoUp = later();
/** Resolves once the cached (or first) sync is in: what was tapped before then runs on the live chats. */
export const whenSynced = () => synced.p;
/** The crypto API, once the crypto store has opened (Settings can open before). */
export const readyCrypto = () => cryptoUp.p.then(() => client.getCrypto()!);

// the headers' connection line (syncStatusOf): catching up after opening (the list is the cached one) or a reconnect
let status: SyncStatus = navigator.onLine ? "updating" : "offline"; // the page opens catching up
let statusSince = Date.now();
const statusSubs = new Set<() => void>();
// navigator.onLine is only a hint: a WebView or Electron behind a VPN, or after a network switch, can say offline for good
// while everything works. A sync that came back says otherwise, until the browser reports a change again
let online = navigator.onLine;
function updateStatus(e?: unknown) {
  if (e instanceof Event) online = navigator.onLine;
  else if (e === SyncState.Syncing) online = true;
  const next = syncStatusOf(online, client?.getSyncState());
  if (next === status) return;
  if (!status) statusSince = Date.now();
  status = next;
  statusSubs.forEach((f) => f());
}
addEventListener("online", updateStatus);
addEventListener("offline", updateStatus);
export const syncStatus = () => status;
export const syncStatusSince = () => statusSince;
export const onSyncStatus = (f: () => void) => { statusSubs.add(f); return () => { statusSubs.delete(f); }; };

// the SDK writes the sync cache at most every 5 minutes and never on close: a short session would reopen on a stale
// list and replay it all. Past the first sync only, so a half-loaded state is never written; one listener for every account
if (!isHeadless) {
  const saveStore = () => { if (firstSyncDone) client.store.save(true).catch(() => {}); };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveStore(); });
  addEventListener("pagehide", saveStore);
}

/** Native nudge (network back, watchdog, interval alarm): reconnect now rather than when the frozen timers get to it.
 *  newNetwork: a pending /sync went out on the old network and will never answer, however young it is. */
function kick(newNetwork = false) {
  if (isIOS && newNetwork) sweep();
  if (client.retryImmediately()) return; // was waiting to retry
  const stalled = [...syncs].filter(([, t]) => newNetwork || Date.now() - t > STALL_MS);
  if (!stalled.length) return;
  // ponytail: Android's dead request isn't aborted, only abandoned; its socket is gone anyway
  for (const [reject] of stalled) reject(new TypeError("stalled /sync"));
  setTimeout(() => client.retryImmediately()); // after the SDK has scheduled its reconnect
}

/** The invisible background page only notifies: no presence or typing traffic. Receipts stay (they clear notifications). */
function headlessFilter(userId: string) {
  const f = new Filter(userId);
  f.setDefinition({ presence: { not_types: ["*"] }, room: { ephemeral: { not_types: ["m.typing"] } } });
  f.setUnreadThreadNotifications(true); // as the SDK's default filter
  return f;
}

const starters: (() => void)[] = [];
/** Runs f once the client is made, before it starts, for what listens to its first sync and can't be imported here. */
export const beforeStart = (f: () => void) => { starters.push(f); };

export async function start(s: Session) {
  current = s;
  // cached sync state: reopening the app shows chats instantly instead of waiting for a full initial sync
  const store = new IndexedDBStore({ indexedDB, localStorage, dbName: dbNames(s).sync });
  const c = createClient({
    ...s,
    // OAuth sessions: the SDK refreshes short-lived tokens itself and revokes them on logout
    onTokenRefresh: (t) => save({ ...sessions().find((x) => x.userId === s.userId)!, accessToken: t.accessToken, refreshToken: t.refreshToken }),
    store,
    fetchFn: netFetch,
    timelineSupport: true,
    // legacy 1:1 m.call.* calls (call.ts). Not in the headless page: it shares our device with the app's page, and two MatrixCalls would answer as one party
    disableVoip: isHeadless,
    verificationMethods: ["m.sas.v1", "m.qr_code.show.v1", "m.qr_code.scan.v1", "m.reciprocate.v1"], // emoji, or QR codes either way
    roomNameGenerator: (roomId, state) => roomName(state, inviter(c.getRoom(roomId))),
    cryptoCallbacks: {
      getSecretStorageKey: async ({ keys }) => (ssKey && keys[ssKey[0]] ? ssKey : null),
      cacheSecretStorageKey: (keyId, _info, key) => { ssKey = [keyId, key]; },
    },
  });
  firstSyncDone = false; // before client changes: the save on hide mustn't hit a store that hasn't started
  client = c;
  updateStatus(); // a switched account catches up again
  tints = null;
  c.on(ClientEvent.AccountData, (e) => { if (e.getType() === USER_EMOTES) tints = null; });
  c.on(RoomStateEvent.Events, (e) => { if (e.getType() === ROOM_EMOTES) tints = null; });
  // the cached sync's reaction and edit targets, all asked for at once too (askTargets): the SDK asks one at a time as it
  // loads the cache, and no chat could open until a phone had waited a round trip for each one the device didn't keep
  const savedSync = store.getSavedSync.bind(store);
  store.getSavedSync = async () => {
    const saved = await savedSync();
    boot.mark("savedSync");
    await calm(); // loading it keeps a phone busy for a while: after a chat tapped meanwhile has opened
    // each chat's last message and what's unread, not its last 50 events: all of them decrypted again, every start (trimReplay.ts)
    if (saved && !isHeadless) boot.trim = trimSaved(saved.roomsData, s.userId, 1);
    boot.mark("trimmed");
    if (saved) askTargets(`${s.baseUrl.replace(/\/$/, "")}/_matrix/client/v3/sync?`, { headers: { Authorization: `Bearer ${c.getAccessToken()}` } }, { rooms: saved.roomsData });
    return saved;
  };
  boot.mark("start");
  if (!isHeadless) void loadChats(s.userId); // a chat may be tapped before any of the rest is ready
  // the crypto store opens while the sync store does: neither needs the other, and each takes a while on a phone
  const crypto = c.initRustCrypto({ cryptoDatabasePrefix: dbNames(s).crypto }).then(() => null, (e: unknown) => e ?? new Error("crypto"));
  await store.startup(); // after createClient: restoring cached presence needs the client's createUser
  // token revoked elsewhere: the SDK just stops syncing, so drop the session and go back to login. But only once the
  // server says so: one stray 401 (a stale token on some request) wiped a live account and revoked it for good
  c.once(HttpApiEvent.SessionLoggedOut, () => void sessionGone(c).then((gone) => gone ? logout() : restartOnce()));
  c.on(ClientEvent.Room, (r) => { if (r.getMyMembership() === "invite") r.recalculate(); });
  const e = await crypto;
  if (e) {
    // an older version's login on another device's leftover stores: start again on stores of this device's own
    if (s.perDevice || !/doesn't match the account in the constructor/.test(String(e))) throw e;
    const fixed = { ...s, perDevice: true };
    setSessions(sessions().map((x) => (x.userId === s.userId && x.deviceId === s.deviceId ? fixed : x)));
    const old = dbNames(s); // best effort: a delete blocked by the other page stays pending
    for (const n of [`matrix-js-sdk:${old.sync}`, `${old.crypto}::matrix-sdk-crypto`, `${old.crypto}::matrix-sdk-crypto-meta`]) indexedDB.deleteDatabase(n);
    return start(fixed);
  }
  boot.mark("crypto");
  await calm();
  const backend = c.getCrypto() as unknown as { decryptEvent(ev: MatrixEvent): Promise<unknown> }, decrypt = backend.decryptEvent.bind(backend);
  backend.decryptEvent = async (ev) => { await calm(ev.getRoomId()); return decrypt(ev); };
  cryptoUp.resolve();
  applyIsolation();
  c.once(ClientEvent.Sync, () => { boot.mark("prepared"); requestAnimationFrame(() => setTimeout(() => {
    boot.mark("painted");
    if (isNative && !isHeadless) nativeLog("[boot] " + JSON.stringify(boot.t) + " trim " + JSON.stringify(boot.trim));
  })); });
  // the SDK never retries a message refused for its sender's device, even once that device turns out to be verified
  for (const e of [CryptoEvent.UserTrustStatusChanged, CryptoEvent.DevicesUpdated] as const) c.on(e, () => retryHidden(true));
  c.on(ClientEvent.Sync, (state) => { if (state === SyncState.Prepared || state === SyncState.Syncing) { firstSyncDone = true; synced.resolve(); } });
  c.on(ClientEvent.Sync, updateStatus);
  if (isNative) {
    c.on(ClientEvent.Sync, (state) => nativeSyncState(state));
    onKick(kick);
    // Android's service has a watchdog for a /sync that will never answer; iOS has no service, so the page looks itself
    if (isIOS) setInterval(() => { if ([...syncs.values()].some((t) => Date.now() - t > STALL_MS)) kick(); }, 10_000);
  }
  if (!isHeadless) { syncDrafts(); startHistoryCache(); } // before startClient: the cached and first-sync data come in during it
  starters.forEach((f) => f());
  await c.startClient({ threadSupport: true, lazyLoadMembers: true, initialSyncLimit: 30, filter: isHeadless ? headlessFilter(s.userId) : undefined });
  // a reload leaves our live-location beacons live with nothing watching or stopping them: turn them off
  // (not in the headless page: it shares the device with the app page, which may be sharing right now)
  boot.mark("startClient");
  if (!isHeadless) clearStaleBeacons(c);
  if (!shareLastSeen()) setShareLastSeen(false).catch(() => {}); // not awaited: a slow network mustn't hold the start up
  if (isNative) { // the app syncs in the background too: that mustn't show the user as online
    const away = () => { if (shareLastSeen()) void c.setSyncPresence(isHeadless || document.visibilityState === "hidden" ? SetPresence.Unavailable : undefined); };
    away();
    document.addEventListener("visibilitychange", away);
  } else if (isDesktop) { // the same while the window sits in the tray
    const away = () => { if (shareLastSeen()) void c.setSyncPresence(isWindowVisible() ? undefined : SetPresence.Unavailable); };
    away();
    onWindowVisibility(away);
  }
  if (import.meta.env.DEV) Object.assign(window, { mx: c });
  return c;
}

const deviceName = () => isIOS ? "Panbeh iOS" : isNative ? "Panbeh Android" : isDesktop ? "Panbeh Desktop" : "Panbeh Web";
const finish = (baseUrl: string, r: { user_id: string; device_id?: string; access_token?: string }) => {
  const s = { baseUrl, userId: r.user_id, deviceId: r.device_id!, accessToken: r.access_token! };
  return start(save(s));
};

export async function login(server: string, user: string, password: string) {
  const baseUrl = normalizeServer(server);
  const r = await createClient({ baseUrl }).loginRequest({
    type: "m.login.password",
    identifier: { type: "m.id.user", user },
    password,
    initial_device_display_name: deviceName(),
  });
  return finish(baseUrl, r);
}

// ---------- registration ----------

type Policy = Record<string, string | { name?: string; url?: string }> & { version?: string };
/** What signing up on this server takes: the steps of the flow we'll follow, and the terms to agree to if one is m.login.terms. */
export type RegisterInfo = { flow: string[]; policies: Policy[] };
type UiaState = { flows?: { stages: string[] }[]; params?: Record<string, { policies?: Record<string, Policy> }>; session?: string; completed?: string[]; errcode?: string };

/** Whether this server lets people sign up here; null = it doesn't (or only with email/phone, which we don't do). */
export async function registerInfo(baseUrl: string, mode: "oauth" | "password"): Promise<RegisterInfo | null> {
  const c = createClient({ baseUrl });
  if (mode === "oauth") return (await c.getAuthMetadata()).prompt_values_supported?.includes("create") ? { flow: [], policies: [] } : null;
  try {
    await c.registerRequest({}); // no username or password: servers answer with the steps, never with an account
    return null;
  } catch (e) {
    const d = (e as MatrixError).data as UiaState | undefined;
    const flow = d?.flows?.find((f) => !f.stages.some((s) => s === "m.login.email.identity" || s === "m.login.msisdn"))?.stages;
    if ((e as MatrixError).httpStatus !== 401 || !flow) return null;
    return { flow, policies: Object.values(d!.params?.["m.login.terms"]?.policies ?? {}) };
  }
}

/** Signs up and starts the new account. Steps we have no form for (a captcha…) are done on the server's own page. */
export async function register(server: string, user: string, password: string, info: RegisterInfo, token: string) {
  const baseUrl = normalizeServer(server);
  const c = createClient({ baseUrl });
  let auth: Record<string, unknown> | undefined;
  for (let round = 0; round < 10; round++) {
    try {
      return await finish(baseUrl, await c.registerRequest({ username: user, password, initial_device_display_name: deviceName(), auth: auth as never }));
    } catch (e) {
      const d = (e as MatrixError).data as UiaState | undefined;
      // an errcode on a 401 = the last step was rejected (a wrong token…); sending it again won't help
      if ((e as MatrixError).httpStatus !== 401 || !d?.session) throw e;
      if (auth && d.errcode) throw auth.type === "m.login.registration_token" ? new Error(t("register.badToken")) : e;
      const type = info.flow.find((s) => !d.completed?.includes(s));
      if (!type) throw e;
      const session = d.session;
      if (type === "m.login.dummy" || type === "m.login.terms") auth = { type, session };
      else if (type === "m.login.registration_token") auth = { type, token, session };
      else {
        // opened from the dialog's button: a popup opened after the requests above, with no click of its own, gets blocked
        if (!(await confirmDialog(t("register.fallback"), { ok: t("register.openPage") }))) throw new Error(t("common.cancelled"));
        window.open(`${baseUrl}/_matrix/client/v3/auth/${encodeURIComponent(type)}/fallback/web?session=${encodeURIComponent(session)}`, "_blank");
        if (!(await confirmDialog(t("register.fallbackDone"), { ok: t("login.continue") }))) throw new Error(t("common.cancelled"));
        auth = { session };
      }
    }
  }
  throw new Error(t("login.incomplete"));
}

// ---------- OAuth 2.0 (next-gen auth, e.g. MAS) ----------

const PENDING_KEY = "panbeh.oauthPending";
// Android and desktop: login happens in the browser, which hands the code back through the app's own URL scheme.
// MAS wants a native app's scheme to be its client_uri's host reversed.
const NATIVE_REDIRECT = "ir.panbeh.app:/oauth", NATIVE_CLIENT_URI = "https://app.panbeh.ir/";
const isApp = isNative || isDesktop;
const redirectUri = () => isApp ? NATIVE_REDIRECT : location.origin + location.pathname;
// the app's page may be recreated while the browser is in front, losing sessionStorage
const pendingStore = () => isApp ? localStorage : sessionStorage;

/** How this server logs in: on its own page (OAuth, e.g. MAS) or with a password. Throws if it isn't reachable. */
export async function loginMode(baseUrl: string) {
  const c = createClient({ baseUrl });
  if (await c.getAuthMetadata().catch(() => null)) return "oauth";
  await c.getVersions(); // no OAuth: make sure it's a Matrix server at all before asking for a password
  return "password";
}

/** Registers Panbeh with the server's auth service (once per issuer) and leaves the page for its login screen.
 *  false: the login screen was closed again (iOS, where it's a sheet over the page). */
export async function startOAuth(server: string, create = false) {
  const baseUrl = normalizeServer(server);
  const meta = await createClient({ baseUrl }).getAuthMetadata();
  const idKey = `panbeh.oauthClient:${meta.issuer}:${redirectUri()}`;
  let clientId = localStorage.getItem(idKey);
  if (!clientId) {
    // MAS only registers https web apps; over http it takes us as a "native" app with a localhost/127.0.0.1
    // redirect, but still wants an https homepage, so borrow the server's
    const https = location.protocol === "https:" && !isApp;
    clientId = await OAuth2.registerClient(meta, {
      client_name: "Panbeh", client_uri: isApp ? NATIVE_CLIENT_URI : https ? location.origin + "/" : baseUrl + "/", redirect_uris: [redirectUri()],
      application_type: https ? "web" : "native",
    });
    localStorage.setItem(idKey, clientId);
  }
  const o = new OAuth2(meta, { clientId });
  const state = crypto.randomUUID();
  pendingStore().setItem(PENDING_KEY, JSON.stringify({ state, baseUrl, ...o.context }));
  // query, not fragment: the hash is the open room
  const url = await o.generateAuthorizationCodeGrantUrl(state, redirectUri(), "query", create ? "create" : undefined);
  if (isDesktop) openExternal(url); // the browser, where the user's password manager and passkeys are
  else if (isIOS) return openAuth(url);
  else location.href = url;
  return true;
}

/** True if this page load is the auth service redirecting back to us. */
export const isOAuthCallback = () => new URLSearchParams(location.search).has("state");

export async function finishOAuth() {
  const q = new URLSearchParams(location.search);
  history.replaceState(null, "", location.origin + location.pathname); // the code is single-use; don't leave it in the URL
  const pending = JSON.parse(pendingStore().getItem(PENDING_KEY) ?? "null");
  // a forged redirect (wrong state) must not cancel the login in progress: it's dropped only once the state matches (SAST M-3)
  if (!pending || pending.state !== q.get("state")) throw new Error(t("login.incomplete"));
  pendingStore().removeItem(PENDING_KEY);
  if (q.get("error")) throw new Error(q.get("error_description") || q.get("error")!);
  const { baseUrl, clientId, deviceId } = pending;
  const meta = await createClient({ baseUrl }).getAuthMetadata();
  const tok = await new OAuth2(meta, pending).completeAuthorizationCodeGrant(q.get("code")!, redirectUri());
  const { user_id } = await createClient({ baseUrl, accessToken: tok.access_token }).whoami();
  const s = { baseUrl, userId: user_id, deviceId, accessToken: tok.access_token, refreshToken: tok.refresh_token, oauthClientId: clientId };
  return start(save(s));
}

/** The server, asked directly (refreshing the token first if it can), says this session is gone. Offline or a failed
 *  refresh isn't that: the account stays. */
const sessionGone = (c: MatrixClient) => c.http.authedRequest(Method.Get, "/account/whoami", undefined, undefined, { inhibitLogoutEmit: true })
  .then(() => false, (e) => (e as MatrixError).errcode === "M_UNKNOWN_TOKEN");
/** The SDK stopped syncing over a 401 the server doesn't stand by: start it again, by a reload, once a minute at most.
 *  Within the minute it waits rather than skips: a stopped sync with nothing left to restart it stayed on "Connecting…". */
function restartOnce() {
  const key = "panbeh.restartedAt", last = +(sessionStorage.getItem(key) ?? 0);
  setTimeout(() => {
    sessionStorage.setItem(key, String(Date.now()));
    location.reload();
  }, Math.max(0, last + 60_000 - Date.now()));
}

export async function logout() {
  // drop only this account, first, so a hang below can't leave a dead session behind
  const left = sessions().filter((x) => x.userId !== current?.userId);
  if (current) localStorage.removeItem(`panbeh.drafts:${current.userId}`);
  if (current) localStorage.removeItem(`panbeh.profile:${current.userId}`);
  if (current) localStorage.removeItem(`panbeh.outbox:${current.userId}`); // sendQueue.ts
  if (current) clearSnapshot(current.userId);
  if (current) indexedDB.deleteDatabase(`panbeh-search:${current.userId}`); // searchIndex.ts's local message index
  if (current) indexedDB.deleteDatabase(`panbeh-voicetext:${current.userId}`); // voiceTextStore.ts: voice messages' text
  if (current) localStorage.removeItem(`panbeh.voiceTextRooms:${current.userId}`); // voiceTextStore.ts: chats that turn voice into text
  if (current) indexedDB.deleteDatabase(historyName(current.userId));
  if (current) await dropChatCache(current.userId, true).catch(() => {}); // chatStore.ts: what recent chats open on
  setSessions(left);
  if (left.length) localStorage.setItem(ACTIVE_KEY, left[0].userId); else localStorage.removeItem(ACTIVE_KEY);
  if (isNative) { nativeCancelAll(); if (!left.length) setBackgroundService(false); }
  // our live-location shares must not outlive this page: stop the GPS watch and timer, turn the beacons non-live
  if (client) await Promise.race([stopAll(client), new Promise((r) => setTimeout(r, 3000))]);
  // client is unset if start() failed before creating it (boot error screen)
  await client?.logout(true).catch(() => {});
  // also wipes the rust crypto IndexedDB
  // ponytail: 3s cap; a blocked IDB delete would otherwise hang sign-out forever
  await Promise.race([client?.clearStores().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  // clearStores can leave the rust crypto DBs behind; best effort, a blocked delete just stays pending
  if (current) for (const n of ["matrix-sdk-crypto", "matrix-sdk-crypto-meta"]) indexedDB.deleteDatabase(`${dbNames(current).crypto}::${n}`);
  mediaCache.forEach((p) => p.then(URL.revokeObjectURL, () => {}));
  await cacheClear();
  if (current) await dropChatCache(current.userId, true).catch(() => {}); // one being opened at the time of the first may have come after it
  if (current) localStorage.removeItem(unsentKey(current.userId));
  if (current) localStorage.removeItem(notifiedKey(current.userId)); // last: a message until the sync stopped would put it back
  location.reload();
}

/** Every account off this device (the app lock's PIN was forgotten): the others first, then this one, which reloads. */
export async function logoutAll() {
  const others = sessions().filter((x) => x.userId !== current?.userId);
  setSessions(sessions().filter((x) => x.userId === current?.userId));
  await Promise.race([Promise.all(others.map((s) => createClient({ baseUrl: s.baseUrl, accessToken: s.accessToken }).logout(true).catch(() => {}))),
    new Promise((r) => setTimeout(r, 3000))]);
  for (const s of others) {
    const db = dbNames(s);
    // best effort, as in logout(): a blocked delete stays pending
    for (const n of [`matrix-js-sdk:${db.sync}`, `${db.crypto}::matrix-sdk-crypto`, `${db.crypto}::matrix-sdk-crypto-meta`, `panbeh-search:${s.userId}`, `panbeh-voicetext:${s.userId}`, historyName(s.userId), chatCacheName(s.userId)]) indexedDB.deleteDatabase(n);
    localStorage.removeItem(`panbeh.drafts:${s.userId}`);
    localStorage.removeItem(`panbeh.profile:${s.userId}`);
    localStorage.removeItem(`panbeh.outbox:${s.userId}`);
    localStorage.removeItem(`panbeh.voiceTextRooms:${s.userId}`);
    localStorage.removeItem(notifiedKey(s.userId));
    localStorage.removeItem(unsentKey(s.userId));
    clearSnapshot(s.userId);
  }
  await logout();
}

// ---------- E2EE: recovery ----------

/** "unlock" = account has secret storage we can load; "setup" = nothing yet; "ok" = done. */
export async function recoveryState(): Promise<"ok" | "unlock" | "setup"> {
  const crypto = client.getCrypto()!;
  if ((await crypto.isCrossSigningReady()) && (await crypto.getSessionBackupPrivateKey())) return "ok";
  return (await client.secretStorage.getDefaultKeyId()) ? "unlock" : "setup";
}

/** Accepts either the recovery key or the security passphrase. */
export async function unlock(input: string) {
  const crypto = client.getCrypto()!;
  const found = await client.secretStorage.getKey();
  if (!found) throw new Error(t("recovery.notSetUp"));
  const [keyId, info] = found;
  let key: Uint8Array<ArrayBuffer> | undefined;
  try { key = decodeRecoveryKey(cleanRecoveryKey(input)); } catch {
    // not a key: the passphrase, exactly as typed. An account without one was given something that isn't a key at all
    if (!info.passphrase) throw new Error(t("recovery.badKey"));
    key = await deriveRecoveryKeyFromPassphrase(input, info.passphrase.salt, info.passphrase.iterations);
  }
  if (!(await client.secretStorage.checkKey(key, info))) throw new Error(t("recovery.wrongKey"));
  ssKey = [keyId, key];
  await crypto.bootstrapCrossSigning({}); // pulls cross-signing keys from secret storage, signs this device
  await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
  await crypto.checkKeyBackupAndEnable();
  crypto.restoreKeyBackup().catch(console.warn); // old message keys, in the background
}

/** Fresh setup: new cross-signing + secret storage + key backup. Returns the recovery key to show once.
 *  OAuth accounts have no password: the server's auth service approves the upload instead. */
export async function setupRecovery(password?: string) {
  const crypto = client.getCrypto()!;
  let recoveryKey = "";
  await crypto.bootstrapCrossSigning({
    setupNewCrossSigning: true,
    authUploadDeviceSigningKeys: async (makeRequest) => {
      if (password) return void await makeRequest({ type: "m.login.password", identifier: { type: "m.id.user", user: client.getSafeUserId() }, password });
      try { await makeRequest(null); } catch (e) {
        // first upload needs no auth; replacing existing keys must be approved in the auth service (MSC4312)
        const params = (e as MatrixError).data?.params as Record<string, { url?: string }> | undefined;
        const url = params?.["m.oauth"]?.url ?? params?.["org.matrix.cross_signing_reset"]?.url;
        if (!url) throw e;
        window.open(url, "_blank");
        if (!(await confirmDialog(t("recovery.confirmReset")))) throw new Error(t("common.cancelled"));
        await makeRequest(null);
      }
    },
  });
  await crypto.bootstrapSecretStorage({
    setupNewSecretStorage: true,
    setupNewKeyBackup: true,
    createSecretStorageKey: async () => {
      const k = await crypto.createRecoveryKeyFromPassphrase();
      recoveryKey = k.encodedPrivateKey!;
      return k;
    },
  });
  return recoveryKey;
}

// ---------- media ----------

type FileContent = { url?: string; file?: IEncryptedFile & { url: string; mimetype?: string }; info?: { mimetype?: string }; msgtype?: string };
const mediaCache = new Map<string, Promise<string>>();

/** Downloads with byte progress. Plain fetch (the SDK's request can't report progress); null if the token was refused. */
async function fetchProgress(url: URL, onProgress: (loaded: number, total: number) => void, size?: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${client.getAccessToken()}` }, signal });
  if (res.status === 401) return null; // expired OAuth token: the SDK path refreshes it
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = +(res.headers.get("content-length") ?? 0) || size || 0;
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (const r = res.body.getReader(); ;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  return new Blob(parts as BlobPart[]).arrayBuffer();
}

/** Blob URL for an mxc (authenticated media, decrypting if needed). Cached for the session.
 *  `onProgress` reports bytes for the download this call starts (not for one already cached or running); `signal` cancels it.
 *  `keep`: kept on the device for good, outside the media cache's size cap (custom emoji and stickers). */
export function mediaUrl(c: FileContent, thumb?: { w: number; h: number }, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal, keep?: boolean): Promise<string> | null {
  const cacheKey = mediaKey(c, thumb);
  if (!cacheKey) return null;
  let p = mediaCache.get(cacheKey);
  if (!p) {
    p = mediaBytes(c, thumb, onProgress, signal, keep)
      .catch((e) => (thumb && !c.file ? svgInstead(c, e) : Promise.reject(e)))
      // typed so <audio>/<video> don't have to sniff; thumbnails may be another image type, so leave those untyped
      .then(async (buf) => {
        const b = new Blob([c.file ? await decryptAttachment(buf, c.file) : buf], { type: thumb ? "" : c.info?.mimetype ?? c.file?.mimetype ?? "" });
        if (c.msgtype === "m.file") return URL.createObjectURL(b); // a file attachment downloads as sent
        // a HEIC photo or its thumbnail: as a JPEG to show; an SVG: cleaned, with the file as sent kept for Save
        const shown = await viewable(b), url = URL.createObjectURL(shown);
        if (shown !== b && isSvgType(shown.type)) originals.set(url, URL.createObjectURL(new Blob([b], { type: SVG_TYPE })));
        return url;
      });
    p.catch(() => mediaCache.delete(cacheKey));
    mediaCache.set(cacheKey, p);
  }
  return p;
}

/** Shown SVG (cleaned) → the file as it was sent, both blob URLs: Save and Share hand over the original. */
const originals = new Map<string, string>();
export const originalUrl = (shown: string) => originals.get(shown) ?? shown;

/** Thumbnail requests that failed, then whose file turned out not to be an SVG: not downloaded again this session. */
const notSvg = new Set<string>();
/** A server can't make a thumbnail of an SVG (and mustn't serve one as a thumbnail). Where one failed (avatars, link
 *  previews, emoji: their type isn't known up front), the file itself if it's an SVG small enough to show by itself. */
async function svgInstead(c: FileContent, e: unknown): Promise<ArrayBuffer> {
  const mxc = c.url!;
  if (notSvg.has(mxc)) throw e;
  const ac = new AbortController();
  const buf = await mediaBytes({ url: mxc }, undefined, (loaded, total) => { if (Math.max(loaded, total) > SVG_AUTO_MAX) ac.abort(); }, ac.signal).catch(() => null);
  if (buf && looksSvgBytes(new Uint8Array(buf))) return buf;
  notSvg.add(mxc);
  throw e;
}

/** Downloads running now, by cache key: a prefetch and an open of the same file share one. */
const fetching = new Map<string, Promise<ArrayBuffer>>();

/** An mxc's bytes as stored (still encrypted): from the media cache, else downloaded and kept there. */
function mediaBytes(c: FileContent, thumb?: { w: number; h: number }, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal, keep?: boolean) {
  const key = mediaKey(c, thumb)!;
  let p = fetching.get(key);
  if (!p) {
    const mxc = (c.file?.url ?? c.url)!;
    // encrypted media can't be thumbnailed server-side; any resize arg switches the SDK to /thumbnail
    const t = thumb && !c.file ? thumb : undefined;
    // only on a cache miss: the chat list drawn from its snapshot asks for avatars before the client exists
    const download = () => {
      const http = new URL(client.mxcUrlToHttp(mxc, t?.w, t?.h, t && "scale", false, true, true)!);
      // through the SDK, not fetch: OAuth access tokens expire every few minutes and it refreshes them
      const viaSdk = () => client.http.authedRequest<Blob>(Method.Get, http.pathname, Object.fromEntries(http.searchParams), undefined,
        { baseUrl: http.origin, prefix: "", rawResponseBody: true }).then((b) => b.arrayBuffer());
      return (onProgress ? fetchProgress(http, onProgress, (c.info as { size?: number } | undefined)?.size, signal).then((b) => b ?? viaSdk()) : viaSdk())
        .then((buf) => { cachePut(key, buf, keep); return buf; });
    };
    p = cacheGet(key).then((hit) => hit ?? download()).finally(() => fetching.delete(key));
    fetching.set(key, p);
  }
  return p;
}

/** Auto-download of videos, files and voice: into the media cache only (no blob kept in memory), so opening needs no network. */
export function prefetch(c: FileContent) {
  const key = mediaKey(c), size = (c.info as { size?: number } | undefined)?.size ?? 0;
  if (!key || size > CACHE_MAX_FILE || mediaCache.has(key) || fetching.has(key)) return;
  void cacheHas(key).then((y) => { if (!y) return mediaBytes(c); }).catch(() => {});
}

const mediaKey = (c: FileContent, thumb?: { w: number; h: number }) => {
  const mxc = c.file?.url ?? c.url;
  return mxc && mxc + (thumb && !c.file ? `@${thumb.w}` : "");
};

/** Whether mediaUrl() with these arguments would need no download: loaded this session or kept in the media cache. */
export async function isCached(c: FileContent, thumb?: { w: number; h: number }) {
  const k = mediaKey(c, thumb);
  return !!k && (mediaCache.has(k) || await cacheHas(k));
}

/** sendAt: uploaded now, sent then (scheduleMessage). */
type SendOpts = { onProgress?: (loaded: number, total: number) => void; abort?: AbortController; caption?: string; onUploaded?: () => void; asFile?: boolean; sendAt?: number };

/** `extra` is merged over the generated content (voice messages set msgtype, duration, waveform). A caption goes in body (MSC2530), the name in filename. */
export async function sendFile(room: Room, file: File, threadId: string | null, replyTo?: MatrixEvent, extra?: Record<string, unknown>, opts: SendOpts = {}) {
  const { onProgress, abort, caption, asFile } = opts;
  const up = { progressHandler: onProgress && (({ loaded, total }: { loaded: number; total: number }) => onProgress(loaded, total)), abortController: abort };
  const encrypted = client.getCrypto() ? await client.getCrypto()!.isEncryptionEnabledInRoom(room.roomId) : false;
  if (!asFile && !extra?.msgtype) file = await compressImage(file); // not voice notes; album tags still compress
  // pickers may give an SVG no type: it would go as a nameless file
  if ((!file.type || file.type === "application/octet-stream") && looksSvg(await file.slice(0, 8192).text())) file = new File([file], file.name, { type: SVG_TYPE, lastModified: file.lastModified });
  const info: Record<string, unknown> = { mimetype: file.type, size: file.size };
  const msgtype = asFile ? "m.file" : file.type.startsWith("image/") ? "m.image" : file.type.startsWith("video/") ? "m.video" : "m.file";
  let thumb: { blob: Blob; w: number; h: number; type: string } | undefined; // a preview picture to go with it
  if (msgtype === "m.image" && isSvgType(file.type)) { // sent as it is (a vector stays sharp), with a PNG for apps that can't show SVG
    const { thumb: t, ...s } = await svgInfo(file);
    Object.assign(info, s);
    thumb = t && { ...t, type: "image/png" };
  } else if (msgtype === "m.image") Object.assign(info, await imageInfo(file));
  // encrypted rooms: the file goes up encrypted and the event carries its key (`file`); otherwise a plain `url`
  const put = async (data: Blob, type: string, o: typeof up) => {
    if (!encrypted) return { url: (await client.uploadContent(data, { type, ...o })).content_uri };
    const { data: enc, info: fileInfo } = await encryptAttachment(await data.arrayBuffer());
    const { content_uri } = await client.uploadContent(new Blob([enc]), { type: "application/octet-stream", includeFilename: false, ...o });
    return { file: { ...fileInfo, url: content_uri, mimetype: type } };
  };
  if (msgtype === "m.video") { // size, duration and a poster frame, so bubbles (ours and other clients') are right before any download
    const { thumb: t, ...v } = await videoInfo(file);
    Object.assign(info, v);
    thumb = t && { ...t, type: "image/jpeg" };
  }
  if (thumb) {
    const t = await put(thumb.blob, thumb.type, { abortController: abort, progressHandler: undefined });
    if (t.file) info.thumbnail_file = t.file; else info.thumbnail_url = t.url;
    info.thumbnail_info = { mimetype: thumb.type, size: thumb.blob.size, w: thumb.w, h: thumb.h };
  }

  const content: Record<string, unknown> = { msgtype, body: caption || file.name, ...(caption && { filename: file.name }), ...extra, info: { ...info, ...(extra?.info as object) } };
  const uploaded = await put(file, file.type, up);
  if (encrypted) content.file = uploaded.file; else content.url = uploaded.url;
  if (abort?.signal.aborted) return;
  if (replyTo) content["m.relates_to"] = { "m.in_reply_to": { event_id: replyTo.getId() } };
  opts.onUploaded?.();
  if (opts.sendAt) return void await scheduleMessage(room, content, opts.sendAt);
  await client.sendMessage(room.roomId, threadId, content as never);
  if (isGif(content)) saveGif(content as Gif).catch(() => { /* still sent, just not saved */ });
}

// ---------- pending uploads (shown as bubbles until the SDK's local echo takes over) ----------

export type Upload = {
  id: number; roomId: string; threadId: string | null; file: File; previewUrl?: string; extra?: Record<string, unknown>;
  album?: { id: string; n: number; i: number }; // from the album tag in extra: its bubble groups with the others
  framed?: boolean; // goes out with a caption or reply, so its bubble is sized as one
  caption?: string; replyTo?: MatrixEvent; sendAt?: number; // what it sends with (a cancelled album sibling hands these on)
  started?: boolean; // its message is being built: too late to hand it a caption
  done?: boolean; // album photo uploaded: stays (no ring) until its siblings are, so the album is one bubble
  loaded: number; total: number; error?: string; abort: AbortController; retry: () => void;
};
let uploads: Upload[] = [];
const subs = new Set<() => void>();
const emit = (u: Upload[]) => { uploads = u; subs.forEach((f) => f()); };
const patch = (id: number, p: Partial<Upload>) => emit(uploads.map((u) => (u.id === id ? { ...u, ...p } : u)));
export const subscribeUploads = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const getUploads = () => uploads;

function removeUpload(id: number) {
  const u = uploads.find((x) => x.id === id);
  if (!u) return;
  if (u.previewUrl) URL.revokeObjectURL(u.previewUrl);
  emit(uploads.filter((x) => x !== u));
}
/** Album uploads whose whole album is done leave the list together. */
const settle = () => settledAlbums(uploads).forEach(removeUpload);
/** Cancel (aborts a running upload) and remove. Its caption and reply move to a sibling (else the caption goes as text). */
export function cancelUpload(id: number) {
  const u = uploads.find((x) => x.id === id);
  if (!u) return;
  u.abort.abort();
  const { caption: c, replyTo: r } = u, h = u.album && !u.done ? handOver(u, { caption: !!c, reply: !!r }, uploads) : {};
  const { "app.panbeh.album": _, ...rich } = u.extra ?? {};
  removeUpload(id);
  if (h.caption) { const sib = uploads.find((x) => x.id === h.caption)!; patch(h.caption, { caption: c, framed: true, extra: { ...rich, "app.panbeh.album": sib.extra?.["app.panbeh.album"] } }); }
  if (h.reply) patch(h.reply, { replyTo: r, framed: true });
  if (h.asText) {
    const content: Record<string, unknown> = { msgtype: "m.text", ...rich, body: c };
    if (r) content["m.relates_to"] = { "m.in_reply_to": { event_id: r.getId() } };
    const room = client.getRoom(u.roomId);
    (u.sendAt && room ? scheduleMessage(room, content, u.sendAt) : client.sendMessage(u.roomId, u.threadId, content as never)).catch(() => { /* gone with the cancel */ });
  }
  settle();
}

let queue: Promise<unknown> = Promise.resolve(); // one upload at a time, in order
let nextId = 1;

export function startUpload(room: Room, file: File, threadId: string | null, replyTo?: MatrixEvent, extra?: Record<string, unknown>, caption?: string, asFile?: boolean, sendAt?: number) {
  const id = nextId++;
  // a voice note plays from here while it uploads; other audio is a plain file row (the bubble would render it as an <img>)
  const preview = !asFile && (/^(image|video)\//.test(file.type) || (!!extra && file.type.startsWith("audio/")));
  const run = () => {
    const abort = new AbortController();
    patch(id, { abort, error: undefined, loaded: 0, started: false });
    queue = queue.then(async () => {
      const u = uploads.find((x) => x.id === id); // read late: a cancelled sibling may have handed it a caption or reply
      if (abort.signal.aborted || !u) return;
      patch(id, { started: true });
      try {
        await sendFile(room, file, threadId, u.replyTo, u.extra, {
          caption: u.caption, asFile, sendAt, abort, onProgress: (loaded, total) => patch(id, { loaded, total }),
          onUploaded: () => (u.album ? patch(id, { done: true }) : removeUpload(id)),
        });
      } catch (e) {
        if (!abort.signal.aborted && !uploads.find((x) => x.id === id)?.done) patch(id, { error: (e as Error).message || "error" });
      }
      settle();
    });
  };
  emit([...uploads, {
    id, roomId: room.roomId, threadId, file, extra, album: extra?.["app.panbeh.album"] as Upload["album"], previewUrl: preview ? URL.createObjectURL(file) : undefined, framed: !!(caption || replyTo), caption, replyTo, sendAt,
    loaded: 0, total: file.size, abort: new AbortController(), retry: run,
  }]);
  run();
}

/** Downscale photos to 1280px JPEG; keeps the original for gif/svg (sent as it is: svgInfo) or if the result isn't smaller. A HEIC is always
 *  converted: nothing else could show it (and its EXIF location goes with it). */
async function compressImage(file: File): Promise<File> {
  const heic = await isHeicBlob(file);
  if (!heic && !/^image\/(jpeg|png|webp|bmp)$/.test(file.type)) return file;
  try {
    const bmp = await decodeImage(file);
    const { w, h } = fitSize(bmp.width, bmp.height);
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // JPEG has no alpha
    ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.82));
    if (!blob || (!heic && blob.size >= file.size)) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
}

/** Size, duration (ms) and a first-frame JPEG of a video; whatever the browser could decode, possibly nothing. */
function videoInfo(file: File): Promise<{ w?: number; h?: number; duration?: number; [BLURHASH]?: string; thumb?: { blob: Blob; w: number; h: number } }> {
  const url = URL.createObjectURL(file);
  const v = Object.assign(document.createElement("video"), { muted: true, playsInline: true, preload: "auto", src: url });
  return new Promise((resolve) => {
    let r: Awaited<ReturnType<typeof videoInfo>> = {};
    const done = () => { clearTimeout(timer); v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); resolve(r); };
    const timer = setTimeout(done, 10_000); // some codecs never seek
    v.onerror = done;
    v.onloadedmetadata = () => {
      if (!v.videoWidth) return done(); // audio only
      r = { w: v.videoWidth, h: v.videoHeight, ...(Number.isFinite(v.duration) && { duration: Math.round(v.duration * 1000) }) } as typeof r;
      v.currentTime = Number.isFinite(v.duration) ? Math.min(0.1, v.duration / 2) : 0.1; // frame 0 is often black
    };
    v.onseeked = () => {
      const { w, h } = fitSize(v.videoWidth, v.videoHeight, 800);
      const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
      canvas.getContext("2d")!.drawImage(v, 0, 0, w, h);
      r[BLURHASH] = blurhashOf(canvas, w, h);
      canvas.toBlob((blob) => { if (blob) r.thumb = { blob, w, h }; done(); }, "image/jpeg", 0.8);
    };
  });
}

/** MSC2448: a blurred stand-in other clients (Element) and ours show before the media is downloaded. */
export const BLURHASH = "xyz.amorgan.blurhash";
function blurhashOf(src: CanvasImageSource, w: number, h: number) {
  const s = fitSize(w, h, 32), c = Object.assign(document.createElement("canvas"), { width: s.w, height: s.h });
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, s.w, s.h);
  return blurhashEncode(ctx.getImageData(0, 0, s.w, s.h).data, s.w, s.h);
}

/** An SVG's shown size, blurhash and an 800px PNG of it; nothing if it can't be drawn (it still goes, as it is). */
async function svgInfo(file: File): Promise<{ w?: number; h?: number; [BLURHASH]?: string; thumb?: { blob: Blob; w: number; h: number } }> {
  const d = await drawSvg(file, 800).catch(() => null);
  if (!d) return {};
  const { canvas } = d, blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  return { w: d.w, h: d.h, [BLURHASH]: blurhashOf(canvas, canvas.width, canvas.height), ...(blob && { thumb: { blob, w: canvas.width, h: canvas.height } }) };
}

const imageInfo = (file: File) =>
  createImageBitmap(file).then((b) => ({ w: b.width, h: b.height, [BLURHASH]: blurhashOf(b, b.width, b.height) }), () => ({}));

export const avatarUrl = (mxc: string | null | undefined, size = 96) =>
  mxc ? mediaUrl({ url: mxc }, { w: size, h: size }) : null;

// ---------- rooms ----------

const ENCRYPTION: ICreateRoomStateEvent = { type: EventType.RoomEncryption, state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } };

/** Record a DM in m.direct (is_direct only lives on the invite event, so clients must keep this list). */
export async function addDirect(userId: string, roomId: string) {
  const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, string[]>>() ?? {};
  if (direct[userId]?.includes(roomId)) return;
  await client.setAccountData(EventType.Direct, { ...direct, [userId]: [...(direct[userId] ?? []), roomId] });
}

/** A DM: listed in m.direct, or an invite flagged is_direct. */
export function isDirect(room: Room) {
  const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, string[]>>() ?? {};
  return !!room.getDMInviter() || Object.values(direct).some((ids) => ids.includes(room.roomId));
}

/** The other person in a DM (m.direct, else the one other joined member). */
export function dmPeer(room: Room) {
  const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, string[]>>() ?? {};
  return Object.entries(direct).find(([, ids]) => ids.includes(room.roomId))?.[0]
    ?? room.getJoinedMembers().find((m) => m.userId !== client.getSafeUserId())?.userId;
}

/** MSC4153 "exclude insecure devices", opt-in (Settings › Privacy): message keys only go to, and messages are only shown
 *  from, devices their owner cross-signed, so a device a homeserver slips in reads nothing. Off by default, like Element:
 *  keys go to every device and nothing blocks sending; red shields and the identity banner warn instead. A new pref name,
 *  so everyone who had the old default-on `signedOnly` starts off. Kept in prefs (localStorage) for the headless page too. */
export const strictDevices = () => { try { return JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}").strictDevices === true; } catch { return false; } };
export function applyIsolation(on = strictDevices()) {
  client.getCrypto()?.setDeviceIsolationMode(on ? new OnlySignedDevicesIsolationMode() : new AllDevicesIsolationMode(false));
  retryHidden(); // messages the stricter mode hid show at once when it's turned off (the SDK only retries when new keys arrive)
}

/** Refused for who sent them, not for a missing key: worth another try whenever someone's trust or devices change. */
const TRUST_FAILURES = new Set([DecryptionFailureCode.UNSIGNED_SENDER_DEVICE, DecryptionFailureCode.UNKNOWN_SENDER_DEVICE, DecryptionFailureCode.SENDER_IDENTITY_PREVIOUSLY_VERIFIED]);
// ponytail: live timelines only; a hidden message in an older window or a thread comes back on the next start
function retryHidden(trustOnly = false) {
  const crypto = client.getCrypto();
  if (!crypto) return;
  for (const r of client.getRooms()) for (const e of r.getLiveTimeline().getEvents())
    if (e.isDecryptionFailure() && (!trustOnly || TRUST_FAILURES.has(e.decryptionFailureReason!)))
      void e.attemptDecryption(crypto as Parameters<MatrixEvent["attemptDecryption"]>[0], { isRetry: true }).catch(() => {});
}

// presence: others see us as offline when off. Kept in prefs (localStorage) so it applies at startup too.
export const shareLastSeen = () => JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}").shareLastSeen !== false;
export const setShareLastSeen = (on: boolean) => client.setSyncPresence(on ? undefined : SetPresence.Offline);

/** Joined DM room id with the user, if any. */
export function findDM(userId: string) {
  const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, string[]>>() ?? {};
  return direct[userId]?.find((id) => client.getRoom(id)?.getMyMembership() === "join");
}

/** Existing joined DM with the user, or a new encrypted one. Returns the room id. */
export async function openDM(userId: string) {
  const existing = findDM(userId);
  if (existing) return existing;
  const { room_id } = await client.createRoom({ is_direct: true, invite: [userId], preset: Preset.TrustedPrivateChat, initial_state: [ENCRYPTION] });
  await addDirect(userId, room_id);
  return room_id;
}

export type NewChat = {
  kind: "group" | "space"; name: string; topic?: string; avatar?: File | null;
  invite: string[]; encrypted: boolean; alias?: string;
  /** a space whose members may join without an invite (join rule "restricted", room v8+) */
  restrictTo?: string;
};

export async function createChat(o: NewChat) {
  const initial_state: ICreateRoomStateEvent[] = [];
  if (o.avatar) initial_state.push({ type: EventType.RoomAvatar, state_key: "", content: { url: await uploadAvatar(o.avatar) } });
  if (o.encrypted && o.kind === "group") initial_state.push(ENCRYPTION);
  // initial_state wins over the preset's join rule
  if (o.restrictTo) initial_state.push({ type: EventType.RoomJoinRules, state_key: "", content: { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: o.restrictTo }] } });
  const { room_id } = await client.createRoom({
    name: o.name,
    topic: o.topic || undefined,
    invite: o.invite,
    preset: o.alias ? Preset.PublicChat : Preset.PrivateChat,
    visibility: o.alias ? Visibility.Public : Visibility.Private,
    room_alias_name: o.alias || undefined,
    creation_content: o.kind === "space" ? { type: "m.space" } : undefined,
    initial_state,
  });
  if (o.kind === "group") await allowCalls(room_id).catch(() => {});
  return room_id;
}

/** Lets ordinary members join calls: their m.call.member state events need power 0 (what Element's rooms set too). */
export async function allowCalls(roomId: string) {
  const pl = await client.getStateEvent(roomId, EventType.RoomPowerLevels, "");
  await client.sendStateEvent(roomId, EventType.RoomPowerLevels, { ...pl, events: { ...pl.events, [EventType.GroupCallMemberPrefix]: 0 } } as never);
}

const uploadAvatar = async (file: File) => (await client.uploadContent(file)).content_uri;

/** Returns the new mxc. */
export async function setMyAvatar(file: File) {
  const url = await uploadAvatar(file);
  await client.setAvatarUrl(url);
  return url;
}

export const setRoomAvatar = async (roomId: string, file: File) =>
  client.sendStateEvent(roomId, EventType.RoomAvatar, { url: await uploadAvatar(file) }, "");

/** A space's child room ids; a child without `via` counts as removed. */
export const spaceChildren = (spaceId: string) =>
  client.getRoom(spaceId)?.currentState.getStateEvents(EventType.SpaceChild)
    .filter((e) => Array.isArray(e.getContent().via)).map((e) => e.getStateKey()!) ?? [];

/** The room's own m.space.parent side of the link, best effort: lets other clients and "space members" join rules find
 *  the space. An unknown room (just created, not synced yet) is tried anyway. */
async function setParent(roomId: string, spaceId: string, content: object) {
  const room = client.getRoom(roomId);
  if (room && !room.currentState.maySendStateEvent(EventType.SpaceParent, client.getSafeUserId())) return;
  await client.sendStateEvent(roomId, EventType.SpaceParent, content as never, spaceId).catch(() => {});
}

export async function addToSpace(spaceId: string, roomId: string) {
  const via = [client.getDomain()!];
  await client.sendStateEvent(spaceId, EventType.SpaceChild, { via }, roomId);
  const others = client.getRoom(roomId)?.currentState.getStateEvents(EventType.SpaceParent).some((e) => e.getStateKey() !== spaceId && e.getContent().via);
  await setParent(roomId, spaceId, { via, canonical: !others });
}

export async function removeFromSpace(spaceId: string, roomId: string) {
  await client.sendStateEvent(spaceId, EventType.SpaceChild, {}, roomId);
  if (client.getRoom(roomId)?.currentState.getStateEvents(EventType.SpaceParent, spaceId)?.getContent().via) await setParent(roomId, spaceId, {});
}

/** Who (besides me) has read up to `ev`, newest first.
 *  ponytail: ts is the user's *latest* receipt, which can be later than when they read this exact message;
 *  Matrix only keeps the latest receipt per user, so it can't be exact. */
export function seenBy(room: Room, ev: MatrixEvent) {
  const myId = client.getSafeUserId(), id = ev.getId();
  if (!id || ev.status) return [];
  // getUsersReadUpTo only lists receipts sitting exactly on `ev`; anyone whose receipt is on a later event read it too
  // ponytail: members × own messages per render; fine for groups, index receipts by event if big rooms lag
  return room.getJoinedMembers().map((m) => m.userId).filter((u) => u !== myId && room.hasUserReadEvent(u, id))
    .map((u) => ({ userId: u, member: room.getMember(u), ts: room.getReadReceiptForUserId(u)?.data.ts ?? 0 }))
    .sort((a, b) => b.ts - a.ts);
}

// ---------- pins ----------

export const pinnedIds = (room: Room): string[] =>
  room.currentState.getStateEvents(EventType.RoomPinnedEvents, "")?.getContent().pinned?.filter((id: unknown) => typeof id === "string") ?? [];

export const togglePin = (room: Room, id: string) => {
  const ids = pinnedIds(room);
  return client.sendStateEvent(room.roomId, EventType.RoomPinnedEvents,
    { pinned: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] }, "");
};

const fetched = new Map<string, Promise<MatrixEvent>>();

const got = new Map<string, MatrixEvent>();
/** The SDK redacts only what sits in a timeline; our fetched copies (an old pin's) need telling. */
const watched = new WeakSet<typeof client>();
function watchRedactions() {
  if (watched.has(client)) return;
  watched.add(client);
  client.on(ClientEvent.Event, (r) => { // not RoomEvent.Timeline: a redaction of an unloaded event never gets into one
    const x = r.isRedaction() ? got.get(r.getAssociatedId()!) : undefined, room = client.getRoom(r.getRoomId());
    if (x && room && !x.isRedacted()) x.makeRedacted(r, room);
  });
}
/** An event loadEvent has fetched, if any: asks nothing. */
export const askedEvent = (id: string) => got.get(id);

/** An event by id: from the loaded timelines, else fetched from the server (and decrypted). Cached. */
export function loadEvent(room: Room, id: string): Promise<MatrixEvent> {
  const local = room.findEventById(id);
  if (local) return Promise.resolve(local);
  let p = fetched.get(id);
  if (!p) {
    watchRedactions();
    p = client.fetchRoomEvent(room.roomId, id).then(async (raw) => {
      const ev = new MatrixEvent(raw);
      await client.decryptEventIfNeeded(ev);
      return ev;
    });
    p.then((ev) => got.set(id, ev), () => fetched.delete(id));
    fetched.set(id, p);
  }
  return p;
}

// ---------- quick reaction ----------
const QUICK = "app.panbeh.quick_reaction";
/** `off` keeps the emoji, so turning it back on brings that one back. `shortcode`: a custom emoji's (key is its mxc). */
export type Quick = { key: string; shortcode?: string; off?: boolean };
/** What a double-tap on a message reacts with; no choice yet = ❤️. */
export const quickReaction = (): Quick => {
  const c = client.getAccountData(QUICK as never)?.getContent<Quick>();
  return c?.key ? c : { key: "❤️", off: c?.off };
};
export const setQuickReaction = (q: Quick) => client.setAccountData(QUICK as never, q as never);

// ---------- saved gifs ----------
/** Marks an uploaded video as a gif: autoplays, loops, muted, no controls (mautrix's flags). */
export const GIF_INFO = { "fi.mau.gif": true, "fi.mau.loop": true, "fi.mau.autoplay": true, "fi.mau.hide_controls": true, "fi.mau.no_audio": true };
const GIFS = "app.panbeh.gifs";
export const savedGifs = (): Gif[] => client.getAccountData(GIFS as never)?.getContent()?.gifs ?? [];
const gifOf = (c: Record<string, unknown>): Gif => {
  const { msgtype, info, url, file } = c as Gif;
  return { msgtype, body: "gif", info, ...(url ? { url } : { file }) }; // no caption, reply or forward marks
};
const putGifs = (gifs: Gif[]) => client.setAccountData(GIFS as never, { gifs } as never);
export const saveGif = (c: Record<string, unknown>) => putGifs(withGif(savedGifs(), gifOf(c)));
export const isSavedGif = (c: Record<string, unknown>) => hasGif(savedGifs(), gifOf(c));
export const toggleGif = (c: Record<string, unknown>) =>
  isSavedGif(c) ? putGifs(withoutGif(savedGifs(), gifOf(c))) : saveGif(c);

// ---------- custom emoji & stickers (MSC2545 image packs, the im.ponies.* names every client uses) ----------
const USER_EMOTES = "im.ponies.user_emotes", ROOM_EMOTES = "im.ponies.room_emotes", EMOTE_ROOMS = "im.ponies.emote_rooms";
/** roomId absent = the personal pack (account data); otherwise a room's, under stateKey. */
export type Pack = { key: string; name: string; avatar?: string; roomId?: string; stateKey?: string; content: PackContent };
export type Emote = { code: string; img: PackImage; pack: Pack };
export const stickerRef = (e: Emote): StickerRef => ({ url: e.img.url, body: e.img.body || e.code, info: e.img.info });

// ---------- favorite stickers ----------
const FAV_STICKERS = "app.panbeh.sticker_favorites";
export const favStickers = (): StickerRef[] => {
  const x = client.getAccountData(FAV_STICKERS as never)?.getContent()?.stickers;
  return Array.isArray(x) ? x : [];
};
export const isFavSticker = (url: string) => favStickers().some((x) => x.url === url);
export const toggleFavSticker = (s: StickerRef) =>
  client.setAccountData(FAV_STICKERS as never, { stickers: isFavSticker(s.url) ? withoutSticker(favStickers(), s.url) : withSticker(favStickers(), s, 50) } as never);

const PACK_ORDER = "app.panbeh.pack_order";
/** Saved order of the turned-on packs (Pack.key); missing or garbage = none. */
export const packOrder = (): string[] => {
  const x = client.getAccountData(PACK_ORDER as never)?.getContent()?.keys;
  return Array.isArray(x) ? x.filter((k) => typeof k === "string") : [];
};
export const setPackOrder = (keys: string[]) => client.setAccountData(PACK_ORDER as never, { keys } as never);

export const personalPack = (): PackContent => client.getAccountData(USER_EMOTES as never)?.getContent() ?? {};
export const putPersonalPack = (c: PackContent) => client.setAccountData(USER_EMOTES as never, c as never);
export const canEditPacks = (room: Room) => room.currentState.maySendStateEvent(ROOM_EMOTES, client.getSafeUserId());
export const putRoomPack = (room: Room, stateKey: string, c: PackContent) => client.sendStateEvent(room.roomId, ROOM_EMOTES as never, c as never, stateKey);

export const roomPack = (room: Room, stateKey: string, c: PackContent): Pack =>
  ({ key: room.roomId + "|" + stateKey, name: c.pack?.display_name || room.name, avatar: c.pack?.avatar_url, roomId: room.roomId, stateKey, content: c });
/** A room's packs; deleted ones (content {}) left out. */
export const roomPacks = (room: Room): Pack[] => room.currentState.getStateEvents(ROOM_EMOTES)
  .filter((e) => Object.keys(e.getContent().images ?? {}).length || e.getContent().pack).map((e) => roomPack(room, e.getStateKey()!, e.getContent<PackContent>()));

const globalRooms = (): Record<string, Record<string, unknown>> => client.getAccountData(EMOTE_ROOMS as never)?.getContent()?.rooms ?? {};
export const isPackGlobal = (p: Pack) => !!p.roomId && !!globalRooms()[p.roomId]?.[p.stateKey!];
export function setPackGlobal(p: Pack, on: boolean) {
  const rooms = { ...globalRooms() }, packs = { ...rooms[p.roomId!] };
  if (on) packs[p.stateKey!] = {}; else delete packs[p.stateKey!];
  if (Object.keys(packs).length) rooms[p.roomId!] = packs; else delete rooms[p.roomId!];
  return client.setAccountData(EMOTE_ROOMS as never, { rooms } as never);
}

/** Packs usable here: mine, this room's, then the ones I've turned on for every chat (rooms I've left drop out). */
export function packsFor(room?: Room): Pack[] {
  const mine = personalPack();
  const list: Pack[] = [{ key: "me", name: mine.pack?.display_name || t("packs.mine"), avatar: mine.pack?.avatar_url, content: mine }];
  if (room) list.push(...roomPacks(room));
  const on: Pack[] = [];
  for (const [id, keys] of Object.entries(globalRooms())) {
    const r = client.getRoom(id);
    if (r?.getMyMembership() !== "join") continue;
    for (const k of Object.keys(keys)) {
      const c = r.currentState.getStateEvents(ROOM_EMOTES, k)?.getContent<PackContent>();
      if (c && (Object.keys(c.images ?? {}).length || c.pack) && !list.some((p) => p.key === id + "|" + k)) on.push(roomPack(r, k, c));
    }
  }
  return [...list, ...orderPacks(on, packOrder())];
}
/** Emoji (or stickers) usable here, grouped by pack; a shortcode used by several packs resolves to the first. */
export const emotesFor = (room: Room | undefined, use: Usage): Emote[] =>
  packsFor(room).flatMap((pack) => packImages(pack.content, use).map(([code, img]) => ({ code, img, pack })));
/** code → mxc of the emoji usable here (the first pack's, where several share a code). */
export function emoteMap(room: Room) {
  const m = new Map<string, string>();
  for (const e of emotesFor(room, "emoticon")) if (!m.has(e.code)) m.set(e.code, e.img.url);
  return m;
}

const LONGEST: Record<Usage, number> = { emoticon: 256, sticker: 512 }; // px, after padding; a jumbo emoji is 60px, ~180 device px on a 3× phone
const ANIM_CAP: Record<Usage, number> = { emoticon: 1 << 20, sticker: 2 << 20 }; // bytes

/** Animated GIF (looping block), APNG (acTL chunk) or WebP (VP8X animation flag): a canvas would freeze these.
 *  ponytail: header sniffing, so a GIF without the looping block counts as still; ImageDecoder if that matters */
async function isAnimated(file: File) {
  const b = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const text = new TextDecoder("latin1").decode(b);
  if (file.type === "image/gif") return text.includes("NETSCAPE2.0");
  if (file.type === "image/png") return text.includes("acTL");
  if (file.type === "image/webp") return text.slice(12, 16) === "VP8X" && !!(b[20] & 2);
  return false;
}

/** Packs are shared, so their images go up unencrypted even for an encrypted room (every client expects a plain mxc).
 *  Still images are padded with transparency to at most 2:1 and shrunk to LONGEST; animated ones go up as they are,
 *  so they must already be within 2:1 and ANIM_CAP. Throws a message for the user when a file can't be used. */
export async function prepEmote(file: File, use: Usage): Promise<{ data: Blob; w: number; h: number; name: string }> {
  const bmp = await createImageBitmap(file).catch(() => { throw new Error(t("packs.badImage")); });
  let w = bmp.width, h = bmp.height, data: Blob = file;
  const box = padToRatio(w, h, use === "emoticon" ? 1 : 2); // emoji sit in a line of text: square
  if (await isAnimated(file)) {
    bmp.close();
    // can't be padded without losing the animation, so an emoji may be a little off square
    const fit = padToRatio(w, h, use === "emoticon" ? 1.1 : 2);
    if (fit.w !== w || fit.h !== h) throw new Error(t("packs.notSquare"));
    if (file.size > ANIM_CAP[use]) throw new Error(t(use === "sticker" ? "packs.stickerAnimCap" : "packs.emojiAnimCap", { count: ANIM_CAP[use] >> 20 }));
  } else {
    const k = Math.min(1, LONGEST[use] / Math.max(box.w, box.h));
    if (box.w !== w || box.h !== h || k < 1) {
      const cv = Object.assign(document.createElement("canvas"), { width: Math.round(box.w * k), height: Math.round(box.h * k) });
      const g = cv.getContext("2d")!;
      g.imageSmoothingQuality = "high";
      g.drawImage(bmp, ((box.w - w) / 2) * k, ((box.h - h) / 2) * k, w * k, h * k);
      // WebP keeps the transparent padding and stays small; browsers without a WebP encoder give PNG
      data = await new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error(t("packs.processFailed")))), "image/webp", 0.9));
      w = cv.width;
      h = cv.height;
    }
    bmp.close();
  }
  return { data, w, h, name: file.name };
}
export async function upPrepped({ data, w, h, name }: Awaited<ReturnType<typeof prepEmote>>): Promise<PackImage> {
  const { content_uri } = await client.uploadContent(data, { type: data.type, name });
  return { url: content_uri, body: name, info: { mimetype: data.type, size: data.size, w, h } };
}

export const inMyPack = (url: string, use: Usage) => packImages(personalPack(), use).some(([, i]) => i.url === url);
/** Someone else's emoji or sticker into my pack; nothing if it's already there for that use. */
export function addToMyPack(code: string, img: PackImage, use: Usage) {
  const p = personalPack();
  if (inMyPack(img.url, use)) return Promise.resolve();
  if (packImages(p, use).length >= PACK_CAP[use]) return Promise.reject(new Error(t(use === "sticker" ? "packs.stickersFull" : "packs.emojiFull", { count: PACK_CAP[use] })));
  const images = { ...p.images };
  images[freeCode(cleanCode(code, "_").replace(/^_+|_+$/g, "") || "emoji", images)] = { url: img.url, ...(img.info && { info: img.info }), usage: [use] };
  return putPersonalPack({ ...p, images });
}

let tints: Map<string, Tint> | null = null; // mxc → a pack's say on it; rebuilt when a pack changes
/** A custom emoji's tint setting from whichever pack I can see says one (mine, any joined room's); "auto" if none does.
 *  By mxc: an emoji in a message doesn't say which pack it came from. */
export function tintFor(url: string): Tint {
  if (!tints) {
    const m = tints = new Map<string, Tint>();
    const add = (c: PackContent) => {
      for (const i of Object.values(c.images ?? {})) {
        const t = typeof i?.url === "string" ? tintOf(c, i) : "auto";
        if (t !== "auto" && !m.has(i.url)) m.set(i.url, t);
      }
    };
    add(personalPack());
    for (const r of client.getRooms()) if (r.getMyMembership() === "join") r.currentState.getStateEvents(ROOM_EMOTES).forEach((e) => add(e.getContent()));
  }
  return tints.get(url) ?? "auto";
}

// ---------- folder order ----------
const FOLDER_ORDER = "app.panbeh.folder_order";
export const getFolderOrder = (): string[] | null => client.getAccountData(FOLDER_ORDER as never)?.getContent()?.order ?? null;
export const setFolderOrder = (order: string[]) => client.setAccountData(FOLDER_ORDER as never, { order } as never);

// ---------- forwarding ----------
/** Content for a copy of `ev` in another room; remembers the original author across re-forwards. */
export function forwardContent(ev: MatrixEvent): Record<string, unknown> {
  const c: Record<string, unknown> = { ...ev.getContent() }; // getContent already applies edits
  delete c["m.relates_to"];
  delete c["m.new_content"];
  c["m.mentions"] = {}; // a forward must not ping anyone
  if (typeof c.body === "string") c.body = c.body.replace(/^(> .*\n)+\n?/, "");
  if (typeof c.formatted_body === "string") c.formatted_body = c.formatted_body.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/, "");
  const sender = ev.getSender()!;
  c["app.panbeh.forwarded"] = ev.getContent()["app.panbeh.forwarded"] ?? { sender, name: client.getRoom(ev.getRoomId()!)?.getMember(sender)?.name ?? sender };
  return c;
}

export const forwardTo = (roomId: string, ev: MatrixEvent) => client.sendEvent(roomId, ev.getType() as never, forwardContent(ev) as never);

// ---------- devices ----------

export class NeedsPassword extends Error {}

/** Runs a user-interactive-auth request: first without auth (some servers don't ask), then with the account password.
 *  Throws NeedsPassword if the server wants one and none was given. */
export async function withPassword<T>(run: (auth?: never) => Promise<T>, password?: string): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const err = e as MatrixError;
    if (err.httpStatus !== 401 || !err.data?.flows) throw e;
    if (!password) throw new NeedsPassword();
    try {
      return await run({ type: "m.login.password", identifier: { type: "m.id.user", user: client.getSafeUserId() }, password, session: err.data.session } as never);
    } catch (e2) {
      if ([401, 403].includes((e2 as MatrixError).httpStatus ?? 0)) throw new Error(t("account.wrongPassword"));
      throw e2;
    }
  }
}

export const deleteDevices = (ids: string[], password?: string) =>
  withPassword((auth) => client.deleteMultipleDevices(ids, auth), password);

/** OAuth accounts end sessions on the account-management page, not through the client API. */
export async function deviceManageUrl(deviceId?: string) {
  const meta = await client.getAuthMetadata();
  if (!meta.account_management_uri) return null;
  const has = (a: string) => meta.account_management_actions_supported?.includes(a);
  const url = new URL(meta.account_management_uri);
  if (deviceId) {
    url.searchParams.set("action", has("org.matrix.device_delete") ? "org.matrix.device_delete" : "org.matrix.session_end");
    url.searchParams.set("device_id", deviceId);
  } else url.searchParams.set("action", has("org.matrix.sessions_list") && !has("org.matrix.devices_list") ? "org.matrix.sessions_list" : "org.matrix.devices_list");
  return url.href;
}

/** Account page of an OAuth server (password, deactivation…), opened at `action` when it supports it. */
export async function accountManageUrl(action?: string) {
  const meta = await client.getAuthMetadata();
  if (!meta.account_management_uri) return null;
  const url = new URL(meta.account_management_uri);
  if (action && meta.account_management_actions_supported?.includes(action)) url.searchParams.set("action", action);
  return url.href;
}

// ---------- search ----------

/** Server-side search; finds nothing in encrypted rooms. Throws if the server couldn't search.
 *  Pass the previous call's `next` for the following page; `count` is the total hits when the server says. */
export async function searchServer(term: string, roomId?: string, next?: string): Promise<{ events: MatrixEvent[]; next: string | null; count: number | null }> {
  const r = await client.search({ next_batch: next, body: { search_categories: { room_events: { search_term: term, order_by: SearchOrderBy.Recent, filter: roomId ? { rooms: [roomId] } : {} /* Conduit rejects a missing filter */ } } } });
  const re = r.search_categories.room_events;
  return { events: (re?.results ?? []).map((x) => new MatrixEvent(x.result)), next: re?.next_batch ?? null, count: re?.count ?? null };
}

export const isEncrypted = (room: Room) => room.hasEncryptionStateEvent();

let useHistoryFilter = true; // Conduit rejected some /messages filters; drop it after the first refusal

/** One page (newest first) of a room's messages from `from` (null = the latest), apart from the live timeline, decrypted.
 *  end: where the next older page starts, null at the start of history. */
export async function historyPage(room: Room, from: string | null, limit = 100): Promise<{ events: MatrixEvent[]; end: string | null }> {
  let r;
  try {
    const f = new Filter(client.getUserId());
    f.setDefinition({ room: { timeline: { types: ["m.room.message", "m.room.encrypted"] } } });
    r = await client.createMessagesRequest(room.roomId, from, limit, Direction.Backward, useHistoryFilter ? f : undefined);
  } catch (e) {
    if (!useHistoryFilter) throw e;
    useHistoryFilter = false;
    return historyPage(room, from, limit);
  }
  const events = r.chunk.map(client.getEventMapper({ decrypt: false }));
  await Promise.all(events.map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
  return { events, end: r.chunk.length && r.end ? r.end : null };
}

/** Page the live timeline back and decrypt what arrived. Resolves to whether older history remains. */
export async function searchOlder(room: Room, pages = 5): Promise<boolean> {
  const tl = room.getLiveTimeline();
  try {
    for (let i = 0; i < pages && tl.getPaginationToken(EventTimeline.BACKWARDS); i++) await client.paginateEventTimeline(tl, { backwards: true, limit: 40 });
    await Promise.all(tl.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
  } catch { /* offline: keep what we have */ }
  return !!tl.getPaginationToken(EventTimeline.BACKWARDS);
}

// ---------- blocking (m.ignored_user_list: the server stops sending their events and invites) ----------

export const setBlocked = (userId: string, blocked: boolean) => {
  const ids = client.getIgnoredUsers().filter((id) => id !== userId);
  return client.setIgnoredUsers(blocked ? [...ids, userId] : ids);
};

// ---------- scheduled messages (MSC4140 delayed events) ----------

let scheduling: Promise<boolean> | undefined;
/** Whether the server keeps messages to send later. Synapse does once its admin sets max_event_delay_duration. */
export const canSchedule = () => scheduling ??= client.doesServerSupportUnstableFeature(UNSTABLE_MSC4140_DELAYED_EVENTS).catch(() => false);

export type Scheduled = { id: string; roomId: string; sendAt: number; type: string; content: Record<string, unknown> | null };
/** What we scheduled from this device, readable: in encrypted rooms the server only holds ciphertext, and decrypting our own
 *  message ahead of its real event could trip replay protection. delay id → room, type, plain content. */
const SCHEDULED_KEY = () => `panbeh.scheduled:${client.getUserId()}`;
type Kept = Record<string, { roomId: string; type: string; content: Record<string, unknown> }>;
const kept = (): Kept => { try { return JSON.parse(localStorage.getItem(SCHEDULED_KEY()) ?? "{}"); } catch { return {}; } };
const keep = (k: Kept) => { try { localStorage.setItem(SCHEDULED_KEY(), JSON.stringify(k)); } catch { /* full: the list shows them as unreadable */ } };
const scheduledSubs = new Set<() => void>();
/** Called when the scheduled list changes (ours: scheduled, sent now, cancelled). Returns an unsubscribe. */
export const onScheduledChange = (f: () => void) => { scheduledSubs.add(f); return () => { scheduledSubs.delete(f); }; };
const scheduledChanged = () => scheduledSubs.forEach((f) => f());

/** Sends `content` (an m.room.message, or `type`) into the room at `sendAt`. The SDK sends delayed events unencrypted, so in
 *  encrypted rooms we encrypt it now, with the room's current session: people who join before it goes out can't read it. */
export async function scheduleMessage(room: Room, content: Record<string, unknown>, sendAt: number, type: string = EventType.RoomMessage) {
  let wireType = type, wire = content;
  if (room.hasEncryptionStateEvent()) {
    // ponytail: the crypto backend's encryptEvent isn't public API (the SDK uses it to send); src/sdk.test.ts guards it
    const backend = client.getCrypto() as unknown as { encryptEvent?: (ev: MatrixEvent, room: Room) => Promise<void> };
    if (!backend?.encryptEvent) throw new Error(t("schedule.noEncrypted"));
    const ev = new MatrixEvent({ type, content, room_id: room.roomId, sender: client.getSafeUserId(), event_id: "~scheduled" });
    await backend.encryptEvent(ev, room);
    wireType = ev.getWireType();
    wire = ev.getWireContent();
  }
  try {
    const { delay_id } = await client._unstable_sendDelayedEvent(room.roomId, { delay: Math.max(1000, sendAt - Date.now()) }, null, wireType as never, wire as never);
    keep({ ...kept(), [delay_id]: { roomId: room.roomId, type, content } });
    scheduledChanged();
    return delay_id;
  } catch (e) {
    // the MSC's M_MAX_DELAY_EXCEEDED with max_delay; Synapse: ORG.MATRIX.MSC4140_DELAY_TOO_LARGE, the maximum only in the text
    const d = (e as MatrixError).data ?? {};
    if (/MAX_DELAY_EXCEEDED|DELAY_TOO_LARGE/.test(d["org.matrix.msc4140.errcode"] ?? d.errcode ?? "")) {
      const max = d["org.matrix.msc4140.max_delay"] ?? d.max_delay ?? +(/maximum \((\d+)ms\)/.exec(d.error ?? "")?.[1] ?? NaN);
      throw new Error(max > 0 ? t("schedule.max", { span: fmtSpan(max) }) : t("schedule.tooFar"));
    }
    throw e;
  }
}

type DelayedItem = { delay_id: string; room_id: string; type: string; state_key?: string; delay: number; running_since: number; content: Record<string, unknown> };
/** The room's scheduled messages, soonest first. content: null when it's encrypted and wasn't scheduled from this device. */
export async function scheduledIn(roomId: string): Promise<Scheduled[]> {
  // newer servers answer { scheduled }, Synapse { delayed_events }
  // ponytail: first page only (next_batch ignored); a person has a handful of scheduled messages, not hundreds
  const r = await client._unstable_getDelayedEvents("scheduled") as { scheduled?: DelayedItem[]; delayed_events?: DelayedItem[] };
  const all = r.scheduled ?? r.delayed_events ?? [];
  const k = kept(), live = new Set(all.map((d) => d.delay_id));
  if (Object.keys(k).some((id) => !live.has(id))) keep(Object.fromEntries(Object.entries(k).filter(([id]) => live.has(id)))); // sent or cancelled
  return all
    // not state: Element Call schedules its own "left the call" state events this way
    .filter((d) => d.room_id === roomId && d.state_key === undefined && isScheduledType(d.type))
    .map((d) => ({ id: d.delay_id, roomId: d.room_id, sendAt: d.running_since + d.delay, type: k[d.delay_id]?.type ?? d.type,
      content: k[d.delay_id]?.content ?? (d.type === EventType.RoomMessageEncrypted ? null : d.content) }))
    .sort((a, b) => a.sendAt - b.sendAt);
}

export async function cancelScheduled(id: string) {
  await client._unstable_cancelScheduledDelayedEvent(id);
  scheduledChanged();
}
export async function sendScheduledNow(id: string) {
  await client._unstable_sendScheduledDelayedEvent(id);
  scheduledChanged();
}
