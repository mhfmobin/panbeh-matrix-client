import type { MatrixEvent } from "matrix-js-sdk";
import { t } from "../i18n.ts";
import { listTime, num } from "../logic.ts";
import type { ThreadSummary } from "../chats.ts";
import { Icon } from "../icons.tsx";
import { Avatar, senderMember, senderName } from "./common.tsx";

/** The recent repliers' faces, overlapped (the reaction chips' markup). */
export const ThreadFaces = ({ faces }: { faces: MatrixEvent[] }) => (
  <i className="rx-faces">{faces.map((e) => <Avatar key={e.getId() ?? e.getTxnId()} mxc={senderMember(e)?.getMxcAvatarUrl()} name={senderName(e)} id={e.getSender()!} size={22} />)}</i>
);

/** The replies row under a thread's root: faces, count, last reply, unread. A pill of its own under a picture. */
export function ThreadRow({ sum: { replies, faces, last, unread }, pill, onOpen }: { sum: ThreadSummary; pill?: boolean; onOpen: () => void }) {
  const label = t("thread.replies", { count: replies });
  return (
    <button className={"thr-row" + (pill ? " thr-pill" : "")} aria-label={label} onClick={onOpen}>
      {faces.length > 0 && <ThreadFaces faces={faces} />}
      <b>{label}</b>
      {last > 0 && <span className="when">{t("thread.lastReply", { time: listTime(last) })}</span>}
      {unread > 0 && <span className="badge">{num(unread)}</span>}
      <Icon name="chevron" size={16} />
    </button>
  );
}
