// Voice messages as text (Telegram's): a button at the end of the player turns the message into text, shown under it in
// the same bubble; a second tap hides it, a third shows it again. The text is worked out on this device by voice typing's
// engine (speech.ts), so it works offline and in encrypted chats. It's kept only in memory, for this run of the app:
// an encrypted chat's words never land on the disk.
import { lang, rtl, t } from "../i18n.ts";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { MatrixEvent } from "matrix-js-sdk";
import { mediaUrl } from "../matrix.ts";
import { textDir } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { RATE, hasSound, mono, toInt16 } from "../pcm.ts";
import { packOf, speechStatus, transcribe } from "../speech.ts";
import { AudioPlayer, trackFor } from "./Voice.tsx";
import { toast } from "./common.tsx";
import { confirmDialog } from "./dialog.tsx";
import { downloadSpeechPacks, speechMB } from "./VoiceTyping.tsx";

/** busy: being worked out; text: what was said ("" when no speech was heard). open: shown under the player. */
type Entry = { busy: boolean; text: string | null; open: boolean };
const entries = new Map<string, Entry>();
const subs = new Set<() => void>();
const set = (id: string, e: Partial<Entry> | null) => {
  if (e) entries.set(id, { busy: false, text: null, open: false, ...entries.get(id), ...e });
  else entries.delete(id);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const useEntry = (id: string) => useSyncExternalStore(subscribe, () => entries.get(id));

/** The engine is in this build (asked once): the button shows only then. */
let available: Promise<boolean> | null = null;
function useAvailable() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    let live = true;
    void (available ??= speechStatus().then((s) => !!s)).then((v) => { if (live) setOk(v); });
    return () => { live = false; };
  }, []);
  return ok;
}

/** The voice message's audio as the engine takes it: 16 kHz mono. The browser decodes it (Opus, AAC, MP3...) and
 *  resamples it to the context's rate. */
async function decode(url: string): Promise<Int16Array> {
  const buf = await (await fetch(url)).arrayBuffer();
  const a = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(buf);
  return toInt16(mono(Array.from({ length: a.numberOfChannels }, (_, i) => a.getChannelData(i))));
}

/** Language detection was offered once already (to someone whose speech pack came without it): not again. */
const LID_ASKED = "panbeh.voiceTextLidAsked";

/** The speech pack on the device, after asking to download it the first time, with language detection, which tells a
 *  Persian message from an English one. False when there's no engine, or the download was declined or failed. */
async function ready() {
  const s = await speechStatus();
  if (!s) return false;
  const voice = packOf(s, "voice"), lid = packOf(s, "lid");
  if (!voice.downloaded) {
    // a download already under way (from Settings or voice typing) is joined without asking again
    if (voice.downloading) return downloadSpeechPacks([voice, ...(lid.downloading ? [lid] : [])]);
    const get = [voice, ...(lid.downloaded ? [] : [lid])];
    if (!await confirmDialog(t("voiceText.downloadQ", { mb: speechMB(get.reduce((n, p) => n + p.bytes, 0)) }), { ok: t("dictate.download") })) return false;
    return downloadSpeechPacks(get);
  }
  // voice typing's "speech only": without detection, a message is heard in the app's language. Offered once.
  if (!lid.downloaded && !lid.downloading && !localStorage.getItem(LID_ASKED)) {
    localStorage.setItem(LID_ASKED, "1");
    if (await confirmDialog(t("voiceText.lidQ", { mb: speechMB(lid.bytes) }), { ok: t("dictate.download") })) await downloadSpeechPacks([lid]);
  }
  return true;
}

/** Messages between a tap and their text's start (the download dialog): a second tap does nothing. */
const asking = new Set<string>();

async function run(ev: MatrixEvent) {
  const id = ev.getId()!;
  if (entries.get(id)?.busy || asking.has(id)) return;
  asking.add(id);
  try {
    if (!await ready()) return;
  } finally {
    asking.delete(id);
  }
  set(id, { busy: true, open: true });
  try {
    const url = await mediaUrl(ev.getContent() as Parameters<typeof mediaUrl>[0]);
    if (!url) throw new Error(t("voice.unavailable"));
    const pcm = await decode(url);
    // in the app's language first; detection switches to the other when it hears it
    const text = hasSound(pcm) ? (await transcribe(pcm, "fa,en", lang === "en" ? "en" : "fa", true)).text : "";
    set(id, { busy: false, text });
  } catch (e) {
    set(id, null);
    toast((e as Error)?.message === "busy" ? t("voiceText.busy") : t("voiceText.failed"));
  }
}

/** A voice message's text while it's shown under the player (what Copy gives), else "". */
export function shownVoiceText(id: string | undefined) {
  const e = id ? entries.get(id) : undefined;
  return e?.open && !e.busy && e.text ? e.text : "";
}

function toggle(ev: MatrixEvent) {
  const id = ev.getId()!, e = entries.get(id);
  if (e?.busy) return;
  if (e?.text != null) set(id, { open: !e.open });
  else void run(ev);
}

/** A voice message in its bubble: the player with the button at its end, and the text under it once asked for. */
export function VoiceMessage({ ev }: { ev: MatrixEvent }) {
  const id = ev.getId()!;
  const e = useEntry(id);
  const can = useAvailable() && !!ev.getId() && !ev.status; // not while it's still being sent
  const label = e?.busy ? t("voiceText.working") : e?.open ? t("voiceText.hide") : t("voiceText.show");
  const button = can && (
    <button className="voice-stt" onClick={() => toggle(ev)} title={label} aria-label={label} aria-expanded={!!e?.open} aria-busy={!!e?.busy}>
      {e?.busy ? <span className="spinner inline" /> : <Icon name={e?.open ? "up" : "stt"} size={18} />}
    </button>
  );
  return (
    <>
      <AudioPlayer track={trackFor(ev)} end={button || undefined} />
      {e?.open && (e.busy ? (
        <div className="voice-shim" role="status" aria-label={t("voiceText.working")}><i style={{ width: "100%" }} /><i style={{ width: "86%" }} /><i style={{ width: "52%" }} /></div>
      ) : e.text ? (
        <p className="msg-text voice-text" dir={textDir(e.text)}>{e.text}</p>
      ) : (
        <div className="voice-note" dir={rtl ? "rtl" : "ltr"}><Icon name="info" size={15} /><span>{t("voiceText.none")}</span></div>
      ))}
    </>
  );
}
