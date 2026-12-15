import { t } from "../i18n.ts";
import { Fragment, useRef, useState } from "react";
import { M_POLL_START, type MatrixEvent } from "matrix-js-sdk";
import { forwardTo } from "../matrix.ts";
import { useFolders, useRooms } from "../hooks.ts";
import { inFolder, isUnread, normalize, num } from "../logic.ts";
import { errText, Sheet } from "./common.tsx";
import { PickRow } from "./ChatRow.tsx";
import { SearchPill } from "./People.tsx";
import { Bar, FramePage, FrameStack, Scroll } from "./InfoFrame.tsx";
import { useTabLine } from "./Sidebar.tsx";
import { useDismiss } from "./useDismiss.ts";
import { alertDialog } from "./dialog.tsx";

/** `evs` in timeline order; onSent runs after a successful send (the caller leaves selection mode). A one-page stack like the info pages. */
export function ForwardSheet({ evs, onClose, onSent }: { evs: MatrixEvent[]; onClose: () => void; onSent?: () => void }) {
  const { rows } = useRooms();
  const folders = useFolders();
  const [closing, close] = useDismiss(onClose, 300);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState("all");
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const joined = rows.filter((r) => !r.invite);
  const term = normalize(q.trim());
  // searching reaches every joined chat (the archive too); otherwise the tab decides, as in the chat list
  const active = folders.some((f) => f.id === tab) ? tab : "all";
  const nav = useRef<HTMLElement>(null), indicator = useRef<HTMLSpanElement>(null);
  useTabLine(nav, indicator, [active, folders.map((f) => f.id).join("\n"), !term], null);
  const shown = term ? joined.filter((r) => normalize(r.room.name).includes(term)) : joined.filter((r) => inFolder(r, active));
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const send = async () => {
    setBusy(true);
    try {
      const list = evs.filter((e) => !M_POLL_START.matches(e.getType())); // polls can't be forwarded
      await Promise.all(sel.map(async (id) => { for (const e of list) await forwardTo(id, e); })); // rooms in parallel, messages in order
      onSent?.();
      close();
      if (sel.length === 1) location.hash = sel[0];
    } catch (e) {
      alertDialog(errText(e));
      setBusy(false);
    }
  };
  const names = sel.map((id) => joined.find((r) => r.room.roomId === id)?.room.name).filter(Boolean);
  return (
    <FrameStack closing={closing} onOutside={close}>
      <FramePage top first onBack={close}>
        {(back) => (
          <>
            <Scroll>
              <div className="st-sub fw-sub">
                {/* bar, search and tabs: one frosted block the list scrolls under, like the chat list's top */}
                <div className="fw-top">
                <Bar nav={{ back }} title={t("forward.title")} plain />
                <SearchPill value={q} onChange={setQ} placeholder={t("common.search")} autoFocus />
                {!term && (
                  <nav className="folders fw-tabs" role="tablist" ref={nav}>
                    {folders.map((f) => {
                      const n = rows.filter((r) => isUnread(r) && inFolder(r, f.id)).length; // the chat list's unreadIn rule
                      return <button key={f.id} data-id={f.id} role="tab" aria-selected={f.id === active} className={f.id === active ? "on" : ""} onClick={() => setTab(f.id)}>
                        {f.label}{n > 0 && <span className="folder-badge">{num(n)}</span>}
                      </button>;
                    })}
                    <span className="folder-indicator" ref={indicator} aria-hidden />
                  </nav>
                )}
                </div>
                <div className="fw-list">
                  {shown.map((r) => <PickRow key={r.room.roomId} row={r} picked={sel.includes(r.room.roomId)} onClick={() => toggle(r.room.roomId)} />)}
                </div>
              </div>
              {sel.length > 0 && <div className="nc-fab-gap" />}
            </Scroll>
            {sel.length > 0 && (
              <div className="fw-bar">
                <span dir="auto">{names.map((n, i) => <Fragment key={i}>{i > 0 && t("forward.nameSep")}<bdi>{n}</bdi></Fragment>)}</span>
                <button className="primary" disabled={busy} onClick={send}>
                  {busy ? t("common.sending") : t("forward.sendTo", { count: sel.length })}
                </button>
              </div>
            )}
          </>
        )}
      </FramePage>
    </FrameStack>
  );
}

/** Picks the chat for something shared from another app. */
export function ShareSheet({ onPick, onClose }: { onPick: (roomId: string) => void; onClose: () => void }) {
  const { rows } = useRooms();
  const [q, setQ] = useState("");
  const shown = rows.filter((r) => !r.invite && normalize(r.room.name).includes(normalize(q.trim())));
  return (
    <Sheet title={t("forward.shareTitle")} onClose={onClose}>
      <SearchPill value={q} onChange={setQ} placeholder={t("common.search")} autoFocus />
      {shown.map((r) => <PickRow key={r.room.roomId} row={r} onClick={() => onPick(r.room.roomId)} />)}
    </Sheet>
  );
}
