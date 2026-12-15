import { t } from "../i18n.ts";
import { useRef, useState } from "react";
import type { RoomRow } from "../hooks.ts";
import { normalize } from "../logic.ts";
import { Sheet } from "./common.tsx";
import { PickRow } from "./ChatRow.tsx";
import { SearchPill } from "./People.tsx";

const MAX = 8;

/** Ctrl/Cmd+K: jump to any chat (archived too) by name. */
export function QuickSwitch({ rows, onPick, onClose }: { rows: RoomRow[]; onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const closeRef = useRef<(() => void) | null>(null);
  const pick = (id: string) => { onPick(id); closeRef.current?.(); }; // the chat opens at once, the sheet slides away over it
  const n = normalize(q.trim());
  const hits = rows.filter((r) => !n || normalize(r.room.name).includes(n)).slice(0, MAX);
  const i = Math.min(sel, hits.length - 1);
  return (
    <Sheet title={t("quick.title")} onClose={onClose} closeRef={closeRef}>
      <div onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSel((i + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % (hits.length || 1)); }
        if (e.key === "Enter" && hits[i]) pick(hits[i].id);
      }}>
        <SearchPill value={q} onChange={(v) => { setQ(v); setSel(0); }} placeholder={t("quick.name")} autoFocus />
      </div>
      <div className="quick-list" role="listbox" aria-label={t("chats")}>
        {hits.map((r, k) => (
          <div key={r.id} role="option" aria-selected={k === i} className={"quick-opt" + (k === i ? " on" : "")} onMouseEnter={() => setSel(k)}>
            <PickRow row={r} onClick={() => pick(r.id)} />
          </div>
        ))}
        {!hits.length && <p className="muted">{t("quick.none")}</p>}
      </div>
      <p className="kbd-hint">{t("quick.hint")}</p>
    </Sheet>
  );
}
