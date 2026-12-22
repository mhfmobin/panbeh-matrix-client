import { lang, t } from "../i18n.ts";
import { useSlider } from "./useSlider.ts";
import { useLongPress } from "./useLongPress.ts";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject, type UIEvent } from "react";
import { ClientEvent, RoomStateEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
// fetched as files, not bundled as JS: separate chunks, loaded the first time the panel opens
import enUrl from "emojibase-data/en/compact.json?url";
import faUrl from "cldr-annotations-modern/annotations/fa/annotations.json?url";
import { client, emotesFor, favStickers, isFavSticker, mediaUrl, savedGifs, stickerRef, tintFor, toggleFavSticker, toggleGif, type Emote } from "../matrix.ts";
import { usePromise, useTick } from "../hooks.ts";
import { emoteRe, isDarkMono, justifyRows, led, normalize, stripTone, withSticker, type Gif, type StickerRef } from "../logic.ts";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { ContextMenu, errText, formattedPlain, previewText } from "./common.tsx";
import { openSettings } from "./Settings.tsx";
import { Icon } from "../icons.tsx";
import { emojiUrl, keep, prefetch, watch } from "../jsx/jsx-runtime.ts";

/** `tones`: the 5 skin-tone versions, light to dark. */
type Emoji = { u: string; name: string; search: string; custom?: Emote; tones?: string[] };
type Raw = { unicode: string; label: string; tags?: string[]; group?: number; order?: number; skins?: Raw[] };

// emojibase group ids; 2 = skin-tone/hair components
const GROUPS: [number, string, string][] = [
  [0, "😀", t("emoji.smileys")], [1, "👋", t("emoji.people")], [3, "🐱", t("emoji.nature")], [4, "🍔", t("emoji.food")],
  [5, "✈️", t("emoji.travel")], [6, "⚽", t("emoji.activities")], [7, "💡", t("emoji.objects")], [8, "❤️", t("emoji.symbols")], [9, "🏳️", t("emoji.flags")],
];

const IRAN = "🇮🇷", ISRAEL = "🇮🇱";
/** The 5 uniform tones of an emoji's `skins` (its data has no `tone` numbers): the first entry per modifier whose modifiers all match, so
 *  a handshake of two different tones is skipped. Not exactly 5 = no tones. */
function tonesOf(skins?: Raw[]) {
  const by = new Map<string, string>();
  for (const { unicode: u } of skins ?? []) {
    const m = u.match(/[\u{1F3FB}-\u{1F3FF}]/gu);
    if (m && m.every((x) => x === m[0]) && !by.has(m[0])) by.set(m[0], u);
  }
  return by.size === 5 ? [...by.keys()].sort().map((k) => by.get(k)!) : undefined;
}
const strip = (s: string) => s.replace(/️/g, ""); // CLDR keys drop the emoji variation selector
let data: Promise<Map<number, Emoji[]>> | null = null;

function loadEmoji() {
  data ??= Promise.all([fetch(enUrl).then((r) => r.json()), (lang === "fa" ? fetch(faUrl).then((r) => r.json()) : { annotations: { annotations: {} } })]).then(([en, fa]: [Raw[], any]) => {
    const names = new Map<string, { default?: string[]; tts?: string[] }>();
    for (const [k, v] of Object.entries(fa.annotations.annotations)) names.set(strip(k), v as never);
    const groups = new Map<number, Emoji[]>();
    for (const e of en.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      if (e.group == null || e.group === 2 || e.unicode === ISRAEL) continue; // no group = bare regional indicators
      const f = names.get(strip(e.unicode));
      const name = f?.tts?.[0] ?? e.label;
      if (!groups.has(e.group)) groups.set(e.group, []);
      groups.get(e.group)!.push({ u: e.unicode, name, search: normalize([name, ...(f?.default ?? []), e.label, ...(e.tags ?? [])].join(" ")), tones: tonesOf(e.skins) });
    }
    const flags = groups.get(9) ?? [], ir = flags.findIndex((e) => e.u === IRAN);
    if (ir > 0) flags.unshift(...flags.splice(ir, 1));
    return groups;
  });
  data.catch(() => { data = null; }); // retry next time the panel opens
  return data;
}

const RECENT = "panbeh.recentEmoji";
function recent(): string[] {
  try { const x = JSON.parse(localStorage.getItem(RECENT) ?? "[]"); return Array.isArray(x) ? x : []; } catch { return []; }
}
function remember(u: string) {
  try { localStorage.setItem(RECENT, JSON.stringify([u, ...recent().filter((x) => x !== u)].slice(0, 24))); } catch { /* storage blocked */ }
}

const TONE = "panbeh.emojiTone"; // 0 = none, 1–5 = light to dark; one for every emoji panel
function savedTone() {
  try { return Math.min(5, Math.max(0, Math.trunc(Number(localStorage.getItem(TONE))) || 0)); } catch { return 0; }
}

/** `custom`: a custom emoji was picked; `e` is then its ":code:". `room`: whose packs are offered besides mine. */
/** `onBackspace`: a ⌫ beside the tabs, for the composer. */
type Props = { onEmoji: (e: string, custom?: Emote) => void; onClose: () => void; room?: Room; onBackspace?: () => void;
  gifs?: { onPick: (g: Gif) => void }; stickers?: { onPick: (s: StickerRef) => void }; onTab?: (t: "emoji" | "sticker" | "gif") => void;
  /** the tab it opens on (the image editor's Sticker tool opens on stickers) */
  start?: "emoji" | "sticker" | "gif" };

/** Emoji (+ optional stickers and saved gifs) popover; closes on outside click / Esc. Picking doesn't close it. */
/** docked: in the keyboard's place (Composer) — no backdrop, the chat stays scrollable and the composer closes it. */
export function EmojiPanel({ onEmoji, onClose, room, gifs, stickers, onBackspace, closing, docked, onTab, start }: Props & { closing?: boolean; docked?: boolean }) {
  const [tab, setTabState] = useState<"emoji" | "sticker" | "gif">(() => (start === "sticker" && stickers ? "sticker" : start === "gif" && gifs ? "gif" : "emoji"));
  const pill = useSlider<HTMLDivElement>();
  // the floating tabs make way while scrolling down the grid, and come back on the way up (Telegram's)
  const [away, setAway] = useState(false);
  const lastTop = useRef(0);
  const setTab = (t: typeof tab) => { setTabState(t); onTab?.(t); setAway(false); lastTop.current = 0; };
  const onScroll = (e: UIEvent) => {
    const top = (e.target as HTMLElement).scrollTop, dy = top - lastTop.current;
    if ((e.target as HTMLElement).matches(".emoji-cats")) return; // sideways
    lastTop.current = top;
    if (top < 20 || dy < -4) setAway(false);
    else if (dy > 4) setAway(true);
  };
  const tabs = !!(gifs || stickers), bksp = !!onBackspace && tab === "emoji", gear = tab === "sticker" && !!stickers && !!onBackspace; // ⚙ is the composer's: the image editor has no room for Settings behind it
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <>
      {!docked && <div className="menu-backdrop" onClick={onClose} />}
      <div className={"emoji-panel" + (closing ? " closing" : "") + (tabs || bksp ? " floating" : "")} role="dialog" aria-label={t("emoji.emoji")} onScrollCapture={onScroll}>
        {tab === "sticker" && stickers ? <StickerGrid room={room} {...stickers} />
          : tab === "gif" && gifs ? <GifGrid {...gifs} />
          : <EmojiGrid room={room} onPick={(e) => { remember(e.u); if (e.custom) onEmoji(e.name, e.custom); else onEmoji(e.u); }} />}
        {(tabs || bksp) && (
          <div className={"emoji-float" + (away ? " away" : "")}>
            {tabs && (
              <div className="segmented" data-pill ref={pill} role="tablist">
                <button role="tab" aria-selected={tab === "emoji"} className={tab === "emoji" ? "on" : ""} onClick={() => setTab("emoji")}>{t("emoji.emoji")}</button>
                {gifs && <button role="tab" aria-selected={tab === "gif"} className={tab === "gif" ? "on" : ""} onClick={() => setTab("gif")}>{t("emoji.gif")}</button>}
                {stickers && <button role="tab" aria-selected={tab === "sticker"} className={tab === "sticker" ? "on" : ""} onClick={() => setTab("sticker")}>{t("emoji.sticker")}</button>}
              </div>
            )}
            {gear && <button className="emoji-bksp" aria-label={t("emoji.manage")} title={t("emoji.manage")} onMouseDown={(e) => e.preventDefault()} onClick={() => { onClose(); openSettings("emoji"); }}><Icon name="gear" size={22} /></button>}
            {bksp && <button className="emoji-bksp" aria-label={t("common.backspace")} title={t("common.backspace")} onMouseDown={(e) => e.preventDefault()} onClick={onBackspace}><Icon name="backspace" size={22} /></button>}
          </div>
        )}
      </div>
    </>
  );
}

/** The `section[data-lazy]`s of `root` that have come within a screen of the view: their pictures mount only then. */
function useNear(root: RefObject<HTMLElement | null>, deps: unknown[]) {
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const near = new IntersectionObserver((es) => {
      const add = es.filter((e) => e.isIntersecting).map((e) => { near.unobserve(e.target); return (e.target as HTMLElement).dataset.cat!; });
      if (add.length) setSeen((s) => (add.every((k) => s.has(k)) ? s : new Set([...s, ...add])));
    }, { root: root.current, rootMargin: "100% 0px" });
    root.current?.querySelectorAll("section[data-lazy]").forEach((el) => near.observe(el));
    return () => near.disconnect();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return seen;
}

const CELL = 44, TITLE = 30; // the grid's cell (px) and a section title's height, for the heights of sections not drawn yet

function EmojiGrid({ room, onPick }: { room?: Room; onPick: (e: Emoji) => void }) {
  useTick(client, [ClientEvent.AccountData, RoomStateEvent.Events]);
  const groups = usePromise(useMemo(loadEmoji, []));
  const [rec] = useState(recent);
  const [tone, setTone] = useState(savedTone);
  const [menu, setMenu] = useState<{ e: Emoji; left: number; top: number } | null>(null); // the tone picker, over an emoji
  const [group, setGroup] = useState<number | string | null>(null); // null: the first section
  const [q, setQ] = useState("");
  const [cols, setCols] = useState(8);
  const all = useMemo(() => [...(groups?.values() ?? [])].flat(), [groups]);
  const byU = useMemo(() => new Map(all.map((e) => [e.u, e])), [all]);
  const custom = new Map<string, Emoji[]>(); // pack key → its emoji
  for (const e of emotesFor(room, "emoticon")) {
    if (!custom.has(e.pack.key)) custom.set(e.pack.key, []);
    custom.get(e.pack.key)!.push({ u: e.pack.key + ":" + e.code, name: `:${e.code}:`, search: normalize(e.code), custom: e });
  }
  const customByU = new Map([...custom.values()].flat().map((e) => [e.u, e]));
  const term = normalize(q.trim());
  const found = !groups || !term ? [] : [...[...custom.values()].flat(), ...all].filter((e) => e.search.includes(term)).slice(0, 240);
  // Recent, my custom packs, then the 9 groups: one scroll. lazy: drawn only near the view
  const recList = rec.flatMap((u) => { // the stored glyph, toned or not; a custom one's u is "pack:code" (unicode never has a ":"), one whose pack is gone drops out
    const b = byU.get(u) ?? byU.get(stripTone(u));
    return customByU.get(u) ?? (b ? { ...b, u, tones: undefined } : u.includes(":") ? [] : { u, name: u, search: "" });
  });
  const sections: { key: number | string; title: string; list: Emoji[]; lazy: boolean }[] = !groups ? [] : [
    ...(recList.length ? [{ key: -1, title: t("emoji.recent"), list: recList, lazy: true }] : []),
    ...[...custom.entries()].map(([key, list]) => ({ key, title: list[0].custom!.pack.name, list, lazy: true })),
    ...GROUPS.map(([key, , title]) => ({ key, title, list: groups.get(key) ?? [], lazy: key !== GROUPS[0][0] })), // the first group is drawn at once; the others when near
  ];
  const first = sections[0]?.key, cur = group ?? first;
  const packCats = [...custom.values()].map(([e]) => {
    const p = e.custom!.pack;
    return [p.key, <EmoteImg key={p.key} url={p.avatar ?? e.custom!.img.url} alt="" />, p.name] as const;
  });
  const nav = useRef<HTMLElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const lock = useRef(0); // a tapped category's scroll is on its way: the observer keeps quiet till then
  const goTo = useRef<number | string | null>(null);
  /** Fades the bar's edges where there's more to scroll to; RTL's scrollLeft runs negative. */
  const edges = () => {
    const n = nav.current;
    if (!n) return;
    const x = Math.abs(n.scrollLeft);
    n.toggleAttribute("data-start", x > 1);
    n.toggleAttribute("data-end", x + n.clientWidth < n.scrollWidth - 1);
  };
  useLayoutEffect(edges, [packCats.length, rec.length]);
  useLayoutEffect(() => {
    const g = grid.current!;
    const ro = new ResizeObserver(() => setCols(Math.max(1, Math.floor(g.clientWidth / CELL))));
    ro.observe(g);
    return () => ro.disconnect();
  }, []);
  // the bar alone: scrollIntoView would scroll the chat too, pulling the composer up while the docked panel still
  // waits off screen under the keyboard
  useEffect(() => {
    const n = nav.current, b = n?.querySelector(".on");
    if (!n || !b) return;
    const r = b.getBoundingClientRect(), s = n.getBoundingClientRect();
    n.scrollLeft += Math.min(0, r.left - s.left) + Math.max(0, r.right - s.right);
  }, [cur]);
  const keys = sections.map((s) => s.key).join("|");
  const seen = useNear(grid, [keys, term]); // custom pictures load once their section is within a screen of the view
  useEffect(() => {
    const root = grid.current!, els = [...root.querySelectorAll<HTMLElement>("section[data-cat]")];
    if (!els.length) return;
    // the category row follows the topmost section in view
    const vis = new Set<Element>();
    const top = new IntersectionObserver((es) => {
      for (const e of es) e.isIntersecting ? vis.add(e.target) : vis.delete(e.target);
      const el = els.find((x) => vis.has(x));
      if (el && performance.now() > lock.current) setGroup(sections.find((s) => String(s.key) === el.dataset.cat)!.key);
    }, { root, rootMargin: "-2px 0px 0px 0px" });
    for (const el of els) top.observe(el);
    return () => top.disconnect();
  }, [keys, term]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Scrolls the grid (never the page) so the section's title sits at its top. */
  const scrollTo = (g: number | string) => {
    const el = grid.current?.querySelector<HTMLElement>(`section[data-cat="${CSS.escape(String(g))}"]`);
    if (!el) return;
    lock.current = performance.now() + 500;
    grid.current!.scrollTop = el.offsetTop;
  };
  useLayoutEffect(() => { // entering or leaving a search starts at the top, unless a category tapped during it is waiting
    if (!term && goTo.current != null) { scrollTo(goTo.current); goTo.current = null; }
    else if (grid.current) grid.current.scrollTop = 0;
  }, [term, groups]); // eslint-disable-line react-hooks/exhaustive-deps
  const cat = ([g, icon, label]: readonly [number | string, ReactNode, string]) => {
    const on = !term && g === cur;
    return <button key={g} role="tab" aria-selected={on} className={on ? "on" : ""} title={label} aria-label={label}
      onClick={() => { setGroup(g); if (term) { goTo.current = g; setQ(""); } else scrollTo(g); }}>{icon}</button>;
  };
  const pick = (e: Emoji, u: string) => { if (!e.custom) keep(emojiUrl(u)); onPick({ ...e, u }); };
  const menuAt = (e: Emoji, r: DOMRect) => {
    const p = grid.current!.parentElement!.getBoundingClientRect(), w = 6 * 40 + 12; // the picker's width
    setMenu({ e, left: Math.max(4, Math.min(p.width - w - 4, r.left + r.width / 2 - p.left - w / 2)), top: r.top - p.top });
  };
  // the cells' handlers never change, so a re-render of the grid (a tick, a category change) leaves the cells alone
  const latest = useRef({ pick, menuAt });
  latest.current = { pick, menuAt };
  const on = useMemo(() => ({ pick: (e: Emoji, u: string) => latest.current.pick(e, u), menu: (e: Emoji, r: DOMRect) => latest.current.menuAt(e, r) }), []);
  const rows = (n: number) => Math.ceil(n / cols) * CELL;
  return (
    <>
      {/* a mouse wheel's vertical turn scrolls the bar sideways, toward its end */}
      <nav className="emoji-cats" role="tablist" ref={nav} onScroll={edges}
        onWheel={(e) => { if (!e.deltaX) nav.current?.scrollBy({ left: getComputedStyle(nav.current).direction === "rtl" ? -e.deltaY : e.deltaY }); }}>
        {recList.length > 0 && cat([-1, "🕘", t("emoji.recent")])}
        {packCats.map(cat)}
        <div className="emoji-groups">{GROUPS.map(cat)}</div>
      </nav>
      <input className="emoji-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("emoji.search")} aria-label={t("emoji.search")} />
      {menu && <TonePicker {...menu} tone={tone} onClose={() => setMenu(null)} onPick={(i) => {
        setTone(i);
        try { localStorage.setItem(TONE, String(i)); } catch { /* storage blocked */ }
        pick(menu.e, i ? menu.e.tones![i - 1] : menu.e.u);
        setMenu(null);
      }} />}
      <div className="emoji-grid" ref={grid}>
        {!groups ? <span className="spinner" />
          : term ? (found.length ? <div className="emoji-sec"><Cells list={found} tone={tone} on={on} /></div> : <p className="muted">{t("emoji.none")}</p>)
          : sections.map((s) => (
            <section key={s.key} data-cat={s.key} data-lazy={s.lazy ? "" : undefined}
              style={s.lazy ? undefined : { containIntrinsicSize: `auto ${TITLE + rows(s.list.length)}px` }}>
              <h4>{s.title}</h4>
              <div className="emoji-sec" style={s.lazy && !seen.has(String(s.key)) ? { height: rows(s.list.length) } : undefined}>
                {(!s.lazy || seen.has(String(s.key))) && <Cells list={s.list} tone={tone} on={on} />}
              </div>
            </section>
          ))}
      </div>
    </>
  );
}

const sameCells = (a: { list: Emoji[]; tone: number }, b: typeof a) =>
  a.tone === b.tone && a.list.length === b.list.length && a.list.every((e, i) => e.u === b.list[i].u && e.custom?.img.url === b.list[i].custom?.img.url);
/** A section's cells. Memoized by content: the lists are rebuilt on every render of the grid. */
const Cells = memo(function Cells({ list, tone, on }: { list: Emoji[]; tone: number; on: { pick: (e: Emoji, u: string) => void; menu: (e: Emoji, r: DOMRect) => void } }) {
  return <>{list.map((e) => <EmojiBtn key={e.u} e={e} glyph={tone && e.tones ? e.tones[tone - 1] : e.u} onPick={on.pick} onMenu={e.tones ? (r) => on.menu(e, r) : undefined} />)}</>;
}, (a, b) => sameCells(a, b) && a.on === b.on);

/** A picker's emoji: the app's own 96px picture straight away (no internet needed; drawn at 36px, ~95 screen pixels on a
 *  phone), the 160px one once it's on the device (the Emojis pack, or kept one by one). */
const Glyph = ({ u }: { u: string }) => <img decoding="async" className="emoji" src={emojiUrl(u, true)} alt={u} draggable={false} ref={watch} />;

/** One emoji cell. mousedown's default would move focus off the composer: keep its caret where the emoji goes. */
function EmojiBtn({ e, glyph, onPick, onMenu }: { e: Emoji; glyph: string; onPick: (e: Emoji, u: string) => void; onMenu?: (r: DOMRect) => void }) {
  const el = useRef<HTMLButtonElement>(null);
  const lp = useLongPress(onMenu && (() => onMenu(el.current!.getBoundingClientRect())));
  if (e.tones) for (const u of e.tones) prefetch(u); // its skin tones' sharp pictures too, kept in the background
  return <button ref={el} title={e.name} aria-label={e.name} onMouseDown={(ev) => ev.preventDefault()} onClick={lp.click(() => onPick(e, glyph))} {...lp.handlers}>
    {e.custom ? <EmoteImg url={e.custom.img.url} alt={e.name} /> : <Glyph u={glyph} />}</button>;
}

/** Six choices (the plain emoji and its 5 tones) in a frosted bubble above the emoji; a tap outside or Esc closes it, not the panel. */
function TonePicker({ e, left, top, tone, onPick, onClose }: { e: Emoji; left: number; top: number; tone: number; onPick: (i: number) => void; onClose: () => void }) {
  useEffect(() => {
    const k = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); onClose(); } };
    addEventListener("keydown", k, true);
    return () => removeEventListener("keydown", k, true);
  }, [onClose]);
  return (
    <>
      <div className="tone-away" onPointerDown={onClose} onContextMenu={(ev) => { ev.preventDefault(); onClose(); }} />
      <div className="tone-picker" role="group" aria-label={t("emoji.tone")} style={{ left, top }}>
        {[e.u, ...e.tones!].map((u, i) => (
          <button key={i} className={i === tone ? "on" : ""} aria-pressed={i === tone} onMouseDown={(ev) => ev.preventDefault()} onClick={() => onPick(i)}><Glyph u={u} /></button>
        ))}
      </div>
    </>
  );
}

const looks = new Map<string, Promise<boolean>>(); // mxc → isDarkMono, read once
// the same promise each time, so usePromise knows it's settled and a remount shows the emoji at once
const YES = Promise.resolve(true), NO = Promise.resolve(false);

/** Whether a custom emoji (`src`: its blob URL) takes the text color: its pack's say, else how it looks (an animated one's first frame). */
export function tinted(mxc: string, src: string): Promise<boolean> {
  const t = tintFor(mxc);
  if (t !== "auto") return t === "always" ? YES : NO;
  let p = looks.get(mxc);
  if (!p) {
    p = fetch(src).then((r) => r.blob()).then((b) => createImageBitmap(b)).then((bmp) => {
      const k = Math.min(1, 64 / Math.max(bmp.width, bmp.height)); // enough pixels to judge
      const cv = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
      const g = cv.getContext("2d")!;
      g.drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close();
      return isDarkMono(g.getImageData(0, 0, cv.width, cv.height).data);
    }).catch(() => false);
    looks.set(mxc, p);
  }
  return p;
}

/** A custom emoji or sticker: the whole file, not a server thumbnail, so animated ones play. `sticker`: never tinted. */
export function EmoteImg({ url, alt, className = "emote", sticker }: { url: string; alt: string; className?: string; sticker?: boolean }) {
  // null: no file to be had (a bad mxc, a refusal), so the :code: shows instead of a shimmer that never ends
  const src = usePromise(useMemo(() => mediaUrl({ url }, undefined, undefined, undefined, true)?.catch(() => null) ?? Promise.resolve(null), [url]));
  const tint = usePromise(src ? (sticker ? NO : tinted(url, src)) : null);
  if (src === null) return <>{alt}</>;
  // held back until the tint is known, so a black emoji doesn't flash before it turns white
  return src && tint !== undefined
    ? <img decoding="async" className={className + (tint ? " tint" : "")} style={tint ? { "--src": `url("${src}")` } as never : undefined} src={src} alt={alt} title={alt || undefined} draggable={false} />
    : <span className={className + " shimmer"} />;
}

/** Text with its ":code:"s for `emotes` (code → mxc) shown as the emoji. */
export function EmoteText({ text, emotes }: { text: string; emotes?: ReadonlyMap<string, string> }) {
  const re = emotes?.size ? emoteRe(emotes.keys()) : null;
  if (!re) return <>{text}</>;
  return <>{text.split(re).map((p, i) => (i % 2 ? <EmoteImg key={i} url={emotes!.get(p)!} alt={`:${p}:`} /> : p))}</>;
}

/** previewText with the message's custom emoji as images (reply quotes, the composer's reply bar, pins). */
export function PreviewText({ ev }: { ev: MatrixEvent }) {
  return <EmoteText text={led(previewText(ev))} emotes={formattedPlain(ev.getContent())?.emotes} />;
}

/** A reaction's key: a custom emoji's is its mxc, named by com.beeper.reaction.shortcode on the reaction `ev`. */
export function ReactionKey({ k, ev }: { k: string; ev?: MatrixEvent }) {
  if (!k.startsWith("mxc://")) return <>{k}</>;
  return <EmoteImg url={k} alt={String(ev?.getContent()["com.beeper.reaction.shortcode"] ?? "")} />;
}

const RECENT_STICKERS = "panbeh.recentStickers";
function recentStickers(): StickerRef[] {
  try { const x = JSON.parse(localStorage.getItem(RECENT_STICKERS) ?? "[]"); return Array.isArray(x) ? x : []; } catch { return []; }
}

function StickerGrid({ room, onPick }: { room?: Room; onPick: (s: StickerRef) => void }) {
  useTick(client, [ClientEvent.AccountData, RoomStateEvent.Events]);
  const [rec] = useState(recentStickers);
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState<{ s: StickerRef; x: number; y: number } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const emotes = emotesFor(room, "sticker");
  const favs = favStickers();
  const codes = new Map(emotes.map((e) => [e.img.url, e.code]));
  const packs = new Map<string, { key: string; title: string; list: StickerRef[] }>(); // emotes come grouped by pack
  for (const e of emotes) { if (!packs.has(e.pack.key)) packs.set(e.pack.key, { key: e.pack.key, title: e.pack.name, list: [] }); packs.get(e.pack.key)!.list.push(stickerRef(e)); }
  const sections: { key: string; title: string; list: StickerRef[] }[] = [
    ...(favs.length ? [{ key: "fav", title: t("emoji.favorites"), list: favs }] : []),
    ...(rec.length ? [{ key: "recent", title: t("emoji.recentStickers"), list: rec }] : []),
    ...packs.values(),
  ];
  const term = normalize(q.trim());
  const found = term ? [...new Map(sections.flatMap((s) => s.list).map((x) => [x.url, x])).values()].filter((x) => normalize(x.body + " " + (codes.get(x.url) ?? "")).includes(term)) : [];
  const seen = useNear(grid, [sections.map((s) => s.key).join("|"), term]);
  useLayoutEffect(() => { if (grid.current) grid.current.scrollTop = 0; }, [term]);
  const pick = (s: StickerRef) => {
    try { localStorage.setItem(RECENT_STICKERS, JSON.stringify(withSticker(recentStickers(), s, 20))); } catch { /* storage blocked */ }
    onPick(s);
  };
  const btn = (s: StickerRef, i: number) => <StickerBtn key={s.url + i} s={s} onPick={pick} onMenu={(x, y) => setMenu({ s, x, y })} />;
  return (
    <>
      <input className="emoji-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("emoji.searchStickers")} aria-label={t("emoji.searchStickers")} />
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} target=".sticker-btn" onClose={() => setMenu(null)}>
          <button role="menuitem" onClick={() => { pick(menu.s); setMenu(null); }}><Icon name="send" /> {t("composer.send")}</button>
          <button role="menuitem" onClick={() => { toggleFavSticker(menu.s).catch((e) => alertDialog(errText(e))); setMenu(null); }}>
            <Icon name="star" /> {isFavSticker(menu.s.url) ? t("emoji.unfav") : t("emoji.fav")}</button>
        </ContextMenu>
      )}
      <div className="emoji-grid sticker-grid" ref={grid}>
        {term ? (found.length ? <div className="emoji-sec">{found.map(btn)}</div> : <p className="muted">{t("emoji.noneStickers")}</p>)
          : !sections.length ? <p className="muted">{t("emoji.noStickers")}</p>
          : sections.map((s) => (
            <section key={s.key} data-cat={s.key} data-lazy="">
              <h4>{s.title}</h4>
              <div className="emoji-sec" style={seen.has(s.key) ? undefined : { aspectRatio: `5 / ${Math.ceil(s.list.length / 5)}` }}>
                {seen.has(s.key) && s.list.map(btn)}
              </div>
            </section>
          ))}
      </div>
    </>
  );
}

/** One sticker: a tap sends, a long-press or right-click opens the menu. */
function StickerBtn({ s, onPick, onMenu }: { s: StickerRef; onPick: (s: StickerRef) => void; onMenu: (x: number, y: number) => void }) {
  const lp = useLongPress(onMenu);
  return <button className="sticker-btn" title={s.body} aria-label={s.body} onMouseDown={(e) => e.preventDefault()} onClick={lp.click(() => onPick(s))} {...lp.handlers}>
    <EmoteImg url={s.url} alt="" className="" sticker /></button>;
}

// ---------- saved gifs (account data, see matrix.ts) ----------

const aspect = (g: Gif) => { const w = g.info?.w as number, h = g.info?.h as number; return w > 0 && h > 0 ? w / h : 1; };

function GifGrid({ onPick }: { onPick: (g: Gif) => void }) {
  useTick(client, [ClientEvent.AccountData]);
  const gifs = savedGifs();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el); setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [gifs.length > 0]);
  if (!gifs.length) return <p className="muted">{t("emoji.noGifs")}</p>;
  const remove = (g: Gif) => confirmDialog(t("emoji.removeGif"), { danger: true }).then((y) => { if (y) void toggleGif(g); });
  // rows of exact-size tiles, edge to edge; nothing until the width is measured (justifyRows needs width > 0)
  const rows = width > 0 ? justifyRows(gifs.map((g) => ({ w: g.info?.w as number | undefined, h: g.info?.h as number | undefined })), width, 120, 3) : [];
  return (
    <div className="gif-grid gif-rows" ref={ref}>
      {rows.map((r) => (
        <div key={r.start} className="gif-row" style={{ height: r.height }}>
          {gifs.slice(r.start, r.end).map((g) => (
            <button key={g.url ?? g.file?.url} style={{ width: r.height * (aspect(g)) }} aria-label={t("emoji.gif")} onClick={() => onPick(g)}
              onContextMenu={(e) => { e.preventDefault(); void remove(g); }}><GifView c={g} /></button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** A gif in a message or the gif tab: plays by itself, looped and muted. `onSize`: its real pixel size, once known. */
export function GifView({ c, onSize }: { c: Gif; onSize?: (w: number, h: number) => void }) {
  const src = usePromise(mediaUrl(c as never)); // file carries the full IEncryptedFile; Gif only names its url
  if (!src) return <span className="shimmer" />;
  return c.msgtype === "m.image"
    ? <img decoding="async" src={src} alt="" draggable={false} onLoad={(e) => onSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />
    : <video src={src} autoPlay loop muted playsInline disablePictureInPicture onLoadedMetadata={(e) => onSize?.(e.currentTarget.videoWidth, e.currentTarget.videoHeight)} />;
}
