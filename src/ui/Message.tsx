import { useEntrance } from "./motionHooks.ts";
import { rtl, t } from "../i18n.ts";
import { memo, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type MouseEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { handleIncomingLink, LINK_EVENT } from "../openTarget.ts";
import { matrixToLink, parseMatrixLink, viaServers } from "../uri.ts";
import { Direction, EventStatus, EventType, M_POLL_START, M_TEXT, MatrixEvent, MatrixEventEvent, RelationType, RoomEvent, type Room } from "matrix-js-sdk";
import { DecryptionFailureCode, EventShieldColour, EventShieldReason, type EventEncryptionInfo } from "matrix-js-sdk/lib/crypto-api/index.js";
import { addToMyPack, avatarUrl, inMyPack, BLURHASH, client, isCached, isSavedGif, loadEvent, mediaUrl, pinnedIds, prefetch, quickReaction, seenBy, toggleGif, togglePin } from "../matrix.ts";
import { abortSave, geoClick, isMetered, isNative, openSave, openSaved, rememberSave, writeSave, type SaveTarget } from "../native.ts";
import { chainOf, usePromise, useTick } from "../hooks.ts";
import { threadSummary } from "../chats.ts";
import { isPreview, savedRef, savedShield, savedThread } from "../previewRoom.ts";
import { ThreadRow } from "./Threads.tsx";
import { HASHTAG_SRC, LINK_SRC, MXID_SRC, blurhashDecode, matchRanges, clock, editVersions, fmtDuration, isEmojiOnly, isGif, linkHref, mediaBox, neshanUrl, num, parseGeoUri, shouldAutoDl, stamp, textDir, type DlKind, type Usage } from "../logic.ts";
import { Icon, iconSvg, type IconName } from "../icons.tsx";
import { Avatar, colorFor, copyText, errText, formatSize, canRedact, isGroupChat, me, previewText, senderMember, senderName, stripReplyFallback, toast, isVoice } from "./common.tsx";
import { NoteRing, stopPlayer, trackFor } from "./Voice.tsx";
import { VoiceMessage, hasVoiceText, shownVoiceText, voiceTextAgain } from "./VoiceText.tsx";
import { PollBody } from "./Poll.tsx";
import { EmojiPanel, PreviewText, ReactionKey, tinted } from "./Emoji.tsx";
import { LinkPreview } from "./LinkPreview.tsx";
import { captionOf, EDITABLE } from "./Composer.tsx";
import { reducedMotion } from "./useDismiss.ts";
import { SearchCtx, type SearchMark } from "./Search.tsx";
import { searchHighlight } from "./searchMarks.ts";
import { MessageMenu } from "./MessageMenu.tsx";
import { thumbFor } from "./Media.tsx";
import { SVG_AUTO_MAX, isSvgContent } from "../svgCore.ts";
import { alertDialog, confirmDialog, promptDialog } from "./dialog.tsx";
import { loadPrefs, openSettings } from "./Settings.tsx";
import { emojiImg, emojiSplit, watch } from "../jsx/jsx-runtime.ts";
import { isEmojiSrc } from "../emojiCore.ts";
import { useTrustVersion } from "./Verify.tsx";
import { BottomSheet } from "./InfoFrame.tsx";

export type Actions = {
  reply: (ev: MatrixEvent) => void;
  edit: (ev: MatrixEvent) => void;
  thread?: (ev: MatrixEvent) => void; // absent inside a thread
  view: (ev: MatrixEvent) => void; // media viewer
  info: (ev: MatrixEvent) => void; // who has seen it
  history: (ev: MatrixEvent) => void; // its earlier versions
  reactions: (ev: MatrixEvent, key?: string) => void; // who reacted with what; a key opens on that emoji's tab
  profile: (userId: string) => void;
  forward: (ev: MatrixEvent | MatrixEvent[]) => void; // several: an album
  jump?: (eventId: string) => void; // reply quote → the original
  select?: (ev: MatrixEvent) => void; // toggles multi-select membership; absent inside a thread
  selection?: ReadonlySet<string>; // event ids; present = selecting
  pinned?: { goTo: (ev: MatrixEvent) => void }; // the pinned page: a short menu, a jump arrow, no swipe or quick reaction
  idle?: boolean; // a chat drawn from its saved messages: no menu, swipe or reacting until the live one is there
};

const DOUBLE_TAP = 250; // touch: how long a tap waits for a second one before opening the menu
const LONG_PRESS = 450, SWIPE_AT = 60, SWIPE_MAX = 80;
/** The last press was a finger. Touch works like Telegram: a tap on a message opens its menu, holding it selects it. */
let touched = false;
addEventListener("pointerdown", (e) => { touched = e.pointerType === "touch"; }, true);

/** (x, y) is on a glyph of some text, not a bubble's padding or the row around it. */
function onGlyph(x: number, y: number): boolean {
  const n = document.caretPositionFromPoint?.(x, y)?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
  if (n?.nodeType !== Node.TEXT_NODE) return false;
  const r = document.createRange();
  r.selectNodeContents(n);
  return [...r.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
}

/** Text a copy should give: body without the reply fallback; media only their caption. */
export function copyTextOf(ev: MatrixEvent): string {
  if (ev.isDecryptionFailure() || ev.getType() === EventType.RoomMessageEncrypted || M_POLL_START.matches(ev.getType())) return "";
  const c = ev.getContent();
  if (c.msgtype === "m.audio") return shownVoiceText(ev.getId()); // its text, while it's shown
  if (c.msgtype === "m.image" || c.msgtype === "m.video" || c.msgtype === "m.file" || ev.getType() === EventType.Sticker) return captionOf(c);
  return stripReplyFallback(String(c.body ?? ""));
}

/** The selection's text if it touches `el`. Emoji pictures give their emoji (Selection.toString skips images; a copy keeps
 *  their alt), and the time and avatars, which can't be selected, are left out. */
function selectedText(el: Node) {
  const s = getSelection();
  if (!s?.rangeCount || s.isCollapsed || !s.getRangeAt(0).intersectsNode(el)) return "";
  const r = s.getRangeAt(0), at = r.commonAncestorContainer;
  const box = document.createElement("div"); // innerText needs it laid out, to give the line breaks
  box.style.cssText = `position:fixed;left:-9999px;top:0;white-space:${getComputedStyle(at instanceof Element ? at : at.parentElement!).whiteSpace}`;
  box.append(r.cloneContents());
  box.querySelectorAll(".msg-meta, .avatar").forEach((n) => n.remove());
  box.querySelectorAll("img").forEach((i) => i.replaceWith(i.alt));
  document.body.append(box);
  const text = box.innerText.replace(/^\n+|\n+$/g, ""); // a triple-click takes the line's break too
  box.remove();
  return text;
}

export const copyMessages = (text: string) => copyText(text).then(() => toast(t("msg.copied")), (e) => alertDialog(errText(e)));

let pillRoom: Room | null = null; // the room being rendered; sanitize() is synchronous

// The Matrix spec's allowlist (client-server API, m.room.message formatting), not DOMPurify's permissive defaults: no
// style, forms, media, SVG or app classes from the sender. <img> is listed nowhere: the hook below replaces it.
const PURIFY = {
  ALLOWED_TAGS: ["font", "del", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "p", "a", "ul", "ol", "sup", "sub", "li", "b", "i", "u",
    "strong", "em", "s", "code", "hr", "br", "div", "table", "thead", "tbody", "tr", "th", "td", "caption", "pre", "span", "details", "summary"],
  // class is narrowed by a hook; data-mxc/data-code are the emote span the <img> hook makes
  ALLOWED_ATTR: ["href", "start", "alt", "title", "color", "data-mx-color", "data-mx-bg-color", "data-mx-spoiler", "class", "data-mxc", "data-code"],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?|ftp|mailto|magnet|matrix):/i,
  // DOMPurify checks every other attribute's value against that regexp too: these aren't URLs
  ADD_URI_SAFE_ATTR: ["start", "color", "data-mx-color", "data-mx-bg-color", "data-mx-spoiler", "data-mxc", "data-code"],
};
const HEX = /^#[0-9a-f]{6}$/i;

// only our own classes: a code block's language and the emote span
DOMPurify.addHook("uponSanitizeAttribute", (n, data) => {
  if (data.attrName === "class") data.keepAttr = (n.tagName === "CODE" && /^language-[\w+-]+$/.test(data.attrValue)) || (n.tagName === "SPAN" && data.attrValue === "emote");
});

// links in formatted messages must not navigate the app away; matrix.to user/room links become pills
DOMPurify.addHook("afterSanitizeAttributes", (n) => {
  // the spec's colours are the only inline style a message gets, and only as #rrggbb
  const fg = n.getAttribute("data-mx-color") ?? n.getAttribute("color"), bg = n.getAttribute("data-mx-bg-color");
  n.removeAttribute("color");
  if (fg && HEX.test(fg)) (n as HTMLElement).style.color = fg;
  if (bg && HEX.test(bg)) (n as HTMLElement).style.backgroundColor = bg;
  if (n.tagName !== "A") return;
  n.setAttribute("target", "_blank");
  n.setAttribute("rel", "noreferrer noopener");
  const href = n.getAttribute("href") ?? "";
  const m = /^https:\/\/matrix\.to\/#\/([^/?]+)$/.exec(href);
  let id = m?.[1] ?? "";
  try { id = decodeURIComponent(id); } catch { /* keep as is */ } // Element and others send %40user%3Aserver
  if (!m || !/^[@#!]/.test(id) || !pillRoom) { if (href) n.setAttribute("title", href); return; } // where it really goes, whatever the text says
  const name = pillOf(id, pillRoom).name;
  n.className = "mention" + (id === me() ? " me" : "");
  n.setAttribute("data-mxid", id);
  n.setAttribute("data-name", name ?? id);
  n.textContent = name ?? id; // current name, whatever the sender typed
});

// custom emoji (MSC2545) become spans the Html effect fills from authenticated media; any other image, its alt text.
// Inserted after the <img> (still forbidden, so removed), the way DOMPurify itself keeps a removed element's content.
DOMPurify.addHook("uponSanitizeElement", (n, data) => {
  if (data.tagName !== "img") return;
  const img = n as Element, src = img.getAttribute("src") ?? "", alt = img.getAttribute("alt") ?? img.getAttribute("title") ?? "";
  let out: Node = img.ownerDocument.createTextNode(alt);
  if (img.hasAttribute("data-mx-emoticon") && src.startsWith("mxc://")) {
    const s = img.ownerDocument.createElement("span");
    s.className = "emote";
    s.setAttribute("data-mxc", src);
    s.setAttribute("data-code", alt);
    s.setAttribute("title", alt);
    s.textContent = alt; // until the image loads
    out = s;
  }
  img.parentNode?.insertBefore(out, img.nextSibling);
});
// The last step before the page (SAST M-6): our edits after DOMPurify (pills, hashtags, emoji) go through a string and
// the parser again, so the result is checked once more, by a second instance without the hooks above. It allows only
// the sender's allowlist plus what those edits add; whatever else a re-parse could produce is dropped.
const lastPass = DOMPurify(window);
const LAST = {
  ...PURIFY,
  ALLOWED_TAGS: [...PURIFY.ALLOWED_TAGS, "button", "img"],
  ALLOWED_ATTR: [...PURIFY.ALLOWED_ATTR, "style", "target", "rel", "data-mxid", "data-name", "type", "draggable"],
  ADD_URI_SAFE_ATTR: [...PURIFY.ADD_URI_SAFE_ATTR, "target", "rel", "data-mxid", "data-name", "type", "draggable"],
};
const OUR_CLASS: Record<string, RegExp> = { CODE: /^language-[\w+-]+$/, SPAN: /^emote$/, A: /^mention( me)?$/, BUTTON: /^hashtag$/, IMG: /^emoji$/ };
lastPass.addHook("uponSanitizeAttribute", (n, d) => {
  const v = d.attrValue;
  if (d.attrName === "class") d.keepAttr = !!OUR_CLASS[n.tagName]?.test(v);
  else if (d.attrName === "style") d.keepAttr = /^(\s*(background-)?color: rgb\(\d{1,3}, \d{1,3}, \d{1,3}\);)+$/.test(v); // the hook's #rrggbb
  else if (d.attrName === "target") d.keepAttr = n.tagName === "A" && v === "_blank";
  else if (d.attrName === "src") d.keepAttr = d.forceKeepAttr = n.tagName === "IMG" && isEmojiSrc(v); // the app's own files too, not only jsDelivr
});
// a picture with no source shows a broken-image icon, and no error event comes to swap it: its emoji as text instead
lastPass.addHook("afterSanitizeAttributes", (n) => {
  if (n.tagName === "IMG" && !n.getAttribute("src")) n.replaceWith(n.ownerDocument.createTextNode(n.getAttribute("alt") ?? ""));
});
export const lastHtml = (html: string) => lastPass.sanitize(html, LAST);

const EMOTES_ONLY = /^(\s*<span class="emote"[^>]*>[^<]*<\/span>){1,3}\s*$/;

/** Someone's custom emoji or sticker into mine. */
export function grab(code: string, url: string, use: Usage, info?: Record<string, unknown>) {
  if (inMyPack(url, use)) return toast(use === "sticker" ? t("msg.inStickers") : t("msg.inEmoji"));
  void confirmDialog(t(use === "sticker" ? "msg.addStickerQ" : "msg.addEmojiQ", { code }), { ok: t("common.add") }).then((y) => {
    if (y) addToMyPack(code, { url, info }, use).then(() => toast(use === "sticker" ? t("msg.addedSticker") : t("msg.addedEmoji")), (e) => alertDialog(errText(e)));
  });
}

const linkedRoom = (id: string) =>
  id.startsWith("!") ? client.getRoom(id) : client.getRooms().find((r) => r.getCanonicalAlias() === id || r.getAltAliases().includes(id));

/** What a pill shows for an ID: a person (a member here, else anyone we've seen) or a room we're in / know of, by their name and picture.
 *  Anyone or anywhere else: the ID itself, with a letter in a colour. */
function pillOf(id: string, room: Room) {
  if (id.startsWith("@")) {
    const m = room.getMember(id), u = client.getUser(id);
    return { name: m?.name ?? u?.displayName, mxc: m?.getMxcAvatarUrl() ?? u?.avatarUrl };
  }
  const r = linkedRoom(id);
  return { name: r?.name, mxc: r?.getMxcAvatarUrl() };
}

/** A room pill: one we're in opens; any other goes through the in-app link flow (join, or ask to be let in). */
function openRoomPill(id: string, href: string) {
  const r = linkedRoom(id);
  if (r?.getMyMembership() === "join") location.hash = r.roomId;
  else handleIncomingLink(href);
}

/** album: photos/videos shown as one grid; `ev` is the one that speaks for them (caption, time, menu) and the actions cover all. */
/** v: the row's version (Timeline's rowVersion): the SDK changes events in place, so their props can't tell a change apart. */
type Props = { ev: MatrixEvent; room: Room; first: boolean; last: boolean; actions: Actions; flash?: boolean; enter?: boolean; album?: MatrixEvent[]; v: string };
const sameProps = (a: Props, b: Props) => a.v === b.v && a.ev === b.ev && a.room === b.room && a.first === b.first && a.last === b.last
  && a.actions === b.actions && a.flash === b.flash && a.enter === b.enter
  && (a.album === b.album || (!!a.album && !!b.album && a.album.length === b.album.length && a.album.every((e, i) => e === b.album![i])));
/** Re-renders only when its row changed, not on every event in the chat. */
export const Message = memo(MessageView, sameProps);

function MessageView({ ev, room, first, last, actions, flash, enter, album }: Props) {
  const mark = useContext(SearchCtx); // one read; the highlight is each text span's own effect
  const id = ev.getId();
  const current = !!mark?.currentId && (mark.currentId === id || !!album?.some((e) => e.getId() === mark.currentId));
  const strip = mark && mark.threadHit?.rootId === id ? mark.threadHit : null; // the root carries the strip
  const [fullPicker, setFullPicker] = useState<DOMRect | null>(null); // the button that opened it
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null); // touch screens have no hover: a tap (or right-click) opens this
  const [sel, setSel] = useState(""); // what was selected inside this message when its menu opened (the menu's focus can collapse it)
  const row = useRef<HTMLDivElement>(null);
  const g = useRef<{ id: number; x: number; y: number; timer: number; lock: boolean; px: number; crossed: boolean } | null>(null);
  const swallow = useRef(false); // the click that follows a swipe / hold
  const textSel = useRef(false); // touch: this press began while text in a selected message was selected; its tap only clears that
  const tap = useRef<{ x: number; y: number; timer: number } | null>(null); // touch: a first tap, waiting to see if it's a double
  const [held, setHeld] = useState(false); // touch: the finger that selected it is still down; its text waits for the next hold
  useEffect(() => () => clearTimeout(tap.current?.timer), []);
  const openMenu = (x: number, y: number) => { setSel(selectedText(row.current!)); setMenu((m) => m ?? { x, y }); };
  const mine = ev.getSender() === me();
  const [deleting, setDeleting] = useState(false);
  const items = album ?? [ev];
  const remove = () => void confirmDialog(album ? t("msg.deleteN", { count: album.length }) : t("msg.deleteQ"), { danger: true }).then((y) => { // the bubble shrinks away, then the redaction removes the row
    if (!y) return;
    setDeleting(true);
    setTimeout(() => { Promise.all(items.map((e) => client.redactEvent(room.roomId, e.getId()!))).catch(() => setDeleting(false)); }, reducedMotion() ? 0 : 200);
  });
  const failed = ev.status === EventStatus.NOT_SENT;
  const group = isGroupChat(room);
  const content = ev.getContent();
  const media = !!album || content.msgtype === "m.image" || content.msgtype === "m.video" || ev.getType() === EventType.Sticker;
  const thread = actions.thread ? room.getThread(ev.getId()!) : null; // thread summaries only in the main timeline
  const kept = savedThread(room, ev.getId()!); // a chat drawn from its saved messages (previewRoom.ts) has no threads of its own
  const sum = thread && thread.length > 0 ? threadSummary(thread)
    : kept ? { ...kept, faces: kept.faces.flatMap((f) => savedRef(room, f) ?? room.findEventById(f) ?? []) } : null;
  const keptShield = savedShield(room, ev.getId()!);
  const replyTo = ev.getRelation()?.is_falling_back ? undefined : ev.replyEventId; // thread fallback isn't a real reply
  const canDelete = items.every((e) => canRedact(room, e));
  const canPin = !!ev.getId() && room.currentState.maySendStateEvent(EventType.RoomPinnedEvents, me());
  const pinned = pinnedIds(room).includes(ev.getId()!);
  const fwd = content["app.panbeh.forwarded"] as { sender: string; name?: string } | undefined;
  const bare = (media || (content.msgtype === "m.text" && content.format !== "org.matrix.custom.html" && isEmojiOnly(String(content.body ?? "")))) // no bubble to hold the thread row: media, or emoji-only (styles.css "emoji-only")
    && (media || !(replyTo || fwd || (!mine && group && first)));
  const selecting = !!actions.selection;
  const selected = !!actions.selection?.has(ev.getId()!);
  const select = () => items.forEach((e) => e.getId() && actions.select!(e));
  const forward = () => actions.forward(album ?? ev);
  const pins = actions.pinned;
  // same bar as the action bar; on the pinned page even an undecryptable one opens its menu: it has to be unpinnable
  const live = pins ? !!ev.getId() : !actions.idle && !failed && !ev.isDecryptionFailure() && ev.status == null && !!ev.getId();
  const swipeOk = live && !selecting && !pins;
  // after `live`: map() runs at once, so reading it before its line throws (a blank screen on opening any chat)
  const reactions = items.map((e) => <Reactions key={e.getTxnId() ?? e.getId()} ev={e} room={room} onWho={live ? actions.reactions : undefined} />);
  const text = copyTextOf(ev);
  const copyLink = () => void copyMessages(matrixToLink(room.roomId, ev.getId()!, viaServers(room.getJoinedMembers().map((m) => m.userId))));
  const mentioned = !mine && !!client.getPushActionsForEvent(ev)?.tweaks?.highlight;
  const reacted = items.some((e) => !!e.getId() && !!room.relations.getChildEventsForEvent(e.getId()!, RelationType.Annotation, EventType.Reaction)
    ?.getSortedAnnotationsByKey()?.some(([, set]) => set.size > 0));

  useEffect(() => { // unselected: its text can't be selected any more, nor stay so
    const s = getSelection();
    if (!selected && s?.anchorNode && row.current?.contains(s.anchorNode)) s.removeAllRanges();
  }, [selected]);

  const setX = (px: number) => { row.current!.style.setProperty("--sx", `${-px}px`); row.current!.style.setProperty("--sp", String(Math.min(1, px / SWIPE_AT))); };
  const end = (cancel: boolean) => {
    setHeld(false);
    if (swallow.current) setTimeout(() => { swallow.current = false; }, 350); // eat only the click this finger-up brings
    const s = g.current;
    g.current = null;
    if (!s) return;
    clearTimeout(s.timer);
    if (s.lock) {
      row.current!.classList.add("snap"); // animate back
      setX(0);
      setTimeout(() => row.current?.classList.remove("snap", "swiping"), 220);
      if (!cancel && s.px >= SWIPE_AT) actions.reply(ev);
    }
  };
  // swipe LEFT to reply for both own and others' messages; rows stay physically LTR so -x is left
  const inside = (e: { target: EventTarget }) => row.current!.contains(e.target as Node); // portals (menu, picker) bubble through React
  /** A tap / click on the message itself, not on a link, button or media. */
  const onBody = (e: MouseEvent) => live && inside(e) && !(e.target as HTMLElement).closest("a,button,input,video,audio,[role=button],[data-mx-spoiler]");
  /** Double-tap / double-click: the reaction chosen in settings. */
  const quick = () => { const q = quickReaction(); if (!q.off) void toggleReaction(room, ev, q.key, q.shortcode); };
  const down = (e: PointerEvent) => {
    const s = getSelection();
    textSel.current = !!s && !s.isCollapsed && !!s.anchorNode?.parentElement?.closest(".msg.selected");
    if (!inside(e) || e.pointerType !== "touch" || !live || selecting || (e.target as HTMLElement).closest("input,video,audio")) return;
    const { clientX: x, clientY: y } = e;
    // holding a reaction pill shows who reacted with it (Telegram's), not the message's selection or menu
    const pill = (e.target as HTMLElement).closest<HTMLElement>(".reactions button[data-rx]");
    const pillEv = pill && items.find((i) => i.getId() === pill.closest<HTMLElement>(".reactions")!.dataset.ev);
    clearTimeout(g.current?.timer);
    g.current = { id: e.pointerId, x, y, lock: false, px: 0, crossed: false, timer: window.setTimeout(() => {
      g.current = null; // held: no swipe after this
      swallow.current = true; // and no toggle from the pill's tap
      navigator.vibrate?.(15);
      if (pillEv) actions.reactions(pillEv, pill.dataset.rx);
      else if (actions.select) { setHeld(true); select(); } else openMenu(x, y); // a thread has no selection: its hold still opens the menu
    }, LONG_PRESS) };
  };
  const move = (e: PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (!s.lock) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      clearTimeout(s.timer);
      if (!pins && dx < 0 && -dx > Math.abs(dy)) {
        s.lock = true;
        swallow.current = true;
        row.current!.classList.add("swiping");
        row.current!.setPointerCapture?.(e.pointerId);
      } else { g.current = null; return; } // vertical: let the list scroll
    }
    const raw = Math.max(0, -dx);
    s.px = raw;
    setX(raw <= SWIPE_MAX ? raw : Math.min(SWIPE_MAX + 30, SWIPE_MAX + (raw - SWIPE_MAX) * 0.25));
    if (raw >= SWIPE_AT !== s.crossed) { s.crossed = !s.crossed; if (s.crossed) navigator.vibrate?.(10); }
  };

  return (
    <div ref={row} className={`msg ${mine ? "mine" : "theirs"}${first ? " first" : ""}${last ? " last" : ""}${failed ? " failed" : ""}${flash ? " flash" : ""}${enter ? " enter" : ""}${deleting ? " deleting" : ""}${selecting ? " selecting" : ""}${selected ? " selected" : ""}${held ? " held" : ""}${current ? " search-current" : ""}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={() => end(false)} onPointerCancel={() => end(true)}
      onContextMenu={(e) => {
        if (!inside(e)) return;
        // Android's own long-press: our hold timer has it. Except on a selected message's text: that's where the system's
        // text selection starts (Telegram's), with its own Copy and Select all.
        if (touched) return void (selected && !held && (e.target as HTMLElement).closest(".msg-text") || e.preventDefault());
        if (!live || selecting) return;
        e.preventDefault();
        openMenu(e.clientX, e.clientY);
      }}
      onClickCapture={(e) => {
        if (!inside(e)) return;
        if (swallow.current) { e.preventDefault(); e.stopPropagation(); swallow.current = false; } // first: a hold that just selected
        else if (selecting) { // taps only toggle while selecting; one that ends a text selection does just that
          e.preventDefault(); e.stopPropagation();
          if (textSel.current) getSelection()?.removeAllRanges(); else select();
        }
      }}
      onClick={(e) => { // touch: a tap anywhere on the row opens the menu (Telegram's), unless on a link, button or media; two react
        if (!touched || !onBody(e)) return;
        const { clientX: x, clientY: y } = e, p = tap.current;
        if (pins || quickReaction().off) return openMenu(x, y);
        clearTimeout(p?.timer);
        tap.current = null;
        if (p && Math.hypot(x - p.x, y - p.y) < 30) return quick();
        tap.current = { x, y, timer: window.setTimeout(() => { tap.current = null; openMenu(x, y); }, DOUBLE_TAP) };
      }}
      // double-click: on text it selects a word (the browser's); elsewhere on the bubble or row it reacts (Telegram's)
      onMouseDown={(e) => { if (e.detail === 2 && !pins && !touched && !selecting && onBody(e) && !quickReaction().off && !onGlyph(e.clientX, e.clientY)) e.preventDefault(); }}
      onDoubleClick={(e) => { if (!pins && !touched && !selecting && onBody(e) && getSelection()?.isCollapsed !== false) quick(); }}>
      {selecting && <span className="sel-check" aria-hidden>{selected && <Icon name="check" size={14} />}</span>}
      {swipeOk && <span className="swipe-ico" aria-hidden><Icon name="reply" size={20} /></span>}
      {!mine && group && (
        <div className="msg-avatar">{last && (
          <button className="plain" aria-label={senderName(ev)} onClick={(e) => { e.stopPropagation(); actions.profile(ev.getSender()!); }}>
            <Avatar mxc={senderMember(ev)?.getMxcAvatarUrl()} name={senderName(ev)} id={ev.getSender()!} size={34} />
          </button>
        )}</div>
      )}
      <div className="msg-col">
        {/* dir=auto: direction comes from the body; children with their own dir are skipped */}
        <div className={"bubble" + (media ? " media" : "") + (ev.replacingEvent() ? " edited" : "") + (mentioned ? " mentioned" : "")} dir="auto">
          {!mine && group && first && <button className="msg-sender" dir="auto" style={{ color: colorFor(ev.getSender()!) }}
            onClick={(e) => { e.stopPropagation(); actions.profile(ev.getSender()!); }}>{senderName(ev)}</button>}
          {fwd && (
            <button className="fwd-from" onClick={(e) => { e.stopPropagation(); actions.profile(fwd.sender); }}>
              {t("msg.forwardedFrom")} <b dir="auto">{room.getMember(fwd.sender)?.name ?? fwd.name ?? fwd.sender}</b>
            </button>
          )}
          {replyTo && <ReplyQuote room={room} id={replyTo} onJump={actions.jump} />}
          <Body ev={ev} room={room} onView={actions.view} onUser={actions.profile} album={album} framed={!!(replyTo || fwd || (!mine && group && first))} />
          <LinkPreview ev={ev} room={room} />
          {!media && reactions /* Telegram's: inside the bubble, on the time's line */}
          <span className="msg-meta" dir={rtl ? "rtl" : "ltr"}>
            {pinned && <Icon name="pin" size={12} />}
            {ev.replacingEvent() && (live
              ? <button className="edited-btn" title={t("msg.editHistory")} onClick={(e) => { e.stopPropagation(); actions.history(ev); }}>{t("msg.edited")}</button>
              : <span>{t("msg.edited")}</span>)}
            {ev.isEncrypted() && <Shield ev={ev} onVerify={actions.profile} />}
            {keptShield !== undefined && <RedShield ev={ev} reason={keptShield} onVerify={actions.profile} />}
            <span>{clock(ev.getTs())}</span>
            {mine && <Ticks ev={ev} room={room} />}
          </span>
          {!bare && sum && <ThreadRow sum={sum} onOpen={() => actions.thread?.(ev)} />}
        </div>
        {media && reactions /* no bubble around a picture to hold them */}
        {bare && sum && <ThreadRow sum={sum} pill onOpen={() => actions.thread?.(ev)} />}
        {strip && mark && <ThreadStrip hit={strip} term={mark.term} open={mark.open} />}
      </div>
      {pins && <button className="pin-go" title={t("pinned.goTo")} aria-label={t("pinned.goTo")} onClick={(e) => { e.stopPropagation(); pins.goTo(ev); }}><Icon name="arrowr" size={18} /></button>}
      {failed && (
        <div className="msg-actions">
          <button title={t("msg.resend")} aria-label={t("msg.resend")} onClick={() => client.resendEvent(ev, room).catch(() => {})}><Icon name="send" size={17} /></button>
          <button title={t("common.delete")} aria-label={t("common.delete")} onClick={() => client.cancelPendingEvent(ev)}><Icon name="trash" size={17} /></button>
          {blockedBy(ev) && <button className="shield" title={t(blockedBy(ev)!)} aria-label={t(blockedBy(ev)!)} onClick={() => explainBlock(ev)}><Icon name="shield" size={17} /></button>}
        </div>
      )}
      {menu && (
        <MessageMenu {...menu} onClose={() => setMenu(null)} mine={[...new Set(myReactions(room, ev).map((e) => e.getRelation()!.key!))]}
          onReact={(k) => toggleReaction(room, ev, k)} onMore={setFullPicker} noReactions={!!pins} items={pins ? [
          canPin && pinned && { icon: "pin", label: t("msg.unpin"), run: () => togglePin(room, ev.getId()!).catch((e) => alertDialog(errText(e))) },
          { icon: "arrowr", label: t("pinned.goTo"), run: () => pins.goTo(ev) },
          text && { icon: "copy", label: t("common.copy"), run: () => void copyMessages(text) },
          !M_POLL_START.matches(ev.getType()) && !ev.isDecryptionFailure() && { icon: "forward", label: t("msg.forward"), run: forward },
        ] : [
          { icon: "reply", label: t("msg.reply"), run: () => actions.reply(ev) },
          sel && { icon: "copy", label: t("msg.copySelection"), run: () => void copyMessages(sel) },
          text && { icon: "copy", label: t("common.copy"), run: () => void copyMessages(text) },
          content.msgtype === "m.audio" && hasVoiceText(ev.getId()) && { icon: "stt", label: t("voiceText.againFa"), run: () => voiceTextAgain(ev, "fa") },
          content.msgtype === "m.audio" && hasVoiceText(ev.getId()) && { icon: "stt", label: t("voiceText.againEn"), run: () => voiceTextAgain(ev, "en") },
          ev.getId() && { icon: "link", label: t("common.copyLink"), run: copyLink },
          !M_POLL_START.matches(ev.getType()) && { icon: "forward", label: t("msg.forward"), run: forward },
          actions.thread && { icon: "thread", label: t("msg.replyThread"), run: () => actions.thread!(ev) },
          ev.getType() === EventType.Sticker && content.url?.startsWith("mxc://") && !inMyPack(content.url, "sticker") &&
            { icon: "plus", label: t("msg.addToMyStickers"), run: () => grab(content.body || "sticker", content.url, "sticker", content.info) },
          isGif(content) && (isSavedGif(content)
            ? { icon: "close", label: t("msg.removeGif"), run: () => toggleGif(content).catch((e) => alertDialog(errText(e))) }
            : { icon: "plus", label: t("msg.saveGif"), run: () => toggleGif(content).then(() => toast(t("msg.gifAdded")), (e) => alertDialog(errText(e))) }),
          canPin && { icon: "pin", label: pinned ? t("msg.unpin") : t("msg.pin"), run: () => togglePin(room, ev.getId()!).catch((e) => alertDialog(errText(e))) },
          mine && EDITABLE.includes(content.msgtype ?? "") && { icon: "edit", label: t("msg.edit"), run: () => actions.edit(ev) },
          ev.replacingEvent() && { icon: "clock", label: t("msg.editHistory"), run: () => actions.history(ev) },
          mine && { icon: "info", label: t("msg.seenBy"), run: () => actions.info(ev) },
          reacted && { icon: "smile", label: t("reactions.title"), run: () => actions.reactions(ev) },
          actions.select && !touched && { icon: "select", label: t("msg.select"), run: select }, // touch selects by holding
          !mine && ev.getId() && { icon: "flag", label: t("msg.report"), run: () => void report(room, ev) },
          canDelete && { icon: "trash", label: t("common.delete"), danger: true, run: remove },
        ]} />
      )}
      {fullPicker && createPortal(
        <div className="react-picker" style={pickerAt(fullPicker)}>
          <EmojiPanel room={room} onEmoji={(k, custom) => { toggleReaction(room, ev, custom?.img.url ?? k, custom && k); setFullPicker(null); }} onClose={() => setFullPicker(null)} />
        </div>,
        document.body)}
    </div>
  );
}

/** Whether media of `kind` downloads by itself in this chat, by the auto-download rules of the network we're on. */
const autoDl = (room: Room, kind: DlKind, c: Content) => {
  const p = loadPrefs().autoDl;
  return shouldAutoDl(isMetered() ? p.mobile : p.wifi, kind, !isGroupChat(room), c.info?.size);
};

/** framed: a name / reply / forward header sits above the media. */
/** A media message's caption (body, or its formatted_body): the sent message's and the pending upload's. */
export function Caption({ c, room, onUser }: { c: Content; room: Room; onUser: (id: string) => void }) {
  const body = c.body ?? "", rich = c.format === "org.matrix.custom.html" && typeof c.formatted_body === "string" ? cleanHtml(c.formatted_body, room) : null;
  return rich ? <div className="msg-text caption" dir={textDir(body)}><Html html={rich} room={room} onUser={onUser} /></div>
    : <Plain text={body} className="msg-text caption" dir={textDir(body)}>{linkify(body, room, onUser)}</Plain>;
}

export function Body({ ev, room, onView, onUser, album, framed }: { ev: MatrixEvent; room: Room; onView: (ev: MatrixEvent) => void; onUser: (id: string) => void; album?: MatrixEvent[]; framed?: boolean }) {
  const mark = useContext(SearchCtx); // a voice message's text marks the search's words too, and opens where they're said
  useEffect(() => { // auto-download: videos, files and voice go into the media cache, so opening them needs no network
    const c: Content = ev.getContent();
    const kind: DlKind | null = c.msgtype === "m.video" ? (isGif(c) ? null : "videos") : c.msgtype === "m.file" ? "files"
      : c.msgtype === "m.audio" ? (isVoice(c) ? "voice" : "files") : null;
    if (kind && autoDl(room, kind, c)) prefetch(c);
  }, [ev, room]);
  if (ev.isDecryptionFailure()) return <p className="msg-text muted"><Icon name="lock" size={14} /> {t(FAILURE_TEXT[ev.decryptionFailureReason!] ?? "msg.undecryptable")}</p>;
  if (ev.getType() === EventType.RoomMessageEncrypted) return <p className="msg-text muted">{t("preview.decrypting")}</p>;
  const c = ev.getContent();
  if (M_POLL_START.matches(ev.getType())) return <PollBody ev={ev} room={room} />;
  const rich = c.format === "org.matrix.custom.html" && typeof c.formatted_body === "string" ? cleanHtml(c.formatted_body, room) : null;
  const caption = c.msgtype !== "m.audio" && captionOf(c) && <Caption c={c} room={room} onUser={onUser} />;
  const minW = framed || caption ? FRAMED_MIN_W : undefined;
  if (album) return <><AlbumGrid evs={album} room={room} onView={onView} />{caption}</>;
  if (c.msgtype === "m.image" || ev.getType() === EventType.Sticker) return <><Image c={c} onView={() => onView(ev)} auto={ev.getType() === EventType.Sticker || autoDl(room, isGif(c) ? "gifs" : "photos", c)} minW={minW} />{caption}</>;
  if (c.msgtype === "m.video" && c["app.panbeh.video_note"]) return <VideoNote c={c} room={room} />;
  if (c.msgtype === "m.video" && isGif(c)) return <><GifBox c={c} auto={autoDl(room, "gifs", c)} minW={minW} />{caption}</>;
  if (c.msgtype === "m.video") return <><Video c={c} onView={() => onView(ev)} minW={minW} />{caption}</>;
  if (c.msgtype === "m.audio") return (
    <div onClick={(e) => e.stopPropagation()}>
      <VoiceMessage ev={ev} term={mark?.term} found={!!mark?.currentId && mark.currentId === ev.getId()} />
    </div>
  );
  if (c.msgtype === "m.file") return <><FileRow c={c} />{caption}</>;
  if (c.msgtype === "m.location") return <LocationCard c={c} />;
  const emote = c.msgtype === "m.emote" ? `* ${senderName(ev)} ` : "";
  if (rich !== null) {
    const html = rich, jumbo = !emote && EMOTES_ONLY.test(html);
    // the emote prefix holds a user-chosen display name: keep it out of innerHTML
    return <div className={"msg-text" + (emote ? " emote" : jumbo ? " jumbo" : "")} dir={textDir(emote + stripReplyFallback(String(c.body ?? "")))}>{emote}<Html html={html} room={room} onUser={onUser} big={jumbo} /></div>;
  }
  const text = emote + stripReplyFallback(String(c.body ?? ""));
  return <Plain text={text} dir={textDir(text)} className={"msg-text" + (isEmojiOnly(text) ? " jumbo" : "")}>{linkify(text, room, onUser)}</Plain>;
}

/** Messages refused for who sent them (Settings › Privacy › only verified devices), or kept from this unverified device. */
const FAILURE_TEXT: Partial<Record<DecryptionFailureCode, "msg.unsignedDevice" | "msg.unknownDevice" | "msg.identityChanged" | "msg.verifyToRead">> = {
  [DecryptionFailureCode.UNSIGNED_SENDER_DEVICE]: "msg.unsignedDevice",
  [DecryptionFailureCode.UNKNOWN_SENDER_DEVICE]: "msg.unknownDevice",
  [DecryptionFailureCode.SENDER_IDENTITY_PREVIOUSLY_VERIFIED]: "msg.identityChanged",
  [DecryptionFailureCode.MEGOLM_KEY_WITHHELD_FOR_UNVERIFIED_DEVICE]: "msg.verifyToRead",
};

/** Why the SDK wouldn't encrypt a message, from its error (only in Settings › Privacy › only verified devices). The SDK
 *  gives these as text only. */
function blockedBy(ev: MatrixEvent) {
  const m = ev.error?.message ?? "";
  return /cross-signing is not set up|your device is not verified/.test(m) ? "send.verifyDevice" as const
    : /changed their identity/.test(m) ? "send.identityChanged" as const : null;
}
function explainBlock(ev: MatrixEvent) {
  const why = blockedBy(ev)!;
  if (why !== "send.verifyDevice") return void alertDialog(t(why));
  void confirmDialog(t(why), { ok: t("trust.verifyDevice") }).then((y) => { if (y) openSettings("privacy"); });
}

const SHIELD_TEXT = {
  [EventShieldReason.UNVERIFIED_IDENTITY]: "shield.unverified",
  [EventShieldReason.UNSIGNED_DEVICE]: "shield.unsigned",
  [EventShieldReason.UNKNOWN_DEVICE]: "shield.unknownDevice",
  [EventShieldReason.VERIFICATION_VIOLATION]: "shield.violation",
  [EventShieldReason.MISMATCHED_SENDER]: "shield.mismatch",
} as const;

/** A red warning on an encrypted message whose sender or device we can't vouch for. Grey ones (a key from backup or
 *  another of our devices, which every new login has for its history) aren't shown: nothing to act on, and they alarm.
 *  Tapping says why, and offers to verify the sender when that would fix it. */
function Shield({ ev, onVerify }: { ev: MatrixEvent; onVerify: (userId: string) => void }) {
  const [info, setInfo] = useState<EventEncryptionInfo | null>(() => known.get(ev) ?? null);
  const ver = useTrustVersion();
  useEffect(() => {
    const check = () => { client.getCrypto()?.getEncryptionInfoForEvent(ev).then((i) => { if (i) known.set(ev, i); setInfo(i); }, () => {}); };
    check();
    ev.on(MatrixEventEvent.Decrypted, check);
    return () => { ev.off(MatrixEventEvent.Decrypted, check); };
  }, [ev, ver]);
  return info?.shieldColour === EventShieldColour.RED ? <RedShield ev={ev} reason={info.shieldReason} onVerify={onVerify} /> : null;
}
const known = new WeakMap<MatrixEvent, EventEncryptionInfo>(); // a row mounted again has its shield from the first frame

/** Which of these have a red shield, and why: kept with a saved chat, so it warns as the live one does. */
export async function redShields(evs: MatrixEvent[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}, crypto = client.getCrypto();
  await Promise.all(evs.filter((e) => e.isEncrypted()).map(async (e) => {
    const i = await crypto?.getEncryptionInfoForEvent(e);
    if (i?.shieldColour === EventShieldColour.RED) out[e.getId()!] = i.shieldReason;
  }));
  return out;
}

function RedShield({ ev, reason, onVerify }: { ev: MatrixEvent; reason: number | null; onVerify: (userId: string) => void }) {
  const why = t((reason !== null && SHIELD_TEXT[reason as keyof typeof SHIELD_TEXT]) || "shield.other");
  const sender = ev.getSender()!;
  const open = (e: MouseEvent) => {
    e.stopPropagation();
    if (sender === me()) return void alertDialog(why);
    void confirmDialog(why, { ok: t("trust.verify") }).then((y) => { if (y) onVerify(sender); });
  };
  return <button className="shield" title={why} aria-label={why} onClick={open}><Icon name="shield" size={13} /></button>;
}

// rows mount again and again while scrolling: each formatted message is cleaned once, until names may have changed
const cleaned = new Map<string, string>();
/** Pills carry names: forget what was cleaned when members change (Timeline). */
export const forgetCleanHtml = () => cleaned.clear();

/** A formatted_body made safe to show, its reply fallback dropped; pills resolve against `room`. */
export function cleanHtml(html: string, room: Room) {
  const key = room.roomId + "\0" + html;
  const hit = cleaned.get(key);
  if (hit !== undefined) return hit;
  pillRoom = room;
  try {
    const out = tagHtml(DOMPurify.sanitize(html.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/, ""), PURIFY));
    if (cleaned.size >= 1000) cleaned.clear(); // ponytail: wholesale clear, an LRU if it shows up in a trace
    cleaned.set(key, out);
    return out;
  } finally { pillRoom = null; }
}

/** Opens search for a hashtag: Room listens for this, as for Ctrl+F. */
const openHashtag = (tag: string) => dispatchEvent(new CustomEvent("panbeh-search", { detail: tag }));

/** Hashtags and user IDs in sanitized HTML's text (not in links or code) become the same buttons and pills as in plain text. */
function tagHtml(html: string) {
  if (!/[#@!]/.test(html)) return html;
  const t = document.createElement("template");
  t.innerHTML = html;
  const walk = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT), texts: Text[] = [];
  while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest("a, code, pre")) texts.push(walk.currentNode as Text);
  const re = new RegExp(`(${HASHTAG_SRC}|${MXID_SRC})`, "iu");
  for (const n of texts) {
    const parts = n.data.split(re);
    if (parts.length < 2) continue;
    n.replaceWith(...parts.map((p, i) => {
      if (!(i % 2)) return p;
      if (/^[@#!]/.test(p) && p.includes(":")) { // after the hook above, so what it makes for a link: the pill, its current name
        const a = document.createElement("a");
        a.href = "https://matrix.to/#/" + p;
        a.target = "_blank";
        a.rel = "noreferrer noopener";
        a.className = "mention" + (p === me() ? " me" : "");
        a.dataset.mxid = p;
        a.dataset.name = a.textContent = (pillRoom ? pillOf(p, pillRoom).name : undefined) ?? p;
        return a;
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "hashtag";
      b.textContent = p;
      return b;
    }));
  }
  return t.innerHTML;
}

/** The chat search's word highlight (searchMarks.ts): each text span adds its own ranges and takes exactly those away. */
function useMarks(ref: RefObject<HTMLElement | null>, dep: unknown) {
  const term = useContext(SearchCtx)?.term.trim() ?? "";
  useEffect(() => {
    const el = ref.current;
    const hl = el && term.length >= 2 ? searchHighlight(el) : null;
    if (!el || !hl) return;
    const mine: Range[] = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    // ponytail: a match split across two text nodes (over a <b> edge) isn't highlighted; join the nodes' text if it matters
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null)
      for (const [a, b] of matchRanges(n.data, term)) { const r = new Range(); r.setStart(n, a); r.setEnd(n, b); hl.add(r); mine.push(r); }
    return () => mine.forEach((r) => hl.delete(r));
  }, [ref, term, dep]);
}

function Plain({ text, className, dir, children }: { text: string; className: string; dir: "rtl" | "ltr"; children: React.ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useMarks(ref, text); // the text, not the children: linkify() makes new elements every render
  return <p ref={ref} dir={dir} className={className}>{children}</p>;
}

/** Under the thread's root: where in its replies the match is, with the hit in the accent colour. */
function ThreadStrip({ hit, term, open }: { hit: NonNullable<SearchMark["threadHit"]>; term: string; open: (id: string) => void }) {
  const text = previewText(hit.reply), r = matchRanges(text, term.trim(), 1)[0];
  const from = r ? Math.max(0, r[0] - 20) : 0;
  return ( // the whole strip opens the reply; "Open" is its visible label
    <button className="search-strip" dir={rtl ? "rtl" : "ltr"} onClick={(e) => { e.stopPropagation(); open(hit.reply.getId()!); }}>
      <span className="search-strip-top">
        <Icon name="thread" size={14} /> {t("search.inThread")} · <b dir="auto">{senderName(hit.reply)}</b>
        <span className="search-strip-end">
          {hit.of > 1 && <span className="muted">{t("search.nOfThread", { n: num(hit.nth), m: num(hit.of) })}</span>}
          <span className="search-strip-open">{t("search.open")}</span>
        </span>
      </span>
      <span className="search-strip-line" dir="auto">
        {r ? <>{from > 0 && "…"}{text.slice(from, r[0])}<b className="hit">{text.slice(...r)}</b>{text.slice(r[1])}</> : text}
      </span>
    </button>
  );
}

/** Sanitized HTML; gives mention pills their avatars and opens them in-app. */
/** Message HTML with its emoji as Apple's pictures (the JSX runtime's job everywhere else); code stays as typed. */
export function emojiHtml(html: string, big: boolean) {
  if (emojiSplit(html).length === 1) return html;
  const t = document.createElement("template");
  t.innerHTML = html;
  const w = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT), texts: Text[] = [];
  while (w.nextNode()) texts.push(w.currentNode as Text);
  for (const n of texts) {
    const parts = emojiSplit(n.data);
    if (parts.length > 1 && !n.parentElement?.closest("pre, code")) n.replaceWith(...parts.map((p, i) => (i % 2 ? emojiImg(p, big) : p)));
  }
  return t.innerHTML;
}

function Html({ html, room, onUser, big = false }: { html: string; room: Room; onUser: (id: string) => void; big?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useMemo(() => lastHtml(emojiHtml(html, big)), [html, big]);
  useEffect(() => ref.current?.querySelectorAll<HTMLImageElement>("img.emoji").forEach(watch), [shown]);
  useEffect(() => {
    ref.current?.querySelectorAll<HTMLAnchorElement>("a.mention").forEach((a) => {
      const id = a.dataset.mxid!;
      const av = document.createElement("span");
      av.className = "mention-av";
      av.style.background = colorFor(id);
      av.textContent = [...(a.dataset.name ?? "").replace(/^[@#!]/, "")][0]?.toUpperCase() ?? "?";
      a.prepend(av);
      const mxc = pillOf(id, room).mxc;
      avatarUrl(mxc, 40)?.then((u) => {
        const img = document.createElement("img");
        img.src = u;
        img.alt = "";
        av.replaceChildren(img);
      }, () => {});
    });
    ref.current?.querySelectorAll<HTMLElement>('span.emote[data-mxc^="mxc://"]').forEach((s) => {
      mediaUrl({ url: s.dataset.mxc! })?.then(async (u) => {
        const img = document.createElement("img");
        img.src = u;
        img.alt = s.dataset.code ?? "";
        img.draggable = false;
        if (await tinted(s.dataset.mxc!, u)) {
          img.className = "tint";
          img.style.setProperty("--src", `url("${u}")`);
        }
        s.replaceChildren(img);
      }, () => {});
    });
    ref.current?.querySelectorAll("pre").forEach((pre) => {
      const b = document.createElement("button");
      b.className = "code-copy";
      b.title = b.ariaLabel = t("common.copy");
      b.innerHTML = iconSvg("copy", 16);
      pre.append(b);
    });
  }, [html, room]);
  useMarks(ref, shown); // after the effects above, which add nodes
  const onClick = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const pre = t.closest(".code-copy")?.parentElement;
    if (pre) {
      e.preventDefault();
      e.stopPropagation();
      void copyMessages((pre.querySelector("code") ?? pre).textContent?.replace(/\n$/, "") ?? "");
      return;
    }
    const em = t.closest<HTMLElement>('span.emote[data-mxc^="mxc://"]');
    if (em) {
      e.preventDefault();
      e.stopPropagation();
      grab(em.dataset.code ?? "", em.dataset.mxc!, "emoticon");
      return;
    }
    const sp = t.closest("[data-mx-spoiler]");
    if (sp && !sp.classList.contains("revealed")) {
      e.preventDefault();
      e.stopPropagation();
      sp.classList.add("revealed");
      return;
    }
    const tag = t.closest("button.hashtag");
    if (tag) {
      e.preventDefault();
      e.stopPropagation();
      openHashtag(tag.textContent!);
      return;
    }
    const a = t.closest<HTMLAnchorElement>("a.mention");
    if (!a) {
      // other matrix.to links (events, ?via) and matrix: URIs open inside the app
      const l = t.closest<HTMLAnchorElement>("a[href]");
      if (l && parseMatrixLink(l.getAttribute("href")!)) { e.preventDefault(); e.stopPropagation(); handleIncomingLink(l.getAttribute("href")!); }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (a.dataset.mxid!.startsWith("@")) onUser(a.dataset.mxid!);
    else openRoomPill(a.dataset.mxid!, a.href);
  };
  return <span ref={ref} onClick={onClick} dangerouslySetInnerHTML={{ __html: shown }} />;
}

const LINKIFY_RE = new RegExp(`(${MXID_SRC}|${LINK_SRC}|${HASHTAG_SRC}|matrix:[^\\s<]+[^\\s<.,;:!?)"'])`, "giu");

/** A Matrix ID typed in plain text: the same pill as in a formatted message (current name, picture, opens the profile / room). */
function Mention({ id, room, onUser }: { id: string; room: Room; onUser: (id: string) => void }) {
  const { name: n, mxc } = pillOf(id, room), name = n ?? id, href = "https://matrix.to/#/" + id;
  const img = usePromise(useMemo(() => avatarUrl(mxc, 40) ?? null, [mxc]));
  return (
    <a className={"mention" + (id === me() ? " me" : "")} href={href} data-mxid={id} target="_blank" rel="noreferrer noopener"
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (id.startsWith("@")) onUser(id); else openRoomPill(id, href); }}>
      <span className="mention-av" style={{ background: colorFor(id) }}>{img ? <img decoding="async" src={img} alt="" /> : [...name.replace(/^[@#!]/, "")][0]?.toUpperCase() ?? "?"}</span>{name}
    </a>
  );
}

function linkify(text: string, room: Room, onUser: (id: string) => void) {
  return text.split(LINKIFY_RE).map((part, i) => {
    if (!(i % 2)) return part;
    if (/^[@#!]/.test(part) && part.includes(":")) return <Mention key={i} id={part} room={room} onUser={onUser} />;
    if (part.startsWith("#")) return <button key={i} type="button" className="hashtag" onClick={(e) => { e.stopPropagation(); openHashtag(part); }}>{part}</button>;
    if (part.startsWith("matrix:") && !parseMatrixLink(part)) return part;
    return <a key={i} href={linkHref(part)} target="_blank" rel="noreferrer noopener" onClick={parseMatrixLink(part) ? (e) => { e.preventDefault(); handleIncomingLink(part); } : undefined}>{part}</a>;
  });
}

type Content = Record<string, any>;

/** A mediaBox as a width and a shape, so a bubble narrower than it shrinks it whole. */
export const boxStyle = (b: { w: number; h: number }) => ({ width: b.w, aspectRatio: `${b.w} / ${b.h}` });
/** Width a photo / video keeps when a caption or a name / reply / forward header has to fit above or under it. */
export const FRAMED_MIN_W = 220;

/** A download gated by auto-download: runs by itself when `auto` or already on the device, otherwise on start().
 *  A user-started one reports progress and can be cancelled; a failed one goes back to waiting. */
function useMedia(c: Content, thumb: { w: number; h: number } | undefined, auto: boolean) {
  const [go, setGo] = useState(auto);
  const [prog, setProg] = useState<number | null>(null);
  const ac = useRef<AbortController | null>(null);
  useEffect(() => { if (!go) void isCached(c, thumb).then((y) => { if (y) setGo(true); }); }, []);
  const p = useMemo(() => {
    if (!go) return null;
    if (auto) return mediaUrl(c, thumb);
    ac.current = new AbortController();
    return mediaUrl(c, thumb, (loaded, total) => setProg(total ? loaded / total : 0), ac.current.signal);
  }, [go]);
  useEffect(() => { p?.catch(() => { setGo(false); setProg(null); }); }, [p]);
  const url = usePromise(p);
  return { url, idle: !go, prog: go && !url ? prog : null, start: () => setGo(true), cancel: () => ac.current?.abort() };
}

const blurs = new Map<string, string>();
/** A blurhash as a 32×32 image URL; null if there's none or it's invalid. */
function blurUrl(hash: unknown) {
  if (typeof hash !== "string") return null;
  let u = blurs.get(hash);
  if (u === undefined) {
    const px = blurhashDecode(hash, 32, 32);
    u = "";
    if (px) {
      const cv = Object.assign(document.createElement("canvas"), { width: 32, height: 32 });
      cv.getContext("2d")!.putImageData(new ImageData(px as Uint8ClampedArray<ArrayBuffer>, 32, 32), 0, 0);
      u = cv.toDataURL();
    }
    blurs.set(hash, u);
  }
  return u || null;
}

/** Media not downloaded yet: its blurhash (or a tiny server thumbnail when unencrypted), its size, and download / cancel. */
function Pending({ c, dl, label, noBg }: { c: Content; dl: ReturnType<typeof useMedia>; label?: string; noBg?: boolean }) {
  const blur = noBg ? null : blurUrl(c.info?.[BLURHASH]);
  const tinyOf = noBg ? null : c.info?.thumbnail_url ? { url: c.info.thumbnail_url } : c.msgtype === "m.image" && c.url && !isSvgContent(c) ? c : null;
  const tiny = usePromise(blur || !tinyOf ? null : mediaUrl(tinyOf, { w: 32, h: 32 }));
  const bg = blur ?? tiny;
  return (
    <>
      {bg ? <img decoding="async" className="media-blur" src={bg} alt="" /> : !dl.idle && dl.prog === null && <span className="shimmer" />}
      {dl.idle ? (
        <button className="dl-btn" onClick={(e) => { e.stopPropagation(); dl.start(); }} aria-label={t("media.download")}>
          <Icon name="download" size={22} />
          {(label || c.info?.size > 0) && <small>{[label, c.info?.size > 0 && formatSize(c.info.size)].filter(Boolean).join(" · ")}</small>}
        </button>
      ) : dl.prog !== null && (
        <span className="dl-ring" onClick={(e) => e.stopPropagation()}><ProgressRing f={dl.prog || 0.04} label={t("media.cancelDownload")} onClick={dl.cancel} /></span>
      )}
    </>
  );
}

/** tile: a cell of an album grid, sized by the grid. Sized from the sender's info, else from the picture once it loads. */
function Image({ c, onView, auto, tile, minW }: { c: Content; onView: () => void; auto: boolean; tile?: boolean; minW?: number }) {
  const [size, setSize] = useState<{ w: number; h: number } | undefined>(c.info?.w && c.info?.h ? c.info : undefined);
  const b = mediaBox(size?.w, size?.h, minW), fill = !tile && b.fill;
  const style = tile ? undefined : boxStyle(b);
  // an SVG: the file itself, sharp at any size (no server can thumbnail one); a big one waits for a tap
  const svg = isSvgContent(c);
  const own = !svg && c.info?.thumbnail_file; // the sender's thumbnail; else a server-side one (encrypted: the file itself)
  const dl = useMedia(own ? { file: own } : c, own || svg ? undefined : { w: 640, h: 640 }, auto && !(svg && c.info?.size > SVG_AUTO_MAX));
  if (!dl.url) return <div className="media-box" style={style}><Pending c={c} dl={dl} /></div>;
  return (
    <button className={"media-box" + (fill ? " fill" : "")} style={style} onClick={onView}>
      {fill && <img decoding="async" className="media-blur" src={dl.url} alt="" />}
      <img decoding="async" src={dl.url} alt={c.body} onLoad={size ? undefined : (e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
    </button>
  );
}

/** Sized from the sender's info, then from the file itself: info may be missing (older Panbeh) or wrong. Plays by itself, looped and muted. */
function GifBox({ c, auto, minW }: { c: Content; auto: boolean; minW?: number }) {
  const [size, setSize] = useState<{ w: number; h: number } | undefined>(c.info?.w && c.info?.h ? c.info : undefined);
  const dl = useMedia(c, undefined, auto);
  const b = mediaBox(size?.w, size?.h, minW), blur = b.fill && dl.url && blurUrl(c.info?.[BLURHASH]);
  return (
    <div className={"media-box gif" + (b.fill ? " fill" : "")} style={boxStyle(b)}>
      {blur && <img decoding="async" className="media-blur" src={blur} alt="" />}
      {dl.url ? <video src={dl.url} autoPlay loop muted playsInline disablePictureInPicture onLoadedMetadata={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} />
        : <Pending c={c} dl={dl} label="GIF" />}
    </div>
  );
}

/** The poster frame with ▶ and the length; the video itself downloads once opened, or ahead of that by auto-download. */
function Video({ c, onView, tile, minW }: { c: Content; onView: () => void; tile?: boolean; minW?: number }) {
  const thumb = usePromise(thumbFor(c));
  const poster = thumb ?? blurUrl(c.info?.[BLURHASH]);
  const b = mediaBox(c.info?.w, c.info?.h, minW), fill = !tile && b.fill && poster;
  return (
    <button className={"media-box video-box" + (fill ? " fill" : "")} style={tile ? undefined : boxStyle(b)} onClick={onView} aria-label={t("media.playVideo")}>
      {fill && <img decoding="async" className="media-blur" src={poster} alt="" />}
      {poster && <img decoding="async" src={poster} alt="" />}
      <span className="play-badge"><Icon name="play" size={26} /></span>
      {c.info?.duration > 0 && <span className="dur-badge">{fmtDuration(c.info.duration)}</span>}
    </button>
  );
}

/** The round video message playing with sound, so starting another (or a voice message) stops it. */
let noteWithSound: { el: HTMLVideoElement; quiet: () => void } | null = null;

/** A round video message. Auto-downloaded ones play muted on a loop; a tap plays it from the start with sound (a ring shows
 *  how far), another tap pauses. Not downloaded: its poster, size and a download button; once it's in, it plays with sound. */
function VideoNote({ c, room }: { c: Content; room: Room }) {
  const auto = autoDl(room, "voice", c);
  const dl = useMedia(c, undefined, auto);
  const poster = usePromise(thumbFor(c)) ?? blurUrl(c.info?.[BLURHASH]);
  const v = useRef<HTMLVideoElement>(null);
  const [sound, setSound] = useState(false);
  const [paused, setPaused] = useState(false);
  const [pos, setPos] = useState(0);
  const wantSound = useRef(false);
  const dur = c.info?.duration > 0 ? c.info.duration : 0;
  const quiet = () => { // back to the silent loop (or stopped, if it wasn't auto-playing)
    const el = v.current;
    setSound(false); setPaused(false); setPos(0);
    if (noteWithSound?.el === el) noteWithSound = null;
    if (!el) return;
    el.muted = true; el.loop = true;
    if (auto) void el.play().catch(() => {}); else el.pause();
  };
  const loud = () => {
    const el = v.current!;
    if (noteWithSound && noteWithSound.el !== el) noteWithSound.quiet();
    stopPlayer();
    noteWithSound = { el, quiet };
    el.currentTime = 0; el.muted = false; el.loop = false;
    void el.play().catch(() => {});
    setSound(true); setPaused(false);
  };
  useEffect(() => { if (dl.url && wantSound.current) { wantSound.current = false; loud(); } }, [dl.url]);
  useEffect(() => () => { if (noteWithSound?.el === v.current) noteWithSound = null; }, []);
  const tap = (e: MouseEvent) => {
    e.stopPropagation();
    if (!dl.url) { if (dl.idle) { wantSound.current = true; dl.start(); } return; }
    const el = v.current!;
    if (!sound) loud();
    else if (el.paused) { void el.play(); setPaused(false); } else { el.pause(); setPaused(true); }
  };
  const left = sound && dur ? Math.max(0, dur - pos * 1000) : dur;
  return (
    <div className={"note" + (sound ? " sound" : "")} onClick={tap} role="button" tabIndex={0} aria-label={sound && !paused ? t("media.pause") : t("media.playNote")}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tap(e as unknown as MouseEvent); } }}>
      {dl.url ? <video ref={v} src={dl.url} poster={poster ?? undefined} autoPlay={auto} muted loop playsInline disablePictureInPicture
        onTimeUpdate={(e) => sound && setPos(e.currentTarget.currentTime)} onEnded={quiet} />
        : poster ? <img decoding="async" src={poster} alt="" /> : <span className="shimmer" />}
      {!dl.url && <Pending c={c} dl={dl} noBg={!!poster} />}
      {sound && <NoteRing className="note-ring" video={v} duration={dur} />}
      {sound && paused && <span className="play-badge"><Icon name="play" size={26} /></span>}
      {dl.url && <span className="dur-badge">{fmtDuration(left)}{!sound && <Icon name="mute" size={12} />}</span>}
    </div>
  );
}

/** Photos and videos sent together, as one grid: 2 side by side, 3 as one big and two small, 4 as 2×2, more in rows of 2 then 3. */
function AlbumGrid({ evs, room, onView }: { evs: MatrixEvent[]; room: Room; onView: (ev: MatrixEvent) => void }) {
  return (
    <div className={"album n" + Math.min(evs.length, 5)}>
      {evs.map((e, i) => {
        const c: Content = e.getContent(), key = e.getTxnId() ?? e.getId();
        return (
          <div key={key} className="album-cell" style={evs.length > 4 ? { gridColumn: `span ${albumSpan(i, evs.length)}` } : undefined}>
            {c.msgtype === "m.video" ? <Video c={c} onView={() => onView(e)} tile /> : <Image c={c} onView={() => onView(e)} auto={autoDl(room, "photos", c)} tile />}
          </div>
        );
      })}
    </div>
  );
}

/** Columns (of 6) cell `i` of an `n`-item album takes past 4 items: 2 on the first row, then rows of 3; the last row's cells widen to fill it. */
export function albumSpan(i: number, n: number) {
  if (i < 2) return 3;
  const left = (n - 2) % 3 || 3;
  return i >= n - left ? 6 / left : 2;
}

const R = 20, C = 2 * Math.PI * R;
/** A circle filling up with `f` (0-1) around an icon: uploads and downloads. */
export function ProgressRing({ f, label, onClick, icon = "close" }: { f: number; label: string; onClick?: () => void; icon?: IconName }) {
  const Tag = onClick ? "button" : "span"; // a span inside FileRow's button
  return (
    <Tag className="up-ring" onClick={onClick} aria-label={label}>
      <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden>
        <circle cx="24" cy="24" r={R} className="up-track" />
        <circle cx="24" cy="24" r={R} className="up-arc" strokeDasharray={C} strokeDashoffset={C * (1 - f)} />
      </svg>
      <Icon name={icon} size={18} />
    </Tag>
  );
}

/** The toast after a save; the browser shows its own download. */
export function savedToast(to: SaveTarget | null) {
  if (to?.where === "downloads") toast(t("save.downloads"));
  else if (to?.where === "picked") toast(t("save.saved"));
}

export function FileRow({ c }: { c: Content }) {
  const [prog, setProg] = useState<{ loaded: number; total: number } | null>(null);
  const busy = useRef<AbortController | null>(null); // also stops a second tap from starting another download
  const download = async () => {
    if (busy.current) { busy.current.abort(); return; } // tapping the ring cancels
    const ac = busy.current = new AbortController();
    const key = c.file?.url ?? c.url;
    let t: SaveTarget | null = null;
    try {
      if (key && await openSaved(key, c.info?.mimetype ?? "")) return; // saved before: open that copy
      t = await openSave(c.filename ?? c.body ?? "file", c.info?.mimetype ?? "");
      if (!t || ac.signal.aborted) return;
      setProg({ loaded: 0, total: c.info?.size ?? 0 });
      const url = await mediaUrl(c, undefined, (loaded, total) => setProg({ loaded, total }), ac.signal)!;
      await writeSave(t, url, ac.signal);
      if (key) rememberSave(key, t, url);
      savedToast(t);
    } catch (e) {
      abortSave(t);
      if (!ac.signal.aborted) alertDialog(errText(e));
    } finally {
      busy.current = null;
      setProg(null);
    }
  };
  const f = prog?.total ? Math.min(1, prog.loaded / prog.total) : 0;
  const state = !prog ? (c.info?.size ? formatSize(c.info.size) : t("composer.file"))
    : prog.total ? `${t("poll.pct", { n: Math.floor(f * 100) })} · ${formatSize(prog.loaded)} / ${formatSize(prog.total)}` : t("media.downloading");
  return (
    <button className="file-row" onClick={download}>
      {prog ? <ProgressRing f={f || 0.04} label={t("media.cancelDownload")} /> : <span className="file-icon"><Icon name="file" /></span>}
      <span><b>{c.filename ?? c.body}</b><small dir="auto">{state}</small></span>
    </button>
  );
}

function LocationCard({ c }: { c: Content }) {
  const loc = c["m.location"] ?? c["org.matrix.msc3488.location"];
  const g = parseGeoUri(loc?.uri ?? c.geo_uri);
  if (!g) return <p className="msg-text">{c.body}</p>;
  return (
    <div className="file-row location">
      <span className="file-icon"><Icon name="location" /></span>
      <span>
        <b dir="auto">{loc?.description || t("loc.title")}</b>
        <small><bdi dir="ltr">{g.lat.toFixed(5)}, {g.lon.toFixed(5)}</bdi>{g.acc ? " · " + t("msg.locAccuracy", { count: Math.round(g.acc) }) : ""}</small>
        <span className="location-links">
          {isNative ? <a href={neshanUrl(g.lat, g.lon)} onClick={geoClick(g.lat, g.lon, loc?.description)}>{t("loc.openMap")}</a> : <>
            <a href={neshanUrl(g.lat, g.lon)} target="_blank" rel="noreferrer noopener">{t("loc.neshan")}</a>
            <a href={`https://www.google.com/maps?q=${g.lat},${g.lon}`} target="_blank" rel="noreferrer noopener">{t("loc.google")}</a>
          </>}
        </span>
      </span>
    </div>
  );
}

function ReplyQuote({ room, id, onJump }: { room: Room; id: string; onJump?: (id: string) => void }) {
  const local = room.findEventById(id) ?? savedRef(room, id);
  // not loaded (older than the timeline): fetch it; loadEvent caches the promise, so this stays one request
  const ev = usePromise(local || isPreview(room) ? null : loadEvent(room, id)) ?? local;
  const go = onJump && ((e: { stopPropagation(): void }) => { e.stopPropagation(); onJump(id); });
  return (
    <div className="reply-quote" dir="auto" style={ev ? { "--q": colorFor(ev.getSender()!) } as CSSProperties : undefined}
      role={go && "button"} tabIndex={go && 0} onClick={go} onKeyDown={(e) => e.key === "Enter" && go?.(e)}>
      <b dir="auto">{ev ? senderName(ev) : t("msg.reply")}</b>
      <span>{ev ? <PreviewText ev={ev} /> : t("msg.originalNotLoaded")}</span>
    </div>
  );
}

export function Ticks({ ev, room }: { ev: MatrixEvent; room: Room }) {
  useTick(room, [RoomEvent.Receipt]); // its message (and the chat list's row) doesn't re-render for receipts
  // no entrance animation: transform/opacity inside a list makes Android WebView flash the message
  const failed = ev.status === EventStatus.NOT_SENT;
  const sending = !failed && !!ev.status;
  const seen = failed || sending ? [] : seenBy(room, ev);
  if (failed) return <span className="tick failed" title={t(blockedBy(ev) ?? "upload.failed")}>!</span>;
  if (sending) return <span className="tick"><Icon name="clock" size={13} /></span>;
  const title = !seen.length ? t("tick.sent")
    : isGroupChat(room) ? t("tick.seenByN", { count: seen.length })
    : seen[0].ts ? t("tick.seenAt", { when: stamp(seen[0].ts) }) : t("tick.seen");
  return <span className={"tick" + (seen.length ? " read" : "")} title={title}><Icon name={seen.length ? "checks" : "check"} size={15} /></span>;
}

// A message's reactions come after it, so a window opened around an old message (a jump, the unread divider) lacks the
// ones sent past its end until paging forwards reaches them, and its counts came up short. Those messages ask the server.
const fetchedReactions = new Map<string, MatrixEvent>(); // reaction id → our copy
const askedReactions = new Set<string>(); // message ids
/** `force`: the event is in no timeline at all (the pinned page's fetched ones), so ask whatever the check below says. */
export async function fetchReactions(room: Room, ev: MatrixEvent, force?: boolean) {
  const id = ev.getId()!, set = room.getUnfilteredTimelineSet(), tl = set.getTimelineForEvent(id);
  if (!id.startsWith("$") || (!force && (!tl || chainOf(tl).at(-1) === room.getLiveTimeline())) || askedReactions.has(id)) return;
  if (!askedReactions.size) { // our copies aren't in a timeline, so the SDK can't find them to redact: un-reacting left the chip
    client.on(RoomEvent.Timeline, (r, rm) => {
      const x = r.isRedaction() && rm ? fetchedReactions.get(r.getAssociatedId()!) : undefined;
      if (x && !x.isRedacted()) x.makeRedacted(r, rm!);
    });
  }
  askedReactions.add(id);
  const map = client.getEventMapper();
  try {
    let from: string | undefined;
    do { // encrypted reactions aren't m.reaction to the server: ask for every annotation
      const r = await client.fetchRelations(room.roomId, id, RelationType.Annotation, null, { dir: Direction.Backward, limit: 100, from });
      for (const raw of r.chunk) {
        if (fetchedReactions.has(raw.event_id)) continue;
        const e = map(raw);
        fetchedReactions.set(raw.event_id, e);
        room.relations.aggregateChildEvent(e, set); // the SDK skips ones it has, and waits for decryption
      }
      from = r.next_batch ?? undefined;
    } while (from);
    return true;
  } catch (e) {
    askedReactions.delete(id); // try again when it's next shown
    console.warn("reactions fetch failed", e);
  }
}

function Reactions({ ev, room, onWho }: { ev: MatrixEvent; room: Room; onWho?: (ev: MatrixEvent, key: string) => void }) {
  const [, fetched] = useState(0); // fetched ones aren't timeline events: nothing else re-renders this message for them
  useEffect(() => { void fetchReactions(room, ev).then((got) => { if (got) fetched((n) => n + 1); }); }, [room, ev]);
  const rel = room.relations.getChildEventsForEvent(ev.getId()!, RelationType.Annotation, EventType.Reaction);
  const list = rel?.getSortedAnnotationsByKey()?.filter(([, set]) => set.size > 0);
  // reacting grows the row: keep my new chip in view (above the composer), like Telegram
  const box = useRef<HTMLDivElement>(null);
  const mine = list?.filter(([, set]) => [...set].some((e) => e.getSender() === me())).length ?? 0;
  const mineBefore = useRef(mine);
  useEffect(() => {
    if (mine > mineBefore.current) box.current?.scrollIntoView({ block: "nearest" });
    mineBefore.current = mine;
  }, [mine]);
  // chips that arrive after the message has been up a moment pop in; the ones loaded with it don't
  const born = useRef(Date.now()), keys = useRef(new Set<string>());
  const settled = Date.now() - born.current > 1500;
  const fresh = (k: string) => settled && !keys.current.has(k);
  useEffect(() => { keys.current = new Set(list?.map(([k]) => k)); });
  if (!list?.length) return null;
  // Telegram's: while the message has 3 reactions or fewer in all, each chip shows who reacted instead of a count
  const faces = list.reduce((n, [, set]) => n + set.size, 0) <= 3;
  return (
    <div className="reactions" ref={box} data-ev={ev.getId()}>
      {list.map(([key, set]) => (
        <ReactionChip key={key} room={room} ev={ev} emoji={key} users={[...set]} faces={faces} fresh={fresh(key)} onWho={onWho && (() => onWho(ev, key))} />
      ))}
    </div>
  );
}

/** A tap toggles my reaction. Holding it (touch: the message row's hold timer, which also lets a swipe start here), a
 *  right-click or the context-menu key opens who reacted, on this emoji's tab; custom emoji are added to mine from there. */
function ReactionChip({ room, ev, emoji, users, faces, fresh, onWho }: { room: Room; ev: MatrixEvent; emoji: string; users: MatrixEvent[]; faces: boolean; fresh: boolean; onWho?: () => void }) {
  const mineToo = users.some((e) => e.getSender() === me());
  const pop = useEntrance<HTMLButtonElement>(fresh);
  return (
    <button ref={pop} className={mineToo ? "on" : ""} title={users.map(senderName).join(", ")} data-rx={onWho ? emoji : undefined}
      aria-pressed={mineToo} aria-haspopup={onWho ? "dialog" : undefined}
      onClick={() => { if (!isPreview(room)) void toggleReaction(room, ev, emoji); }}
      onContextMenu={onWho && ((e) => {
        e.preventDefault(); e.stopPropagation();
        if (!touched) onWho(); // a finger's long-press: the row's hold timer opens it
      })}>
      <ReactionKey k={emoji} ev={users[0]} />
      {faces ? <i className="rx-faces">{users.map((e) => <Avatar key={e.getId() ?? e.getTxnId()} mxc={senderMember(e)?.getMxcAvatarUrl()} name={senderName(e)} id={e.getSender()!} size={22} />)}</i>
        : users.length > 1 && <> <span>{num(users.length)}</span></>}
    </button>
  );
}

/** To the homeserver's admins, not the room's moderators. Score -100 = most offensive (the spec's scale). */
async function report(room: Room, ev: MatrixEvent) {
  const reason = await promptDialog(t("msg.reportQ"), { ok: t("msg.report"), danger: true, placeholder: t("msg.reportReason") });
  if (reason === null) return;
  client.reportEvent(room.roomId, ev.getId()!, -100, reason).then(() => toast(t("msg.reported")), (e) => alertDialog(errText(e)));
}

export const shortcodeOf = (reaction?: MatrixEvent) => String(reaction?.getContent()["com.beeper.reaction.shortcode"] ?? "");

const myReactions = (room: Room, ev: MatrixEvent) => [...(room.relations.getChildEventsForEvent(ev.getId()!, RelationType.Annotation, EventType.Reaction)
  ?.getAnnotationsBySender()?.[me()] ?? [])].filter((e) => !e.isRedacted());

/** Where the full reaction picker goes: hanging down-left from the button that opened it, above it where it doesn't fit. */
export function pickerAt(r: DOMRect) {
  const w = Math.min(360, innerWidth - 32), h = Math.min(380, innerHeight - 16);
  const below = r.bottom + 6 + h <= innerHeight - 8;
  return { "--left": `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`, "--top": `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px` } as CSSProperties;
}

/** Takes back one of my reactions. One the server hasn't got yet (a "~" id) can't be redacted: the SDK throws, and the
 *  tap did nothing. One that failed is dropped; one on its way is hidden now and redacted once it has its id. */
function unreact(room: Room, r: MatrixEvent) {
  const redact = () => void client.redactEvent(room.roomId, r.getId()!).catch(() => {}); // failures: sendQueue.ts
  if (!r.getId()!.startsWith("~")) return redact();
  if (r.status !== EventStatus.SENDING) return client.cancelPendingEvent(r);
  const hide = new MatrixEvent({ type: EventType.RoomRedaction, sender: me(), redacts: r.getId(), content: {} });
  r.markLocallyRedacted(hide);
  room.emit(RoomEvent.Redaction, hide, room, r.threadRootId);
  const sent = (e: MatrixEvent) => {
    const unsent = e.status === EventStatus.NOT_SENT || e.status === EventStatus.CANCELLED;
    if (e !== r || (!unsent && r.getId()!.startsWith("~"))) return;
    room.off(RoomEvent.LocalEchoUpdated, sent);
    if (e.status === EventStatus.NOT_SENT) client.cancelPendingEvent(r);
    if (unsent) return;
    r.unmarkLocallyRedacted(); // the real redaction marks it again, and can put it back if the server refuses
    redact();
  };
  room.on(RoomEvent.LocalEchoUpdated, sent);
}

/** `shortcode`: a custom emoji's ":code:" (key is then its mxc), so other clients can name it. */
export function toggleReaction(room: Room, ev: MatrixEvent, key: string, shortcode?: string) {
  // every one of mine with this key: a double send or a second device leaves two, and removing one left the chip
  const existing = myReactions(room, ev).filter((e) => e.getRelation()?.key === key);
  if (existing.length) return existing.forEach((e) => unreact(room, e));
  client.sendEvent(room.roomId, ev.threadRootId && ev.threadRootId !== ev.getId() ? ev.threadRootId : null, EventType.Reaction, {
    "m.relates_to": { rel_type: RelationType.Annotation, event_id: ev.getId()!, key },
    ...(shortcode && { "com.beeper.reaction.shortcode": shortcode }),
  });
}

const HISTORY_PAGES = 20; // of 100 edits: a runaway bot's stop there, with a line saying so
const HISTORY_ROWS = 40; // drawn at a time, more on scrolling: hundreds at once would stall the sheet
const MEDIA_TYPES = ["m.image", "m.video", "m.file", "m.audio"];

/** One version of a message in its edit history: the text, the caption for media, the question and answers for a poll.
 *  No content: it couldn't be decrypted. Memoized: each page that loads redraws the sheet. */
const VersionText = memo(function VersionText({ c, room, onUser }: { c: Content | null; room: Room; onUser: (id: string) => void }) {
  if (!c) return <p className="msg-text hist-text muted"><Icon name="lock" size={14} /> {t("msg.undecryptable")}</p>;
  const media = MEDIA_TYPES.includes(c.msgtype);
  if (media && !captionOf(c)) return <p className="msg-text hist-text muted">{t("history.noCaption")}</p>;
  if (!c.msgtype) { // a poll: its text fallback lists the answers
    const text = String(M_TEXT.findIn<string>(c) ?? c.body ?? "");
    return <Plain text={text} dir={textDir(text)} className="msg-text hist-text">{text}</Plain>;
  }
  const body = media ? captionOf(c) : stripReplyFallback(String(c.body ?? ""));
  const rich = c.format === "org.matrix.custom.html" && typeof c.formatted_body === "string" ? cleanHtml(c.formatted_body, room) : null;
  return rich !== null ? <div className="msg-text hist-text" dir={textDir(body)}><Html html={rich} room={room} onUser={onUser} /></div>
    : <Plain text={body} dir={textDir(body)} className="msg-text hist-text">{linkify(body, room, onUser)}</Plain>;
});

/** Every version an edited message has had, newest first (Element's and WhatsApp's "edited"). The edits in the loaded
 *  chat show at once; the rest come from the server page by page. If some can't be had, a line says so.
 *  Room.tsx holds it, not the message's row: the list unmounts a row that scrolls away. */
export function EditHistory({ ev, room, onUser, onClose }: { ev: MatrixEvent; room: Room; onUser: (id: string) => void; onClose: () => void }) {
  const id = ev.getId()!, type = ev.getType();
  useTick(client, [MatrixEventEvent.Decrypted, MatrixEventEvent.Replaced], (e?: MatrixEvent) => e?.getRoomId() === room.roomId);
  const [fetched, setFetched] = useState<MatrixEvent[]>([]);
  const [state, setState] = useState<"loading" | "partial" | "done">("loading");
  const [limit, setLimit] = useState(HISTORY_ROWS);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set()); // deleted while it's open: the fetched copies aren't told
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let on = true;
    void (async () => {
      let from: string | undefined;
      for (let i = 0; i < HISTORY_PAGES; i++) {
        // any type: in an encrypted chat, edits from before it was encrypted are plain (client.relations() asks only for encrypted ones)
        const r = await client.fetchRelations(room.roomId, id, RelationType.Replace, null, { dir: Direction.Backward, limit: 100, from });
        const page = r.chunk.map(client.getEventMapper());
        await Promise.all(page.map((e) => client.decryptEventIfNeeded(e)));
        if (!on) return;
        setFetched((f) => [...f, ...page]); // kept even if the next page fails
        if (!r.next_batch) return setState("done");
        from = r.next_batch;
      }
      setState("partial");
    })().catch(() => { if (on) setState("partial"); });
    return () => { on = false; };
  }, [room, id]);
  useEffect(() => {
    // an edit while it's open: the SDK's own list leaves out one it can't decrypt
    const arrived = (e: MatrixEvent) => { const r = e.getRelation(); if (r?.rel_type === RelationType.Replace && r.event_id === id) setFetched((f) => [...f, e]); };
    const deleted = (r: MatrixEvent) => {
      const target = r.event.redacts ?? r.getContent().redacts;
      if (target === id) onClose();
      else if (target) setGone((g) => new Set(g).add(target));
    };
    // a hashtag or an in-app link leads to the chat underneath: a click on the backdrop closes with the animation
    const leave = () => body.current?.closest<HTMLElement>(".st-dev-backdrop")?.click();
    room.on(RoomEvent.Timeline, arrived);
    room.on(RoomEvent.Redaction, deleted);
    for (const e of ["panbeh-search", LINK_EVENT, "hashchange"]) addEventListener(e, leave);
    return () => { room.off(RoomEvent.Timeline, arrived); room.off(RoomEvent.Redaction, deleted); for (const e of ["panbeh-search", LINK_EVENT, "hashchange"]) removeEventListener(e, leave); };
  }, [room, id, onClose]);
  const local = room.relations.getChildEventsForEvent(id, RelationType.Replace, type)?.getRelations() ?? [];
  const latest = ev.replacingEvent();
  const unread = (e: MatrixEvent) => e.isDecryptionFailure() || (e.getType() === EventType.RoomMessageEncrypted && !e.isBeingDecrypted());
  const edits = [...local, ...(latest ? [latest] : []), ...fetched].filter((e) => unread(e) || e.getType() === type).map((e) => ({
    id: e.getId()!, sender: e.getSender()!, ts: e.getTs(),
    content: e.isRedacted() || gone.has(e.getId()!) ? undefined : unread(e) ? null : e.getContent()["m.new_content"] as Content | undefined,
  }));
  const versions = editVersions({ ts: ev.getTs(), sender: ev.getSender()!, content: unread(ev) ? null : ev.getOriginalContent() as Content }, edits);
  const title = t("msg.editHistory");
  return (
    <BottomSheet className="who-sheet hist-sheet" label={title} title={title} onClose={onClose}>
      <div className="who-body" ref={body}
        onScroll={(e) => { const el = e.currentTarget; if (limit < versions.length && el.scrollHeight - el.scrollTop - el.clientHeight < 1200) setLimit(limit + HISTORY_ROWS); }}>
        {state !== "done" && <p className="hist-note">{t(state === "partial" ? "history.partial" : "common.loading")}</p>}
        <div className="ti-card">
          {versions.slice(0, limit).map((v, i) => (
            <div key={v.key} className="hist-item">
              <small className="hist-when">{v.original ? <b>{t("history.original")}</b> : i === 0 && <b>{t("history.current")}</b>}<span>{stamp(v.ts)}</span></small>
              <VersionText c={v.content} room={room} onUser={onUser} />
            </div>
          ))}
        </div>
      </div>
    </BottomSheet>
  );
}
