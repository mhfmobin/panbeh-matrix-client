import { t } from "../i18n.ts";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ContentHelpers, LocationAssetType, M_BEACON_INFO, MsgType, type IContent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { cancelScheduled, client, emoteMap, emotesFor, GIF_INFO, loadEvent, scheduleMessage, type Scheduled, startUpload, type Emote } from "../matrix.ts";
import { getDraft, setDraft, showingDraft } from "../drafts.ts";
import { isIOS, isNative, captureCameraPhoto, pickGalleryPhotos, clipboardImages, nativeHoldIme, nativeOwnSelMenu, onImeImage } from "../native.ts";
import { imeSlide } from "./imeSlide.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Avatar, bdi, ContextMenu, copyText, errText, me, previewText, senderName, stripReplyFallback, toast } from "./common.tsx";
import { clock, deleteBack, formatMessage, hashtagsOf, prefixLines, toggleWrap, normalize, num, neshanUrl, scheduleLabel, type Gif, type StickerRef } from "../logic.ts";
import { isMessage } from "../hooks.ts";
import { VideoNoteRecorder, VoiceRecorder, type RecControl, type Voice } from "./Voice.tsx";
import { EmojiPanel, EmoteImg, PreviewText } from "./Emoji.tsx";
import { caretOf, EmoteInput, focusAt, pillsIn, placeCaret, type Pill } from "./EmoteInput.tsx";
import { alertDialog, choiceDialog, confirmDialog, editable, editImage, promptDialog } from "./dialog.tsx";
import { packOf, setDictationLang, speechStatus, startDictation, stopDictation } from "../speech.ts";
import { downloadSpeechPacks, speechMB } from "./VoiceTyping.tsx";
import { isSendKey, loadPrefs } from "./Settings.tsx";
import { useExit } from "./useDismiss.ts";
import { useLongPress } from "./useLongPress.ts";
import { SchedulePicker } from "./Scheduled.tsx";
import { DURATIONS, sharingIn, startSharing, stopSharing } from "../liveLocation.ts";
import { isDesktop } from "../desktop.ts";
import { hasGallery } from "../gallery.ts";
import { MediaSheet, pasteFiles, type Tab } from "./MediaSheet.tsx";

export type Mode = { kind: "reply" | "edit"; ev: MatrixEvent } | null;
const MEDIA = ["m.image", "m.video", "m.file"];
// Chromium on Linux has no system location source, only Google's network service, which needs an API key Electron doesn't ship: hide location there
const noGeo = isDesktop && navigator.userAgent.includes("Linux");
/** Touch: the emoji panel sits where the keyboard was (Telegram-style) instead of popping up over the chat. */
const DOCK = matchMedia("(pointer: coarse)").matches;
const KB_KEY = "panbeh.kbHeight";
let kbH = Number(localStorage.getItem(KB_KEY)) || 0; // the keyboard's last height: the docked panel's
export const EDITABLE = ["m.text", "m.emote", "m.notice", ...MEDIA];
/** A media message's caption (MSC2530): body differs from filename; otherwise body is just the name. */
export const captionOf = (c: IContent): string => (c.filename && c.body !== c.filename ? c.body ?? "" : "");

const LOCK_AT = 60, CANCEL_AT = 100; // px the held finger slides up to lock, sideways to cancel

/** The chat pane the composer floats in: it's measured for the keyboard's height and takes the --composer-h / --emoji-gap the
 *  timeline reads. Not parentElement: the main chat wraps the composer in a box of no height (hidden during search). */
const pane = (el: HTMLElement) => el.closest<HTMLElement>(".drop-zone")!;

type Props = { room: Room; threadId: string | null; mode: Mode; setMode: (m: Mode) => void; files: File[]; setFiles: (f: (x: File[]) => File[]) => void;
  /** present: this instance schedules (every send asks for a time first, no drafts, no replies); `edit` is the scheduled message being changed */
  scheduled?: { edit: Scheduled | null; doneEditing: () => void }; onOpenScheduled?: () => void;
  /** the room's scheduled messages (Room's one useScheduled); only the main composer needs it */
  sched?: { ok: boolean; list: unknown[] };
  /** hidden behind the other composer (main vs scheduled): ignores the keyboard-image input */
  idle?: boolean };
type Mention = { name: string; id: string };
type Suggestion = Mention & { mxc?: string | null; emote?: Emote; tag?: boolean };

/** The chat's first screen (RoomOpening) had the keyboard up: the real composer takes the focus over, so it stays up. */
let focusNext: string | null = null;
/** Voice typing is in this app build (speech.ts): asked once. */
let speechAvailable: boolean | null = null;
/** Voice typing's language: the model knows Persian and English and listens for one at a time. Each dictation tells
 *  which is spoken and switches to it; it starts in the last one, and the chip above the button overrides it. */
type DictLang = "fa" | "en";
const DICT_LANG_KEY = "panbeh.dictateLang";
const dictLangNow = (): DictLang => (localStorage.getItem(DICT_LANG_KEY) === "en" ? "en" : "fa");
export const focusComposerNext = (roomId: string | null) => { focusNext = roomId; };

export function Composer({ room, threadId, mode, setMode, files, setFiles, scheduled, onOpenScheduled, idle, sched = { ok: false, list: [] } }: Props) {
  const draftKey = room.roomId + (threadId ?? "");
  const [text, setText] = useState(scheduled ? "" : getDraft(draftKey)?.body ?? "");
  const mediaEdit = mode?.kind === "edit" && MEDIA.includes(mode.ev.getContent().msgtype ?? "");
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<Tab | null>(null); // the media sheet (opened from 📎 on Android, or on its Location/Poll tab from the web bar) and the tab it opens on; dropped/picked files open it too
  const [menuShown, menuClosing] = useExit(menu);
  const [editNext, setEditNext] = useState<File | null>(null); // a photo just taken: the send dialog opens the editor on it
  // recording a voice or video message: held while the finger is down (slide up locks, slide toward the text cancels)
  const [rec, setRec] = useState<{ kind: "voice" | "video"; locked: boolean; dx: number } | null>(null);
  const recording = !!rec;
  const recControl = useRef<RecControl | null>(null);
  const [recordMode, setRecordMode] = useState(() => loadPrefs().recordMode);
  const [livePick, setLivePick] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [tab, setTab] = useState<"emoji" | "sticker" | "gif">("emoji"); // the panel's tab, for the ^ in the mic's place
  const [tall, setTall] = useState(false); // ^ tapped: the row moves up under the header, the panel fills the rest (GIF/sticker tabs)
  useEffect(() => { if (!emoji) { setTab("emoji"); setTall(false); } }, [emoji]);
  const canExpand = DOCK && emoji && tab !== "emoji" && !text.trim() && !mediaEdit && !recording; // the Emoji tab, text or a media edit leave full too
  const full = canExpand && tall;
  useEffect(() => { if (!canExpand) setTall(false); }, [canExpand]); // reopened later, it starts small
  const [fullShown, fullLeaving] = useExit(full, 220); // the layout stays full while it slides back
  const [emojiShown, emojiClosing] = useExit(emoji && !recording, 220); // outlasts the docked panel's slide
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [selEnd, setSelEnd] = useState(0); // past `caret` when text is selected: the format bar shows
  const [closedAt, setClosedAt] = useState(-1); // Esc hides the mention list for this "@"
  const canSched = sched.ok && !threadId && !scheduled; // a thread reply needs the thread's latest event, unknown until it goes out
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number; anchor?: DOMRect } | null>(null);
  const [picking, setPicking] = useState(false);
  const held = useRef<((ts: number) => void) | null>(null); // scheduled mode: what the picked time is for (a GIF, sticker, files, a pin); none = the text
  const sendPress = useLongPress(canSched ? (x, y) => { if (text.trim() && mode?.kind !== "edit") setSendMenu({ x, y, anchor: document.elementFromPoint(x, y)?.closest(".send-btn")?.getBoundingClientRect() }); } : undefined);
  const ta = useRef<HTMLDivElement>(null);
  // voice typing: the words go in at the caret as they're recognized; `before`/`after` are the text around them
  const [canDictate, setCanDictate] = useState(!!speechAvailable);
  const dict = useRef<{ before: string; after: string; said: string } | null>(null);
  const [dictating, setDictating] = useState(false);
  const [level, setLevel] = useState(0);
  const [dictLang, setDictLang] = useState(dictLangNow);
  const [detecting, setDetecting] = useState(false); // language detection hasn't decided yet: dots in the switch
  useEffect(() => {
    if (speechAvailable !== null) return;
    speechStatus().then((s) => { speechAvailable = !!s; setCanDictate(!!s); });
  }, []);
  useEffect(() => () => { if (dict.current) { dict.current = null; void stopDictation(); } }, []); // left the chat mid-dictation
  useEffect(() => {
    if (threadId || focusNext !== room.roomId) return;
    focusNext = null;
    const el = ta.current;
    if (!el) return;
    el.focus();
    getSelection()?.selectAllChildren(el);
    getSelection()?.collapseToEnd(); // after what was typed
  }, []);
  useEffect(() => { if (idle) setEmoji(false); }, [idle]); // hidden behind the other composer: a docked panel would swallow the next tap
  const sending = useRef(false); // the send dialog is open: a keyboard image typed into its caption joins it
  sending.current = files.length > 0;
  useEffect(() => idle ? undefined : onImeImage((f) => { if (sending.current || document.activeElement === ta.current) setFiles((x) => [...x, ...f]); }), [setFiles, idle]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { // the composer floats over the timeline; tell it how much room to leave at the bottom
    const el = root.current!, host = pane(el);
    // without the docked emoji panel: the timeline ends above it (--emoji-gap), so its fade covers the row only
    // hidden (search): the search bar's height stands there, not our 0
    const ro = new ResizeObserver(() => { if (el.offsetHeight) host.style.setProperty("--composer-h", el.offsetHeight - (el.querySelector<HTMLElement>(".emoji-dock")?.offsetHeight ?? 0) + "px"); });
    ro.observe(el);
    return () => { ro.disconnect(); host.style.removeProperty("--composer-h"); };
  }, []);
  // The WebView shrinks by the keyboard. Under the row the composer keeps a gap of (panel - keyboard), so while the
  // panel is open the row stays put as one replaces the other; the panel leaves once the keyboard is back up.
  const emojiOn = useRef(emoji);
  emojiOn.current = emoji;
  const fit = useRef((_toggled?: boolean, _settled?: boolean) => {});
  useEffect(() => {
    if (!DOCK) return;
    const el = root.current!, host = pane(el);
    let full = 0, width = 0, win = 0, lastH = 0, lastWin = 0;
    fit.current = (toggled = false, settled = false) => {
      let h = host.clientHeight;
      if (host.clientWidth !== width) { width = host.clientWidth; full = win = 0; } // rotated: a new baseline
      // the window's resize can come before the page's layout has caught up: the pane then grows with the window
      if (!settled && h === lastH && innerHeight !== lastWin) h += innerHeight - lastWin;
      lastH = h; lastWin = innerHeight;
      // the pane's height with the keyboard down: its latest settled one while the window is whole, not its tallest
      // ever. Android gives back the gesture bar's inset a moment after the keyboard goes, so the pane briefly overshoots,
      // and that made the panel (the keyboard's measured height) taller than the keyboard
      win = Math.max(win, innerHeight);
      full = settled && innerHeight >= win ? h : Math.max(full, h);
      const kb = full - h, up = kb > 120, on = emojiOn.current;
      if (up && !on && kb !== kbH) { kbH = kb; localStorage.setItem(KB_KEY, String(kb)); }
      if (up && on && document.activeElement === ta.current) setEmoji(false); // typing again: the keyboard took over
      const panel = kbH || Math.round(full * 0.4);
      const search = !!document.activeElement?.closest(".emoji-panel"); // its search box: panel over the keyboard
      el.style.setProperty("--emoji-h", panel + "px");
      host.style.setProperty("--emoji-gap", (on ? (search ? panel : Math.max(0, panel - kb)) : 0) + "px"); // the timeline makes room too
      host.classList.toggle("emoji-slide", toggled && !up); // opened or closed with no keyboard: it slides; swaps with the keyboard mustn't
    };
    const ro = new ResizeObserver(() => fit.current(false, true));
    ro.observe(host);
    const focus = () => fit.current();
    addEventListener("focusin", focus);
    // the keyboard going down grows the page: the gap must be in before that frame's layout, which the observer comes
    // after. Otherwise one frame lays the chat out at full height: the page jumps and the list loses its bottom
    addEventListener("resize", focus);
    return () => { ro.disconnect(); removeEventListener("focusin", focus); removeEventListener("resize", focus); host.style.removeProperty("--emoji-gap"); };
  }, []);
  useLayoutEffect(() => fit.current(true), [emoji]);
  useEffect(() => DOCK ? imeSlide(root.current!, pane(root.current!), () => emojiOn.current) : undefined, []);
  useEffect(() => { // docked: a tap outside the composer closes it (a scroll doesn't click); a rising keyboard covers it first
    if (!DOCK || !emoji) return;
    nativeHoldIme(true);
    const out = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (root.current!.contains(t) || !t.closest("#root")) return; // the panel's own menu and dialogs live outside the app's root
      setEmoji(false);
      if (t.closest(".timeline-wrap")) { e.preventDefault(); e.stopPropagation(); } // a tap on the chat only closes it, as with the keyboard
    };
    addEventListener("click", out, true);
    return () => { nativeHoldIme(false); removeEventListener("click", out, true); };
  }, [emoji]);
  const backToKb = useRef(0);
  function toggleEmoji() {
    if (!DOCK) return setEmoji((x) => !x);
    clearTimeout(backToKb.current);
    if (emoji) return focusAt(ta.current); // ⌨
    setEmoji(true);
    ta.current?.blur(); // the keyboard goes down, the panel is already in its place
  }
  const fileInput = useRef<HTMLInputElement>(null);
  const imgInput = useRef<HTMLInputElement>(null);
  const camInput = useRef<HTMLInputElement>(null);
  const typingAt = useRef(0);
  const stash = useRef(""); // the draft, put aside while editing a message
  const editing = useRef(false);
  const mentions = useRef<Mention[]>([]); // people picked from the @ list; turned into links on send

  // the main chat's draft keeps its reply target. One being restored (from storage or another device) waits here
  // until its event loads into `mode` (null: the draft has none); any mode change ends the wait
  const pendingReply = useRef<string | null | undefined>(threadId || scheduled ? undefined : getDraft(draftKey)?.reply);
  const lastMode = useRef(mode);
  function restoreReply(id: string | undefined) {
    const cur = lastMode.current;
    if (cur?.kind === "edit" || (cur?.kind === "reply" ? cur.ev.getId() : undefined) === id) return;
    pendingReply.current = id ?? null;
    if (!id) return setMode(null);
    loadEvent(room, id).then((ev) => { if (pendingReply.current === id) setMode({ kind: "reply", ev }); },
      () => { if (pendingReply.current === id) pendingReply.current = undefined; }); // gone: just the text
  }
  useEffect(() => {
    if (threadId || scheduled) return;
    if (pendingReply.current) restoreReply(pendingReply.current);
    // another device's edit: taken unless we're typing here (then ours is newer and wins on upload)
    return showingDraft(room.roomId, (d) => {
      if (editing.current || document.activeElement === ta.current) return;
      restoreReply(d.reply);
      setText(d.body);
    });
  }, []);
  useEffect(() => {
    if (scheduled) return; // never saved as a draft
    const reply = pendingReply.current !== undefined ? pendingReply.current ?? undefined : mode?.kind === "reply" ? mode.ev.getId() : undefined;
    setDraft(draftKey, editing.current ? stash.current : text, threadId ? undefined : reply);
  }, [draftKey, text, mode]);
  const mounted = useRef(false);
  useEffect(() => {
    const restored = mode !== lastMode.current && pendingReply.current !== undefined; // a draft's reply coming back: no focus
    if (mode !== lastMode.current) { lastMode.current = mode; pendingReply.current = undefined; }
    const edit = mode?.kind === "edit";
    if (edit && !editing.current) stash.current = text;
    if (edit) {
      const c = mode.ev.getContent();
      setText(mediaEdit ? captionOf(c) : stripReplyFallback(c.body ?? ""));
      // keep the original's mentions as links in the edit
      mentions.current = (c["m.mentions"]?.user_ids ?? []).map((id: string) => ({ id, name: room.getMember(id)?.name.trim() ?? id.slice(1) }));
    } else if (editing.current) setText(stash.current); // edit sent/cancelled, or switched to reply
    editing.current = edit;
    // opening a chat must not pop the keyboard on touch devices; reply/edit always focuses
    if (!mounted.current && !matchMedia("(pointer: fine)").matches) mounted.current = true;
    else if (!restored) { mounted.current = true; focusAt(ta.current); }
  }, [mode]);

  useEffect(() => () => { // left the room mid-typing
    if (typingAt.current) client.sendTyping(room.roomId, false, 0).catch(() => {});
    typingAt.current = 0;
  }, [room.roomId]);

  // ---------- @ mentions, :custom emoji, #hashtags ----------
  const emotes = emoteMap(room); // what's sent as images, and shown as them in the box
  /** "@Name" / "@user:server" in `body` → the person it links to: IDs first (nobody gets another's by taking it
   *  as their name), then the ones picked from the list, then any member's name typed out in full (the SDK tells people of
   *  one name apart: "Ali (@ali:server)"). Both what's sent and the pills in the box come from this. */
  function peopleIn(body: string) {
    const p = new Map<string, Pill>();
    if (!body.includes("@")) return p;
    const add = (k: string, id: string, name: string, mxc?: string | null) => { if (!p.has(k) && body.includes(k)) p.set(k, { id, name, mxc }); };
    const members = room.getJoinedMembers().filter((m) => m.userId !== me());
    for (const m of members) add(m.userId, m.userId, m.name, m.getMxcAvatarUrl());
    for (const { id, name } of mentions.current) add("@" + name, id, name, room.getMember(id)?.getMxcAvatarUrl());
    for (const m of members) add("@" + m.name.trim(), m.userId, m.name, m.getMxcAvatarUrl()); // trimmed as the sent text is
    return p;
  }
  const pills = peopleIn(text);
  const at = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  const colon = !at && /(^|\s):([^\s:]{2,})$/.exec(text.slice(0, caret));
  const hash = !at && !colon && /(^|\s)#([\p{L}\p{N}\p{M}_\u200c]+)$/u.exec(text.slice(0, caret));
  const word = at ? at[2] : colon ? colon[2] : hash ? hash[2] : null;
  const atPos = word === null ? -1 : caret - word.length - 1;
  const onPill = !!at && pillsIn(ta.current).some(([, end]) => end === caret); // right after a pill, not a name being typed: no list
  const suggestions: Suggestion[] = [];
  if (colon && atPos !== closedAt) {
    const q = normalize(colon[2]), seen = new Set<string>();
    for (const e of emotesFor(room, "emoticon")) {
      if (suggestions.length >= 6 || seen.has(e.code) || !normalize(e.code).includes(q)) continue;
      seen.add(e.code); // the first pack's wins, as on send
      suggestions.push({ id: ":" + e.code + ":", name: e.pack.name, emote: e });
    }
  }
  if (at && atPos !== closedAt && !onPill) {
    const q = normalize(at[2]);
    suggestions.push(...room.getJoinedMembers()
      .filter((m) => m.userId !== me() && normalize(m.name + " " + m.userId).includes(q))
      .slice(0, 6).map((m) => ({ id: m.userId, name: m.name, mxc: m.getMxcAvatarUrl() })));
    if ("room".startsWith(q) && room.currentState.mayTriggerNotifOfType("room", me())) suggestions.push({ id: "@room", name: "room" });
  }
  if (hash && atPos !== closedAt) { // tags used in this room, most used first
    const q = normalize(hash[2]), used = new Map<string, { tag: string; n: number }>();
    // ponytail: loaded timeline only; pull from searchIndex if users want older tags
    for (const ev of room.getLiveTimeline().getEvents()) {
      if (!isMessage(ev)) continue;
      for (const t of hashtagsOf(previewText(ev))) {
        const k = normalize(t), u = used.get(k);
        if (u) u.n++; else used.set(k, { tag: t, n: 1 });
      }
    }
    suggestions.push(...[...used].filter(([k]) => k.startsWith(q) && k !== q).sort((a, b) => b[1].n - a[1].n).slice(0, 6)
      .map(([, u]) => ({ id: "#" + u.tag, name: t("composer.tagUses", { count: u.n }), tag: true })));
  }
  useEffect(() => { if (at) room.loadMembersIfNeeded().catch(() => {}); }, [!!at, room]);

  function pick(s: Suggestion) {
    const name = s.name.trim();
    const insert = (s.emote || s.tag || room.getMember("@" + name) ? s.id : "@" + name) + " "; // a name that is someone's ID: their own ID instead
    const next = text.slice(0, atPos) + insert + text.slice(caret);
    if (s.id !== "@room" && !s.emote && !s.tag) mentions.current.push({ name, id: s.id });
    const c = atPos + insert.length;
    setText(next);
    setCaret(c);
    requestAnimationFrame(() => focusAt(ta.current, c));
  }

  function typing(on: boolean) {
    if (scheduled) return; // text being scheduled is not "typing" in the room
    const now = Date.now();
    if (on && now - typingAt.current < 3000) return;
    typingAt.current = on ? now : 0;
    client.sendTyping(room.roomId, on, 5000).catch(() => {});
  }

  /** body + optional HTML with mention links, and the m.mentions that decides who gets pinged. */
  function compose(body: string) {
    const html = formatMessage(body, [...peopleIn(body)].map(([k, p]) => ({ name: k.slice(1), id: p.id })), emotes);
    const ids = new Set(html?.ids);
    const replyTo = mode?.kind === "reply" ? mode.ev.getSender() : undefined;
    if (replyTo && replyTo !== me()) ids.add(replyTo); // spec: a reply mentions who it replies to
    const everyone = /(^|\s)@room\b/.test(body) && room.currentState.mayTriggerNotifOfType("room", me());
    return {
      body,
      ...(html && { format: "org.matrix.custom.html", formatted_body: html.html }),
      "m.mentions": { user_ids: [...ids], ...(everyone && { room: true }) },
    };
  }

  const schedBusy = useRef(false); // a scheduled edit is in flight: a second tap would schedule it twice
  function send() {
    endDictation(); // what's shown is what's sent
    const body = text.trim();
    if (!body && !mediaEdit) return;
    if (scheduled) {
      if (mode?.kind !== "edit") return setPicking(true);
      const edit = scheduled.edit, id = mode.ev.getId();
      if (!edit || !id?.startsWith("~scheduled:")) return;
      // reschedule the new text at the same time, then drop the old one; the text stays in the box if it fails
      if (schedBusy.current) return;
      schedBusy.current = true;
      const old = mode.ev.getContent(), rel = old["m.relates_to"];
      const next = { msgtype: old.msgtype, ...compose(body), ...(rel ? { "m.relates_to": rel } : {}) };
      scheduleMessage(room, next, edit.sendAt, edit.type).then(() => cancelScheduled(edit.id)).then(() => {
        setText("");
        mentions.current = [];
        setMode(null);
        scheduled.doneEditing();
      }, (e) => alertDialog(errText(e))).finally(() => { schedBusy.current = false; });
      return;
    }
    setText("");
    typing(false);
    if (mode?.kind === "edit") {
      const old = mode.ev.getContent();
      if (body !== (mediaEdit ? captionOf(old) : stripReplyFallback(old.body ?? ""))) {
        let next: ReturnType<typeof compose> & Record<string, unknown> = { msgtype: old.msgtype, ...compose(body) };
        if (mediaEdit) { // the replacement is the whole content: keep the file, swap the caption (empty = file name only)
          const base = { ...old };
          for (const k of ["format", "formatted_body", "m.relates_to", "m.mentions"]) delete base[k];
          const name = old.filename ?? old.body;
          next = { ...base, ...(body ? compose(body) : { body: name, "m.mentions": { user_ids: [] } }), filename: name } as typeof next;
        }
        const before = new Set<string>(old["m.mentions"]?.user_ids ?? []);
        client.sendMessage(room.roomId, {
          ...(mediaEdit ? next : { msgtype: old.msgtype }), body: "* " + next.body,
          "m.new_content": next,
          // only people newly mentioned by the edit get pinged
          "m.mentions": { user_ids: next["m.mentions"].user_ids.filter((id) => !before.has(id)) },
          "m.relates_to": { rel_type: "m.replace", event_id: mode.ev.getId()! },
        } as never);
      }
    } else client.sendMessage(room.roomId, threadId, newContent(body) as never);
    mentions.current = [];
    setMode(null);
  }

  /** A new text message (not an edit): mentions, formatting, the reply. */
  function newContent(body: string) {
    const content: Record<string, unknown> = { msgtype: MsgType.Text, ...compose(body) };
    if (mode?.kind === "reply") content["m.relates_to"] = { "m.in_reply_to": { event_id: mode.ev.getId() } };
    return content;
  }

  /** The text, held by the server until `sendAt` (main timeline only: a thread reply needs the thread's latest event). */
  function schedule(sendAt: number) {
    const body = text.trim();
    if (!body) return;
    const content = newContent(body);
    setText("");
    typing(false);
    mentions.current = [];
    setMode(null);
    scheduleMessage(room, content, sendAt).then(() => toast(t("composer.scheduledFor", { when: scheduleLabel(sendAt) })), (e) => {
      alertDialog(errText(e));
      setText((t) => t || body); // not lost, unless they've started another
    });
  }

  /** Scheduled mode: ask for the time, then `run` it. */
  function ask(run: (ts: number) => void) { held.current = run; setPicking(true); }
  const scheduledToast = (p: Promise<unknown>, ts: number) => p.then(() => toast(t("composer.scheduledFor", { when: scheduleLabel(ts) })), (e) => alertDialog(errText(e)));

  function sendFiles(list: File[], caption: string, asFile: boolean, asGif: boolean, sendAt?: number) {
    const replyTo = mode?.kind === "reply" ? mode.ev : undefined;
    setMode(null);
    setFiles(() => []);
    setSheet(null);
    const gif = (f: File) => asGif && !asFile && f.type.startsWith("video/");
    const media = list.filter((f) => !asFile && /^(image|video)\//.test(f.type) && f.type !== "image/gif" && !gif(f));
    // photos and videos go as albums of up to 10 (Telegram's limit), each tagged so Panbeh shows them as one grid.
    // The reply goes on the first, the caption on the last of the first album: other clients show it after the photos.
    const albums = media.length > 1 ? Array.from({ length: Math.ceil(media.length / 10) }, (_, k) => media.slice(k * 10, k * 10 + 10)) : [];
    const firstAlbum = albums[0];
    // the caption's markdown, emoji and mentions, as a text message's (its body stays the caption: sendFile sets it)
    const { body: _, ...rich } = caption ? compose(caption) : { body: "" };
    for (const a of albums) {
      const id = crypto.randomUUID();
      a.forEach((f, i) => {
        const captioned = a === firstAlbum && i === a.length - 1;
        startUpload(room, f, threadId, a === firstAlbum && !i ? replyTo : undefined,
          { "app.panbeh.album": { id, n: a.length, i }, ...(captioned && rich) }, captioned ? caption : undefined, false, sendAt);
      });
    }
    const rest = list.filter((f) => !albums.flat().includes(f));
    rest.forEach((f, i) => {
      const captioned = !albums.length && !i;
      startUpload(room, f, threadId, captioned ? replyTo : undefined, { ...(gif(f) && { info: GIF_INFO }), ...(captioned && rich) },
        captioned ? caption : undefined, asFile, sendAt);
    });
  }

  /** The GPS position is the user (m.self, with its accuracy); a spot chosen on the map is a pin (m.pin). */
  function sendLocation(lat: number, lon: number, asset: LocationAssetType, acc?: number) {
    // body keeps a map link for clients that don't show locations
    const content: Record<string, unknown> = ContentHelpers.makeLocationContent(t("loc.body", { url: neshanUrl(lat, lon) }), `geo:${lat},${lon}${acc ? `;u=${acc}` : ""}`, Date.now(), null, asset);
    if (scheduled) return ask((ts) => void scheduledToast(scheduleMessage(room, content, ts), ts));
    if (mode?.kind === "reply") content["m.relates_to"] = { "m.in_reply_to": { event_id: mode.ev.getId() } };
    setMode(null);
    client.sendMessage(room.roomId, threadId, content as never).catch((e) => alertDialog(errText(e)));
  }

  /** Photos: on Android the gallery opens straight away (the system photo picker on 13+, the gallery app before);
   *  elsewhere a file dialog filtered to images. */
  async function pickPhotos() {
    if (isNative) {
      const f = await pickGalleryPhotos();
      if (f) { if (f.length) setFiles((x) => [...x, ...f]); return; }
    }
    imgInput.current?.click();
  }

  /** Camera: on Android the camera app opens straight away and the full-size capture lands in the send dialog;
   *  on mobile web the capture input does it (the item is hidden on desktop, which ignores capture). */
  async function takePhoto() {
    if (isNative) {
      const f = await captureCameraPhoto();
      if (f) { if (f.length) shot(f); return; }
    }
    camInput.current?.click();
  }

  /** A photo just taken lands in the send dialog with the editor open on it. */
  function shot(f: File[]) {
    setFiles((x) => [...x, ...f]);
    if (f[0] && editable(f[0])) setEditNext(f[0]);
  }

  /** Markdown markers around the selection (or "> " before its lines), the same text left selected. */
  function format(mark: string) {
    const el = ta.current;
    if (!el) return;
    const [a, b] = caretOf(el);
    const r = a === b ? null : mark === "> " ? prefixLines(text, a, b, mark) : toggleWrap(text, a, b, mark);
    if (!r) return;
    setText(r.text);
    requestAnimationFrame(() => placeCaret(el, r.a, r.b));
  }
  async function addLink() {
    const el = ta.current!, [a, b] = caretOf(el), label = text.slice(a, b).trim();
    if (!label) return;
    const url = await promptDialog(t("composer.linkUrl"), { placeholder: "https://…", ok: t("common.add") });
    if (url) {
      const link = `[${label}](${/^https?:\/\//i.test(url) ? url : "https://" + url})`;
      setText(text.slice(0, a) + link + text.slice(b));
      requestAnimationFrame(() => focusAt(el, a + link.length));
    } else focusAt(el);
  }
  // Telegram Desktop's keys, by the physical key so they work on a Persian layout too
  const FORMAT_KEYS: Record<string, string> = { KeyB: "**", KeyI: "*", KeyU: "__", "shift+KeyX": "~~", "shift+KeyM": "`", "shift+KeyP": "||", "shift+Period": "> " };

  function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && selEnd > caret) {
      const mark = FORMAT_KEYS[(e.shiftKey ? "shift+" : "") + e.code];
      if (mark || (e.code === "KeyK" && !e.shiftKey)) { e.preventDefault(); return mark ? format(mark) : void addLink(); }
    }
    if (suggestions.length) {
      const i = sel % suggestions.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSel((i + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length); return; }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); pick(suggestions[i]); return; }
      if (e.key === "Escape") { e.preventDefault(); setClosedAt(atPos); return; }
    }
    if (isSendKey(e)) { e.preventDefault(); send(); }
    else if (e.key === "Escape" && mode) { e.preventDefault(); setMode(null); }
    else if (e.key === "ArrowUp" && !text && !mode && !scheduled) { // ↑ edits your last message
      const tl = threadId ? room.getThread(threadId)?.liveTimeline : room.getLiveTimeline();
      const mine = tl?.getEvents().findLast((ev) => ev.getSender() === me() && !ev.status && isMessage(ev) && EDITABLE.includes(ev.getContent().msgtype ?? ""));
      if (mine) { e.preventDefault(); setMode({ kind: "edit", ev: mine }); }
    }
  }

  /** Emoji at the caret (replacing a selection); the caret ends up after it for the next pick. */
  function insert(s: string) {
    const el = ta.current;
    const [a, b] = el ? caretOf(el) : [text.length, text.length];
    setText(text.slice(0, a) + s + text.slice(b));
    const c = a + s.length;
    setCaret(c);
    requestAnimationFrame(() => el && placeCaret(el, c));
  }

  /** The emoji panel's ⌫, at the caret like insert(). */
  function backspace() {
    const el = ta.current;
    const [a, b] = el ? caretOf(el) : [text.length, text.length];
    const [t, c] = deleteBack(text, a, b, emotes.keys(), pillsIn(el));
    setText(t);
    setCaret(c);
    requestAnimationFrame(() => el && placeCaret(el, c));
  }

  function sendSticker(s: StickerRef) {
    setEmoji(false);
    const content: Record<string, unknown> = { body: s.body, url: s.url, info: s.info ?? {} };
    if (scheduled) return ask((ts) => void scheduledToast(scheduleMessage(room, content, ts, "m.sticker"), ts));
    if (mode?.kind === "reply") content["m.relates_to"] = { "m.in_reply_to": { event_id: mode.ev.getId() } };
    client.sendEvent(room.roomId, threadId, "m.sticker" as never, content as never).catch((e) => alertDialog(errText(e)));
    setMode(null);
  }

  function sendGif(g: Gif) {
    setEmoji(false);
    const content: Record<string, unknown> = { ...g };
    if (scheduled) return ask((ts) => void scheduledToast(scheduleMessage(room, content, ts), ts));
    if (mode?.kind === "reply") content["m.relates_to"] = { "m.in_reply_to": { event_id: mode.ev.getId() } };
    client.sendMessage(room.roomId, threadId, content as never).catch((e) => alertDialog(errText(e)));
    setMode(null);
  }

  function recorded(v?: Voice) {
    recControl.current = null;
    setRec(null);
    if (!v) return;
    startUpload(room, v.file, threadId, mode?.kind === "reply" ? mode.ev : undefined, v.extra);
    setMode(null);
  }

  /** Stops voice typing and keeps the text as it is now (later words are dropped). */
  function endDictation() {
    if (!dict.current) return;
    dict.current = null;
    setDictating(false);
    setLevel(0);
    void stopDictation();
  }

  /** The user's pick over detection, Persian <-> English: what was said so far is recognized again in it. */
  function switchDictLang() {
    const next: DictLang = dictLang === "fa" ? "en" : "fa";
    localStorage.setItem(DICT_LANG_KEY, next);
    setDictLang(next);
    if (dict.current) void setDictationLang(next);
  }

  /** Voice typing: the first tap (after downloading the model, the first time) listens, the next one stops. */
  async function dictate() {
    if (dict.current) { void stopDictation(); return; } // the last words come, then speechEnd
    const s = await speechStatus();
    if (!s) return;
    const voice = packOf(s, "voice"), lid = packOf(s, "lid");
    if (!voice.downloaded) { // a download already under way (from Settings) is joined without asking again
      let get = [voice, ...(lid.downloading ? [lid] : [])];
      if (!voice.downloading) {
        const how = lid.downloaded || lid.downloading ? (await confirmDialog(t("dictate.downloadVoiceQ", { mb: speechMB(voice.bytes) }), { ok: t("dictate.download") }) ? "ok" : null)
          : await choiceDialog(t("dictate.downloadQ", { mb: speechMB(voice.bytes), lid: speechMB(lid.bytes) }), { ok: t("dictate.downloadBoth"), cancel: t("dictate.downloadVoiceOnly") });
        if (!how) return;
        if (how === "ok" && !lid.downloaded) get = [voice, lid];
      }
      if (!await downloadSpeechPacks(get)) return;
    }
    const el = ta.current, cur = text;
    const [a, b] = el ? caretOf(el) : [cur.length, cur.length];
    const before = cur.slice(0, a), after = cur.slice(b);
    const d = { before: before && !/\s$/.test(before) ? before + " " : before, after, said: "" };
    const sepAfter = after && !/^\s/.test(after) ? " " : "";
    const show = (said: string) => setText(d.before + said + (said ? sepAfter : "") + d.after);
    dict.current = d;
    setDictating(true);
    setEmoji(false);
    try {
      const start = dictLangNow();
      setDictLang(start);
      setDetecting(false);
      await startDictation("fa,en", start, true, {
        onText: (said, lvl) => {
          if (dict.current !== d) return;
          d.said = said;
          setLevel(lvl);
          show(said);
        },
        onLang: (lang) => { // detected (or picked): the next dictation starts in it
          if (dict.current !== d || (lang !== "fa" && lang !== "en")) return;
          localStorage.setItem(DICT_LANG_KEY, lang);
          setDictLang(lang);
        },
        onDetecting: (on) => { if (dict.current === d) setDetecting(on); },
        onEnd: (error) => {
          if (dict.current !== d) return;
          dict.current = null;
          setDictating(false);
          setDetecting(false);
          setLevel(0);
          if (error) toast(t("dictate.failed"));
          const c = (d.before + d.said).length; // the caret after the dictated words
          setCaret(c);
          requestAnimationFrame(() => ta.current && placeCaret(ta.current, c));
        },
      });
    } catch (e) {
      if (dict.current !== d) return;
      dict.current = null;
      setDictating(false);
      setDetecting(false);
      const msg = (e as Error)?.message;
      toast(msg === "no microphone" ? t("dictate.noMic") : msg === "busy" ? t("dictate.busy") : t("dictate.failed"));
    }
  }

  /** Mic button: a tap switches voice ↔ video; holding records, up to lock, sideways (toward the text) to cancel. */
  function holdRecord(e: ReactPointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault(); // no focus change, no text selection, no long-press menu
    endDictation(); // one thing on the microphone at a time
    const id = e.pointerId, x0 = e.clientX, y0 = e.clientY, kind = recordMode;
    let started = false, over = false;
    const timer = window.setTimeout(() => { started = true; navigator.vibrate?.(20); setRec({ kind, locked: false, dx: 0 }); }, 200);
    const done = () => { over = true; clearTimeout(timer); removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
    function move(ev: PointerEvent) {
      if (ev.pointerId !== id || !started || over) return;
      const dx = Math.min(0, ev.clientX - x0), dy = ev.clientY - y0;
      if (dy < -LOCK_AT) { done(); navigator.vibrate?.(15); setRec((r) => r && { ...r, locked: true, dx: 0 }); }
      else if (dx < -CANCEL_AT) { done(); recControl.current?.finish(false); }
      else setRec((r) => r && { ...r, dx });
    }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== id || over) return;
      done();
      if (!started) { // a tap: switch what the button records
        const next = kind === "voice" ? "video" : "voice";
        setRecordMode(next);
        localStorage.setItem("panbeh.prefs", JSON.stringify({ ...loadPrefs(), recordMode: next }));
        toast(next === "video" ? t("composer.holdVideo") : t("composer.holdVoice"));
      } else recControl.current?.finish(ev.type === "pointerup");
    }
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  }

  const canRecord = !scheduled && !text.trim() && mode?.kind !== "edit" && "MediaRecorder" in window;
  const attachAway = !!text.trim() || mode?.kind === "edit" || dictating; // listening counts as typing
  const hasSched = canSched && sched.list.length > 0; // its button sits by attach and slides away with it
  const canCamera = isNative || matchMedia("(pointer: coarse)").matches; // a desktop file dialog can't take a photo

  const sheetOpen = sheet !== null || files.length > 0;
  const closeSheet = () => { setSheet(null); setFiles(() => []); };
  /** Media, Location and Poll are tabs (`go`; the active one gets the pill); Camera and File run as actions and the sheet stays open */
  const tabs = (active: Tab | null, go: (t: Tab) => void) => {
    const tab = (id: Tab, icon: IconName, label: string) => <button role="menuitem" className={active === id ? "on" : undefined} aria-current={active === id ? "page" : undefined} onClick={() => go(id)}><Icon name={icon} /> {label}</button>;
    return (
      <>
        {canCamera && <button role="menuitem" onClick={takePhoto}><Icon name="camera" /> {t("composer.camera")}</button>}
        {tab("gallery", "image", t("media.tabMedia"))}
        <button role="menuitem" onClick={() => fileInput.current?.click()}><Icon name="file" /> {t("composer.file")}</button>
        {/* one location entry: the map opens first, then it's a spot chosen on it, the GPS position or live sharing */}
        {tab("map", "location", t("composer.location"))}
        {!scheduled && tab("poll", "poll", t("poll.poll"))}
      </>
    );
  };

  const FORMATS: [string, string, ReactNode][] = [["**", t("fmt.bold"), <b>B</b>], ["*", t("fmt.italic"), <i>I</i>], ["__", t("fmt.underline"), <u>U</u>],
    ["~~", t("fmt.strike"), <s>S</s>], ["`", t("fmt.code"), <code>{"</>"}</code>], ["||", t("fmt.spoiler"), <span className="fmt-spoiler">S</span>], ["> ", t("fmt.quote"), "”"]];
  // the reply / edit bar stays for its way out, showing what it last showed
  const [modeShown, modeClosing] = useExit(!!mode, 200);
  const lastShown = useRef(mode);
  if (mode) lastShown.current = mode;
  const shownMode = mode ?? (modeShown ? lastShown.current : null);
  // Telegram's own selection menu (the system's is switched off while the box has the focus: nativeOwnSelMenu): cut / copy / paste
  // and a Formatting page. Right-click on a desktop; on a touch screen it comes up above a selection once it has settled
  type SelMenu = { x: number; y: number; anchor?: DOMRect; a: number; b: number; page: "main" | "fmt" };
  const [selMenu, setSelMenu] = useState<SelMenu | null>(null);
  const fmtKeys: Record<string, string> = { "**": "Ctrl+B", "*": "Ctrl+I", "__": "Ctrl+U", "~~": "Ctrl+Shift+X", "`": "Ctrl+Shift+M", "||": "Ctrl+Shift+P", "> ": "Ctrl+Shift+." }; // beside a mouse only (CSS)
  const coarse = useRef(matchMedia("(pointer: coarse)").matches);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    const onCtx = (e: MouseEvent) => { // a mouse: right-click. A finger's long-press is the selection's business (below)
      if (coarse.current) return;
      e.preventDefault();
      const [a, b] = caretOf(el);
      setSelMenu({ x: e.clientX, y: e.clientY, a, b, page: "main" });
    };
    el.addEventListener("contextmenu", onCtx);
    return () => el.removeEventListener("contextmenu", onCtx);
  }, []);
  useEffect(() => {
    if (!coarse.current) return;
    if (selEnd <= caret) { setSelMenu(null); return; }
    setSelMenu(null);
    const el = ta.current, show = (page: SelMenu["page"]) => {
      const r = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0).getBoundingClientRect() : null;
      if (!el || !r || !r.width) return;
      const [a, b] = caretOf(el);
      setSelMenu({ x: r.left, y: r.top, anchor: r, a, b, page });
    };
    if (isIOS) { // from the system's own menu
      const w = window as unknown as { panbehFormat?: () => void };
      w.panbehFormat = () => show("fmt");
      return () => { delete w.panbehFormat; };
    }
    const id = window.setTimeout(() => show("main"), 300); // handles being dragged keep moving it: wait for rest
    return () => clearTimeout(id);
  }, [selEnd, caret]);
  const selGo = (fn: (a: number, b: number) => void) => { // the menu taking the focus loses the selection: put it back first
    const m = selMenu!, el = ta.current!;
    setSelMenu(null);
    placeCaret(el, m.a, m.b);
    fn(m.a, m.b);
  };
  const selItem = (key: string, icon: ReactNode, label: string, run: () => void, kb?: string, keep = false) =>
    <button key={key} role="menuitem" onMouseDown={(e) => e.preventDefault()} onClick={keep ? run : () => selGo(run)}><span className="fmt-g">{icon}</span>{label}{kb && <span className="kb">{kb}</span>}</button>;
  const bar = (
    <>
      {shownMode && (
        // onMouseDown: closing the reply keeps the focus and the selection, so the format bar stays put
        <div className={"composer-mode" + (modeClosing ? " leaving" : "")} onMouseDown={(e) => e.preventDefault()}>
          <Icon name={shownMode.kind === "edit" ? "edit" : "reply"} />
          <div>
            <b>{shownMode.kind === "edit" ? t("composer.editing") : t("composer.replyTo", { name: bdi(senderName(shownMode.ev)) })}</b>
            <span><PreviewText ev={shownMode.ev} /></span>
          </div>
          <button className="icon-btn" aria-label={t("common.cancel")} onClick={() => setMode(null)}><Icon name="close" /></button>
        </div>
      )}
    </>
  );

  const kbBtn = DOCK && emoji; // ⌨ in place of 😊 while the panel stands in for the keyboard
  const emojiPanel = emojiShown && <EmojiPanel closing={emojiClosing} docked={DOCK} room={room} onEmoji={(k, custom) => insert(custom ? k + " " : k)} onBackspace={backspace} onClose={() => setEmoji(false)} onTab={(t) => { setTab(t); if (t === "emoji") setTall(false); }}
    gifs={mode?.kind === "edit" ? undefined : { onPick: sendGif }} stickers={mode?.kind === "edit" ? undefined : { onPick: sendSticker }} />;

  return (
    <div className={"composer" + (fullShown ? " full" : "") + (fullLeaving ? " leaving" : "")} ref={root}>
      {/* Telegram's attach tabs: a frosted bar over the composer (inside the media sheet once that is open). Outside .composer-field: glass inside its glass blurs nothing */}
      {menuShown && !sheetOpen && (
        <>
          <div className="menu-backdrop" onClick={() => setMenu(false)} />
          <div className={"attach-menu" + (menuClosing ? " closing" : "")} role="menu" onClick={() => setMenu(false)}>{tabs(null, (t) => (t === "gallery" ? void pickPhotos() : setSheet(t)))}</div>
        </>
      )}
      {suggestions.length > 0 && (
        <div className="mention-list" role="listbox" aria-label={colon ? t("emoji.emoji") : hash ? t("composer.tags") : t("composer.mention")}>
          {suggestions.map((s, i) => (
            <button key={s.id} role="option" aria-selected={i === sel % suggestions.length} className={"user-row" + (i === sel % suggestions.length ? " on" : "")}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
              {s.tag ? <span className="mention-room">#</span>
                : s.emote ? <span className="mention-room emote-sug"><EmoteImg url={s.emote.img.url} alt="" /></span>
                : s.id === "@room" ? <span className="mention-room"><Icon name="group" /></span> : <Avatar mxc={s.mxc} name={s.name} id={s.id} size={32} />}
              {s.emote || s.tag ? <span><b dir={s.tag ? "auto" : "ltr"}>{s.id}</b><small>{s.name}</small></span>
                : <span><b>{s.id === "@room" ? "@room" : s.name}</b><small dir="ltr">{s.id === "@room" ? t("composer.everyone") : s.id}</small></span>}
            </button>
          ))}
        </div>
      )}
      {recording && bar}
      {rec && (rec.kind === "video" ? <VideoNoteRecorder {...rec} control={recControl} onDone={recorded} /> : <VoiceRecorder {...rec} control={recControl} onDone={recorded} />)}
      {/* stays mounted (hidden) while recording: unmounting the focused textarea would drop the keyboard, and the
          held mic button would jump with the layout */}
      <div className={"composer-row" + (rec ? " behind-rec" : "")} aria-hidden={recording || undefined}>
        {/* RTL: first child sits on the right — send/mic there, the pill on the left */}
        {canExpand ? (
          <button className="icon-btn expand-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => setTall(!full)}
            title={full ? t("emoji.collapse") : t("emoji.expand")} aria-label={full ? t("emoji.collapse") : t("emoji.expand")}>
            <span className="chev"><Icon name="chevron" /></span>
          </button>
        ) : canRecord ? (
          <button className="send-btn rec-btn" onPointerDown={holdRecord} onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setRec({ kind: recordMode, locked: true, dx: 0 }); } }}
            title={recordMode === "video" ? t("composer.videoHold") : t("composer.voiceHold")} aria-label={recordMode === "video" ? t("composer.recVideo") : t("composer.recVoice")}>
            <Icon key={recordMode} name={recordMode === "video" ? "camera" : "mic"} />
          </button>
        ) : (
          <button className={"send-btn" + (text.trim() || mediaEdit ? " ready" : "")} onClick={sendPress.click(send)} {...sendPress.handlers} aria-label={t("composer.send")}
            onMouseDown={(e) => e.preventDefault()} /* keeps focus (and the phone's keyboard) in the textarea */ disabled={!text.trim() && !mediaEdit}>
            <Icon key={mode?.kind === "edit" ? "check" : "send"} name={mode?.kind === "edit" ? "check" : "send"} />
          </button>
        )}
        {/* one pill — attach, text, emoji (attach slides away while typing) */}
        <div className="composer-field">
          {!recording && bar}
          <div className={"attach" + (attachAway ? " away" : "") + (hasSched ? " two" : "")}>
            {/* outside the menu: picking closes the menu, and an unmounted input never gets its change event */}
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { const f = [...e.target.files!]; setFiles((x) => [...x, ...f]); e.target.value = ""; }} />
            <input ref={imgInput} type="file" accept="image/*" multiple hidden onChange={(e) => { const f = [...e.target.files!]; setFiles((x) => [...x, ...f]); e.target.value = ""; }} />
            <input ref={camInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = [...e.target.files!]; shot(f); e.target.value = ""; }} />
            <button className="icon-btn" title={t("composer.attach")} aria-label={t("composer.attach")} aria-expanded={menu || sheetOpen} aria-hidden={attachAway} tabIndex={attachAway ? -1 : undefined} onClick={() => (hasGallery ? setSheet("gallery") : setMenu((m) => !m))}><Icon name="attach" /></button>
            {hasSched && <button className="icon-btn" title={t("composer.scheduled")} aria-label={t("composer.scheduled")} aria-hidden={attachAway} tabIndex={attachAway ? -1 : undefined}
              onClick={onOpenScheduled}><Icon name="calendar" /><span className="sched-dot" /></button>}
          </div>
          <EmoteInput inputRef={ta} className="composer-text" value={text} emotes={emotes} pills={pills} placeholder={dictating ? t(dictLang === "en" ? "dictate.listeningEn" : "dictate.listening") : mediaEdit ? t("composer.caption") : t("composer.message")} aria-label={t("composer.message")}
            onChange={(t, c) => { if (recording) return; endDictation(); setText(t); setCaret(c); setSelEnd(c); setSel(0); typing(!!t); }}
            onCaret={(c, end) => { setCaret(c); setSelEnd(end); }}
            // a keyboard that doesn't resize the page (a browser tab, a hardware one) never closes the panel by itself
            onFocus={() => { nativeOwnSelMenu(true); setTall(false); if (DOCK && emoji) backToKb.current = window.setTimeout(() => setEmoji(false), 700); }}
            onKeyDown={onKey} onPaste={(e) => pasteFiles(e, setFiles)} onBlur={() => { nativeOwnSelMenu(false); setSelEnd(0); if (typingAt.current) typing(false); }} />
          <button className="icon-btn emoji-toggle" title={kbBtn ? t("composer.keyboard") : t("packs.both")} aria-label={kbBtn ? t("composer.keyboard") : t("packs.both")} aria-expanded={kbBtn ? undefined : emoji}
            onMouseDown={(e) => e.preventDefault()} /* the keyboard stays up until the panel is in its place */ onClick={toggleEmoji}><Icon name={kbBtn ? "keyboard" : "smile"} /></button>
          {canDictate && !scheduled && (<span className="dictate">
            {dictating && ( /* the language it listens for, above the button: a tap switches Persian <-> English */
              <button className={"dictate-lang" + (detecting ? " detecting" : "")} lang={dictLang} title={t(dictLang === "fa" ? "dictate.toEn" : "dictate.toFa")}
                aria-label={t(dictLang === "fa" ? "dictate.toEn" : "dictate.toFa")} aria-description={detecting ? t("dictate.detecting") : undefined}
                onMouseDown={(e) => e.preventDefault()} onClick={switchDictLang}>
                {dictLang === "fa" ? "فا" : "EN"}
                {detecting && <i className="dictate-dots" aria-hidden><b /><b /><b /></i>} {/* still telling which language: its guess, and dots like "typing…" */}
              </button>
            )}
            <button className={"icon-btn dictate-btn" + (dictating ? " on" : "")} style={dictating ? { ["--level" as string]: level.toFixed(2) } : undefined}
              title={dictating ? t("dictate.stop") : t("dictate.start")} aria-label={dictating ? t("dictate.stop") : t("dictate.start")} aria-pressed={dictating}
              onMouseDown={(e) => e.preventDefault()} /* keeps the keyboard and the caret where they are */ onClick={() => void dictate()}>
              <Icon name={dictating ? "stop" : "dictate"} />
            </button>
          </span>)}
        </div>
      </div>
      {DOCK ? <div className="emoji-dock">{emojiPanel}</div> : emojiPanel}
      <MediaSheet room={room} open={sheetOpen} onClose={closeSheet} files={files} setFiles={setFiles} canSchedule={canSched} alwaysSchedule={!!scheduled} onSend={sendFiles} tabs={tabs} tab={sheet ?? "gallery"} threadId={threadId}
        map={{ canLocate: !noGeo, onPick: (lat, lon) => sendLocation(lat, lon, LocationAssetType.Pin), onPickSelf: (lat, lon, acc) => sendLocation(lat, lon, LocationAssetType.Self, acc),
          onLive: !scheduled && !noGeo && room.currentState.maySendStateEvent(M_BEACON_INFO.name, me()) ? () => setLivePick(true) : undefined }}
        onCamera={takePhoto} onPickSystem={isNative ? pickPhotos : () => fileInput.current?.click()} onPickPhotos={pickPhotos} editNext={editNext} onEditing={() => setEditNext(null)} />
      {selMenu && (
        <ContextMenu key={selMenu.page} {...selMenu} target=".composer-text" onClose={() => setSelMenu(null)}>
          {selMenu.page === "fmt" ? <>
            {selItem("back", <Icon name="back" size={18} />, t("common.back"), () => setSelMenu({ ...selMenu, page: "main" }), undefined, true)}
            {FORMATS.map(([mark, label, glyph]) => selItem(mark, glyph, label, () => format(mark), fmtKeys[mark]))}
            {selItem("link", <Icon name="link" size={18} />, t("fmt.link"), () => void addLink(), "Ctrl+K")}
          </> : <>
            {selMenu.b > selMenu.a && selItem("cut", <Icon name="cut" size={18} />, t("common.cut"), () => { void copyText(text.slice(selMenu.a, selMenu.b)); setText(text.slice(0, selMenu.a) + text.slice(selMenu.b)); setCaret(selMenu.a); requestAnimationFrame(() => placeCaret(ta.current!, selMenu.a)); }, "Ctrl+X")}
            {selMenu.b > selMenu.a && selItem("copy", <Icon name="copy" size={18} />, t("common.copy"), () => void copyText(text.slice(selMenu.a, selMenu.b)), "Ctrl+C")}
            {selItem("paste", <Icon name="paste" size={18} />, t("common.paste"), () => void navigator.clipboard.readText().then((c) => c && insert(c)).catch(() => {}), "Ctrl+V")}
            {selMenu.b > selMenu.a && selItem("fmt", <Icon name="text" size={18} />, t("fmt.bar"), () => setSelMenu({ ...selMenu, page: "fmt" }), undefined, true)}
          </>}
        </ContextMenu>
      )}
      {sendMenu && (
        <ContextMenu {...sendMenu} target=".send-btn" onClose={() => setSendMenu(null)}>
          <button role="menuitem" onClick={() => { setSendMenu(null); (document.activeElement as HTMLElement | null)?.blur(); setPicking(true); }}><Icon name="calendar" /> {t("schedule.title")}</button>
        </ContextMenu>
      )}
      {picking && <SchedulePicker onPick={(ts) => { setPicking(false); const run = held.current; held.current = null; if (run) run(ts); else schedule(ts); }} onClose={() => { setPicking(false); held.current = null; }} />}
      {livePick && <LiveLocationPicker room={room} onClose={() => setLivePick(false)} />}
    </div>
  );
}

/** Wraps the chat column; dropping files anywhere on it hands them to `onFiles`. `off`: the view on top takes no files. */
export function DropZone({ onFiles, off, children }: { onFiles: (f: File[]) => void; off?: boolean; children: ReactNode }) {
  const [over, setOver] = useState(false);
  const [shown, closing] = useExit(over && !off);
  const depth = useRef(0);
  const has = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return (
    <div className="drop-zone"
      onDragEnter={(e) => { if (has(e)) { depth.current++; setOver(true); } }}
      onDragLeave={(e) => { if (has(e) && --depth.current <= 0) { depth.current = 0; setOver(false); } }}
      // still cancelled when off: otherwise the browser opens the dropped file in place of the app
      onDragOver={(e) => { if (!has(e)) return; e.preventDefault(); if (off) e.dataTransfer.dropEffect = "none"; }}
      onDrop={(e) => { if (!has(e)) return; e.preventDefault(); depth.current = 0; setOver(false); if (!off) onFiles([...e.dataTransfer.files]); }}>
      {children}
      {shown && <div className={"drop-overlay" + (closing ? " closing" : "")}>
        <div className="drop-card glass"><span><Icon name="attach" size={28} /></span>{t("composer.drop")}</div>
      </div>}
    </div>
  );
}

/** Live location: pick how long to share this device's position into the room. */
function LiveLocationPicker({ room, onClose }: { room: Room; onClose: () => void }) {
  const active = sharingIn(room.roomId);
  const pick = (ms: number) => {
    onClose();
    if (!active) toast(t("loc.locating")); // a first GPS fix can take a while
    startSharing(client, room, ms).then(
      () => toast(active ? t("loc.extended") : t("loc.started")),
      (e) => alertDialog(errText(e)),
    );
  };
  return createPortal( // out of the composer's stacking context, so the blur covers the sidebar and header too
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-label={t("loc.shareLive")} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2>{t("loc.shareLive")}</h2>
        <p className="muted">{t("loc.liveAbout")}</p>
        {active && <p className="card">{t("loc.liveActive", { time: clock(active.until) })}</p>}
        <div className="modal-actions">
          {active && <button className="danger" onClick={() => { onClose(); stopSharing(client, room.roomId).then(() => toast(t("loc.stopped")), (e) => alertDialog(errText(e))); }}>{t("loc.stopSharing")}</button>}
          {DURATIONS.map(([ms, label]) => (
            <button key={ms} className="primary" onClick={() => pick(ms)}>{label}</button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
