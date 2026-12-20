import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { BUNDLED, CDN_160, CDN_64, EMOJI_RE, PACK_BYTES, PACK_SHA256, bundledUrl, cdnUrl, fallbackUrl, fileName, isEmojiSrc, packEntries, packIndexLength } from "./emojiCore.ts";

const files = new Set(readdirSync(new URL("../public/" + "assets/emoji-apple-16/", import.meta.url)).map((f) => f.replace(/\.webp$/, "")));
const emojiIn = (s: string) => (EMOJI_RE ? s.split(EMOJI_RE).filter((_, i) => i % 2) : []);
type Raw = { unicode: string; group?: number; skins?: { unicode: string }[] };
const picker = (JSON.parse(readFileSync(new URL("../node_modules/emojibase-data/en/compact.json", import.meta.url), "utf8")) as Raw[])
  .filter((e) => e.group != null && e.group !== 2); // as Emoji.tsx: no skin-tone components, no bare regional indicators

// Apple's 16.0 set has no picture for these: they show as the system's emoji (jsx-runtime's fallback)
const NOT_IN_APPLE_16 = new Set(["1faea", "1faef", "1fac8", "1f9d1-200d-1fa70", "1facd", "1f6d8", "1fa8a", "1fa8e", "2640-fe0f", "2642-fe0f", "2695-fe0f"]);

test("the emoji in the reported messages each have a picture that message HTML keeps", () => {
  // formatted messages (a heading, bold, a link, an edited list) showed a broken picture beside each of these
  const lines = ["موفق شدم ✅", "آپدیت کردم و شد ✳️", "اپدیت کردم و نشد ❌", "🚨 نکته بسیار مهم درباره Recovery Key", "🔗 لینک راهنمای ویدئویی"];
  const found = lines.flatMap(emojiIn);
  assert.deepEqual(found, ["✅", "✳️", "❌", "🚨", "🔗"]);
  for (const u of found) {
    assert.ok(files.has(fileName(u)), `${u}: no file ${fileName(u)}.webp`);
    assert.ok(isEmojiSrc(bundledUrl(u)), `${u}: ${bundledUrl(u)} would be dropped from message HTML`);
  }
  assert.equal(bundledUrl("✳️"), BUNDLED + "2733-fe0f.webp"); // ✳ needs its FE0F to be an emoji: kept in the name
  assert.equal(bundledUrl("✅️"), BUNDLED + "2705.webp"); // ✅ is an emoji anyway: an FE0F after it isn't in the name
});

test("every emoji in the picker has a bundled picture, but for the few Apple's set lacks", () => {
  const missing = picker.map((e) => fileName(e.unicode)).filter((n) => !files.has(n));
  assert.deepEqual(new Set(missing), NOT_IN_APPLE_16);
  // the text splitter finds the same emoji (some picker entries carry an extra FE0F the splitter leaves as text)
  for (const e of picker) for (const u of emojiIn(e.unicode)) assert.ok(files.has(fileName(u)) || NOT_IN_APPLE_16.has(fileName(u)), `${e.unicode} → ${u}`);
});

test("every bundled picture's address passes the message HTML filter", () => {
  assert.equal(files.size, 1908);
  for (const f of files) assert.ok(isEmojiSrc(BUNDLED + f + ".webp"), f);
});

test("skin tones, big ones, kept copies and the system fallback pass the filter too", () => {
  const tone = picker.find((e) => fileName(e.unicode) === "1f44d")!.skins![0].unicode; // 👍 with a tone
  assert.ok(!files.has(fileName(tone))); // skin tones aren't bundled: jsDelivr
  assert.ok(cdnUrl(tone).startsWith(CDN_64) && isEmojiSrc(cdnUrl(tone)));
  assert.ok(cdnUrl("🚨", true).startsWith(CDN_160) && isEmojiSrc(cdnUrl("🚨", true)));
  assert.ok(isEmojiSrc("blob:https://localhost/8f1c2a"));
  assert.ok(isEmojiSrc(fallbackUrl("🫪")));
});

test("other picture addresses are still dropped from message HTML", () => {
  for (const s of ["", "https://evil.example/x.png", "http://cdn.jsdelivr.net/x.png", "javascript:alert(1)", "data:text/html,<b>x</b>",
    "data:image/png;base64,AAAA", BUNDLED + "../../index.html", BUNDLED + "2705.webp?x", "/assets/other/2705.webp", "mxc://server/id"])
    assert.ok(!isEmojiSrc(s), s);
});

test("the Emojis pack holds every emoji's 160px picture, skin tones too, and is the file the app checks it against", async () => {
  const { createHash } = await import("node:crypto");
  const pack = readFileSync(new URL("../packs/emoji-apple-160.pack", import.meta.url));
  assert.equal(pack.length, PACK_BYTES);
  assert.equal(createHash("sha256").update(pack).digest("hex"), PACK_SHA256);
  const n = packIndexLength(new Uint8Array(pack.subarray(0, 8)));
  assert.ok(n);
  const at = packEntries(new TextDecoder().decode(pack.subarray(8, 8 + n)), n);
  for (const f of files) assert.ok(at.has(f), f); // every bundled one
  // and the skin tones Apple's 16.0 set has (newer ones, like 👯🏻, show as the system's emoji)
  for (const base of ["👍", "👋", "🙏"]) {
    const tones = picker.find((e) => fileName(e.unicode) === fileName(base))!.skins!;
    assert.ok(tones.length >= 5, base);
    for (const s of tones) for (const u of emojiIn(s.unicode)) assert.ok(at.has(fileName(u)), `${s.unicode}: no ${fileName(u)} in the pack`);
  }
  assert.equal(at.size, 3783);
  let end = 8 + n;
  for (const [name, [a, b]] of at) {
    assert.ok(a >= end && b > a && b <= pack.length, name);
    const p = pack.subarray(a, b);
    assert.equal(p.toString("latin1", 0, 4) + p.toString("latin1", 8, 12), "RIFFWEBP", name);
    end = Math.max(end, b);
  }
  assert.equal(end, pack.length);
  assert.equal(packIndexLength(new Uint8Array(8)), null);
});
