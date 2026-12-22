import { DICTS, LANGS, lang, rtl, setLang, t, type Lang } from "../i18n.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { login, loginMode, register, registerInfo, startOAuth, type RegisterInfo } from "../matrix.ts";
import { normalizeServer } from "../logic.ts";
import { errText } from "./common.tsx";
import { isDesktop } from "../desktop.ts";
import { Icon } from "../icons.tsx";
import { useSlider } from "./useSlider.ts";
import logo from "../logo.svg";

/** First start on a new install, before login: the logo, «پنبه», the languages as rows (one checked) and Continue. Continue saves and reloads into it. */
export function LangPick() {
  const [sel, setSel] = useState<Lang>(lang); // no choice yet: Persian is preselected
  return (
    <div className="login lv-a">
      <div className="lv-top" />
      <div className="lv-s0">
        <div className="lv-head">
          <img className="login-logo" src={logo} alt="" />
          <h1 lang="fa">{DICTS.fa["app.name"]}</h1>
          <p className="hint">{LANGS.map(([l], i) => <span key={l}>{i > 0 && " · "}<span lang={l} dir={l === "fa" ? "rtl" : "ltr"}>{DICTS[l]["lang.choose"]}</span></span>)}</p>
        </div>
        <div className="ti-card lv-card" role="radiogroup">
          {LANGS.map(([l, name]) => (
            <button key={l} type="button" role="radio" aria-checked={sel === l} className="ti-row lv-row" lang={l} onClick={() => setSel(l)}>
              <span><b>{name}</b></span>
              {sel === l && <span className="ti-end"><Icon name="check" size={22} /></span>}
            </button>
          ))}
        </div>
        <button className="primary lv-btn" onClick={() => setLang(sel)}><span>{LANGS.map(([l], i) => <span key={l}>{i > 0 && " · "}<span lang={l}>{DICTS[l]["login.continue"]}</span></span>)}</span></button>
      </div>
    </div>
  );
}

/** A field's direction from what is typed in it: the first letter decides, an empty one follows the page, digits and symbols alone read left to right. (dir="auto" itself
 *  would make an empty field LTR, and for passwords the global rule near `input[type="password"]` wins.) */
const fdir = (v: string) => {
  const c = v.match(/\p{L}/u)?.[0];
  return c ? (/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(c) ? "rtl" : "ltr") : v ? "ltr" : rtl ? "rtl" : "ltr";
};

// only here does M_FORBIDDEN mean bad credentials; elsewhere it's a missing permission
const loginErr = (e: unknown) => ((e as { errcode?: string })?.errcode === "M_FORBIDDEN" ? t("login.wrong") : errText(e));

/** A terms policy's name and link in our language, else its first one. */
const policyText = (p: Record<string, unknown>) =>
  (p[lang] ?? Object.values(p).find((v) => typeof v === "object")) as { name?: string; url?: string } | undefined;

export function Login({ onDone, initialError, onCancel }: { onDone: () => void; initialError?: unknown; onCancel?: () => void }) {
  const [server, setServer] = useState(localStorage.getItem("panbeh.lastServer") ?? "");
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ? errText(initialError) : "");
  const [inBrowser, setInBrowser] = useState(false); // desktop: the login page is open in the browser
  // "" = not checked yet (or unreachable)
  const [mode, setMode] = useState<"" | "checking" | "oauth" | "password">("");
  const [info, setInfo] = useState<RegisterInfo | null>(null); // null = the server doesn't take sign-ups here
  const [creating, setCreating] = useState(false);
  const [password2, setPassword2] = useState("");
  const [token, setToken] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [editServer, setEditServer] = useState(false); // the recognised server is a chip; tapping it opens the field again
  const [showPw, setShowPw] = useState(false);
  const [langMenu, setLangMenu] = useState(false);
  const tabs = useSlider<HTMLElement>();
  const latest = useRef(server);
  latest.current = server;

  async function check(s: string) {
    setMode("checking");
    try {
      const m = await loginMode(normalizeServer(s));
      const r = await registerInfo(normalizeServer(s), m).catch(() => null);
      if (latest.current === s) { setMode(m); setInfo(r); setEditServer(false); if (!r) setCreating(false); }
    } catch (err) {
      if (latest.current === s) { setMode(""); setError(errText(err)); }
    }
  }

  // once typing stops, ask the server how it logs in
  useEffect(() => {
    setMode("");
    setInfo(null);
    if (!server.trim()) return;
    const t = setTimeout(() => check(server), 700);
    return () => clearTimeout(t);
  }, [server]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === "") return check(server); // Enter before the check ran, or retry after an error
    if (creating && mode === "password" && password !== password2) return setError(t("register.mismatch"));
    setBusy(true);
    setError("");
    try {
      localStorage.setItem("panbeh.lastServer", server);
      if (mode === "oauth") {
        if (!await startOAuth(server, creating)) return setBusy(false); // navigates away; the desktop app opens the browser and stays
        if (isDesktop) { setInBrowser(true); setBusy(false); }
        return;
      }
      await (creating ? register(server, user, password, info!, token) : login(server, user, password));
      onDone();
    } catch (err) {
      setError(creating ? errText(err) : loginErr(err));
      setBusy(false);
    }
  }

  // the button stays off until every field is filled (and the terms accepted)
  const filled = mode === "password"
    ? !!user.trim() && !!password && (!creating || (!!password2 && (!info?.flow.includes("m.login.registration_token") || !!token.trim()) && (!info?.flow.includes("m.login.terms") || agreed)))
    : mode === "" ? !!server.trim() : true;
  const chip = (mode === "password" || mode === "oauth") && !editServer;
  const rows = mode === "password" || !chip;
  const other = LANGS.find(([l]) => l !== lang)!;
  const end = (l: string) => (l === "fa" ? "rtl" : "ltr");
  return (
    <div className="login lv-a">
      <div className="lv-top">
        {onCancel && <button type="button" className="lv-circ glass" aria-label={t("common.dismiss")} onClick={onCancel}><Icon name="back" size={24} /></button>}
        <span className="sp" />
        {/* named in the language it switches to, so someone who can't read this one finds it */}
        <button type="button" className="lv-pill glass" aria-label={t("lang.menu")} aria-haspopup="menu" aria-expanded={langMenu} onClick={() => setLangMenu(!langMenu)}>
          <Icon name="globe" size={18} /><span lang={other[0]} dir={end(other[0])}>{other[1]}</span>
        </button>
      </div>
      {langMenu && <>
        <div className="lv-menu-bg" onClick={() => setLangMenu(false)} />
        <div className="lv-menu glass" role="menu">
          {LANGS.map(([l, name]) => (
            <button key={l} type="button" role="menuitemradio" aria-checked={l === lang} className="ti-row" onClick={() => { setLangMenu(false); if (l !== lang) setLang(l); }}>
              <span><b lang={l}>{name}</b></span>
              {l === lang && <span className="ti-end"><Icon name="check" size={20} /></span>}
            </button>
          ))}
        </div>
      </>}
      <form className="lv-scroll" onSubmit={submit}>
        <div className="lv-head">
          <img className="login-logo" src={logo} alt="" />
          <h1>{t(creating ? "register.title" : "login.title")}</h1>
        </div>
        {info && <nav className="ti-tabs lv-tabs" role="tablist" ref={tabs} data-pill>
          {([false, true] as const).map((c) => (
            <button key={String(c)} type="button" role="tab" aria-selected={creating === c} className={creating === c ? "on" : ""} disabled={busy} onClick={() => { setCreating(c); setError(""); }}>
              {t(c ? "register.submit" : "login.signIn")}
            </button>
          ))}
        </nav>}
        {chip && <button type="button" className="lv-chip glass" onClick={() => setEditServer(true)}>
          <Icon name="check" size={18} /><bdi>{server}</bdi><Icon name="edit" size={16} />
        </button>}
        {rows && <div className="lv-fields">
          {!chip && <div className="lv-field">
            <label>
              <span>{t("login.server")}</span>
              <input dir="ltr" value={server} onChange={(e) => { setServer(e.target.value); setError(""); }} placeholder="matrix.example.org:8448" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} required autoFocus />
            </label>
            {mode === "checking" ? <span className="lv-end"><i className="spinner inline" /></span> : mode ? <span className="lv-end ok"><Icon name="check" size={22} /></span> : null}
          </div>}
          {mode === "password" && <>
            <div className="lv-field">
              <label>
                <span>{t("login.user")}</span>
                <input dir="ltr" value={user} onChange={(e) => setUser(e.target.value)} placeholder="ali" autoComplete="username" autoCapitalize="off" autoCorrect="off" spellCheck={false} required autoFocus />
              </label>
            </div>
            <div className="lv-field">
              <label>
                <span>{t("login.password")}</span>
                <input dir="ltr" type={showPw ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={creating ? "new-password" : "current-password"} placeholder=" " required />
              </label>
              <button type="button" className="eye" aria-label={t(showPw ? "login.hidePassword" : "login.showPassword")} aria-pressed={showPw} onClick={() => setShowPw(!showPw)}>
                <Icon name={showPw ? "eyeoff" : "eye"} size={22} />
              </button>
            </div>
            {/* sign-up's fields are always there, folded to nothing while signing in, so switching tabs unfolds them; disabled = not validated, not focusable */}
            {info && <div className={creating ? "lv-more on" : "lv-more"}><div><fieldset disabled={!creating}>
                  <div className="lv-field">
                    <label>
                      <span>{t("register.confirm")}</span>
                      <input dir="ltr" type={showPw ? "text" : "password"} value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" placeholder=" " required />
                    </label>
                  </div>
                  {info?.flow.includes("m.login.registration_token") && <div className="lv-field">
                    <label>
                      <span>{t("register.token")}</span>
                      <input dir={fdir(token)} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder=" " required />
                    </label>
                  </div>}
                  {info?.flow.includes("m.login.terms") && <label className="lv-terms">
                    <span>{t("register.terms")}{" "}
                      {info.policies.map(policyText).filter((p) => p?.url).map((p, i) => <span key={i}>{i > 0 && t("list.sep")}<a href={p!.url} target="_blank" rel="noopener">{p!.name || p!.url}</a></span>)}
                    </span>
                    <input type="checkbox" className="lv-cb" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required />
                    <i className="lv-ck"><Icon name="check" size={16} /></i>
                  </label>}
            </fieldset></div></div>}
          </>}
        </div>}
        {error && <p className="error lv-err" role="alert">{error}</p>}
        {inBrowser && !error && <p className="muted lv-note">{t("login.inBrowser")}</p>}
        <button className="primary lv-btn" disabled={busy || mode === "checking" || !filled}>
          {(busy || mode === "checking") && <i className="spinner" />}
          <span>{busy ? t(creating ? "register.busy" : "login.signingIn")
            : { "": t("login.continue"), checking: t("login.checking"), oauth: t(creating ? "register.oauth" : "login.oauth"), password: t(creating ? "register.submit" : "login.signIn") }[mode]}</span>
        </button>
      </form>
    </div>
  );
}
