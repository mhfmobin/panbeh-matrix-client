// Voice messages as text (Telegram's): a button at the end of the player turns the message into text, shown under it in
// the same bubble; a second tap hides it, a third shows it again. The text is worked out on this device by voice typing's
// engine (speech.ts), so it works offline and in encrypted chats. It's kept on the device (voiceTextStore.ts), as the
// search index keeps messages, so it shows again after a restart without being worked out again, and search finds it.
// The message's menu works it out again in Persian or in English, for when the language was taken for the other.
//
// A chat can turn incoming voice messages into text by itself (Settings → Chats for all of them, a chat's info for one):
// others' voice messages up to AUTO_MAX_MINUTES, one at a time, only while the app is open and on screen. A tap goes
// first (the one being worked out by itself waits for it), and nothing starts while voice typing listens or the
// battery is low and not charging.
import { lang, rtl, t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { EventType, MatrixEventEvent, RoomEvent, type IRoomTimelineData, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, mediaUrl } from "../matrix.ts";
import { textDir } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { RATE, hasSound, mono, toInt16 } from "../pcm.ts";
import { packOf, speechStatus, transcribe } from "../speech.ts";
import { autoVoiceText, cachedVoiceText, loadVoiceText, saveVoiceText, watchAutoVoiceText } from "../voiceTextStore.ts";
import { AudioPlayer, trackFor } from "./Voice.tsx";
import { audioDuration, isVoice, toast } from "./common.tsx";
import { confirmDialog } from "./dialog.tsx";
import { downloadSpeechPacks, speechMB } from "./VoiceTyping.tsx";

/** busy: being worked out; text: what was said ("" when no speech was heard), only its final words while busy, the
 *  still changing ones in partial. open: shown under the player; full: a long text unfolded. */
type Entry = { busy: boolean; text: string | null; partial: string; open: boolean; full?: boolean };
const entries = new Map<string, Entry>();
const subs = new Set<() => void>();
const set = (id: string, e: Partial<Entry> | null) => {
  if (e) entries.set(id, { busy: false, text: null, partial: "", open: false, ...entries.get(id), ...e });
  else entries.delete(id);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const useEntry = (id: string) => useSyncExternalStore(subscribe, () => entries.get(id));

/** The engine is in this build (asked once): the button shows only then. */
let available: Promise<boolean> | null = null;
let availableNow = false;
const engineHere = () => available ??= speechStatus().then((s) => (availableNow = !!s));
export function useVoiceTextAvailable() {
  const [ok, setOk] = useState(availableNow);
  useEffect(() => {
    let live = true;
    void engineHere().then((v) => { if (live) setOk(v); });
    return () => { live = false; };
  }, []);
  return ok;
}

/** The voice message's audio as the engine takes it: 16 kHz mono. The browser decodes it (Opus, AAC, MP3...) and
 *  resamples it to the context's rate. */
async function decode(url: string): Promise<Int16Array> {
  const buf = await (await fetch(url)).arrayBuffer();
  const a = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(buf);
  return toInt16(mono(Array.from({ length: a.numberOfChannels }, (_, i) => a.getChannelData(i))));
}

/** Language detection was offered once already (to someone whose speech pack came without it): not again. */
const LID_ASKED = "panbeh.voiceTextLidAsked";

/** The speech pack on the device, after asking to download it the first time, with language detection (detect), which
 *  tells a Persian message from an English one. False when there's no engine, or the download was declined or failed.
 *  Asked too when turning voice messages into text by themselves on, as that never asks. */
export async function ensureVoiceTextPack(detect = true) {
  const s = await speechStatus();
  if (!s) return false;
  const voice = packOf(s, "voice"), lid = packOf(s, "lid");
  if (!voice.downloaded) {
    // a download already under way (from Settings or voice typing) is joined without asking again
    if (voice.downloading) return downloadSpeechPacks([voice, ...(lid.downloading ? [lid] : [])]);
    const get = [voice, ...(lid.downloaded || !detect ? [] : [lid])];
    if (!await confirmDialog(t("voiceText.downloadQ", { mb: speechMB(get.reduce((n, p) => n + p.bytes, 0)) }), { ok: t("dictate.download") })) return false;
    return downloadSpeechPacks(get);
  }
  // voice typing's "speech only": without detection, a message is heard in the app's language. Offered once.
  if (detect && !lid.downloaded && !lid.downloading && !localStorage.getItem(LID_ASKED)) {
    localStorage.setItem(LID_ASKED, "1");
    if (await confirmDialog(t("voiceText.lidQ", { mb: speechMB(lid.bytes) }), { ok: t("dictate.download") })) await downloadSpeechPacks([lid]);
  }
  return true;
}

/** Messages between a tap and their text's start (the download dialog): a second tap does nothing. */
const asking = new Set<string>();
/** The messages being worked out on a tap, to cancel them. */
const running = new Map<string, AbortController>();

/** Longer messages aren't turned into text: the whole message is decoded and queued at once, ~8 MB a minute.
 *  ponytail: decode in pieces if longer ones are wanted. */
const MAX_MINUTES = 10;
/** By themselves only shorter ones: a long one keeps the engine (and the battery) busy for minutes. */
export const AUTO_MAX_MINUTES = 5;
const tooLong = () => new Error(t("voiceText.tooLong", { min: MAX_MINUTES }));
const TOO_LONG = "too long";

/** auto: by itself; lang: heard in this language only (the menu's "again in …"), not detected. */
type Mode = { auto?: boolean; lang?: "fa" | "en" };

/** Works a message's text out, shows it and keeps it. Throws as the engine does, TOO_LONG past the mode's limit, and
 *  "cancelled" once signal aborts. */
async function work(ev: MatrixEvent, { auto, lang: forced }: Mode, signal: AbortSignal) {
  const id = ev.getId()!;
  const url = await mediaUrl(ev.getContent() as Parameters<typeof mediaUrl>[0]);
  if (!url) throw new Error(t("voice.unavailable"));
  const pcm = await decode(url);
  if (pcm.length > (auto ? AUTO_MAX_MINUTES : MAX_MINUTES) * 60 * RATE) throw new Error(TOO_LONG);
  if (signal.aborted) throw new Error("cancelled");
  // in the app's language first; detection switches to the other when it hears it
  const onText = (text: string, partial: string) => set(id, { text, partial });
  const r = !hasSound(pcm) ? { text: "", lang: null }
    : forced ? await transcribe(pcm, forced, forced, false, { onText, signal })
    : await transcribe(pcm, "fa,en", lang === "en" ? "en" : "fa", true, { onText, signal });
  if (signal.aborted) throw new Error("cancelled");
  set(id, { busy: false, text: r.text, partial: "", open: true, full: false });
  const root = ev.threadRootId;
  void saveVoiceText({ id, roomId: ev.getRoomId()!, ts: ev.getTs(), sender: ev.getSender()!, ...(root && root !== id && { root }),
    text: r.text, lang: r.lang, ...(auto && { auto }) });
}

/** A tap (or the menu's "again in …"): asks to download what's missing, shows errors. */
async function run(ev: MatrixEvent, mode: Mode = {}) {
  const id = ev.getId()!;
  if (entries.get(id)?.busy || asking.has(id)) return;
  // the sender's claim; what's decoded is checked too
  if (audioDuration(ev.getContent()) > MAX_MINUTES * 60_000) return void toast(tooLong().message);
  asking.add(id);
  try {
    if (!mode.lang) { // kept from before (tapped before it was read): shown, not worked out again
      const saved = await loadVoiceText(id);
      if (saved) return void set(id, { text: saved.text, open: true });
    }
    if (!await ensureVoiceTextPack(!mode.lang)) return;
  } finally {
    asking.delete(id);
  }
  stopAuto(); // a tap goes first
  const ac = new AbortController(), { signal } = ac;
  running.set(id, ac);
  const before = entries.get(id);
  set(id, { busy: true, open: true, ...(mode.lang && { text: null, partial: "" }) });
  try {
    await work(ev, mode, signal);
  } catch (e) {
    if (signal.aborted) return;
    // worked out again and failed: the earlier text stays
    set(id, before?.text != null ? { ...before, busy: false, partial: "" } : null);
    const m = (e as Error)?.message;
    toast(m === "busy" ? t("voiceText.busy") : m === TOO_LONG ? tooLong().message : t("voiceText.failed"));
  } finally {
    if (running.get(id) === ac) running.delete(id);
    pump();
  }
}

/** A voice message's text while it's shown under the player (what Copy gives), else "". */
export function shownVoiceText(id: string | undefined) {
  const e = id ? entries.get(id) : undefined;
  return e?.open && !e.busy && e.text ? e.text : "";
}

/** The message's text has been worked out and isn't being worked out now: the menu offers to do it again. */
export const hasVoiceText = (id: string | undefined) => { const e = id ? entries.get(id) : undefined; return availableNow && !!e && !e.busy && e.text != null; };

/** Works the message's text out again, heard in `l` only. */
export const voiceTextAgain = (ev: MatrixEvent, l: "fa" | "en") => void run(ev, { lang: l });

/** Cancelled with the button, too long or failed: not worked out by itself again in this run of the app. */
const declined = new Set<string>();

function toggle(ev: MatrixEvent) {
  const id = ev.getId()!, e = entries.get(id);
  if (e?.busy) { // cancel: gone at once, the engine follows
    running.get(id)?.abort();
    if (auto?.id === id) { auto.ac.abort(); declined.add(id); }
    set(id, null);
  } else if (e?.text != null) set(id, { open: !e.open });
  else { queue.delete(id); void run(ev); }
}

// ---------- by themselves ----------

/** Waiting to be worked out by themselves, by id. The newest goes first. */
const queue = new Map<string, MatrixEvent>();
/** The one being worked out by itself. */
let auto: { id: string; ev: MatrixEvent; ac: AbortController } | null = null;
let retry = 0;

/** Whether the message should be turned into text by itself: someone else's voice message, short enough, in a chat
 *  that does that, not yet worked out here. */
function wanted(ev: MatrixEvent) {
  const id = ev.getId(), roomId = ev.getRoomId();
  if (!id || !roomId || ev.status || ev.isRedacted() || ev.isDecryptionFailure() || ev.getType() !== EventType.RoomMessage) return false;
  const c = ev.getContent();
  if (c.msgtype !== "m.audio" || !isVoice(c) || ev.getSender() === client.getSafeUserId()) return false;
  if (audioDuration(c) > AUTO_MAX_MINUTES * 60_000 || declined.has(id) || entries.get(id)?.text != null || entries.get(id)?.busy) return false;
  return autoVoiceText(roomId);
}

/** Queues the message if it's wanted, unless it has saved text (which is shown instead). */
async function consider(ev: MatrixEvent) {
  if (!wanted(ev)) return;
  const id = ev.getId()!;
  const saved = await loadVoiceText(id);
  if (saved) { if (!entries.get(id)) set(id, { text: saved.text, open: true }); return; }
  if (!wanted(ev) || queue.has(id) || auto?.id === id) return;
  queue.set(id, ev);
  pump();
}

/** Puts the one being worked out by itself back in the queue, for a tap to go first. */
function stopAuto() {
  if (!auto) return;
  const { id, ev, ac } = auto;
  ac.abort();
  auto = null;
  set(id, null);
  queue.set(id, ev);
}

type Battery = { level: number; charging: boolean; addEventListener(e: string, f: () => void): void };
let battery: Promise<Battery | null> | null = null;
/** Low and not charging: wait. Where the browser doesn't say, it's never low. */
async function lowBattery() {
  const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> };
  battery ??= nav.getBattery ? nav.getBattery().then((b) => {
    b.addEventListener("chargingchange", pump);
    b.addEventListener("levelchange", pump);
    return b;
  }, () => null) : Promise.resolve(null);
  const b = await battery;
  return !!b && !b.charging && b.level < 0.2;
}

let pumping = false;
/** Starts the next queued message, if nothing else uses the engine. */
function pump() {
  if (pumping || auto || running.size || asking.size || !queue.size) return;
  pumping = true;
  void next().catch(() => {}).finally(() => { pumping = false; });
}

async function next() {
  if (document.visibilityState !== "visible" || await lowBattery()) return; // goes on when it's back (visibility, battery events)
  const s = await speechStatus();
  if (!s || !packOf(s, "voice").downloaded) return; // turning it on asked for the pack; it never asks by itself
  if (auto || running.size || asking.size) return;
  const ev = [...queue.values()].sort((a, b) => b.getTs() - a.getTs())[0];
  if (!ev) return;
  const id = ev.getId()!;
  queue.delete(id);
  if (!wanted(ev)) return void setTimeout(pump);
  const ac = new AbortController();
  auto = { id, ev, ac };
  set(id, { busy: true, open: true });
  try {
    await work(ev, { auto: true }, ac.signal);
  } catch (e) {
    if (ac.signal.aborted) return; // a tap (stopAuto) or a cancel
    set(id, null);
    if ((e as Error)?.message === "busy") { // voice typing is listening: again in a while
      queue.set(id, ev);
      clearTimeout(retry);
      retry = window.setTimeout(pump, 15_000);
    } else declined.add(id); // too long, or failed: left to the button
  } finally {
    if (auto?.ac === ac) auto = null;
    setTimeout(pump);
  }
}

/** The voice messages on screen, so a chat turned on takes in what's already showing. */
const mounted = new Map<string, MatrixEvent>();

/** Feeds the queue: new voice messages as they arrive (once decrypted, in encrypted chats), and those on screen when a
 *  chat or Settings turns it on. Not in Android's background page. Returns an unsubscribe. */
export function startAutoVoiceText() {
  const onTimeline = (ev: MatrixEvent, _room: Room | undefined, toStart: boolean | undefined, _removed: boolean, data: IRoomTimelineData) => {
    if (toStart || !data?.liveEvent) return;
    if (ev.getType() === EventType.RoomMessageEncrypted) ev.once(MatrixEventEvent.Decrypted, () => void consider(ev));
    else void consider(ev);
  };
  const onShow = () => pump();
  client.on(RoomEvent.Timeline, onTimeline);
  document.addEventListener("visibilitychange", onShow);
  const unwatch = watchAutoVoiceText(() => {
    for (const [id, ev] of queue) if (!wanted(ev)) queue.delete(id);
    if (auto && !autoVoiceText(auto.ev.getRoomId()!)) { const { id, ac } = auto; ac.abort(); auto = null; set(id, null); }
    for (const ev of mounted.values()) void consider(ev);
    pump();
  });
  return () => {
    client.off(RoomEvent.Timeline, onTimeline);
    document.removeEventListener("visibilitychange", onShow);
    unwatch();
    queue.clear();
    if (auto) { const { id, ac } = auto; ac.abort(); auto = null; set(id, null); }
  };
}

// ---------- the bubble ----------

/** The text under the player: folded to a few lines when long, with "more" to unfold it, and a mark that it's machine-made. */
function TextBody({ id, e }: { id: string; e: Entry }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const fold = !e.busy && !e.full;
  useLayoutEffect(() => {
    const el = ref.current;
    setLong(!!el && fold && el.scrollHeight > el.clientHeight + 1);
  }, [e.text, fold]);
  return (
    <>
      <p ref={ref} className={"msg-text voice-text" + (fold ? " folded" : "")} dir={textDir(`${e.text ?? ""} ${e.partial}`)}>
        <span className="voice-made" role="img" title={t("voiceText.machine")} aria-label={t("voiceText.machine")}><Icon name="stt" size={13} /></span>
        {e.text}{e.partial && <span className="voice-partial">{e.text ? " " : ""}{e.partial}</span>}
      </p>
      {long && <button className="voice-more" onClick={() => set(id, { full: true })}>{t("voiceText.more")}</button>}
    </>
  );
}

/** A voice message in its bubble: the player with the button at its end, and the text under it once asked for (or
 *  saved from before, or worked out by itself). */
export function VoiceMessage({ ev }: { ev: MatrixEvent }) {
  const id = ev.getId()!;
  const e = useEntry(id);
  const can = useVoiceTextAvailable() && !!ev.getId() && !ev.status; // not while it's still being sent
  useEffect(() => {
    if (!can) return;
    mounted.set(id, ev);
    const show = (s: { text: string } | null | undefined) => { if (s && !entries.get(id)) set(id, { text: s.text, open: true }); };
    const c = cachedVoiceText(id); // saved from before: shown open, not worked out again
    if (c !== undefined) show(c); else void loadVoiceText(id).then(show);
    void consider(ev);
    return () => { if (mounted.get(id) === ev) mounted.delete(id); };
  }, [id, ev, can]);
  const label = e?.busy ? t("voiceText.cancel") : e?.open ? t("voiceText.hide") : t("voiceText.show");
  const button = can && (
    <button className="voice-stt" onClick={() => toggle(ev)} title={label} aria-label={label} aria-expanded={!!e?.open} aria-busy={!!e?.busy}>
      {e?.busy ? <><span className="spinner inline" /><Icon name="close" size={8} /></> : <Icon name={e?.open ? "up" : "stt"} size={18} />}
    </button>
  );
  return (
    <>
      <AudioPlayer track={trackFor(ev)} end={button || undefined} />
      {e && (e.open || e.text != null) && ( // worked out: kept in place while hidden, so showing and hiding it slide
        <div className={"voice-reveal" + (e.open ? " open" : "")} aria-hidden={!e.open} inert={!e.open}>
          <div>
            {e.text || e.partial ? <TextBody id={id} e={e} /> : !e.busy && (
              <div className="voice-note" dir={rtl ? "rtl" : "ltr"}><Icon name="info" size={15} /><span>{t("voiceText.none")}</span></div>
            )}
            {e.busy && (e.text || e.partial
              ? <div className="voice-shim more" role="status" aria-label={t("voiceText.working")}><i style={{ width: "40%" }} /></div>
              : <div className="voice-shim" role="status" aria-label={t("voiceText.working")}><i style={{ width: "100%" }} /><i style={{ width: "86%" }} /><i style={{ width: "52%" }} /></div>)}
          </div>
        </div>
      )}
    </>
  );
}
