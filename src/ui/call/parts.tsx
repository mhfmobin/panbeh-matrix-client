import { t } from "../../i18n.ts";
import { useEffect, useState } from "react";
import { Icon, type IconName } from "../../icons.tsx";
import { errText } from "../common.tsx";
import { alertDialog } from "../dialog.tsx";

export const run = (p: Promise<unknown> | void) => { p?.catch((e) => alertDialog(errText(e))); };

export function CallBtn({ icon, label, on, ok, danger, onClick }: { icon: IconName; label: string; on?: boolean; ok?: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button className={"call-btn" + (on ? " on" : "") + (ok ? " ok" : "") + (danger ? " end" : "")} onClick={onClick} title={label} aria-label={label} aria-pressed={on}>
      <Icon name={icon} size={26} />
    </button>
  );
}

/** Date.now(), re-rendering every second while on. */
export function useClock(on: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
