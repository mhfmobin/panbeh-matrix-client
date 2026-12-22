import { useEffect, useLayoutEffect, useMemo, useRef, type ClipboardEvent, type HTMLAttributes, type RefObject } from "react";
import { avatarUrl, mediaUrl } from "../matrix.ts";
import { emoteRe, mentionRanges, mentionRe } from "../logic.ts";
import { tinted } from "./Emoji.tsx";
import { colorFor } from "./common.tsx";
import { emojiImg, emojiSplit } from "../jsx/jsx-runtime.ts";

/* A text box that shows custom emoji (and Apple's, for unicode ones) as images, and picked people as the same pills as
   in a message, while speaking plain text: a custom emoji is its ":code:", a unicode one itself (its alt), a pill its
   "@Name", a line break "\n".
   A pill is one uneditable piece with no text of its own (the name is drawn by CSS), so the keyboard sees one object
   and ⌫ takes it whole; should a keyboard still get into one, it's dropped whole on the next read.
   Typing is left to the browser; anything structural (a newline, a paste, text set from outside, a typed ":code:"
   turning into its image) lays the box out afresh from the text. */

const NONE: ReadonlyMap<string, Pill> = new Map();
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const lastSel = new WeakMap<HTMLElement, [number, number]>(); // the caret while the box isn't focused

/** The text: custom emoji as ":code:", "\n" as typed. <br>s are only the browser's (or our) placeholders for an empty line. */
export function textOf(n: Node): string {
  let s = "";
  for (const c of n.childNodes) {
    if (c instanceof Text) s += c.data;
    else if (c instanceof HTMLElement && c.dataset.pill) s += intact(c) ? c.dataset.pill : "";
    else if (c instanceof HTMLImageElement) s += c.dataset.code ? `:${c.dataset.code}:` : c.classList.contains("emoji") ? c.alt : "";
    else if (c instanceof HTMLElement && !(c instanceof HTMLBRElement)) s += (/^(DIV|P)$/.test(c.tagName) && s && !s.endsWith("\n") ? "\n" : "") + textOf(c);
  }
  return s.replaceAll(" ", " "); // the browser's stand-in for a run of spaces
}

/** The DOM spot `off` characters into the text; inside an emoji's code snaps to after it.
 *  ponytail: counts no newline for a nested <div> (textOf does); the box only ever holds them if the browser adds some */
function locate(root: Node, off: number): [Node, number] {
  let left = off;
  const go = (n: Node): [Node, number] | null => {
    for (let i = 0; i < n.childNodes.length; i++) {
      const c = n.childNodes[i];
      if (c instanceof Text) { if (left <= c.length) return [c, left]; left -= c.length; }
      else if (c instanceof HTMLImageElement || (c instanceof HTMLElement && c.dataset.pill)) {
        const l = c instanceof HTMLImageElement ? (c.dataset.code ? c.dataset.code.length + 2 : c.classList.contains("emoji") ? c.alt.length : 0) : intact(c) ? c.dataset.pill!.length : 0;
        if (left < l) return [n, left ? i + 1 : i];
        left -= l;
      } else { const r = go(c); if (r) return r; }
    }
    return null;
  };
  return go(root) ?? [root, root.childNodes.length];
}

/** The selection as text offsets (the last one known while unfocused, else the end). */
export function caretOf(el: HTMLElement): [number, number] {
  const s = getSelection();
  if (document.activeElement !== el || !s?.rangeCount || !el.contains(s.anchorNode)) {
    const n = textOf(el).length, [a, b] = lastSel.get(el) ?? [n, n];
    return [Math.min(a, n), Math.min(b, n)];
  }
  const r = s.getRangeAt(0), pre = document.createRange();
  pre.setStart(el, 0);
  pre.setEnd(r.startContainer, r.startOffset);
  const a = textOf(pre.cloneContents()).length;
  return [a, a + textOf(r.cloneContents()).length];
}

/** Puts the selection at text offsets; unfocused, it waits for `focusAt` (moving the DOM selection would focus the box
 *  and raise the phone's keyboard). */
export function placeCaret(el: HTMLElement, a: number, b = a) {
  lastSel.set(el, [a, b]);
  if (document.activeElement !== el) return;
  const r = document.createRange();
  r.setStart(...locate(el, a));
  r.setEnd(...locate(el, b));
  const s = getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
}

/** Focuses the box with the caret where it was left (or at `a`). */
export function focusAt(el: HTMLElement | null, a?: number) {
  if (!el) return;
  const [x, y] = a == null ? caretOf(el) : [a, a];
  el.focus();
  placeCaret(el, x, y);
}

function emoteEl(code: string, mxc: string) {
  const img = Object.assign(document.createElement("img"), { className: "emote shimmer", alt: `:${code}:`, src: BLANK, draggable: false });
  img.dataset.code = code;
  mediaUrl({ url: mxc })?.then(async (src) => {
    if (await tinted(mxc, src)) { img.classList.add("tint"); img.style.setProperty("--src", `url("${src}")`); }
    img.src = src;
    img.classList.remove("shimmer");
  }, () => {});
  return img;
}

/** A pill as it was built: its avatar alone inside (a keyboard that typed or deleted in it leaves it otherwise). */
const intact = (p: HTMLElement) => p.childNodes.length === 1 && (p.firstChild as HTMLElement).className === "mention-av";

export type Pill = { id: string; name: string; mxc?: string | null };

/** The pill for `token` ("@Name"): the message bubble's mention, uneditable, its name and initial drawn by CSS. */
function pillEl(token: string, p: Pill) {
  const s = Object.assign(document.createElement("span"), { className: "mention", contentEditable: "false" });
  s.dataset.pill = token;
  s.dataset.name = p.name;
  s.setAttribute("aria-label", p.name);
  const av = Object.assign(document.createElement("span"), { className: "mention-av" });
  av.style.background = colorFor(p.id);
  av.dataset.i = [...p.name.replace(/^[@#!]/, "")][0]?.toUpperCase() ?? "?";
  avatarUrl(p.mxc, 40)?.then((u) => { // the bubble's picture: an <img> filling the circle
    av.replaceChildren(Object.assign(document.createElement("img"), { src: u, alt: "", draggable: false }));
    av.dataset.i = "";
  }, () => {});
  s.append(av);
  return s;
}

function build(el: HTMLElement, text: string, re: RegExp | null, emotes: ReadonlyMap<string, string>, pre: RegExp | null, pills: ReadonlyMap<string, Pill>) {
  const plain = (t: string) => {
    const parts = re ? t.split(re) : [t]; // odd parts are the captured codes
    return parts.flatMap((p, i): (Node | string)[] => (i % 2 ? [emoteEl(p, emotes.get(p)!)] : emojiSplit(p).flatMap((q, j): (Node | string)[] => (j % 2 ? [emojiImg(q)] : q ? [q] : []))));
  };
  const out: (Node | string)[] = [];
  let at = 0;
  for (const [a, b] of mentionRanges(text, pre)) { out.push(...plain(text.slice(at, a)), pillEl(text.slice(a, b), pills.get(text.slice(a, b))!)); at = b; }
  out.push(...plain(text.slice(at)));
  el.replaceChildren(...out, ...(text.endsWith("\n") ? [document.createElement("br")] : [])); // holds the empty last line open
}

type Props = Omit<HTMLAttributes<HTMLDivElement>, "onChange"> & {
  value: string;
  onChange: (text: string, caret: number) => void;
  /** the selection moved: its start, and its end (= start when collapsed) */
  onCaret?: (caret: number, end: number) => void;
  /** code → mxc of the custom emoji to show */
  emotes: ReadonlyMap<string, string>;
  /** "@Name" → the person, shown as a pill wherever that text stands alone */
  pills?: ReadonlyMap<string, Pill>;
  placeholder?: string;
  autoFocus?: boolean;
  inputRef?: RefObject<HTMLDivElement | null>;
};

export function EmoteInput({ value, onChange, onCaret, emotes, pills = NONE, placeholder, autoFocus, inputRef, className = "", onPaste, ...rest }: Props) {
  const own = useRef<HTMLDivElement>(null);
  const el = inputRef ?? own;
  const key = [...emotes].flat().join("\n");
  const re = useMemo(() => emoteRe(emotes.keys()), [key]);
  const pkey = [...pills].map(([k, p]) => `${k}\n${p.id}\n${p.name}\n${p.mxc ?? ""}`).join("\n");
  const pre = useMemo(() => mentionRe(pills.keys()), [pkey]);
  const composing = useRef(false);
  const live = useRef({ re, emotes, pre, pills, onChange, onCaret });
  live.current = { re, emotes, pre, pills, onChange, onCaret };
  const lay = (e: HTMLElement, t: string) => build(e, t, live.current.re, live.current.emotes, live.current.pre, live.current.pills);

  // a typed ":code:" or emoji, not yet an image; an "@Name" with something after it, not yet a pill (one still being
  // typed at the very end waits, or "@Ali" would turn into a pill on the way to "@Alireza"); a pill a keyboard got into
  const rawCode = (e: HTMLElement) => [...e.childNodes].some((n, i, all) => (n instanceof Text && ((!!re && n.data.search(re) >= 0) || emojiSplit(n.data).length > 1
    || mentionRanges(n.data, pre).some(([, b]) => b < n.data.length || i < all.length - 1)))
    || (n instanceof HTMLElement && !!n.dataset.pill && !intact(n)));
  /** Replaces the selection with `s`. */
  function put(s: string) {
    const e = el.current!, t = textOf(e), [a, b] = caretOf(e), next = t.slice(0, a) + s + t.slice(b);
    lay(e, next);
    placeCaret(e, a + s.length);
    live.current.onChange(next, a + s.length);
  }
  /** ⌫ (or Delete) right next to a pill takes the whole pill and nothing else. */
  function dropPill(forward: boolean) {
    const e = el.current!, t = textOf(e), [a, b] = caretOf(e);
    if (a !== b) return false; // a selection: the browser deletes it, pills whole
    const p = mentionRanges(t, live.current.pre).find(([s, end]) => (forward ? s : end) === a);
    if (!p) return false;
    const next = t.slice(0, p[0]) + t.slice(p[1]);
    lay(e, next);
    placeCaret(e, p[0]);
    live.current.onChange(next, p[0]);
    return true;
  }
  /** After the browser's edit: an emptied box drops its leftover <br> (so the placeholder shows), a typed code or emoji becomes its image. */
  function settle() {
    const e = el.current!, t = textOf(e);
    if (!t && e.firstChild) e.replaceChildren();
    else if (rawCode(e)) { const [c] = caretOf(e); lay(e, t); placeCaret(e, c); }
    onChange(t, caretOf(e)[0]);
  }

  // controlled, like a textarea: text set from outside (or an edit the parent turned down) is laid out again, the caret
  // at its end (a caller that wants it elsewhere places it after). A phone keyboard is composing nearly always (the
  // word under the caret), so that only holds off turning a typed code into its image, never text set from outside
  // (a send clearing the box): laying it out anew ends the composition
  useLayoutEffect(() => {
    const e = el.current!, t = textOf(e);
    if (t === value && (composing.current || !rawCode(e))) return;
    composing.current = false;
    const keep = t === value; // only the emoji or pills changed (packs loaded, a name picked): the caret stays
    const [c] = caretOf(e);
    lay(e, value);
    placeCaret(e, keep ? c : value.length);
  });

  useEffect(() => {
    const e = el.current!;
    if (autoFocus) e.focus();
    const before = (ev: InputEvent) => {
      if (ev.inputType === "insertParagraph" || ev.inputType === "insertLineBreak") { ev.preventDefault(); put("\n"); }
      else if (/^delete(Content|Word)(Backward|Forward)$/.test(ev.inputType) && dropPill(ev.inputType.endsWith("Forward"))) ev.preventDefault();
      else if (ev.inputType.startsWith("format") || ev.inputType === "insertFromDrop") ev.preventDefault();
    };
    const sel = () => {
      if (document.activeElement !== e) return;
      const c = caretOf(e);
      lastSel.set(e, c);
      live.current.onCaret?.(c[0], c[1]);
    };
    e.addEventListener("beforeinput", before);
    document.addEventListener("selectionchange", sel);
    return () => { e.removeEventListener("beforeinput", before); document.removeEventListener("selectionchange", sel); };
  }, []);

  /** Copy/cut give the text with ":code:", not the images' HTML. */
  function copy(ev: ClipboardEvent, cut: boolean) {
    const s = getSelection();
    if (!s?.rangeCount) return;
    ev.preventDefault();
    ev.clipboardData.setData("text/plain", textOf(s.getRangeAt(0).cloneContents()));
    if (cut) put("");
  }

  return (
    <div {...rest} ref={el} className={"emote-input " + className} contentEditable suppressContentEditableWarning role="textbox" aria-multiline
      data-placeholder={placeholder} aria-placeholder={placeholder}
      onInput={(ev) => { if (!(ev.nativeEvent as InputEvent).isComposing) settle(); else onChange(textOf(el.current!), caretOf(el.current!)[0]); }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; settle(); }}
      onCopy={(ev) => copy(ev, false)} onCut={(ev) => copy(ev, true)}
      onPaste={(ev) => { onPaste?.(ev); if (ev.defaultPrevented) return; ev.preventDefault(); put(ev.clipboardData.getData("text/plain")); }} />
  );
}
