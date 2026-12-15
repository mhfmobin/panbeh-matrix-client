import { t } from "../i18n.ts";
import { useRef, useState } from "react";
import { client } from "../matrix.ts";
import { num, type Folder } from "../logic.ts";
import { setSpaceLayout, type SpaceLayout } from "../layoutPref.ts";
import { Icon } from "../icons.tsx";
import { Avatar, ContextMenu, RoomAvatar } from "./common.tsx";
import { useSortableTabs } from "./useSortableTabs.ts";
import logo from "../logo.svg";

type Props = {
  /** false while the tabs are chosen: the column stays drawn, folded to nothing, so switching layouts can slide it in and out */
  shown: boolean;
  spaces: Folder[]; current: string; unread: (id: string) => number;
  onPick: (id: string) => void; onMove: (from: number, to: number) => void;
  onAdd: (first: "space" | "join") => void;
};

/** The column of spaces beside the chat list (wide screens): Home (the Panbeh logo) for every chat, then one round avatar
 *  and a short name per top-level space in the folders' saved order (drag to reorder), with the unread chats' count; the
 *  picked one sits on a soft tile, like a picked chat. Create/join at the bottom. Right-click it to go back to tabs. */
export function SpacesRail({ shown, spaces, current, unread, onPick, onMove, onAdd }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const { dragging, barProps } = useSortableTabs(list, spaces.map((s) => s.id), onMove, { axis: "y", fixedFirst: false });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [add, setAdd] = useState<DOMRect | null>(null);
  const badge = (n: number) => n > 0 && <span className="rail-badge">{num(n)}</span>;

  return (
    <nav className="spaces-rail" aria-label={t("sidebar.spaces")} inert={!shown} aria-hidden={!shown || undefined} onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}>
      <button className={"rail-item home" + (current === "home" ? " on" : "")} aria-current={current === "home" || undefined} title={t("sidebar.homeHint")} onClick={() => onPick("home")}>
        <span className="rail-ava"><img className="rail-logo" src={logo} alt="" draggable={false} />{badge(unread("all"))}</span>
        <span className="rail-label">{t("sidebar.home")}</span>
      </button>
      <hr />
      <div className={"rail-spaces" + (dragging ? " sorting" : "")} ref={list} {...barProps}>
        {spaces.map((s) => {
          const room = client.getRoom(s.id);
          return (
            <button key={s.id} data-id={s.id} className={"rail-item" + (s.id === current ? " on" : "") + (s.id === dragging ? " dragging" : "")}
              aria-current={s.id === current || undefined} title={s.label} onClick={() => onPick(s.id)}>
              <span className="rail-ava">{room ? <RoomAvatar room={room} size={38} /> : <Avatar name={s.label} id={s.id} size={38} />}{badge(unread(s.id))}</span>
              <span className="rail-label">{s.label}</span>
            </button>
          );
        })}
      </div>
      <div className="rail-foot">
        <button className="rail-item add" title={t("sidebar.addSpace")} aria-label={t("sidebar.addSpace")} onClick={(e) => setAdd(e.currentTarget.getBoundingClientRect())}>
          <span className="rail-ava"><Icon name="plus" size={22} /></span>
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

/** Right-click on the spaces sidebar or the folder tabs (wide screens): switch between the two. */
export function LayoutMenu({ x, y, now, target, onClose }: { x: number; y: number; now: SpaceLayout; target: string; onClose: () => void }) {
  return (
    <ContextMenu x={x} y={y} target={target} onClose={onClose}>
      <button role="menuitem" onClick={() => { onClose(); setSpaceLayout(now === "rail" ? "tabs" : "rail"); }}>
        <Icon name={now === "rail" ? "list" : "space"} size={18} /> {t(now === "rail" ? "sidebar.showAsTabs" : "sidebar.showAsRail")}
      </button>
    </ContextMenu>
  );
}
