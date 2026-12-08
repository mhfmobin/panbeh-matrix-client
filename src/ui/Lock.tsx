import { t } from "../i18n.ts";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { App } from "@capacitor/app";
import { biometricAvailable, biometricUnlock } from "../native.ts";
import { pushBack } from "../back.ts";
import { logoutAll } from "../matrix.ts";
import { checkPin, lockConf, removeLock, setLockOpts, setPin, unlock, unlockedByBiometric, waitLeft } from "../lock.ts";
import { num } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { Sheet, toast } from "./common.tsx";
import { Card, SelectRow, SwitchRow } from "./Settings.tsx";
import logo from "../logo.svg";

const MIN = 4, MAX = 8;

/** Digits by tap or keyboard. With `len` it ends by itself at that length; otherwise a confirm key once there are MIN.
 *  `shake` bumps on a wrong PIN; `extra` sits left of 0 (the fingerprint key). */
function PinPad({ title, sub, len, disabled, shake, extra, onDone }:
  { title: string; sub?: string; len?: number; disabled?: boolean; shake?: number; extra?: ReactNode; onDone: (pin: string) => void }) {
  const [pin, setPin] = useState("");
  useEffect(() => { setPin(""); }, [shake, title]);
  const press = (k: string) => {
    if (disabled || (len && pin.length === len)) return; // a full PIN is being checked; a wrong one resets it
    if (k === "⌫") return setPin((p) => p.slice(0, -1));
    if (k === "ok") { if (pin.length >= MIN) onDone(pin); return; }
    const next = (pin + k).slice(0, len ?? MAX);
    setPin(next);
    if (len && next.length === len) onDone(next);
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
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, textarea")) return;
      const d = "۰۱۲۳۴۵۶۷۸۹".indexOf(e.key); // Persian keyboard digits too
      if (/^[0-9]$/.test(e.key) || d >= 0) pressRef.current(String(d >= 0 ? d : e.key));
      else if (e.key === "Backspace") pressRef.current("⌫");
      else if (e.key === "Enter") pressRef.current("ok");
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="pinpad">
      <span className="pin-badge"><Icon name="lock" size={28} /></span>{/* the lock screen shows the logo instead */}
      <b className="pin-title">{title}</b>
      {sub && <small className="muted">{sub}</small>}
      {/* ltr: digits are entered left to right, like the number itself */}
      <div className={"pin-dots" + (shake ? " shake" : "")} dir="ltr" key={shake} aria-label={t("lock.digits", { count: pin.length })}>
        {Array.from({ length: len ?? Math.max(MIN, pin.length) }, (_, i) => <i key={i} className={i < pin.length ? "on" : ""} />)}
      </div>
      <div className="pin-keys" dir="ltr">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => <button key={k} disabled={disabled} {...tap(k)}>{num(+k)}</button>)}
        {len ? (extra ?? <span />) : <button className="pin-ok" disabled={disabled || pin.length < MIN} {...tap("ok")} aria-label={t("common.confirm")}><Icon name="check" /></button>}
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

/** Covers the app until the PIN (or a finger) is given. */
export function LockScreen() {
  const [c] = useState(() => lockConf()!); // kept: forgetting deletes it while this is still on screen
  const [shake, setShake] = useState(0);
  const [wait, rewait] = useWait();
  const [bio, setBio] = useState(false);
  const tryBio = () => void biometricUnlock().then((ok) => { if (ok) unlockedByBiometric(); });
  useEffect(() => pushBack(() => { void App.minimizeApp(); }), []); // Android back leaves the app, it doesn't reach what's underneath
  useEffect(() => {
    if (!c.bio) return;
    biometricAvailable().then((a) => { setBio(a); if (a) tryBio(); });
  }, []);
  // asked here, not with confirmDialog: dialogs sit under the lock screen, and lifting them would show the app's over it
  const [forgetting, setForgetting] = useState<"ask" | "busy" | null>(null);
  const forget = () => { setForgetting("busy"); removeLock(true); void logoutAll(); }; // logout reloads
  return (
    <div className="lock-screen wallpaper" role="dialog" aria-modal="true" aria-label={t("lock.locked")}>
      <img className="login-logo" src={logo} alt="" />
      {forgetting ? (
        <div className="lock-forget">
          <p>{t("lock.forgetBody")}</p>
          <div className="modal-actions">
            <button disabled={forgetting === "busy"} onClick={() => setForgetting(null)}>{t("common.cancel")}</button>
            <button className="danger" disabled={forgetting === "busy"} onClick={forget}>{forgetting === "busy" ? t("lock.signingOut") : t("lock.signOutAll")}</button>
          </div>
        </div>
      ) : <>
      <PinPad title={t("lock.enter")} len={c.len} shake={shake} disabled={wait > 0}
        sub={wait > 0 ? t("lock.wait", { count: wait }) : undefined}
        extra={bio ? <button className="pin-bio" onClick={tryBio} aria-label={t("lock.fingerprint")}><Icon name="fingerprint" /></button> : undefined}
        onDone={(pin) => void unlock(pin).then((ok) => { if (!ok) { setShake((n) => n + 1); rewait(); navigator.vibrate?.(200); } })} />
      <button className="plain lock-forgot" onClick={() => setForgetting("ask")}>{t("lock.forgot")}</button>
      </>}
    </div>
  );
}

const AFTER: [number, string][] = [[0, t("lock.now")], [1, t("lock.after", { span: t("span.minutes", { count: 1 }) })], [5, t("lock.after", { span: t("span.minutes", { count: 5 }) })], [60, t("lock.after", { span: t("span.hours", { count: 1 }) })]];

/** Settings › App lock: set a PIN; once there is one, the current PIN first, then timing, fingerprint, change, remove. */
export function LockSettings({ onClose, frame = (title, body) => <Sheet title={title} onClose={onClose}>{body}</Sheet> }:
  { onClose: () => void; frame?: (title: string, body: ReactNode) => ReactNode }) {
  const [conf, setConf] = useState(lockConf);
  const [step, setStep] = useState<"verify" | "new" | "repeat" | "options">(conf ? "verify" : "new");
  const [first, setFirst] = useState("");
  const [shake, setShake] = useState(0);
  const [wait, rewait] = useWait();
  const [bioOk, setBioOk] = useState(false);
  useEffect(() => { biometricAvailable().then(setBioOk); }, []);
  const refresh = () => setConf(lockConf());
  const wrong = () => { setShake((n) => n + 1); navigator.vibrate?.(200); };

  return frame(t("lock.title"), <>
      {step === "verify" && conf && (
        <PinPad title={t("lock.current")} len={conf.len} shake={shake} disabled={wait > 0}
          sub={wait > 0 ? t("lock.wait", { count: wait }) : undefined}
          onDone={(pin) => void checkPin(pin).then((ok) => { if (ok) setStep("options"); else { wrong(); rewait(); } })} />
      )}
      {step === "new" && (
        <PinPad title={t("lock.new")} sub={t("lock.range", { min: MIN, max: MAX })} shake={shake}
          onDone={(pin) => { setFirst(pin); setStep("repeat"); }} />
      )}
      {step === "repeat" && (
        <PinPad title={t("lock.again")} len={first.length} shake={shake}
          onDone={(pin) => {
            if (pin !== first) { wrong(); setStep("new"); toast(t("lock.mismatch")); return; }
            void setPin(pin).then(() => { refresh(); setStep("options"); toast(t("lock.on")); });
          }} />
      )}
      {step === "options" && conf && <>
        <Card hint={t("lock.about")}>
          <SelectRow icon="clock" title={t("lock.auto")} value={conf.after} options={AFTER} onChange={(v) => { setLockOpts({ after: v }); refresh(); }} />
          {bioOk && <SwitchRow icon="fingerprint" title={t("lock.bio")} checked={conf.bio} onChange={(on) => { setLockOpts({ bio: on }); refresh(); }} />}
          <button className="ti-row" onClick={() => setStep("new")}><Icon name="lock" size={22} /><span><b>{t("lock.change")}</b></span></button>
        </Card>
        <button className="danger" onClick={() => { removeLock(); onClose(); toast(t("lock.off")); }}>{t("lock.turnOff")}</button>
      </>}
  </>);
}
