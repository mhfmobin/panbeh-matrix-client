import { t } from "../i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { client } from "../matrix.ts";
import { notchSpan, num, railNotch, springStep, type Folder } from "../logic.ts";
import { reducedMotion } from "./useDismiss.ts";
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

  // The edge bends around the picked space. Each frame it reads where the space is drawn (so it rides along with a drag,
  // a drop's slide, scrolling and resizing) and its two ends chase that on springs: the end in the direction of travel
  // leads and the other trails, so the tab stretches toward the new space and settles round. Only runs while moving.
  const nav = useRef<HTMLElement>(null), svg = useRef<SVGSVGElement>(null);
  const kick = useRailNotch(nav, list, svg, !!dragging);
  useLayoutEffect(kick, [current, spaces.map((s) => s.id).join("\n"), shown, kick]);

  return (
    <nav ref={nav} className="spaces-rail" aria-label={t("sidebar.spaces")} inert={!shown} aria-hidden={!shown || undefined} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <svg ref={svg} className="rail-notch" aria-hidden="true" width="76" height="0">
        <path className="rail-notch-fill" />
        <path className="rail-notch-line" />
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

const W = 76, LEAD = [560, 38], TRAIL = [380, 34], OPEN = [420, 34], STEP = 1 / 240;

/** The bend's motion. Returns kick(): call it whenever the picked space, the list or the layout may have moved; it tracks
 *  the space for a moment (a drop's slide) and animates there. Scrolling and resizing move it at once, no spring. */
function useRailNotch(nav: RefObject<HTMLElement | null>, list: RefObject<HTMLElement | null>, svg: RefObject<SVGSVGElement | null>, dragging: boolean) {
  const m = useRef({ top: 0, bot: 0, k: 0, vt: 0, vb: 0, vk: 0, h: 0, ready: false, until: 0, snap: false, raf: 0, last: 0, drag: false });

  const target = useCallback(() => {
    const n = nav.current, box = list.current;
    if (!n || !box) return null;
    const nr = n.getBoundingClientRect(), on = n.querySelector<HTMLElement>(".rail-item.on");
    if (!on) return { h: n.clientHeight, top: m.current.top, bot: m.current.bot, k: 0 };
    // from the picture and the name themselves: the button's own box has uneven room (padding, the name's line box)
    const pic = (on.querySelector(".rail-ava") ?? on).getBoundingClientRect(), name = (on.querySelector(".rail-label") ?? on).getBoundingClientRect();
    let [top, bot] = notchSpan(pic.top - nr.top, Math.max(pic.bottom, name.bottom) - nr.top);
    if (on.parentElement === box) { // scrolled partly under Home or the buttons below: the tab tucks in with it
      const lr = box.getBoundingClientRect(), lo = lr.top - nr.top, hi = lr.bottom - nr.top;
      top = Math.max(top, lo); bot = Math.min(bot, hi);
    }
    return bot - top < 24 ? { h: n.clientHeight, top: m.current.top, bot: m.current.bot, k: 0 } : { h: n.clientHeight, top, bot, k: 1 };
  }, [nav, list]);

  const draw = useCallback(() => {
    const s = svg.current, st = m.current;
    if (!s) return;
    const p = railNotch(W, st.h, st.top, st.bot, st.k);
    s.setAttribute("height", String(st.h));
    s.children[0].setAttribute("d", p.fill);
    s.children[1].setAttribute("d", p.line);
  }, [svg]);

  const frame = useCallback((now: number) => {
    const st = m.current, t = target();
    st.raf = 0;
    if (!t) return;
    const instant = !st.ready || st.snap || reducedMotion();
    st.h = t.h;
    if (instant) {
      Object.assign(st, { top: t.top, bot: t.bot, k: t.k, vt: 0, vb: 0, vk: 0, ready: true, snap: false, last: now });
    } else {
      const down = t.top + t.bot > st.top + st.bot, [kt, ct] = down ? TRAIL : LEAD, [kb, cb] = down ? LEAD : TRAIL;
      // a tab growing in from flat starts where it lands, not sliding in from the last place it was
      if (st.k < 0.02 && t.k > 0) { st.top = t.top; st.bot = t.bot; st.vt = st.vb = 0; }
      for (let left = Math.min(0.05, (now - (st.last || now)) / 1000); left > 0; left -= STEP) {
        const dt = Math.min(STEP, left);
        [st.top, st.vt] = springStep(st.top, st.vt, t.top, kt, ct, dt);
        [st.bot, st.vb] = springStep(st.bot, st.vb, t.bot, kb, cb, dt);
        [st.k, st.vk] = springStep(st.k, st.vk, t.k, OPEN[0], OPEN[1], dt);
      }
      st.last = now;
    }
    draw();
    const moving = Math.abs(st.top - t.top) + Math.abs(st.bot - t.bot) > 0.2 || Math.abs(st.vt) + Math.abs(st.vb) > 2 || Math.abs(st.k - t.k) > 0.005;
    if (moving || st.drag || now < st.until) st.raf = requestAnimationFrame(frame);
    else { Object.assign(st, { top: t.top, bot: t.bot, k: t.k, vt: 0, vb: 0, vk: 0 }); draw(); st.last = 0; }
  }, [target, draw]);

  const run = useCallback((track: number, snap = false) => {
    const st = m.current;
    st.until = Math.max(st.until, performance.now() + track);
    if (snap) st.snap = true;
    if (!st.raf) { st.last = performance.now(); st.raf = requestAnimationFrame(frame); }
  }, [frame]);

  const kick = useCallback(() => { run(450); }, [run]);
  m.current.drag = dragging;
  useEffect(() => { if (dragging) run(0); else run(450); }, [dragging, run]);
  useEffect(() => {
    const n = nav.current, box = list.current;
    if (!n || !box) return;
    const now = () => run(0, true);
    const ro = new ResizeObserver(now);
    ro.observe(n); ro.observe(box);
    const home = n.querySelector(".rail-item.home");
    if (home) ro.observe(home); // the text size changes every item's height
    box.addEventListener("scroll", now, { passive: true });
    return () => { ro.disconnect(); box.removeEventListener("scroll", now); cancelAnimationFrame(m.current.raf); m.current.raf = 0; };
  }, [nav, list, run]);
  return kick;
}
