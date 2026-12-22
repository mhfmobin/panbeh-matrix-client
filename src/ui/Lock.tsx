import { t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { App } from "@capacitor/app";
import { biometricAvailable, biometricUnlock, isIOS, isNative, isHeadless } from "../native.ts";
import { pushBack } from "../back.ts";
import { logoutAll } from "../matrix.ts";
import { checkPin, lockConf, lockEntry, removeLock, setLockOpts, setPadKeys, setPin, unlock, unlockedByBiometric, useLockConf, waitLeft } from "../lock.ts";
import { PIN_LENGTHS, lockStepBack, num, pinKey, type LockStep } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { toast } from "./common.tsx";
import { Card, SelectRow, SwitchRow } from "./Settings.tsx";
import { Item, useMenu } from "./InfoFrame.tsx";

/** The create page's PIN-length menu is open (not leaving): it owns Back and the keyboard. Only this menu, not any other role=menu in the app. */
const lenMenuOpen = () => !!document.querySelector(".chat-menu-backdrop:not(.closing) .lk-menu");

/** Digits by tap or keyboard into `len` cells; it ends by itself at that length. `art` sits above the title, `forgot` above the keys.
 *  `shake` bumps on a wrong PIN; `extra` sits at the start of the bottom row (the fingerprint key). */
function PinPad({ title, sub, subTone, len, art, disabled, shake = 0, extra, forgot, onDone }:
  { title: string; sub?: string; subTone?: "bad" | "wait"; len: number; art: ReactNode; disabled?: boolean; shake?: number; extra?: ReactNode; forgot?: ReactNode; onDone: (pin: string) => void }) {
  const [pin, setPin] = useState("");
  const [calm, setCalm] = useState(0); // the shake count whose 350 ms is over: red cells while it plays, then the cursor is back
  const bad = shake > 0 && calm !== shake;
  useEffect(() => { setPin(""); }, [shake, title]);
  useEffect(() => { if (!shake) return; const id = setTimeout(() => setCalm(shake), 350); return () => clearTimeout(id); }, [shake]);
  const press = (k: string) => {
    if (disabled || pin.length === len) return; // a full PIN is being checked; a wrong one resets it
    if (k === "⌫") return setPin((p) => p.slice(0, -1));
    const next = (pin + k).slice(0, len);
    setPin(next);
    if (next.length === len) onDone(next);
  };
  // touch: the key acts as the finger lands, not on lift; the click that follows is eaten wherever it lands (the last digit
  // can swap the pad for another screen, and the click would hit the button now under the finger, e.g. "turn the lock off")
  // and drops the focus the tap gave the key (Android draws it as a highlight on the last key). Mouse and keyboard use click.
  const touched = useRef(0);
  const tap = (k: string) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      touched.current = Date.now();
      const eat = (c: Event) => { c.preventDefault(); c.stopPropagation(); (document.activeElement as HTMLElement | null)?.blur(); };
      addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", eat, true), 800);
      navigator.vibrate?.(8);
      press(k);
    },
    onClick: (e: MouseEvent<HTMLButtonElement>) => { if (Date.now() - touched.current > 800) press(k); else e.currentTarget.blur(); },
  });
  const root = useRef<HTMLDivElement>(null);
  const pressRef = useRef(press);
  pressRef.current = press;
  const offRef = useRef(!!disabled);
  offRef.current = !!disabled;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (offRef.current || (e.target instanceof Element && e.target.closest("input, textarea, .modal")) || lenMenuOpen()) return; // a dialog's or open menu's own keys (Enter on its focused button) are left alone
      const k = pinKey(e);
      if (!k) return;
      if (k !== "ok") pressRef.current(k); // Enter does nothing here (the PIN ends itself), but is not left to click a focused key
      e.preventDefault();
    };
    if (root.current?.closest(".lock-screen")) return setPadKeys(onKey);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="pinpad" ref={root}>
      {art}
      <b className="pin-title">{title}</b>
      {sub !== undefined && <small className={"pin-sub" + (subTone ? " " + subTone : "")}>{sub}</small>}{/* "" keeps the line, so the cells don't jump when a message appears */}
      {/* ltr: digits are entered left to right, like the number itself */}
      <div className={"pin-cells" + (bad ? " shake" : "")} dir="ltr" key={shake} aria-label={t("lock.digits", { count: pin.length })}>
        {Array.from({ length: len }, (_, i) => <i key={i} className={"pin-cell" + (i === pin.length && !bad ? " cur" : "")}>{i < pin.length ? "•" : ""}</i>)}
      </div>
      {forgot}
      <div className="pin-keys" dir="ltr">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => <button key={k} disabled={disabled} {...tap(k)}>{num(+k)}</button>)}
        {extra ?? <span />}
        <button disabled={disabled} {...tap("0")}>{num(0)}</button>
        <button className="pin-del" disabled={disabled || !pin} {...tap("⌫")} aria-label={t("common.backspace")}><Icon name="backspace" /></button>
      </div>
    </div>
  );
}

/** Seconds left to wait after too many wrong tries, ticking down. */
function useWait() {
  const [left, setLeft] = useState(waitLeft);
  useEffect(() => {
    if (!left) return;
    const t = setTimeout(() => setLeft(waitLeft()), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return [Math.ceil(left / 1000), () => setLeft(waitLeft())] as const;
}

/** The padlock pictures: open (create a PIN), key (repeat it), closed (enter it). Accent-tinted, flat. */
export function LockArt({ kind, size = 120 }: { kind: "open" | "key" | "closed"; size?: number }) {
  const lock = <>
    <path className="shackle" d={kind === "open" ? "M42 56V40a18 18 0 0 1 34-8" : "M42 58V46a18 18 0 0 1 36 0v12"} transform={kind === "open" ? "translate(-2 -4)" : undefined} />
    <rect className="body" x="30" y="56" width="60" height="42" rx="13" />
    <path className="shade" d="M30 80h60v5a13 13 0 0 1-13 13H43a13 13 0 0 1-13-13z" />
    <circle className="hole" cx="60" cy="74" r="6" /><rect className="hole" x="57" y="77" width="6" height="11" rx="3" />
  </>;
  const key = <g transform="translate(6 12)">
    <circle className="keyedge" cx="90" cy="86" r="9" /><path className="keyedge" d="M81 90 62 106M69 98l5 5" />
    <circle className="key" cx="90" cy="86" r="9" /><path className="key" d="M81 90 62 106M69 98l5 5" />
  </g>;
  return (
    <svg className="art" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <circle className="halo" cx="60" cy="60" r="56" />
      <path className="spark" d="M100 24l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM18 90l1.4 3.4 3.4 1.4-3.4 1.4L18 100l-1.4-3.4-3.4-1.4 3.4-1.4z" />
      {kind === "key" ? <g transform="translate(-9 -2)">{lock}</g> : lock}
      {kind === "key" && key}
    </svg>
  );
}

/** "Forgot the PIN": the lock goes and every account is signed out. Sits inside the lock screen (dialogs would hide under it). */
export function ForgetCard({ onCancel }: { onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const cancel = () => { if (!busyRef.current) onCancel(); };
  useEffect(() => pushBack(() => { cancel(); }), []);
  const forget = () => { setBusy(true); removeLock(true); void logoutAll(); }; // logout reloads
  return (
    <div className="modal-backdrop" onClick={cancel}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-label={t("lock.forgot")} onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } }}>
        <p dir="auto">{t("lock.forgetBody")}</p>
        <div className="modal-actions">
          <button disabled={busy} onClick={cancel}>{t("common.cancel")}</button>
          <button className="danger" disabled={busy} autoFocus onClick={forget}>{busy ? t("lock.signingOut") : t("lock.signOutAll")}</button>
        </div>
      </div>
    </div>
  );
}

/** Covers the app until the PIN (or a finger) is given. Stays mounted while `leaving` so it can fade away over the app. */
export function LockScreen({ leaving }: { leaving: boolean }) {
  const [c] = useState(() => lockConf()!); // kept: forgetting deletes it while this is still on screen
  const [enter] = useState(() => lockEntry() === "now"); // only the menu button animates the cover in; startup and return never lag
  const [shake, setShake] = useState(0);
  const [wait, rewait] = useWait();
  const [bio, setBio] = useState(false);
  const tryBio = () => void biometricUnlock().then((ok) => { if (ok) unlockedByBiometric(); });
  useEffect(() => pushBack(() => { void App.minimizeApp(); }), []); // Android back leaves the app, it doesn't reach what's underneath
  useLayoutEffect(() => { // nor does the keyboard: side panels live in document.body, outside the inert .app, so Tab would find their buttons
    if (leaving) return;
    const drop = (el: unknown) => { if (el instanceof HTMLElement && !el.closest(".lock-screen")) el.blur(); };
    const onFocus = (e: FocusEvent) => drop(e.target);
    drop(document.activeElement);
    addEventListener("focusin", onFocus, true);
    return () => removeEventListener("focusin", onFocus, true);
  }, [leaving]);
  useEffect(() => {
    if (!c.bio) return;
    biometricAvailable().then((a) => { setBio(a); if (a) tryBio(); });
  }, []);
  const [forgetting, setForgetting] = useState(false);
  const [wrong, setWrong] = useState(false); // "wrong PIN" for a moment after a try
  useEffect(() => { if (!wrong) return; const id = setTimeout(() => setWrong(false), 2000); return () => clearTimeout(id); }, [wrong, shake]);
  return (
    <div className={"lock-screen" + (enter ? " enter-now" : "") + (leaving ? " leaving" : "")} role="dialog" aria-modal="true" aria-label={t("lock.locked")}>
      <PinPad title={t("lock.enter")} len={c.len} shake={shake} disabled={wait > 0 || forgetting || leaving}
        art={<LockArt kind="closed" />}
        sub={wait > 0 ? t("lock.wait", { count: wait }) : wrong ? t("lock.wrong") : ""} subTone={wait > 0 ? "wait" : wrong ? "bad" : undefined}
        forgot={<button className="plain lock-forgot pin-forgot" disabled={leaving} onClick={() => setForgetting(true)}>{t("lock.forgot")}</button>}
        extra={bio ? <button className="pin-bio" disabled={leaving} onClick={tryBio} aria-label={t("lock.fingerprint")}><Icon name="fingerprint" /></button> : undefined}
        onDone={(pin) => void unlock(pin).then((ok) => { if (!ok) { setShake((n) => n + 1); setWrong(true); rewait(); navigator.vibrate?.(200); } })} />
      {forgetting && <ForgetCard onCancel={() => setForgetting(false)} />}
    </div>
  );
}

const AFTER: [number, string][] = [[0, t("lock.now")], [1, t("lock.after", { span: t("span.minutes", { count: 1 }) })], [5, t("lock.after", { span: t("span.minutes", { count: 5 }) })], [60, t("lock.after", { span: t("span.hours", { count: 1 }) })]];

/** Settings › App lock: intro, create, repeat, then the options; with a PIN already set, its current PIN comes first. */
export function LockSettings({ onClose, frame }:
  { onClose: () => void; frame: (title: string, body: ReactNode, o?: { end?: ReactNode; back?: () => void }) => ReactNode }) {
  const conf = useLockConf();
  const [step, setStep] = useState<LockStep>(conf ? "verify" : "intro");
  const [len, setLen] = useState<number>(() => PIN_LENGTHS.find((n) => n === conf?.len) ?? PIN_LENGTHS[0]); // an old 5–8 digit PIN starts at 4;
  const [first, setFirst] = useState("");
  const [shake, setShake] = useState(0);
  const [wait, rewait] = useWait();
  const [bioOk, setBioOk] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [menu, menuUi] = useMenu();
  const goingBack = useRef(false); // the slide direction of the last move: a back arrow / Back press slides the other way
  const stepRef = useRef(step);
  stepRef.current = step;
  const move = (s: LockStep, back = false) => { goingBack.current = back; if (!back) setShake(0); setStep(s); };
  useEffect(() => { biometricAvailable().then(setBioOk); }, []);
  useEffect(() => pushBack(() => { // one step back inside; at the first page the page's own back runs
    if (lenMenuOpen()) return false; // the PIN-length menu closes first (overlayOpen() would count this page itself, a role=dialog)
    const b = lockStepBack(stepRef.current, !!lockConf());
    if (!b) return false;
    move(b, true);
  }), []);
  const wrong = () => { setShake((n) => n + 1); navigator.vibrate?.(200); };
  const art = (kind: "open" | "key" | "closed") => <LockArt kind={kind} />;
  const back = goingBack.current;

  const up = lockStepBack(step, !!conf);
  const more = step === "create" && <button className="icon-btn" aria-label={t("lock.options")} aria-haspopup="menu" onClick={(e) => menu(e, <span className="lk-menu">{PIN_LENGTHS.map((n) => <Item key={n} label={t(`lock.len${n}`)} check={n === len} onClick={() => { setLen(n); setShake(0); }} />)}</span>)}><Icon name="more" /></button>;
  return frame(t("lock.title"), <>
    <div className={"lk-step" + (back ? " back" : "")} key={step}>
    {step === "intro" && <>
      <div className="lk-intro"><LockArt kind="closed" size={132} /><p>{t("lock.intro.body")}</p></div>
      <button className="lk-pill" onClick={() => move("create")}>{t("lock.enable")}</button>
    </>}
    {step === "verify" && <>
      {conf && <PinPad title={t("lock.current")} sub={wait > 0 ? t("lock.wait", { count: wait }) : t("lock.verifySub")} subTone={wait > 0 ? "wait" : undefined} len={conf.len} shake={shake} disabled={wait > 0} art={art("closed")}
        forgot={<button className="plain lock-forgot pin-forgot" onClick={() => setForgetting(true)}>{t("lock.forgot")}</button>}
        onDone={(pin) => void checkPin(pin).then((ok) => { if (ok) move("options"); else { wrong(); rewait(); } })} />}
    </>}
    {step === "create" && <>
      {menuUi}
      <PinPad key={len} shake={shake} title={t("lock.new")} sub={t("lock.createSub", { count: num(len) })} len={len} art={art("open")}
        onDone={(pin) => { setFirst(pin); move("repeat"); }} />
    </>}
    {step === "repeat" && (
      <PinPad title={t("lock.again")} sub={t("lock.againSub")} len={first.length} shake={shake} art={art("key")}
        onDone={(pin) => {
          if (pin !== first) { wrong(); move("create", true); toast(t("lock.mismatch")); return; }
          const fresh = !lockConf(); // a new lock gets the fingerprint on when the phone has one; a changed PIN keeps its setting
          void setPin(pin).then(async () => {
            if (fresh && await biometricAvailable()) setLockOpts({ bio: true });
            move("options"); toast(t("lock.on"));
          });
        }} />
    )}
    {step === "options" && conf && <>
      <div className="lk-hero"><LockArt kind="closed" size={104} /><p>{t("lock.optionsHint")}</p></div>
      <Card>
        <button className="ti-row" onClick={() => move("create")}><Icon name="lock" size={22} /><span><b>{t("lock.change")}</b></span></button>
        {bioOk && <SwitchRow icon="fingerprint" title={t("lock.bio")} checked={conf.bio} onChange={(on) => setLockOpts({ bio: on })} />}
        <SelectRow icon="clock" title={t("lock.auto")} value={conf.after} options={AFTER} onChange={(v) => setLockOpts({ after: v })} />
      </Card>
      <p className="ti-note">{t("lock.autoHint")}</p>
      {isNative && !isHeadless && <Card><SwitchRow title={t("lock.recents")} sub={t(isIOS ? "lock.recents.hintIos" : "lock.recents.hint")} checked={!conf.secure} onChange={(on) => setLockOpts({ secure: !on })} /></Card>}
      <p className="ti-note">{t("lock.about")}</p>
      <Card><button className="ti-row lk-off" onClick={() => { removeLock(); onClose(); toast(t("lock.off")); }}>{t("lock.turnOff")}</button></Card>
    </>}
    </div>
    {/* outside .lk-step: it keeps its own layer, which would box this fixed overlay in */}
    {step === "verify" && forgetting && <ForgetCard onCancel={() => setForgetting(false)} />}
  </>, { end: more || undefined, back: up ? () => move(up, true) : undefined });
}
