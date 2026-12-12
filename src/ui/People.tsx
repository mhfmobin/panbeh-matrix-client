import { useEffect, useMemo, useState } from "react";
import { t } from "../i18n.ts";
import { client, dmPeer, isDirect } from "../matrix.ts";
import { userCandidate } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { Avatar, me } from "./common.tsx";

export type Person = { userId: string; name: string; avatar?: string };

/** People for a search term: with none, the people I already have a DM with (latest first); otherwise the user directory plus a
 *  direct profile lookup of the typed ID (some servers, e.g. Conduit, only list users you share a room with). */
export function usePeople(q: string, exclude: string[]): { list: Person[]; searching: boolean; empty: boolean } {
  const [found, setFound] = useState<{ term: string; people: Person[] } | null>(null);
  const term = q.trim();

  useEffect(() => {
    if (!term) { setFound(null); return; }
    let live = true;
    const timer = setTimeout(async () => {
      const id = userCandidate(term, client.getDomain() ?? "");
      const [dir, direct] = await Promise.all([
        client.searchUserDirectory({ term, limit: 20 }).then((r) => r.results, () => []),
        id ? client.getProfileInfo(id).then(
          (p): Person => ({ userId: id, name: p.displayname ?? id, avatar: p.avatar_url }),
          // unknown user = drop it; other failures (e.g. profile lookups disabled) still let you try the ID
          (e): Person | null => (e?.errcode === "M_NOT_FOUND" ? null : { userId: id, name: id })) : null,
      ]);
      const people: Person[] = dir.map((u) => ({ userId: u.user_id, name: u.display_name ?? u.user_id, avatar: u.avatar_url }));
      if (direct && !people.some((p) => p.userId === direct.userId)) people.unshift(direct);
      if (live) setFound({ term, people });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [term]);

  const recent = useMemo<Person[]>(() => client.getRooms()
    .filter((r) => r.getMyMembership() === "join" && isDirect(r))
    .sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp())
    .flatMap((r) => { const id = dmPeer(r); if (!id) return []; const m = r.getMember(id), u = client.getUser(id); return [{ userId: id, name: m?.name ?? u?.displayName ?? id, avatar: m?.getMxcAvatarUrl() ?? u?.avatarUrl }]; })
    .filter((p, i, all) => all.findIndex((x) => x.userId === p.userId) === i), []); // one row per person, even with several DMs

  const done = !term || found?.term === term; // an older term's rows are stale
  const hide = new Set([me(), ...exclude]);
  const list = (term ? (found?.people ?? []) : recent).filter((p) => !hide.has(p.userId));
  return { list, searching: !done, empty: !!term && done && !list.length };
}

/** The chat list's search pill. */
export function SearchPill({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <label className="search">
      <Icon name="search" size={16} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} />
    </label>
  );
}

export function PersonRow({ p, picked, onClick }: { p: Person; picked?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="ti-row person-row" onClick={onClick} {...(picked === undefined ? {} : { role: "checkbox", "aria-checked": picked })}>
      <span className="avatar-wrap"><Avatar mxc={p.avatar} name={p.name} id={p.userId} size={42} />{picked && <span className="pick-badge" aria-hidden><Icon name="check" size={12} /></span>}</span>
      <span><b>{p.name}</b><small dir="ltr">{p.userId}</small></span>
    </button>
  );
}

export function PeopleCard({ q, list, empty, picked, onPick }: { q: string; list: Person[]; empty: boolean; picked?: Person[]; onPick: (p: Person) => void }) {
  if (!list.length && !empty) return null;
  return (
    <div className="ti-card">
      {!q.trim() && <h3>{t("new.recentHead")}</h3>}
      {list.map((p) => <PersonRow key={p.userId} p={p} picked={picked && picked.some((x) => x.userId === p.userId)} onClick={() => onPick(p)} />)}
      {empty && <p className="ti-note">{t("new.noUser")}</p>}
    </div>
  );
}

/** Pick several people: search pill, chips of the picked (tap removes), rows that toggle. */
export function MemberStep({ picked, setPicked, exclude = [], placeholder }: { picked: Person[]; setPicked: (p: Person[]) => void; exclude?: string[]; placeholder: string }) {
  const [q, setQ] = useState("");
  const { list, empty } = usePeople(q, exclude);
  const toggle = (p: Person) => setPicked(picked.some((x) => x.userId === p.userId) ? picked.filter((x) => x.userId !== p.userId) : [...picked, p]);
  return (
    <div className="people-step">
      <SearchPill value={q} onChange={setQ} placeholder={placeholder} />
      {picked.length > 0 && (
        <div className="chips">
          {picked.map((p) => (
            <button key={p.userId} type="button" className="chip" onClick={() => toggle(p)} title={t("common.delete")}>
              <Avatar mxc={p.avatar} name={p.name} id={p.userId} size={24} /> {p.name} <Icon name="close" size={14} />
            </button>
          ))}
        </div>
      )}
      <PeopleCard q={q} list={list} empty={empty} picked={picked} onPick={toggle} />
    </div>
  );
}
