import { t } from "./i18n.ts";
import { client, findDM } from "./matrix.ts";
import { errText } from "./ui/common.tsx";
import { requestJump } from "./ui/Search.tsx";
import { parseMatrixHash, parseMatrixLink, type Target } from "./uri.ts";
import { alertDialog, confirmDialog } from "./ui/dialog.tsx";
import { joinOrKnock, startDM } from "./ui/NewChat.tsx";

/** Links that arrived before the first sync (cold start): the Shell drains them once it can navigate. */
const queue: string[] = [];
export const LINK_EVENT = "panbeh-open-link";

/** Entry point for every platform: a matrix.to link or `matrix:` URI from outside or inside the app. */
export function handleIncomingLink(link: string) {
  queue.push(link);
  window.dispatchEvent(new Event(LINK_EVENT));
}

/** Calls `run` for queued and future links. Only call while synced. Returns an unsubscribe. */
export function drainLinks() {
  const flush = () => { for (const l of queue.splice(0)) openLink(l).catch((e) => alertDialog(errText(e))); };
  window.addEventListener(LINK_EVENT, flush);
  flush();
  return () => window.removeEventListener(LINK_EVENT, flush);
}

const findRoom = (id: string) =>
  id.startsWith("!") ? client.getRoom(id) : client.getRooms().find((r) => r.getCanonicalAlias() === id || r.getAltAliases().includes(id));
const joinedRoom = (id: string) => { const r = findRoom(id); return r?.getMyMembership() === "join" ? r : null; };

async function openLink(link: string) {
  const t = parseMatrixLink(link) ?? parseMatrixHash(link);
  if (t) await openTarget(t);
}

/** The chat a link leads to, when I'm already in it. */
export const existingChat = (to: Target) => (to.kind === "user" ? findDM(to.id) : joinedRoom(to.id)?.roomId) ?? null;

/** Starts the private chat or joins the room, with nothing asked first about a room (`ask`: what to ask about a person).
 *  Null = not in, already told why. Opening it is the caller's. */
export async function goTarget(to: Target, ask?: string): Promise<string | null> {
  if (to.kind === "user") return startDM(to.id, ask);
  let via = to.via;
  if (to.kind === "roomAlias") {
    const r = await client.getRoomIdForAlias(to.id);
    via = via.length ? via : r.servers;
  }
  return (await joinOrKnock(to.id, via.length ? via : undefined))?.roomId ?? null; // a room that needs approval offers to ask
}

export async function openTarget(to: Target) {
  if (to.id === client.getUserId()) return;
  let id = existingChat(to);
  if (!id) {
    // one question: the usual one, or (a person) that they can't be found
    if (to.kind !== "user" && !(await confirmDialog(t("open.join", { id: to.id })))) return;
    id = await goTarget(to, t("open.dm", { id: to.id }));
    if (!id) return;
  }
  location.hash = id;
  if (to.eventId) requestJump(id, to.eventId);
}
