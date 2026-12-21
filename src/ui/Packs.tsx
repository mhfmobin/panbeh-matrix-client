import { t } from "../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ClientEvent, RoomStateEvent, type Room } from "matrix-js-sdk";
import { addToMyPack, canEditPacks, client, isPackGlobal, packOrder, packsFor, personalPack, setPackOrder, putPersonalPack, prepEmote, putRoomPack, roomPack, roomPacks, setPackGlobal, upPrepped, type Pack } from "../matrix.ts";
import { useTick } from "../hooks.ts";
import { cleanCode, codeErrors, codeFrom, freeCode, moveItem, ORDER, orderedImages, orderPacks, PACK_CAP, packImages, orderAs, TINT, type PackContent, type PackImage, type Tint, type Usage } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { errText, toast } from "./common.tsx";
import { alertDialog, confirmDialog, promptDialog } from "./dialog.tsx";
import { EmoteImg } from "./Emoji.tsx";
import { Card, SelectRow, SwitchRow } from "./Settings.tsx";
import { Bar, BottomSheet, Item, Row, Scroll, useMenu, type FrameNav } from "./InfoFrame.tsx";
import { useSortableGrid } from "./useSortableGrid.ts";
import { useDismiss } from "./useDismiss.ts";

const KIND: Record<Usage, string> = { emoticon: t("packs.emoji"), sticker: t("packs.sticker") };
const TICK = [ClientEvent.AccountData, RoomStateEvent.Events];
const TINTS: [Tint, string][] = [["auto", t("packs.tintAuto")], ["always", t("packs.tintAlways")], ["never", t("packs.tintNever")]];
/** `o` with its tint setting set, or dropped for "auto" (an image's "auto" = as its pack says). */
const withTint = <T extends { [TINT]?: Tint }>(o: T, t: Tint): T => { const { [TINT]: _, ...rest } = o; return (t === "auto" ? rest : { ...rest, [TINT]: t }) as T; };

export type PackRef = { mine: Usage } | { roomId: string; stateKey: string };

/** One image's sheet: a big picture, its code, and what you can do with it. */
function ImageSheet({ code, img, kind, mine, editable, onTake, onRename, onTint, onDelete, onClose }: {
  code: string; img: PackImage; kind: Usage; mine: boolean; editable: boolean;
  onTake: () => void; onRename: () => void; onTint: (t: Tint) => void; onDelete: () => void; onClose: () => void;
}) {
  const [closing, close] = useDismiss(onClose, 180);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    addEventListener("keydown", onKey, true); // before the page stack's own Esc handler
    return () => removeEventListener("keydown", onKey, true);
  }, [close]);
  const go = (fn: () => void) => () => { close(); fn(); };
  const tints = editable && kind !== "sticker"; // stickers keep their colors
  const own = img[TINT] ?? "auto";
  return createPortal(
    <div className={"chat-menu-backdrop st-dev-backdrop" + (closing ? " closing" : "")} onClick={close}>
      <div className="st-sheet" role="dialog" aria-label={`:${code}:`} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        <div className="pk-sheet-head">
          <span className="device-box big pk-pic"><EmoteImg url={img.url} alt="" className="" sticker={kind === "sticker"} /></span>
          <b dir="ltr"><bdi>:{code}:</bdi></b>
          <small>{KIND[kind]}{tints && ` · ${t("packs.tint")}: ${TINTS.find(([k]) => k === own)![1]}`}</small>
        </div>
        {!mine && <Row icon="plus" title={t("packs.addToMine")} onClick={go(onTake)} />}
        {editable && <Row icon="edit" title={t("common.rename")} onClick={go(onRename)} />}
        {tints && <SelectRow icon="brush" title={t("packs.tint")} value={own}
          options={[["auto", t("packs.tintLikePack")], ...TINTS.slice(1)] as [Tint, string][]} onChange={(v) => { close(); onTint(v); }} />}
        {editable && <Row icon="trash" className="ti-red" title={t("common.delete")} onClick={go(onDelete)} />}
      </div>
    </div>,
    document.body);
}

type Prepped = Awaited<ReturnType<typeof prepEmote>>;
type Rv = { key: number; file: File; url: string; code: string; prep?: Prepped; err?: string; fail?: string; up?: PackImage }; // err: the file can't be used; fail: its upload failed (retry allowed)

/** Review before upload: one row per file with its shortcode to check. Rows with an error aren't uploaded; the rest go up one by one
 *  and are saved together (the pack is re-read right before). A file that fails to upload stays here with its error.
 *  `space`: how many more images the pack takes. */
function ReviewSheet({ files, space, kind, use, load, save, onClose }: {
  files: File[]; space: number; kind: Usage; use?: Usage;
  load: () => PackContent; save: (c: PackContent) => Promise<unknown>; onClose: () => void;
}) {
  const [rows, setRows] = useState<Rv[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState<number | null>(null); // the row going up
  const nextKey = useRef(0);
  const latest = useRef(rows);
  latest.current = rows;
  const set = (key: number, d: Partial<Rv>) => setRows((rs) => rs.map((r) => r.key === key ? { ...r, ...d } : r));
  const add = (more: File[]) => {
    const fit = more.slice(0, Math.max(0, space - latest.current.length));
    setSkipped(more.length - fit.length);
    const taken: Record<string, unknown> = { ...load().images };
    latest.current.forEach((r) => { taken[r.code] = 1; });
    const fresh = fit.map((file) => { const code = freeCode(codeFrom(file.name), taken); taken[code] = 1; return { key: nextKey.current++, file, url: URL.createObjectURL(file), code }; });
    latest.current = [...latest.current, ...fresh];
    setRows(latest.current);
    fresh.forEach((r) => prepEmote(r.file, kind).then((prep) => set(r.key, { prep }), (e) => set(r.key, { err: errText(e) })));
  };
  useEffect(() => {
    add(files);
    return () => { latest.current.forEach((r) => URL.revokeObjectURL(r.url)); latest.current = []; };
  }, []);
  const remove = (r: Rv) => {
    URL.revokeObjectURL(r.url);
    setSkipped(0);
    if (rows.length === 1) return onClose();
    setRows((rs) => rs.filter((x) => x.key !== r.key));
  };
  const taken = load().images ?? {};
  const ce = codeErrors(rows.map((r) => r.err ? "" : r.code), taken);
  const msg = (r: Rv, i: number) => r.err ?? r.fail ?? (ce[i] === "exists" ? t("packs.exists", { code: cleanCode(r.code) }) : ce[i] === "empty" ? t("packs.codeEmpty") : ce[i] === "dup" ? t("packs.codeDup") : null);
  const ready = rows.filter((r, i) => !(r.err || ce[i]) && r.prep);
  const upload = async () => {
    setBusy(true);
    const done: { key: number; code: string; img: PackImage }[] = [];
    try {
      for (const r of ready) {
        setNow(r.key);
        try { const img = r.up ?? await upPrepped(r.prep!); set(r.key, { up: img, fail: undefined }); done.push({ key: r.key, code: r.code, img }); } // up: kept in case the save fails
        catch (e) { set(r.key, { fail: errText(e) }); }
      }
      if (done.length) {
        const cur = load(), images = { ...cur.images };
        const added: string[] = [];
        for (const d of done) { const code = freeCode(cleanCode(d.code), images); images[code] = { ...d.img, ...(use && { usage: [use] }) }; added.push(code); }
        const list = cur.pack?.[ORDER];
        await save({ ...cur, images, ...(list && { pack: { ...cur.pack, [ORDER]: [...list, ...added] } }) });
        const gone = new Set(done.map((d) => d.key));
        const left = latest.current.filter((r) => !gone.has(r.key));
        latest.current.forEach((r) => gone.has(r.key) && URL.revokeObjectURL(r.url));
        setRows((rs) => rs.filter((r) => !gone.has(r.key)));
        if (!left.length) onClose();
      }
    } catch (e) { alertDialog(errText(e)); } finally { setNow(null); setBusy(false); }
  };
  const title = t("packs.addImage");
  return (
    <BottomSheet className="rv-sheet" label={title} title={title} onClose={onClose}
      // closing mid-upload loses nothing: the upload carries on and saves
      guard={() => busy || !rows.length ? null : confirmDialog(t("packs.discardQ"), { ok: t("edit.discard"), danger: true })}>
      <div className="rv-scroll">
        {skipped > 0 && <p className="ti-note error">{t("packs.fullSkipped", { count: skipped, max: PACK_CAP[kind] })}</p>}
        <div className="ti-card">
          {rows.map((r, i) => {
            const m = msg(r, i);
            return (
              <div key={r.key} className="user-row rv-row">
                <span className="device-box">
                  <img src={r.url} alt="" />
                  {busy && now === r.key && !r.up && <span className="rv-mark"><span className="spinner" /></span>}
                  {r.up && <span className="rv-mark done"><Icon name="check" size={14} /></span>}
                </span>
                <span className="form">
                  <input dir="ltr" value={r.code} disabled={busy} aria-label={`${t("packs.shortcode")}: ${r.file.name}`} onChange={(e) => set(r.key, { code: e.target.value, fail: undefined })} />
                  {m && <p className="error">{m}</p>}
                </span>
                {!busy && <button className="icon-btn" title={t("common.remove")} aria-label={`${t("common.remove")}: ${r.file.name}`} onClick={() => remove(r)}><Icon name="close" size={18} /></button>}
              </div>
            );
          })}
          {!busy && rows.length < space && (
            <label className="ti-row accent">
              <input type="file" accept="image/*" multiple hidden onChange={(e) => { const f = [...e.target.files!]; e.target.value = ""; add(f); }} />
              <Icon name="plus" size={22} /><span><b>{t("packs.addMore")}</b></span>
            </label>
          )}
        </div>
        <p className="ti-note">{t("packs.shortcodeHint")}</p>
      </div>
      <div className="rv-foot">
        <button className="primary" disabled={busy || !ready.length} aria-busy={busy} onClick={() => void upload()}>
          {busy ? <span className="spinner" /> : t("packs.uploadN", { count: ready.length })}
        </button>
      </div>
    </BottomSheet>
  );
}

/** A pack's page: its images (add, rename, delete, reorder, take one into mine) and the pack's own settings.
 *  `mine`: my emoji or my stickers, the one personal pack seen as one use. Every save re-reads the pack first, so another
 *  device's edit made meanwhile isn't overwritten. */
export function PackPage({ pack, nav }: { pack: PackRef; nav: FrameNav }) {
  useTick(client, TICK);
  const use = "mine" in pack ? pack.mine : undefined;
  const room = "roomId" in pack ? client.getRoom(pack.roomId) : null;
  const stateKey = "stateKey" in pack ? pack.stateKey : "";
  const ev = () => room?.currentState.getStateEvents("im.ponies.room_emotes", stateKey);
  const load = (): PackContent => use ? personalPack() : ev()?.getContent<PackContent>() ?? {};
  const save = (c: PackContent) => use ? putPersonalPack(c) : putRoomPack(room!, stateKey, c);
  const listOf = (c: PackContent) => use ? packImages(c, use) : orderedImages(c).filter(([, i]) => i?.url?.startsWith("mxc://"));
  const c = load(), base = listOf(c);
  const [opt, setOpt] = useState<string[] | null>(null); // my drop (the codes in order), shown until the pack reflects it or the save fails
  const baseIds = base.map(([k]) => k);
  const optOk = !!opt && opt.length === baseIds.length && opt.every((k) => baseIds.includes(k));
  const list = optOk ? opt!.map((k) => base.find(([b]) => b === k)!) : base;
  useEffect(() => { if (opt && (!optOk || opt.join("\n") === baseIds.join("\n"))) setOpt(null); }, [opt, c]);
  const kind = use ?? (c.pack?.usage?.length === 1 ? c.pack.usage[0] : "emoticon"); // a room pack's own kind; mixed counts as emoji
  const full = list.length >= PACK_CAP[kind];
  // a room pack that was deleted (its event has empty content) or whose room I left: nothing to show. No event yet (a new pack still syncing) is an empty pack.
  const gone = !use && (!room || room.getMyMembership() !== "join" || (!!ev() && !(Object.keys(c.images ?? {}).length || c.pack)));
  const editable = !!use || (!!room && canEditPacks(room));
  const rp = room && !use ? roomPack(room, stateKey, c) : null;
  const name = use ? t(use === "sticker" ? "packs.myStickers" : "packs.myEmoji") : rp?.name ?? "";

  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<Set<string> | null>(null); // Select mode: the ticked codes
  const [sheet, setSheet] = useState<string | null>(null);
  const [pick, setPick] = useState<File[] | null>(null); // files being reviewed before upload
  const [openMenu, menuUi] = useMenu();
  const box = useRef<HTMLDivElement>(null);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const ids = list.map(([code]) => code);
  const { lifted, props } = useSortableGrid(box, ids, {
    item: "button[data-id]", enabled: editable && !busy,
    onHold: (id) => setSel((s) => new Set(s).add(id)),
    onMove: (from, to) => {
      // no busy/spinner: the grid already shows the new order; saves queue so a quick second drag can't race the first
      const want = moveItem(ids, from, to);
      setOpt(want);
      setSel(null);
      saving.current = saving.current.then(async () => {
        const cur = load();
        await save(orderAs(cur, want, listOf(cur).map(([k]) => k)));
      }).catch((e) => { setOpt(null); alertDialog(errText(e)); });
    },
  });
  useEffect(() => { if (gone) nav.back(); }, [gone]);
  if (gone) return null;

  const run = (fn: () => Promise<unknown>) => { setBusy(true); fn().catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };

  const rename = async (code: string) => {
    const next = await promptDialog(t("packs.shortcode"), { value: code, ok: t("common.save"), filter: (v) => cleanCode(v), hint: t("packs.shortcodeHint") });
    if (!next || next === code) return;
    const cur = load();
    if (Object.hasOwn(cur.images ?? {}, next)) return alertDialog(t("packs.exists", { code: next }));
    const order = cur.pack?.[ORDER];
    run(() => save({ ...cur, images: Object.fromEntries(Object.entries(cur.images ?? {}).map(([k, i]) => [k === code ? next : k, i])), ...(order && { pack: { ...cur.pack, [ORDER]: order.filter((k) => k !== next).map((k) => k === code ? next : k) } }) }));
  };
  const without = (cur: PackContent, codes: string[]) => {
    const images = { ...cur.images }, other: Usage = use === "sticker" ? "emoticon" : "sticker";
    for (const code of codes) {
      const img = images[code];
      // in both of my collections (no usage of its own): only leave this one
      if (use && img && packImages({ pack: cur.pack, images: { [code]: img } }, other).length) images[code] = { ...img, usage: [other] };
      else delete images[code];
    }
    const order = cur.pack?.[ORDER]; // codes that are gone leave the list too, or a later image of that name would jump to the old place
    return { ...cur, images, ...(order && { pack: { ...cur.pack, [ORDER]: order.filter((k) => Object.hasOwn(images, k)) } }) };
  };
  const remove = async (code: string) => {
    if (!await confirmDialog(t("packs.deleteQ", { code }), { ok: t("common.delete"), danger: true })) return;
    run(() => save(without(load(), [code])));
  };
  const removePicked = async (codes: string[]) => {
    if (!codes.length || !await confirmDialog(t("packs.deleteN", { count: codes.length }), { ok: t("common.delete"), danger: true })) return;
    setSel(null);
    run(() => save(without(load(), codes)));
  };
  const removeAll = async () => {
    if (!await confirmDialog(t(use ? (kind === "sticker" ? "packs.delAllMyStickers" : "packs.delAllMyEmoji") : (kind === "sticker" ? "packs.delAllRoomStickers" : "packs.delAllRoomEmoji"), { count: list.length }), { ok: t("packs.deleteAll"), danger: true })) return;
    run(async () => { const cur = load(); await save(without(cur, listOf(cur).map(([code]) => code))); });
  };
  const tintPack = (v: Tint) => run(() => { const cur = load(); return save({ ...cur, pack: withTint(cur.pack ?? {}, v) }); });
  const tintImage = (code: string, v: Tint) => run(() => {
    const cur = load();
    return cur.images?.[code] ? save({ ...cur, images: { ...cur.images, [code]: withTint(cur.images[code], v) } }) : Promise.resolve();
  });
  const kindOf = (i: PackImage): Usage => (i.usage?.length === 1 ? i.usage[0] : kind); // an image's own single usage beats the pack's default
  const take = (code: string) =>
    addToMyPack(code, c.images![code], kindOf(c.images![code])).then(() => toast(kindOf(c.images![code]) === "sticker" ? t("packs.addedSticker") : t("packs.addedEmoji")), (e) => alertDialog(errText(e)));
  const renamePack = async () => {
    const next = await promptDialog(t("packs.name"), { ok: t("common.save"), value: name });
    if (next) run(() => { const cur = load(); return save({ ...cur, pack: { ...cur.pack, display_name: next } }); });
  };
  const removePack = async () => {
    if (await confirmDialog(t("packs.deletePackQ", { name }), { ok: t("common.delete"), danger: true }))
      putRoomPack(room!, stateKey, {}).then(() => rp && isPackGlobal(rp) ? setPackGlobal(rp, false) : undefined).catch((e) => alertDialog(errText(e))); // the page goes back by itself once the pack is gone
  };
  const tick = (code: string) => setSel((s) => { const n = new Set(s); if (!n.delete(code)) n.add(code); return n; });

  const picked = sel ? ids.filter((k) => sel.has(k)) : [];
  const pic = c.pack?.avatar_url ?? list[0]?.[1].url;
  const sub = `${KIND[kind]} · ${t("packs.images", { count: list.length })}`;
  const sheetImg = sheet ? c.images?.[sheet] : undefined;

  return (
    <>
      {sel ? (
        <header className="ti-bar selecting">
          <button className="icon-btn" data-back onClick={() => setSel(null)} aria-label={t("select.cancel")}><Icon name="close" /></button>
          <div className="ti-title"><div><b>{t("packs.selected", { count: picked.length })}</b></div></div>
          <div className="ti-ends">
            <button className="icon-btn danger-i" disabled={!picked.length || busy} onClick={() => void removePicked(picked)} aria-label={t("common.delete")} title={t("common.delete")}><Icon name="trash" /></button>
          </div>
        </header>
      ) : (
        <Bar nav={nav} title={name} sub={sub}>
          {editable && <button className="icon-btn" aria-label={t("common.more")} onClick={(e) => openMenu(e, <>
            {list.length > 0 && <Item icon="select" label={t("packs.select")} onClick={() => setSel(new Set())} />}
            {rp && <Item icon="edit" label={t("packs.rename")} onClick={() => void renamePack()} />}
            {list.length > 0 && <Item icon="trash" label={t("packs.deleteAll")} danger onClick={() => void removeAll()} />}
            {rp && <Item icon="trash" label={t("packs.delete")} danger onClick={() => void removePack()} />}
          </>)}><Icon name="more" /></button>}
        </Bar>
      )}
      <Scroll>
        <section className="ti-hero">
          <div className="ti-av"><span className="device-box big">{pic ? <EmoteImg url={pic} alt="" className="" sticker={kind === "sticker"} /> : <Icon name="smile" />}</span></div>
          <div className="ti-name"><h1 dir="auto">{name}</h1><div className="sub">{sub}</div></div>
        </section>
        {rp && <Card><GlobalSwitch pack={rp} /></Card>}
        {editable && kind !== "sticker" && <Card hint={t("packs.tintHint")}>
          <SelectRow title={t("packs.tint")} value={c.pack?.[TINT] ?? "auto"} options={TINTS} disabled={busy} onChange={tintPack} />
        </Card>}
        <Card pad>
          <div className="gif-grid pack-grid five" ref={box} {...props}>
            {editable && !full && (
              <label className="pack-add" title={t("packs.addImage")} aria-label={t("packs.addImage")}>
                <input type="file" accept="image/*" multiple hidden disabled={busy}
                  onChange={(e) => { const f = [...e.target.files!]; e.target.value = ""; if (f.length) setPick(f); }} />
                {busy ? <span className="spinner" /> : <Icon name="plus" />}
              </label>
            )}
            {list.map(([code, i]) => {
              const on = !!sel?.has(code);
              return (
                <button key={code} data-id={code} title={`:${code}:`} className={(on ? "selected " : "") + (lifted === code ? "lifted" : "")}
                  onClick={() => (sel ? tick(code) : setSheet(code))}>
                  <EmoteImg url={i.url} alt="" className="" sticker={kindOf(i) === "sticker"} />
                  {sel && <span className="sel-check">{on && <Icon name="check" size={14} />}</span>}
                </button>
              );
            })}
          </div>
        </Card>
        {!list.length && !editable && <p className="ti-note">{t("packs.empty")}</p>}
        {editable && full && <p className="ti-note">{t("packs.full", { count: PACK_CAP[kind] })}</p>}
        <div className="ti-gap" />
      </Scroll>
      {menuUi}
      {pick && <ReviewSheet files={pick} space={PACK_CAP[kind] - list.length} kind={kind} use={use} load={load} save={save} onClose={() => setPick(null)} />}
      {sheet && sheetImg && !sel && (
        <ImageSheet code={sheet} img={sheetImg} kind={kindOf(sheetImg)} mine={!!use} editable={editable}
          onTake={() => void take(sheet)} onRename={() => void rename(sheet)} onTint={(v) => tintImage(sheet, v)} onDelete={() => void remove(sheet)} onClose={() => setSheet(null)} />
      )}
    </>
  );
}

export type PackRowData = { key: string; ref: PackRef; name: string; kind: string; count: number; pic?: string; strip: string[]; sub?: string; sticker?: boolean };

/** One card per pack: picture, name, `kind · count`, and the first five images. With `onMove`, the ☰ grip picks a card up (hold) to reorder. */
export function PackRows({ packs, onOpen, onMove }: { packs: PackRowData[]; onOpen: (r: PackRef) => void; onMove?: (from: number, to: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const { lifted, props } = useSortableGrid(box, packs.map((p) => p.key), { item: ".ti-card", handle: ".pk-grip", onMove: onMove ?? (() => {}), enabled: !!onMove });
  return (
    <div ref={box} className="pk-list" {...props}>
      {packs.map((p) => (
        <div key={p.key} data-id={p.key} className={"ti-card" + (lifted === p.key ? " lift" : "")}>
          <button className="ti-row pk-row" onClick={() => onOpen(p.ref)}>
            <span className="device-box">{p.pic ?? p.strip[0] ? <EmoteImg url={(p.pic ?? p.strip[0])!} alt="" className="" sticker={p.sticker} /> : <Icon name="smile" />}</span>
            <span><b dir="auto">{p.name}</b><small>{p.kind} · {t("packs.images", { count: p.count })}{p.sub ? ` · ${p.sub}` : ""}</small></span>
            {onMove && <i className="pk-grip" aria-hidden="true"><Icon name="settings" /></i>}
            <span className="pk-strip">{p.strip.slice(0, 5).map((u) => <EmoteImg key={u} url={u} alt="" className="" sticker={p.sticker} />)}</span>
          </button>
        </div>
      ))}
    </div>
  );
}

/** A chat pack as a row; `chat` adds its chat's name. */
function roomRow(p: Pack, chat = false): PackRowData {
  const imgs = orderedImages(p.content).map(([, i]) => i).filter((i) => i?.url?.startsWith("mxc://"));
  const one = p.content.pack?.usage?.length === 1 ? p.content.pack.usage[0] : null;
  return { key: p.key, ref: { roomId: p.roomId!, stateKey: p.stateKey! }, name: p.name, kind: one ? KIND[one] : t("packs.both"), count: imgs.length, pic: p.avatar, strip: imgs.slice(0, 5).map((i) => i.url), sub: chat ? client.getRoom(p.roomId!)?.name : undefined, sticker: one === "sticker" };
}

/** Settings › Emoji & stickers: mine on top, then the chat packs I turned on everywhere, in the order I chose (it's the emoji panel's order too). */
export function EmojiManager({ open }: { open: (r: PackRef) => void }) {
  useTick(client, TICK);
  const [order, setOrder] = useState<string[] | null>(null); // my drop, shown until it's saved
  const mine = personalPack();
  const rooms = orderPacks(packsFor().slice(1), order ?? packOrder());
  const mineRow = (use: Usage): PackRowData => {
    const list = packImages(mine, use);
    return { key: "me-" + use, ref: { mine: use }, name: t(use === "sticker" ? "packs.myStickers" : "packs.myEmoji"), kind: KIND[use], count: list.length, strip: list.slice(0, 5).map(([, i]) => i.url), sticker: use === "sticker" };
  };
  const rows = rooms.map((p) => roomRow(p, true));
  const move = (from: number, to: number) => {
    const keys = moveItem(rows.map((r) => r.key), from, to);
    setOrder(keys);
    setPackOrder(keys).catch((e) => alertDialog(errText(e))).finally(() => setOrder(null));
  };
  return (
    <>
      <PackRows packs={[mineRow("emoticon"), mineRow("sticker")]} onOpen={open} />
      {rows.length > 0 && <h3 className="st-h">{t("packs.roomPacks")}</h3>}
      {rows.length > 0 && <PackRows packs={rows} onOpen={open} onMove={move} />}
      <p className="ti-note">{t("packs.emojiHelpA")}<bdi>{t("packs.codeName")}</bdi>{t("packs.emojiHelpB")} {t("packs.stickerHelp")}</p>
    </>
  );
}

function GlobalSwitch({ pack }: { pack: Pack }) {
  const [busy, setBusy] = useState(false);
  const change = (on: boolean) => { setBusy(true); setPackGlobal(pack, on).catch((er) => alertDialog(errText(er))).finally(() => setBusy(false)); };
  return <SwitchRow title={t("packs.global")} sub={t("packs.globalHint")} checked={isPackGlobal(pack)} disabled={busy} onChange={change} />;
}

/** Room info: the chat's packs. Anyone can browse them, take images and turn them on everywhere; those allowed edit them. */
export function RoomPacks({ room, open }: { room: Room; open: (stateKey: string) => void }) {
  useTick(client, TICK);
  const packs = roomPacks(room), edit = canEditPacks(room);
  const create = async (use: Usage) => {
    const name = await promptDialog(use === "sticker" ? t("packs.stickerPackName") : t("packs.emojiPackName"), { ok: t("packs.create"), value: room.name });
    if (name === null) return;
    const key = freeCode(use === "sticker" ? "stickers" : "emoji", Object.fromEntries(room.currentState.getStateEvents("im.ponies.room_emotes").map((e) => [e.getStateKey()!, 1])));
    putRoomPack(room, key, { pack: { display_name: name || room.name, usage: [use] }, images: {} }).then(() => open(key), (e) => alertDialog(errText(e)));
  };
  const add = (use: Usage, label: string) => (
    <button className="ti-row st-acc accent" onClick={() => void create(use)}><i className="st-sq" style={{ "--c": "var(--accent)" } as React.CSSProperties}><Icon name="plus" size={20} /></i><span><b>{label}</b></span></button>
  );
  return (
    <div className="pk-room">
      {packs.length === 0 && <p className="muted">{t("packs.none")}</p>}
      {packs.length > 0 && <PackRows packs={packs.map((p) => roomRow(p))} onOpen={(r) => "stateKey" in r && open(r.stateKey)} />}
      {edit && <div className="ti-card">{add("emoticon", t("packs.newEmoji"))}{add("sticker", t("packs.newSticker"))}</div>}
    </div>
  );
}
