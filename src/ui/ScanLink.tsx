import { t } from "../i18n.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { client } from "../matrix.ts";
import { existingChat, goTarget } from "../openTarget.ts";
import { parseMatrixLink, type Target } from "../uri.ts";
import { Avatar, errText, me, toast } from "./common.tsx";
import { alertDialog } from "./dialog.tsx";
import { BottomSheet } from "./InfoFrame.tsx";
import { QrScan } from "./QrScan.tsx";
import { requestJump } from "./Search.tsx";
import { useVerifying } from "./Verify.tsx";

/** Closes the page that asked for the scanner and shows the chat (a space is a folder, not a chat). */
type OnOpen = (roomId: string, space: boolean) => void;
let current: OnOpen | null = null;
const subs = new Set<() => void>();
const setCurrent = (f: OnOpen | null) => { current = f; subs.forEach((s) => s()); };

/** Scan a person's or chat's link code, from any page. */
export const openScanner = (onOpen: OnOpen) => setCurrent(onOpen);
const useCurrent = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => current);

export function ScanLayer() {
  const verifying = useVerifying();
  useEffect(() => { if (verifying) setCurrent(null); }, [verifying]); // it has a scanner of its own, which must be the only one
  return useCurrent() && !verifying && <ScanLink />;
}

function ScanLink() {
  const [found, setFound] = useState<Target | null>(null); // its sheet is open
  const shown = useRef<Target | null>(null);
  shown.current = found;
  const [leaving, setLeaving] = useState<"chat" | "space" | null>(null);

  const open = (to: Target, id: string, isSpace = !!client.getRoom(id)?.isSpaceRoom()) => {
    if (!current) return; // closed meanwhile
    setFound(null);
    setLeaving(isSpace ? "space" : "chat");
    setTimeout(() => setCurrent(null), 300); // the slide-out, or the chat sliding in over the scanner
    current(id, isSpace);
    if (to.eventId) requestJump(id, to.eventId);
  };
  const onCode = (_: Uint8ClampedArray, text: string) => {
    const to = parseMatrixLink(text);
    if (!to) return;
    if (to.id === me()) return toast(t("scan.own"));
    const id = existingChat(to);
    if (id) open(to, id); else setFound(to);
  };
  return (
    <QrScan hint={t("scan.hint")} noCamera={t("scan.noCamera")} paused={!!found || !!leaving} closing={!!leaving} handoff={leaving === "chat"}
      onCode={onCode} onClose={() => setCurrent(null)}>
      {found && <TargetSheet to={found} onClose={() => setFound(null)}
        onOpen={(id, space) => { if (shown.current === found) open(found, id, space); }} />}
    </QrScan>
  );
}

type Info = { name?: string; mxc?: string; members?: number; space?: boolean };
/** Who or what the code is for. Whatever the server won't say is left out: the address is enough to go on. */
async function lookUp(to: Target): Promise<Info> {
  if (to.kind === "user") {
    const p = await client.getProfileInfo(to.id);
    return { name: p.displayname, mxc: p.avatar_url };
  }
  const r = await client.getRoomSummary(to.id, to.via);
  return { name: r.name, mxc: r.avatar_url, members: r.num_joined_members, space: r.room_type === "m.space" };
}

function TargetSheet({ to, onClose, onOpen }: { to: Target; onClose: () => void; onOpen: OnOpen }) {
  const [info, setInfo] = useState<Info>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    lookUp(to).then((i) => live && setInfo(i), () => {});
    return () => { live = false; };
  }, [to]);
  const go = async () => {
    setBusy(true);
    try {
      const id = await goTarget(to);
      if (!id) return setBusy(false);
      // just joined: the sync may not have brought the room yet, and the summary isn't on every server
      onOpen(id, to.kind !== "user" && (info.space ?? await client.getStateEvent(id, "m.room.create", "").then((c) => c.type === "m.space", () => false)));
    } catch (e) { alertDialog(errText(e)); setBusy(false); }
  };
  const name = info.name || to.id;
  return (
    <BottomSheet label={name} onClose={onClose}>
      <div className="scan-who">
        <Avatar mxc={info.mxc} name={name} id={to.id} size={76} />
        <b dir="auto">{name}</b>
        {info.name && to.kind !== "room" && <small dir="ltr">{to.id}</small>}
        {!!info.members && <small>{t("room.members", { count: info.members })}</small>}
      </div>
      <button className="primary" disabled={busy} onClick={() => void go()}>{busy ? <span className="spinner inline" /> : to.kind === "user" ? t("profile.message") : t("invite.join")}</button>
    </BottomSheet>
  );
}
