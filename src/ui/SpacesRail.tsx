import { t } from "../i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { client } from "../matrix.ts";
import { num, railNotch, type Folder } from "../logic.ts";
import { setSpaceLayout, type SpaceLayout } from "../layoutPref.ts";
import { Icon } from "../icons.tsx";
import { Avatar, ContextMenu, RoomAvatar } from "./common.tsx";
import { useSortableTabs } from "./useSortableTabs.ts";
import { cachedProfile, openSettings } from "./Settings.tsx";

type Props = {
  /** false while the tabs are chosen: the column stays drawn, folded to nothing, so switching layouts can slide it in and out */
  shown: boolean;
  spaces: Folder[]; current: string; unread: (id: string) => number;
  onPick: (id: string) => void; onMove: (from: number, to: number) => void;
  onAdd: (first: "space" | "join") => void; onSettings: () => void;
};

/** Slack/Element's column of spaces beside the chat list (wide screens): Home for every chat, then one avatar per top-level
 *  space in the folders' saved order (drag to reorder), with the unread chats' count; create/join and the user's own
 *  avatar (settings) at the bottom. Right-click it to go back to tabs. */
export function SpacesRail({ shown, spaces, current, unread, onPick, onMove, onAdd, onSettings }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const { dragging, barProps } = useSortableTabs(list, spaces.map((s) => s.id), onMove, { axis: "y", fixedFirst: false });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [add, setAdd] = useState<DOMRect | null>(null);
  const me = client.getUserId() ?? "";
  const profile = cachedProfile(me);
  const home = unread("all");

  const badge = (n: number) => n > 0 && <span className="rail-badge">{num(n)}</span>;

  // The edge bends around the picked space and glides to the next one. Measured from the drawn items (their heights follow
  // the text size) by layout, not by what's on screen: a drag's or a drop's slide (transforms) moves the item, and the
  // bend follows once it lands. instant: scrolling or resizing moves it with the item, not after it.
  const nav = useRef<HTMLElement>(null);
  const [geo, setGeo] = useState<{ h: number; item: { y: number; h: number } | null; instant: boolean }>({ h: 0, item: null, instant: true });
  const measure = useCallback((instant: boolean) => {
    const n = nav.current, box = list.current;
    if (!n || !box) return;
    const on = n.querySelector<HTMLElement>(".rail-item.on"), inList = on?.parentElement === box;
    const y = on ? on.offsetTop - (inList ? box.scrollTop : 0) : 0; // offsetParent: the rail (positioned)
    // a space scrolled out of the list's view lets the edge straighten, rather than bulging over Home or the buttons below
    const seen = on && (!inList || (y >= box.offsetTop - 6 && y + on.offsetHeight <= box.offsetTop + box.clientHeight + 6));
    const item = seen ? { y, h: on.offsetHeight } : null, h = n.clientHeight;
    setGeo((g) => g.h === h && g.item?.y === item?.y && g.item?.h === item?.h ? g : { h, item, instant: instant || g.h === 0 });
  }, []);
  const ids = spaces.map((s) => s.id).join("\n");
  useLayoutEffect(() => measure(false), [current, ids, shown, measure]);
  useEffect(() => {
    const n = nav.current, box = list.current;
    if (!n || !box) return;
    const now = () => measure(true);
    const ro = new ResizeObserver(now);
    ro.observe(n); ro.observe(box);
    const home = n.querySelector(".rail-item.home");
    if (home) ro.observe(home); // the text size changes every item's height
    box.addEventListener("scroll", now, { passive: true });
    return () => { ro.disconnect(); box.removeEventListener("scroll", now); };
  }, [measure]);
  const notch = railNotch(76, geo.h, geo.item);
  const d = (p: string) => ({ d: p, style: { d: `path("${p}")` } as CSSProperties });

  return (
    <nav ref={nav} className="spaces-rail" aria-label={t("sidebar.spaces")} inert={!shown} aria-hidden={!shown || undefined} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <svg className={"rail-notch" + (geo.instant ? " instant" : "")} aria-hidden="true" width="76" height={geo.h || 1}>
        <path className="rail-notch-fill" {...d(notch.fill)} />
        <path className="rail-notch-line" {...d(notch.line)} />
      </svg>
      <button className={"rail-item home" + (current === "home" ? " on" : "")} aria-current={current === "home" || undefined} title={t("sidebar.homeHint")} onClick={() => onPick("home")}>
        <span className="rail-ava"><Icon name="home" size={22} />{badge(home)}</span>
        <span className="rail-label">{t("sidebar.home")}</span>
      </button>
      <hr />
      <div className={"rail-spaces" + (dragging ? " sorting" : "")} ref={list} {...barProps}>
        {spaces.map((s) => {
          const room = client.getRoom(s.id);
          return (
            <button key={s.id} data-id={s.id} className={"rail-item" + (s.id === current ? " on" : "") + (s.id === dragging ? " dragging" : "")}
              aria-current={s.id === current || undefined} title={s.label} onClick={() => onPick(s.id)}>
              <span className="rail-ava">{room ? <RoomAvatar room={room} size={46} /> : <Avatar name={s.label} id={s.id} size={46} />}{badge(unread(s.id))}</span>
              <span className="rail-label">{s.label}</span>
            </button>
          );
        })}
      </div>
      <div className="rail-foot">
        <button className="rail-item tool" title={t("sidebar.showAsTabs")} aria-label={t("sidebar.showAsTabs")} onClick={() => setSpaceLayout("tabs")}>
          <span className="rail-ava"><Icon name="list" size={20} /></span>
        </button>
        <button className="rail-item add" title={t("sidebar.addSpace")} aria-label={t("sidebar.addSpace")} onClick={(e) => setAdd(e.currentTarget.getBoundingClientRect())}>
          <span className="rail-ava"><Icon name="plus" size={22} /></span>
        </button>
        <button className="rail-item me" title={t("settings.title")} aria-label={t("settings.title")} onClick={onSettings}>
          <Avatar mxc={profile.avatar_url} name={profile.displayname || me} id={me} size={38} />
        </button>
      </div>
      {add && (
        <ContextMenu x={add.right} y={add.top} anchor={add} target=".spaces-rail .add" onClose={() => setAdd(null)}>
          <button role="menuitem" onClick={() => { setAdd(null); onAdd("space"); }}><Icon name="space" size={18} /> {t("new.space")}</button>
          <button role="menuitem" onClick={() => { setAdd(null); onAdd("join"); }}><Icon name="link" size={18} /> {t("new.join")}</button>
        </ContextMenu>
      )}
      {menu && <LayoutMenu {...menu} now="rail" target=".spaces-rail" onClose={() => setMenu(null)} />}
    </nav>
  );
}

/** Right-click on the spaces sidebar or the folder tabs (wide screens): switch between the two, or open the setting. */
export function LayoutMenu({ x, y, now, target, onClose }: { x: number; y: number; now: SpaceLayout; target: string; onClose: () => void }) {
  return (
    <ContextMenu x={x} y={y} target={target} onClose={onClose}>
      <button role="menuitem" onClick={() => { onClose(); setSpaceLayout(now === "rail" ? "tabs" : "rail"); }}>
        <Icon name={now === "rail" ? "list" : "space"} size={18} /> {t(now === "rail" ? "sidebar.showAsTabs" : "sidebar.showAsRail")}
      </button>
      <button role="menuitem" onClick={() => { onClose(); openSettings("chats"); }}><Icon name="gear" size={18} /> {t("sidebar.layoutSettings")}</button>
    </ContextMenu>
  );
}
