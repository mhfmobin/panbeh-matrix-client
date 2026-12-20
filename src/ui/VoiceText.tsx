// Voice messages as text (Telegram's): a button at the end of the player turns the message into text, shown under it in
// the same bubble; a second tap hides it, a third shows it again. The text is worked out on this device by voice typing's
// engine (speech.ts), so it works offline and in encrypted chats. It's kept on the device (voiceTextStore.ts), as the
// search index keeps messages, so it shows again after a restart without being worked out again, and search finds it.
// The message's menu works it out again in Persian or in English, for when the language was taken for the other.
//
// Follow-along (followAlong.ts): the engine says when each word was said, kept with the text. While the message plays,
// the word being said lights up; a tap on a word plays from there. Search marks its words in the text and, when it lands
// on a voice message, opens the text there and has the message play from where they're said. Texts saved before this
// came have no times: they show as before, without following along, until worked out again (the menu).
//
// A chat can turn incoming voice messages into text by itself (Settings → Chats for all of them, a chat's info for one):
// others' voice messages up to AUTO_MAX_MINUTES, one at a time, only while the app is open and on screen. A tap goes
// first (the one being worked out by itself waits for it), and nothing starts while voice typing listens or the
// battery is low and not charging.
import { lang, rtl, t } from "../i18n.ts";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type RefObject } from "react";
import { EventType, MatrixEventEvent, RoomEvent, type IRoomTimelineData, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, mediaUrl } from "../matrix.ts";
import { matchRange, matchRanges, textDir } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { RATE, hasSound, mono, toInt16 } from "../pcm.ts";
import { packOf, speechStatus, transcribe } from "../speech.ts";
import { autoVoiceText, cachedVoiceText, loadVoiceText, saveVoiceText, watchAutoVoiceText, type VoiceText } from "../voiceTextStore.ts";
import { BEFORE, fits, seekTime, splitPunct, termTime, timedWords, wordAt, type TimedWord } from "../followAlong.ts";
import { AudioPlayer, cueOf, cueTrack, playFrom, playerTime, trackFor, usePlayState, watchPlayer } from "./Voice.tsx";
import { searchHighlight } from "./searchMarks.ts";
import { audioDuration, isVoice, toast } from "./common.tsx";
import { confirmDialog } from "./dialog.tsx";
import { downloadSpeechPacks, speechMB } from "./VoiceTyping.tsx";

/** busy: being worked out; text: what was said ("" when no speech was heard), only its final words while busy, the
 *  still changing ones in partial. open: shown under the player; full: a long text unfolded. words: when each word of
 *  text is said (null or missing: not known), heard in src (the audio's mxc). */
type Entry = { busy: boolean; text: string | null; partial: string; open: boolean; full?: boolean; words?: TimedWord[] | null; src?: string };
const entries = new Map<string, Entry>();
const subs = new Set<() => void>();
const set = (id: string, e: Partial<Entry> | null) => {
  if (e) entries.set(id, { busy: false, text: null, partial: "", open: false, ...entries.get(id), ...e });
  else entries.delete(id);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const useEntry = (id: string) => useSyncExternalStore(subscribe, () => entries.get(id));

/** The message's audio (its mxc): an edit could change it, and words heard in another audio don't follow this one. */
const srcOf = (ev: MatrixEvent): string | undefined => { const c = ev.getContent(); return c.url ?? c.file?.url; };
/** A saved text as shown: its words only where they spell it. */
const savedEntry = (v: VoiceText): Partial<Entry> => ({ text: v.text, words: fits(v.words, v.text) ? v.words : null, src: v.src });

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
  const r = !hasSound(pcm) ? { text: "", lang: null, words: null }
    : forced ? await transcribe(pcm, forced, forced, false, { onText, signal })
    : await transcribe(pcm, "fa,en", lang === "en" ? "en" : "fa", true, { onText, signal });
  if (signal.aborted) throw new Error("cancelled");
  const words = timedWords(r.words, r.text), src = srcOf(ev);
  set(id, { busy: false, text: r.text, partial: "", open: true, words, src }); // "more" pressed meanwhile stays pressed
  const root = ev.threadRootId;
  void saveVoiceText({ id, roomId: ev.getRoomId()!, ts: ev.getTs(), sender: ev.getSender()!, ...(root && root !== id && { root }),
    text: r.text, lang: r.lang, ...(auto && { auto }), ...(words && { words }), ...(src && { src }) });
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
      if (saved) return void set(id, { ...savedEntry(saved), open: true });
    }
    if (!await ensureVoiceTextPack(!mode.lang)) return;
  } finally {
    asking.delete(id);
  }
  stopAuto(); // a tap goes first
  const ac = new AbortController(), { signal } = ac;
  running.set(id, ac);
  const before = entries.get(id);
  set(id, { busy: true, open: true, ...(mode.lang && { text: null, partial: "", words: null }) });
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
  if (saved) { if (!entries.get(id)) set(id, { ...savedEntry(saved), open: true }); return; }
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

// ---------- search ----------

/** Search found `term` in the voice message's text (in this chat, or from the chat list): the text shows, unfolded,
 *  and the message is set to play from where the words are said the next time it's played, which the wave and the lit
 *  word show. Resolves to whether it was set (cueTrack(id, null) undoes it). Nothing when the text is being worked out,
 *  doesn't have the term, or has no times (saved before follow-along, or heard in another audio than the message's). */
export async function findInVoiceText(roomId: string, id: string, term: string): Promise<boolean> {
  const t = term.trim();
  if (t.length < 2 || entries.get(id)?.busy) return false;
  const saved = entries.get(id)?.text != null ? null : await loadVoiceText(id).catch(() => null);
  const e = entries.get(id);
  if (e?.busy) return false;
  const base: Partial<Entry> = e?.text != null ? e : saved ? savedEntry(saved) : {};
  if (!base.text || !matchRange(base.text, t)) return false;
  set(id, { ...base, open: true, full: true });
  const ev = client.getRoom(roomId)?.findEventById(id); // not loaded yet (a jump from the chat list): the saved audio's
  const words = fits(base.words, base.text) && (!ev || base.src === srcOf(ev)) ? base.words : null;
  const at = words ? termTime(words, t) : null;
  if (at === null) return false;
  cueTrack(id, at);
  return true;
}

// ---------- the bubble ----------

/** The text's words, each in its own span (data-i: its index) to light up and to tap, its punctuation beside it. */
function Words({ words }: { words: TimedWord[] }) {
  return <>{words.map(([w], i) => {
    const [a, core, z] = splitPunct(w);
    return <Fragment key={i}>{i > 0 && " "}{a}<span className="vw" data-i={i}>{core}</span>{z}</Fragment>;
  })}</>;
}

/** Lights the word being said while the message plays or is paused, or the one search set it to start from; past the
 *  fold, the text unfolds to show it. Drawn every frame while playing (the player's own time updates come only a few
 *  times a second, too few for words), by this message alone: the others wait for the player to change. */
function useFollowAlong(ref: RefObject<HTMLParagraphElement | null>, id: string, words: TimedWord[] | null) {
  const state = usePlayState(id);
  useEffect(() => {
    const p = ref.current;
    if (!p || !words) return;
    const spans = p.getElementsByClassName("vw") as HTMLCollectionOf<HTMLElement>;
    let lit = -1, frame = 0;
    const light = () => {
      const cue = state === "idle" ? cueOf(id) : undefined;
      const i = state !== "idle" ? wordAt(words, playerTime()) : cue !== undefined ? wordAt(words, cue + BEFORE) : -1;
      if (i === lit) return;
      spans[lit]?.classList.remove("now");
      lit = i;
      const s = spans[i];
      if (!s) return;
      s.classList.add("now");
      if (p.classList.contains("folded") && s.getBoundingClientRect().bottom > p.getBoundingClientRect().bottom + 1) set(id, { full: true });
    };
    light();
    const unwatch = watchPlayer(light); // seeking, pausing, a cue
    if (state === "playing") frame = requestAnimationFrame(function tick() { light(); frame = requestAnimationFrame(tick); });
    return () => { unwatch(); cancelAnimationFrame(frame); spans[lit]?.classList.remove("now"); };
  }, [ref, id, words, state]);
}

/** The chat search's term marked in the text, also where it runs over several words. */
function useTermMarks(ref: RefObject<HTMLParagraphElement | null>, text: string | null, term: string, words: unknown) {
  useEffect(() => {
    const p = ref.current;
    const hl = p && text && term.length >= 2 ? searchHighlight(p) : null;
    const ranges = hl ? matchRanges(text!, term) : [];
    if (!p || !hl || !ranges.length) return;
    // the text's own nodes in order, with where each begins in it (not the machine-made mark, nor the words still coming)
    const nodes: [Text, number][] = [];
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement?.closest(".voice-made, .voice-partial") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
    let at = 0;
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) { nodes.push([n, at]); at += n.data.length; }
    if (at !== text!.length) return; // not drawn as expected: no marks rather than wrong ones
    /** The node and offset of the text's k-th character: the one it starts (or, for an end, ends). */
    const point = (k: number, end: boolean): [Text, number] => {
      const j = nodes.findIndex(([n, o]) => (end ? k > o && k <= o + n.data.length : k >= o && k < o + n.data.length));
      const [n, o] = nodes[j < 0 ? nodes.length - 1 : j];
      return [n, Math.min(n.data.length, Math.max(0, k - o))];
    };
    const mine = ranges.map(([a, b]) => { const r = new Range(); r.setStart(...point(a, false)); r.setEnd(...point(b, true)); hl.add(r); return r; });
    return () => mine.forEach((r) => hl.delete(r));
  }, [ref, text, term, words]);
}

const FOLD_LINES = 4; // as .voice-text.folded's max-height
/** The text under the player: folded to a few lines when long, with "more" to unfold it, and a mark that it's machine-made.
 *  With its words' times, it follows the message as it plays, and a tap on a word plays from there. */
function TextBody({ id, e, ev, term }: { id: string; e: Entry; ev: MatrixEvent; term: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const fold = !e.full; // folded while it's being worked out too: "more" shows as soon as it's four lines long
  const words = !e.busy && fits(e.words, e.text) && e.src === srcOf(ev) ? e.words : null;
  const spans = useMemo(() => words && <Words words={words} />, [words]); // the same element: not drawn again on every change
  const grown = useRef(false);
  // The height follows the text smoothly as words come and as "more" unfolds it: from where it is now to where it
  // ends up (four lines at most while folded), also when that changes midway.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = el.offsetHeight, cs = getComputedStyle(el);
    el.style.transition = "none";
    el.style.height = "";
    const cap = (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4) * FOLD_LINES, natural = el.scrollHeight;
    setLong(fold && natural > cap + 1);
    const to = fold ? Math.min(natural, cap) : natural;
    const go = grown.current && Math.abs(from - to) > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    grown.current = true;
    if (!go) return;
    el.style.overflow = "hidden";
    el.style.height = from + "px";
    void el.offsetHeight;
    el.style.transition = "height .22s ease";
    el.style.height = to + "px";
    const done = () => { el.style.transition = el.style.height = el.style.overflow = ""; };
    el.addEventListener("transitionend", done, { once: true });
    return () => el.removeEventListener("transitionend", done);
  }, [e.text, e.partial, fold]);
  useFollowAlong(ref, id, e.open ? words : null); // hidden: nothing to light
  useTermMarks(ref, e.busy ? null : e.text, term, spans);
  const onClick = (x: MouseEvent<HTMLParagraphElement>) => {
    const s = (x.target as Element).closest?.(".vw") as HTMLElement | null;
    if (!words || !s) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && x.currentTarget.contains(sel.anchorNode)) return; // choosing text, not a place to play from
    playFrom(trackFor(ev), seekTime(words[Number(s.dataset.i)]));
  };
  return (
    <>
      <p ref={ref} className={"msg-text voice-text" + (fold ? " folded" : "") + (words ? " timed" : "")} dir={textDir(`${e.text ?? ""} ${e.partial}`)} onClick={onClick}>
        <span className="voice-made" role="img" title={t("voiceText.machine")} aria-label={t("voiceText.machine")}><Icon name="stt" size={13} /></span>
        {spans ?? e.text}{e.partial && <span className="voice-partial">{e.text ? " " : ""}{e.partial}</span>}
      </p>
      {long && <button className="voice-more" onClick={() => set(id, { full: true })}>{t("voiceText.more")}</button>}
    </>
  );
}

/** The text's place coming in, told to the timeline, which keeps the newest message above the composer as it grows. */
const textCame = (n: HTMLElement | null) => { n?.dispatchEvent(new Event("voicetext", { bubbles: true })); };

/** A voice message in its bubble: the player with the button at its end, and the text under it once asked for (or
 *  saved from before, or worked out by itself). term: the chat search's, marked in the text; found: the search is on
 *  this message, so the text opens where the term is said and the message plays from there. */
export function VoiceMessage({ ev, term = "", found = false }: { ev: MatrixEvent; term?: string; found?: boolean }) {
  const id = ev.getId()!;
  const e = useEntry(id);
  const can = useVoiceTextAvailable() && !!ev.getId() && !ev.status; // not while it's still being sent
  useEffect(() => {
    if (!can) return;
    mounted.set(id, ev);
    const show = (s: VoiceText | null | undefined) => { if (s && !entries.get(id)) set(id, { ...savedEntry(s), open: true }); };
    const c = cachedVoiceText(id); // saved from before: shown open, not worked out again
    if (c !== undefined) show(c); else void loadVoiceText(id).then(show);
    void consider(ev);
    return () => { if (mounted.get(id) === ev) mounted.delete(id); };
  }, [id, ev, can]);
  const find = found && can ? term.trim() : "";
  const text = e?.text;
  useEffect(() => { // the found spot holds while the search is on this message
    if (find.length < 2) return;
    let live = true, cued = false;
    void findInVoiceText(ev.getRoomId()!, id, find).then((c) => { if (live) cued = c; else if (c) cueTrack(id, null); });
    return () => { live = false; if (cued) cueTrack(id, null); };
  }, [id, find, text != null]); // again once the text is known: search can land before it's read from the device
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
        <div ref={textCame} className={"voice-reveal" + (e.open ? " open" : "")} aria-hidden={!e.open} inert={!e.open}>
          <div>
            {e.text || e.partial ? <TextBody id={id} e={e} ev={ev} term={term.trim()} /> : !e.busy && (
              <div className="voice-note" dir={rtl ? "rtl" : "ltr"}><Icon name="info" size={15} /><span>{t("voiceText.none")}</span></div>
            )}
            {e.busy && !e.text && !e.partial && ( // before the first words; after, the lighter words still coming show it works
              <div className="voice-shim" role="status" aria-label={t("voiceText.working")}><i style={{ width: "100%" }} /><i style={{ width: "86%" }} /><i style={{ width: "52%" }} /></div>)}
          </div>
        </div>
      )}
    </>
  );
}
