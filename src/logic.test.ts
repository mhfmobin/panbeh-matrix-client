import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFolderOrder, dmSpaces, moveFolder, byListOrder, endpointOf, inArchive, isUnread, parseStats, fmtStats, AUTO_DL_DEFAULT, dlStep, dlOn, setDlKind, devicePlatform, viewChain, mergeAutoDl, shouldAutoDl, blurhashEncode, blurhashDecode, scheduleDays, fmtSpan, scheduleLabel, deriveDraftKey, sealDraft, openDraft, recentSenders, sortThreads, togglePick, galleryView, sheetSize, albumUploads, settledAlbums, handOver, reorderImages, reorderPack, orderAs, withOrder, orderedImages, orderPacks, latestEdit, codeErrors, nearestSlot, earliestPick, wheelHours, wheelMinutes, clampPick, scheduleDayChip, groupScheduled, isScheduledType } from "./logic.ts";
import { POLL_MAX, pollRows, dropEmptyRow, moveItem, pollMaxPicks, aliasLocalpart, buildRows, roomName, dayLabel, downsample, fmtDuration, inFolder, isUserId, formatMessage, parseGeoUri, spaceRooms, stamp, normalizeServer, normalize, matchRange, toEvict, hashPin, lockDelay, lastSeen, tallyPoll, fitSize, fitMenu, packImages, codeFrom, freeCode, cleanCode, padToRatio, mediaBox, isDarkMono, tintOf, toggleWrap, prefixLines, deleteBack, mentionRe, mentionRanges, cachedSlice, hashtagsOf, soleHashtag, isEmojiOnly, unreadSince, textScale, safeFileName, appDark, type Msg, MXID_SRC, profileGap, extractLinks, userCandidate } from "./logic.ts";

const T = new Date("2026-09-30T12:00:00").getTime();
const m = (id: string, sender: string, min: number, kind: Msg["kind"] = "msg"): Msg => ({ id, sender, ts: T + min * 60_000, kind });

test("groups same-sender bursts, splits on gap, sender, notice and day", () => {
  const rows = buildRows([
    m("a", "@x", 0), m("b", "@x", 1), m("c", "@x", 2), // one group
    m("d", "@x", 10),                                  // gap > 5min
    m("e", "@y", 11),                                  // other sender
    m("f", "@y", 12, "notice"), m("g", "@y", 13),      // notice breaks group
    m("h", "@y", 13 + 24 * 60),                        // next day
  ], T);
  const flags = Object.fromEntries(rows.filter((r) => r.type === "msg").map((r) => [r.id, `${+r.first}${+r.last}`]));
  assert.deepEqual(flags, { a: "10", b: "00", c: "01", d: "11", e: "11", g: "11", h: "11" });
  assert.deepEqual(rows.filter((r) => r.type === "day").map((r) => r.type === "day" && r.label), ["امروز", "۹ مهر"]);
});

test("dayLabel compares Jalali years, not Gregorian", () => {
  const now = new Date("2026-10-01T12:00:00").getTime();
  assert.equal(dayLabel(new Date("2026-02-15T12:00:00").getTime(), now), "۲۶ بهمن ۱۴۰۴"); // same Gregorian year, previous Jalali year
  assert.equal(dayLabel(new Date("2026-04-15T12:00:00").getTime(), now), "۲۶ فروردین");
});

test("folders", () => {
  const dm = { id: "1", isDM: true, unread: 0, spaces: [] };
  const grp = { id: "2", isDM: false, unread: 3, spaces: ["!s"] };
  assert.deepEqual(["all", "unread", "dms", "groups", "!s"].map((f) => [inFolder(dm, f), inFolder(grp, f)]),
    [[true, true], [false, true], [true, false], [false, true], [false, true]]);
});

test("spaceRooms follows sub-spaces and survives cycles", () => {
  const tree: Record<string, string[]> = { s: ["a", "sub"], sub: ["b", "s"], a: [], b: [] };
  assert.deepEqual([...spaceRooms("s", (id) => tree[id] ?? [])].sort(), ["a", "b", "s", "sub"]);
});

test("normalizeServer", () => {
  assert.equal(normalizeServer(" chat.example.org:8448/ "), "https://chat.example.org:8448");
  assert.equal(normalizeServer("http://localhost:8008"), "http://localhost:8008");
});

test("user IDs and alias suggestions", () => {
  assert.ok(isUserId("@b:localhost"));
  assert.ok(isUserId(" @alice:matrix.org:8448 "));
  assert.ok(!isUserId("alice"));
  assert.ok(!isUserId("@alice"));
  assert.ok(!isUserId("#room:server"));
  assert.equal(aliasLocalpart("My Cool Group!"), "my-cool-group");
  assert.equal(aliasLocalpart("گروه دوستان"), "");
  assert.match(stamp(T, T), /^امروز، /);
});

test("voice helpers", () => {
  assert.equal(fmtDuration(65_400), "۱:۰۵");
  assert.equal(fmtDuration(0), "۰:۰۰");
  assert.deepEqual(downsample([1, 2, 3, 4], 2), [512, 1024]);
  assert.deepEqual(downsample([0, 5], 4), [0, 0, 1024, 1024]);
  assert.deepEqual(downsample([]), []);
});

test("parseGeoUri", () => {
  assert.deepEqual(parseGeoUri("geo:35.6892,51.389;u=20"), { lat: 35.6892, lon: 51.389, acc: 20 });
  assert.deepEqual(parseGeoUri("geo:-1.5,2,100;crs=wgs84;u=3.5"), { lat: -1.5, lon: 2, acc: 3.5 });
  assert.deepEqual(parseGeoUri("geo:1,2"), { lat: 1, lon: 2, acc: undefined });
  assert.equal(parseGeoUri("https://x"), null);
  assert.equal(parseGeoUri(undefined), null);
});

test("tallyPoll: latest vote wins, spoiled votes erase, max truncates", () => {
  const { voters, picks } = tallyPoll([
    { sender: "@a", ts: 1, answers: ["x"] },
    { sender: "@a", ts: 2, answers: ["y"] },      // changed vote
    { sender: "@b", ts: 1, answers: ["x"] },
    { sender: "@b", ts: 3, answers: ["nope"] },   // spoiled: b now has no vote
    { sender: "@c", ts: 1, answers: ["x", "y"] }, // single choice: only x counts
    { sender: "@d", ts: 1, answers: "x" },        // malformed
  ], ["x", "y"], 1);
  assert.deepEqual(Object.fromEntries(voters), { x: ["@c"], y: ["@a"] });
  assert.deepEqual([...picks.keys()].sort(), ["@a", "@c"]);
});

test("formatMessage", () => {
  const ali = { name: "Ali", id: "@ali:hs" }, aliR = { name: "Ali Reza", id: "@ar:hs" };
  assert.equal(formatMessage("hi\nthere", [ali]), null);
  assert.deepEqual(formatMessage("@Ali Reza & @Ali\n<b>", [ali, aliR]), {
    html: '<a href="https://matrix.to/#/@ar:hs">Ali Reza</a> &#38; <a href="https://matrix.to/#/@ali:hs">Ali</a><br>&#60;b&#62;',
    ids: ["@ar:hs", "@ali:hs"],
  });
});

test("formatMessage markdown", () => {
  const h = (s: string, m: { name: string; id: string }[] = []) => formatMessage(s, m)?.html ?? null;
  assert.equal(h("**b** *i* _j_ ~~s~~ ||x||"), "<strong>b</strong> <em>i</em> <em>j</em> <del>s</del> <span data-mx-spoiler>x</span>");
  assert.equal(h("snake_case_names and 2*3*4"), null);
  assert.equal(h("hi @ali_b:server _x_", [{ name: "ali_b:server", id: "@ali_b:server" }]),
    'hi <a href="https://matrix.to/#/@ali_b:server">ali_b:server</a> <em>x</em>');
  assert.equal(h("**hey @Ali**", [{ name: "Ali", id: "@ali:hs" }]), '<strong>hey <a href="https://matrix.to/#/@ali:hs">Ali</a></strong>');
  assert.equal(h("`*a* _b_` *c*"), "<code>*a* _b_</code> <em>c</em>");
  assert.equal(h("**<b>**"), "<strong>&#60;b&#62;</strong>");
  assert.equal(h("> a\n> *b*\nc"), "<blockquote>a<br><em>b</em></blockquote>c");
  assert.equal(h("x\n```js\nlet _a_ = 1;\n*z*\n```\ny"), 'x<pre><code class="language-js">let _a_ = 1;\n*z*</code></pre>y');
  assert.equal(h("[a_b](https://x.io/a_b_c?q=1&r=2)"), '<a href="https://x.io/a_b_c?q=1&#38;r=2">a_b</a>');
  assert.equal(h("[a](javascript:alert(1))"), null);
  assert.equal(h("```@Ali```", [{ name: "Ali", id: "@ali:hs" }]), "<pre><code>@Ali</code></pre>");
  assert.equal(h("> q\n```\nc\n```\n- a\n```b```"), "<blockquote>q</blockquote><pre><code>c</code></pre><ul><li>a</li></ul><pre><code>b</code></pre>");
  assert.equal(h("a ```b``` c"), "a <pre><code>b</code></pre> c");
  assert.equal(h("# تست"), "<h1>تست</h1>");
  assert.equal(h("a\n## **b**\nc"), "a<h2><strong>b</strong></h2>c");
  assert.equal(h("#tag and #### x"), null);
  assert.equal(h("x\n- a\n* *b*\ny"), "x<ul><li>a</li><li><em>b</em></li></ul>y");
  assert.equal(h("1. a\n2. b"), "<ol><li>a</li><li>b</li></ol>");
  assert.equal(h("۳. a\n۴. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(h("__u__ snake__case__x ***bi***"), "<u>u</u> snake__case__x <em><strong>bi</strong></em>");
});

test("hashtagsOf / soleHashtag", () => {
  assert.deepEqual(hashtagsOf("hi #tag, (#سلام) #می\u200cخواهم #tag_1."), ["tag", "سلام", "می\u200cخواهم", "tag_1"]);
  assert.deepEqual(hashtagsOf("#room:server.org x.com/#a a#b #123 # heading ##x &#38;"), []);
  assert.deepEqual(hashtagsOf("#a\u200c b"), ["a"]);
  assert.equal(soleHashtag(" #Tag "), "tag");
  assert.equal(soleHashtag("#tag x"), null);
  assert.equal(soleHashtag("tag"), null);
});

test("toggleWrap / prefixLines", () => {
  assert.deepEqual(toggleWrap("a word b", 2, 7, "**"), { text: "a **word** b", a: 4, b: 8 });
  assert.deepEqual(toggleWrap("a **word** b", 4, 8, "**"), { text: "a word b", a: 2, b: 6 });
  assert.deepEqual(toggleWrap("a **word** b", 4, 8, "*"), { text: "a ***word*** b", a: 5, b: 9 }); // italic over bold
  assert.deepEqual(toggleWrap("***w***", 3, 4, "*"), { text: "**w**", a: 2, b: 3 });
  assert.deepEqual(toggleWrap("***w***", 3, 4, "**"), { text: "*w*", a: 1, b: 2 });
  assert.deepEqual(toggleWrap("x word ", 1, 7, "~~"), { text: "x ~~word~~ ", a: 4, b: 8 }); // edge spaces left out
  assert.equal(toggleWrap("a  b", 1, 3, "**"), null);
  assert.deepEqual(toggleWrap("a\nb", 0, 3, "`"), { text: "```\na\nb\n```", a: 4, b: 7 });
  assert.deepEqual(toggleWrap("```\na\nb\n```", 4, 7, "`"), { text: "a\nb", a: 0, b: 3 });
  assert.deepEqual(prefixLines("x\nab\ncd\ny", 3, 6, "> "), { text: "x\n> ab\n> cd\ny", a: 2, b: 11 });
  assert.deepEqual(prefixLines("x\n> ab\n> cd\ny", 2, 11, "> "), { text: "x\nab\ncd\ny", a: 2, b: 7 });
});

test("normalize", () => {
  assert.equal(normalize("Hello كتاب ي می\u200cروم"), "hello کتاب ی میروم");
  assert.equal(normalize("می\u200cروم"), normalize("ميروم"));
});

test("Farsi room names, invite falls back to the inviter", () => {
  assert.equal(roomName({ name: "Team" }), null);
  assert.equal(roomName({ names: ["علی"], count: 2 }), "علی");
  assert.equal(roomName({ names: ["علی", "سارا"], count: 3 }), "علی و سارا");
  assert.equal(roomName({ names: ["علی", "سارا"], count: 6 }), "علی و ۴ نفر دیگر");
  assert.equal(roomName({ names: ["علی"], count: 2, subtype: "Inviting" }), "در حال دعوت از علی");
  assert.equal(roomName({ names: [], count: 3 }), "گفتگوی خالی");
  assert.equal(roomName({ oldName: "علی" }), "گفتگوی خالی (قبلاً علی)");
  assert.equal(roomName({}, "@bob:hs"), "@bob:hs");
});

import { contentLinks, mediaKind } from "./logic.ts";

test("shared media: classify content and pull links out of the text, not the reply quote", () => {
  const msg = (c: Record<string, unknown>) => mediaKind("m.room.message", c);
  assert.deepEqual([msg({ msgtype: "m.image" }), msg({ msgtype: "m.video" }), msg({ msgtype: "m.file" }), msg({ msgtype: "m.audio" })], ["media", "media", "file", "audio"]);
  assert.equal(mediaKind("m.sticker", { url: "mxc://a/b" }), null);
  assert.equal(msg({ msgtype: "m.text", body: "سلام" }), null);
  assert.equal(msg({ msgtype: "m.text", body: "> <@a:x> see https://old.example\n\nthanks" }), null);
  assert.deepEqual(contentLinks({ body: "a https://x.org/p?q=1, and (http://y.io) again https://x.org/p?q=1." }), ["https://x.org/p?q=1", "http://y.io"]);
});

test("archive, marked unread and list order", () => {
  const base = { id: "1", isDM: true, unread: 0, spaces: [] };
  const arch = { ...base, archived: true };
  assert.deepEqual([inFolder(arch, "all"), inFolder(arch, "archive"), inFolder(arch, "dms")], [false, true, false]);
  assert.ok(!inArchive({ ...arch, unread: 2 }), "unmuted chat with new messages comes back");
  assert.ok(inArchive({ ...arch, unread: 2, muted: true }), "muted ones stay archived");
  assert.ok(!inFolder(base, "archive"));
  assert.ok(isUnread({ ...base, marked: true }) && inFolder({ ...base, marked: true }, "unread"));
  const rows = [{ id: "old", invite: false, ts: 1 }, { id: "pin", invite: false, pinned: true, ts: 0 }, { id: "new", invite: false, ts: 5 }, { id: "inv", invite: true, ts: 0 }];
  assert.deepEqual(rows.sort(byListOrder).map((r) => r.id), ["inv", "pin", "new", "old"]);
});

import { keepSaved } from "./logic.ts";
test("a chat's saved row stands in only for the same message still decrypting, or for none loaded", () => {
  assert.ok(keepSaved("$a", { id: "$a", pending: true }), "decrypting again on open");
  assert.ok(!keepSaved("$a", { id: "$a", pending: false }), "decrypted: the live one");
  assert.ok(!keepSaved("$a", { id: "$b", pending: true }), "a newer message arrived meanwhile");
  assert.ok(keepSaved("$a", undefined), "no message loaded yet");
  assert.ok(!keepSaved(undefined, undefined), "nothing saved");
});

import { isGif, withGif, withoutGif, hasGif } from "./logic.ts";

test("gifs: mau flag or gif image; saving moves to the front without duplicates", () => {
  assert.ok(isGif({ msgtype: "m.video", info: { "fi.mau.gif": true } }));
  assert.ok(isGif({ msgtype: "m.image", info: { mimetype: "image/gif" } }));
  assert.ok(!isGif({ msgtype: "m.video", info: { mimetype: "video/mp4" } }));
  const a = { msgtype: "m.video", body: "a", url: "mxc://hs/a" }, b = { msgtype: "m.video", body: "b", file: { url: "mxc://hs/b" } };
  const list = withGif(withGif(withGif([], a), b), a);
  assert.deepEqual(list.map((g) => g.body), ["a", "b"]);
  assert.ok(hasGif(list, b) && !hasGif(withoutGif(list, b), b));
  assert.equal(Array.from({ length: 120 }, (_, i) => ({ ...a, url: `mxc://hs/${i}` })).reduce(withGif, [] as typeof list).length, 100);
});

test("unread divider goes after the last read message and splits its burst", () => {
  const msgs = [m("a", "@x", 0), m("b", "@x", 1), m("c", "@x", 2)];
  const rows = buildRows(msgs, T, "a");
  assert.deepEqual(rows.map((r) => (r.type === "msg" ? `${r.id}${+r.first}${+r.last}` : r.type)), ["day", "a11", "unread", "b10", "c01"]);
  assert.ok(!buildRows(msgs, T, "c").some((r) => r.type === "unread")); // nothing after it
  assert.ok(!buildRows(msgs, T).some((r) => r.type === "unread"));
});

import { errorText, levelAt, levelChanges, levelOptions, roleLabel, supportsKnock, supportsKnockRestricted, supportsRestricted, upgradeTarget, withLevel } from "./logic.ts";

test("power level settings", () => {
  const pl = { kick: 100, events: { "m.room.name": 100, "m.room.message": 50 }, state_default: 75, users: { "@a": 100 } };
  assert.deepEqual(["kick", "ban", "invite", "redact", "notifications.room", "events.m.room.name", "events.m.room.topic", "events_default"].map((k) => levelAt(pl, k)),
    [100, 50, 0, 50, 50, 100, 75, 50]);
  assert.equal(levelAt({}, "events.m.room.topic"), 50);
  assert.deepEqual(withLevel(pl, "events.m.room.topic", 0).events, { "m.room.name": 100, "m.room.message": 50, "m.room.topic": 0 });
  assert.deepEqual(withLevel(pl, "notifications.room", 100).notifications, { room: 100 });
  const send = withLevel(pl, "events_default", 100); // drops the message override so the new level applies
  assert.deepEqual([send.events_default, send.events, send.users, send.kick], [100, { "m.room.name": 100 }, { "@a": 100 }, 100]);
  const roles: [number, string][] = [[0, "عضو"], [50, "ناظر"], [100, "مدیر"]];
  assert.deepEqual(levelOptions(roles, 50, 0), [[0, "عضو"], [50, "ناظر"]]);
  assert.deepEqual(levelOptions(roles, 100, 75).map(([l, t]) => `${l}:${t}`), ["0:عضو", "50:ناظر", "75:سطح ۷۵", "100:مدیر"]);
  assert.deepEqual(levelOptions(roles, 50, 100).map(([l]) => l), [0, 50, 100]); // current above mine stays shown
});

test("matrix error codes", () => {
  assert.equal(errorText("M_LIMIT_EXCEEDED", { retry_after_ms: 2500 }), "درخواست‌ها زیاد بود؛ ۳ ثانیه‌ی دیگر دوباره امتحان کنید.");
  assert.equal(errorText("M_FORBIDDEN"), "اجازه‌ی این کار را ندارید.");
  assert.equal(errorText("M_SOMETHING_NEW"), undefined); // the server's own text is shown
  assert.equal(errorText(undefined), undefined);
});

test("room admin helpers", () => {
  assert.deepEqual([Infinity, 100, 75, 50, 25, 0].map(roleLabel), ["مالک", "مدیر", "ناظر", "ناظر", "سطح ۲۵", null]);
  assert.deepEqual(["6", "7", "10", "org.example.v1", "", undefined].map(supportsKnock), [false, true, true, false, false, false]);
  assert.deepEqual(["7", "8", "9", "10", "12", "org.example.v1"].map(supportsRestricted), [false, true, true, true, true, false]);
  assert.deepEqual(["8", "9", "10", "11"].map(supportsKnockRestricted), [false, false, true, true]);
  const rv = { default: "10", available: { "9": "stable", "10": "stable", "11": "stable", "org.example.x": "unstable" } };
  assert.deepEqual(["9", "10", "11", "org.example.x", "org.gone"].map((v) => upgradeTarget(v, rv)), ["10", null, null, "10", "10"]);
  assert.equal(upgradeTarget("1", undefined), null);
  assert.deepEqual(levelChanges({ users: { "@a": 100, "@b": 50 } }, { users: { "@a": 100, "@c": 50 }, users_default: 0 }),
    [{ id: "@b", from: 50, to: 0 }, { id: "@c", from: 0, to: 50 }]);
});

import { decryptKeyFile, encryptKeyFile } from "./keyfile.ts";

test("Megolm key file: Element's test vector, round trip, wrong passphrase", async () => {
  const element = "-----BEGIN MEGOLM SESSION DATA-----\nAXNhbHRzYWx0c2FsdHNhbHSIiIiIiIiIiIiIiIiIiIiIAAAACmIRUW2OjZ3L2l6j9h0lHlV3M2dx\ncissyYBxjsfsAndErh065A8=\n-----END MEGOLM SESSION DATA-----";
  assert.equal(await decryptKeyFile(element, "password"), "plain");
  const json = JSON.stringify([{ session_id: "s", room_id: "!r:hs", text: "سلام ".repeat(100) }]);
  const file = await encryptKeyFile(json, "رمز", 1000);
  assert.equal(await decryptKeyFile(file, "رمز"), json);
  await assert.rejects(decryptKeyFile(file, "wrong"), /عبارت عبور/);
});

test("lastSeen buckets", () => {
  const ago = (min: number) => T - min * 60_000;
  assert.equal(lastSeen(true, undefined, T), "آنلاین");
  assert.equal(lastSeen(false, undefined, T), null);
  assert.equal(lastSeen(false, ago(0.2), T), "چند لحظه پیش");
  assert.equal(lastSeen(false, ago(5), T), "آخرین بازدید ۵ دقیقه پیش");
  assert.equal(lastSeen(false, ago(90), T), "آخرین بازدید امروز، ۱۰:۳۰");
  assert.equal(lastSeen(false, ago(24 * 60), T), "آخرین بازدید دیروز، ۱۲:۰۰");
});

test("fitSize downscales the long side and never upscales", () => {
  assert.deepEqual(fitSize(4000, 3000), { w: 1280, h: 960 });
  assert.deepEqual(fitSize(3000, 4000), { w: 960, h: 1280 });
  assert.deepEqual(fitSize(800, 600), { w: 800, h: 600 });
});

import { led, linesOf, textDir } from "./logic.ts";
test("linesOf: only lines that read the other way are marked, and nothing is lost", () => {
  const text = "React یک کتابخانه است.\nEnglish only (v2.0).\n123\nو فارسی.";
  const lines = linesOf(text, textDir(text));
  assert.equal(lines.map((l) => l.text).join(""), text);
  assert.deepEqual(lines.map((l) => l.dir), [undefined, "ltr", undefined, undefined]);
  assert.equal(led("iPhone جدید معرفی شد")[0], "\u200f");
  assert.equal(led("hello"), "hello");
});
test("textDir: first letter decides, no letters is ltr", () => {
  assert.equal(textDir("سلام hello"), "rtl");
  assert.equal(textDir("hello سلام"), "ltr");
  assert.equal(textDir("123 سلام"), "rtl");
  assert.equal(textDir("۱۲۳"), "ltr");
  assert.equal(textDir("12:30 👍"), "ltr");
  assert.equal(textDir(""), "ltr");
  // only starts with a Latin name: still a Persian sentence
  assert.equal(textDir("iPhone جدید معرفی شد"), "rtl");
  assert.equal(textDir("GitHub Actions رایگان است"), "rtl");
  assert.equal(textDir("https://example.org/a این را ببین"), "rtl");
  assert.equal(textDir("https://example.org/سلام"), "ltr");
  assert.equal(textDir("I said سلام to them and left"), "ltr");
  assert.equal(textDir("Please read the text of کتاب من before the class"), "ltr");
});

import { isRing } from "./logic.ts";
test("isRing: rings only for fresh rings aimed at us or the room", () => {
  const ring = { notification_type: "ring", "m.mentions": { user_ids: ["@me:x"] } };
  assert.equal(isRing(ring, 2000, "@me:x", 1000), true);
  assert.equal(isRing(ring, 1000, "@me:x", 1000), false); // expired
  assert.equal(isRing(ring, NaN, "@me:x", 1000), false); // bad lifetime
  assert.equal(isRing(ring, 2000, "@you:x", 1000), false); // someone else
  assert.equal(isRing({ notification_type: "ring", "m.mentions": { room: true } }, 2000, "@me:x", 1000), true);
  assert.equal(isRing({ notification_type: "notification", "m.mentions": { room: true } }, 2000, "@me:x", 1000), false);
  assert.equal(isRing({ notification_type: "ring" }, 2000, "@me:x", 1000), false);
});

import { isLegacyRing, isVideoOffer } from "./logic.ts";
test("isLegacyRing: fresh invites for us or anyone in the room", () => {
  assert.equal(isLegacyRing({ lifetime: 60000 }, 1000, "@me:x", 2000), true);
  assert.equal(isLegacyRing({ lifetime: 60000 }, 1000, "@me:x", 62000), false); // expired
  assert.equal(isLegacyRing({}, 1000, "@me:x", 1000), false); // no lifetime
  assert.equal(isLegacyRing({ lifetime: 60000, invitee: "@me:x" }, 1000, "@me:x", 2000), true);
  assert.equal(isLegacyRing({ lifetime: 60000, invitee: "@you:x" }, 1000, "@me:x", 2000), false);
  assert.equal(isVideoOffer({ offer: { sdp: "v=0\r\nm=audio 9 UDP\r\nm=video 9 UDP\r\n" } }), true);
  assert.equal(isVideoOffer({ offer: { sdp: "v=0\r\nm=audio 9 UDP\r\n" } }), false);
});

import { isGroupCallAlert, legacyOutcome, rtcOutcome } from "./logic.ts";
test("isGroupCallAlert: group call starts, not rings", () => {
  assert.equal(isGroupCallAlert({ notification_type: "notification", "m.mentions": { room: true } }, 2000, "@me:x", 1000), true);
  assert.equal(isGroupCallAlert({ notification_type: "ring", "m.mentions": { room: true } }, 2000, "@me:x", 1000), false);
  assert.equal(isGroupCallAlert({ notification_type: "notification", "m.mentions": { room: true } }, 1000, "@me:x", 1000), false);
});

test("legacyOutcome: answered with duration, declined, missed, still ringing", () => {
  const inv = { type: "m.call.invite", sender: "@a:x", ts: 1000, content: { call_id: "c1", lifetime: 60000 } };
  const ev = (type: string, ts: number, call_id = "c1") => ({ type, sender: "@b:x", ts, content: { call_id } });
  assert.deepEqual(legacyOutcome(inv, [ev("m.call.answer", 5000), ev("m.call.hangup", 197000)], 300000), { state: "ended", duration: 192000 });
  assert.deepEqual(legacyOutcome(inv, [ev("m.call.answer", 5000)], 300000), { state: "ongoing" });
  assert.deepEqual(legacyOutcome(inv, [ev("m.call.reject", 5000)], 300000), { state: "declined" });
  assert.deepEqual(legacyOutcome(inv, [ev("m.call.hangup", 5000)], 6000), { state: "missed" }); // caller gave up
  assert.deepEqual(legacyOutcome(inv, [], 300000), { state: "missed" }); // expired
  assert.deepEqual(legacyOutcome(inv, [ev("m.call.answer", 5000, "other")], 2000), { state: "ringing" }); // another call's events
});

test("rtcOutcome: from call memberships after the ring", () => {
  const ring = { id: "$r", type: "org.matrix.msc4075.rtc.notification", sender: "@a:x", ts: 1000, content: {} };
  const m = (sender: string, ts: number, on: boolean) => ({ type: "org.matrix.msc3401.call.member", sender, ts, content: on ? { application: "m.call" } : {} });
  assert.deepEqual(rtcOutcome(ring, 31000, [m("@b:x", 5000, true), m("@a:x", 65000, false)], 100000), { state: "ended", duration: 60000 });
  assert.deepEqual(rtcOutcome(ring, 31000, [m("@b:x", 5000, true)], 100000), { state: "ongoing" });
  assert.deepEqual(rtcOutcome(ring, 31000, [{ type: "org.matrix.msc4310.rtc.decline", sender: "@b:x", ts: 3000, content: { "m.relates_to": { event_id: "$r" } } }], 100000), { state: "declined" });
  assert.deepEqual(rtcOutcome(ring, 31000, [m("@a:x", 9000, false)], 10000), { state: "missed" }); // caller gave up
  assert.deepEqual(rtcOutcome(ring, 31000, [], 100000), { state: "missed" });
  assert.deepEqual(rtcOutcome(ring, 31000, [], 2000), { state: "ringing" });
  assert.deepEqual(rtcOutcome(ring, 31000, [m("@b:x", 40000, true)], 100000), { state: "missed" }); // joined after it stopped ringing
});

test("endpointOf names the endpoint for the net log", () => {
  assert.equal(endpointOf("https://hs.x/_matrix/client/v3/sync?since=s1&timeout=30000"), "sync");
  assert.equal(endpointOf("https://hs.x/_matrix/client/versions"), "versions");
  assert.equal(endpointOf("https://hs.x/_matrix/client/v3/rooms/!a:x/send/m.room.message/1"), "rooms");
  assert.equal(endpointOf("https://hs.x/_matrix/client/v1/media/thumbnail/x/y?width=96"), "thumbnail");
  assert.equal(endpointOf("https://hs.x/_matrix/client/unstable/org.matrix.msc3575/sync"), "org.matrix.msc3575");
});

test("links without a scheme: www. and bare domains are found, emails and file names are not", () => {
  assert.deepEqual(contentLinks({ body: "سلام www.example.com/a, و panbeh.ir. یا (example.org:8080/x?y=1) https://x.io" }),
    ["https://www.example.com/a", "https://panbeh.ir", "https://example.org:8080/x?y=1", "https://x.io"]);
  assert.deepEqual(contentLinks({ body: "mail me@example.com, see notes.txt and v1.2.3" }), []);
});

test("applyFolderOrder: all first, saved order, new spaces last, stale ids ignored", () => {
  const f = (id: string) => ({ id, label: id });
  const folders = ["all", "unread", "dms", "s1", "s2"].map(f);
  assert.deepEqual(applyFolderOrder(folders, []).map((x) => x.id), ["all", "unread", "dms", "s1", "s2"]);
  assert.deepEqual(applyFolderOrder(folders, ["s1", "gone", "dms"]).map((x) => x.id), ["all", "s1", "dms", "unread", "s2"]);
  assert.deepEqual(applyFolderOrder(folders, ["dms", "all"]).map((x) => x.id), ["all", "dms", "unread", "s1", "s2"]);
});

test("moveFolder: never touches the first tab", () => {
  const ids = ["all", "a", "b", "c"];
  assert.deepEqual(moveFolder(ids, 3, 1), ["all", "c", "a", "b"]);
  assert.deepEqual(moveFolder(ids, 1, 3), ["all", "b", "c", "a"]);
  assert.equal(moveFolder(ids, 0, 2), ids);
  assert.equal(moveFolder(ids, 2, 0), ids);
  assert.equal(moveFolder(ids, 2, 9), ids);
  assert.equal(moveFolder(ids, 2, 2), ids);
});

test("parseStats: video over audio, simulcast adds up, bitrate from the last sample", () => {
  const report = (bytes: number, ts: number) => [
    { type: "outbound-rtp", kind: "audio", bytesSent: 999999, timestamp: ts },
    { type: "outbound-rtp", kind: "video", bytesSent: bytes / 2, frameWidth: 640, frameHeight: 360, framesPerSecond: 15, codecId: "c1", timestamp: ts },
    { type: "outbound-rtp", kind: "video", bytesSent: bytes / 2, frameWidth: 1280, frameHeight: 720, framesPerSecond: 30, codecId: "c1", timestamp: ts },
    { type: "remote-inbound-rtp", kind: "video", fractionLost: 0.0125 },
    { type: "candidate-pair", nominated: true, state: "succeeded", currentRoundTripTime: 0.042 },
    { type: "codec", id: "c1", mimeType: "video/VP8" },
  ];
  const a = parseStats(report(100_000, 1000), "out");
  assert.equal(a.kbps, undefined);
  const b = parseStats(report(250_000, 2000), "out", a);
  assert.deepEqual([b.w, b.h, b.fps, b.kbps, b.loss, b.rtt, b.codec], [1280, 720, 30, 1200, 1.3, 42, "VP8"]);
  assert.equal(fmtStats(b), "1280×720 · 30fps · 1200kbps · 1.3% · 42ms · VP8");
  const audio = parseStats([{ type: "inbound-rtp", kind: "audio", bytesReceived: 10, packetsLost: 1, packetsReceived: 199, timestamp: 5 }], "in");
  assert.deepEqual([audio.w, audio.loss], [undefined, 0.5]);
});

test("matchRange: normalized match mapped back to the original text", () => {
  assert.deepEqual(matchRange("سلام علي", "علی"), [5, 8]); // Arabic yeh in the text
  assert.deepEqual(matchRange("می\u200cروم خانه", "میروم"), [0, 6]); // ZWNJ inside the match
  assert.deepEqual(matchRange("Hello World", "world"), [6, 11]);
  assert.equal(matchRange("abc", "x"), null);
  assert.equal(matchRange("abc", ""), null);
});

test("toEvict drops the oldest until the rest fit", () => {
  const e: [string, number][] = [["a", 40], ["b", 30], ["c", 20], ["d", 10]];
  assert.deepEqual(toEvict(e, 100), []);
  assert.deepEqual(toEvict(e, 60), ["a"]);
  assert.deepEqual(toEvict(e, 25), ["a", "b", "c"]);
  assert.deepEqual(toEvict(e, 0), ["a", "b", "c", "d"]);
});

test("hashPin: same PIN and salt agree, anything else doesn't", async () => {
  const a = await hashPin("1234", "salt", 1000);
  assert.equal(await hashPin("1234", "salt", 1000), a);
  assert.notEqual(await hashPin("1235", "salt", 1000), a);
  assert.notEqual(await hashPin("1234", "other", 1000), a);
});

test("lockDelay: free tries, then doubling up to an hour", () => {
  assert.equal(lockDelay(4), 0);
  assert.equal(lockDelay(5), 30_000);
  assert.equal(lockDelay(6), 60_000);
  assert.equal(lockDelay(30), 3_600_000);
});

test("fitMenu: after the click, flipped before it near the edge, kept on screen", () => {
  assert.equal(fitMenu(100, 200, 1000), 100);
  assert.equal(fitMenu(900, 200, 1000), 700); // last message: opens upward
  assert.equal(fitMenu(150, 200, 300), 8); // fits neither way: clamped
  assert.equal(fitMenu(5, 200, 1000), 8);
});

test("auto-download rules: chat kind, size cap, no limit, merging stored rules", () => {
  const r = mergeAutoDl({ mobile: { files: { group: false } } });
  assert.equal(shouldAutoDl(r.mobile, "files", true, 500_000), true);
  assert.equal(shouldAutoDl(r.mobile, "files", true, 2_000_000), false); // over 1 MB
  assert.equal(shouldAutoDl(r.mobile, "files", false, 10), false); // groups turned off
  assert.equal(r.mobile.files.maxMB, 1); // the rest of the stored kind keeps its default
  assert.equal(shouldAutoDl(r.mobile, "videos", true), true); // size unknown
  assert.equal(shouldAutoDl({ ...r.wifi, videos: { dm: true, group: true, maxMB: 0 } }, "videos", false, 5e9), true);
  assert.deepEqual(mergeAutoDl(undefined), AUTO_DL_DEFAULT);
});

test("blurhash: average colour and left/right survive a round trip, bad hashes are refused", () => {
  const w = 32, h = 24, px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(i % w < w / 2 ? [220, 40, 40, 255] : [40, 40, 220, 255], i * 4);
  const hash = blurhashEncode(px, w, h);
  assert.equal(hash.length, 4 + 2 * 4 * 3);
  const out = blurhashDecode(hash, w, h)!;
  const at = (x: number, y: number, k: number) => out[4 * (x + y * w) + k];
  assert.ok(at(2, 12, 0) > at(2, 12, 2) + 80 && at(29, 12, 2) > at(29, 12, 0) + 80); // red left, blue right
  assert.equal(blurhashDecode("LEHV6nWB2yk8pyo0adR*.7kCMdnj", 4, 3)?.length, 48); // the reference hash
  assert.equal(blurhashDecode("LEHV6nWB2yk8", 4, 3), null);
  assert.equal(blurhashDecode("LEHV6nWB2yk8pyo0adR*.7kCMdn\"", 4, 3), null);
});

test("albums: tagged ones group, untagged only seconds apart, captions and the divider split them", () => {
  const at = (id: string, sec: number, album?: string, sender = "@x"): Msg => ({ id, sender, ts: T + sec * 1000, kind: "msg", album });
  const kinds = (rows: ReturnType<typeof buildRows>) => rows.filter((r) => r.type !== "day").map((r) => r.type === "album" ? r.ids.join("+") : r.type === "msg" ? r.id : r.type);
  assert.deepEqual(kinds(buildRows([at("a", 0, "t:1"), at("b", 40, "t:1"), at("c", 41, "t:2"), at("d", 42, "t:2")], T)), ["a+b", "c+d"]); // tags, however far apart
  assert.deepEqual(kinds(buildRows([at("a", 0, "h"), at("b", 3, "h"), at("c", 20, "h"), at("d", 21), at("e", 22, "h")], T)), ["a+b", "c", "d", "e"]); // gap, caption (no album key)
  assert.deepEqual(kinds(buildRows([at("a", 0, "h"), at("b", 1, "h", "@y")], T)), ["a", "b"]); // other sender
  assert.deepEqual(kinds(buildRows([at("a", 0, "h"), at("b", 1, "h"), at("c", 2, "h")], T, "a")), ["a", "unread", "b+c"]);
  assert.equal(buildRows(Array.from({ length: 12 }, (_, i) => at("m" + i, i, "h")), T).filter((r) => r.type === "album").length, 2); // 10 at most
  const rows = buildRows([at("a", 0, "t:1"), at("b", 1, "t:1"), at("c", 2)], T).filter((r) => r.type !== "day");
  assert.deepEqual(rows.map((r) => r.type !== "unread" && r.type !== "notice" && [r.key, r.id, r.first, r.last]), [["a", "b", true, false], ["c", "c", false, true]]);
});

test("schedule days, spans and labels", () => {
  const days = scheduleDays(new Date("2026-10-11T22:30:00").getTime(), 3);
  assert.deepEqual(days.map((d) => d.label.split("، ")[0]), ["امروز", "فردا", days[2].label.split("، ")[0]]);
  assert.equal(new Date(days[1].ts).getHours(), 0);
  assert.equal(new Date(days[1].ts).getDate(), 12);
  assert.equal(fmtSpan(30 * 86_400_000), "۳۰ روز");
  assert.equal(fmtSpan(5.5 * 3_600_000), "۵ ساعت");
  assert.equal(fmtSpan(600_000), "۱۰ دقیقه");
  assert.match(scheduleLabel(new Date("2026-10-11T21:00:00").getTime(), new Date("2026-10-11T08:00:00").getTime()), /^امروز ساعت ۲۱:۰۰$/);
});

test("schedule wheels, clamping and day groups", () => {
  const at = (s: string) => new Date(s).getTime();
  const now = at("2026-10-11T22:30:20"), today = at("2026-10-11T00:00:00"), tomorrow = at("2026-10-12T00:00:00");
  const e = new Date(earliestPick(now));
  assert.deepEqual([e.getHours(), e.getMinutes(), e.getSeconds(), e.getMilliseconds()], [22, 32, 0, 0]);
  assert.deepEqual(wheelHours(today, now), [22, 23]);
  assert.equal(wheelHours(tomorrow, now).length, 24);
  assert.equal(wheelMinutes(today, 22, now)[0], 32);
  assert.equal(wheelMinutes(today, 22, now).length, 28);
  assert.equal(wheelMinutes(today, 23, now).length, 60);
  const now2 = at("2026-10-11T23:59:30");
  assert.equal(earliestPick(now2), at("2026-10-12T00:01:00"));
  assert.deepEqual(wheelHours(today, now2), []);
  assert.equal(clampPick(now - 3_600_000, now), earliestPick(now));
  assert.equal(clampPick(earliestPick(now) + 600_000, now), earliestPick(now) + 600_000);
  const g = groupScheduled([{ sendAt: at("2026-10-11T23:00:00") }, { sendAt: at("2026-10-12T08:00:00") }, { sendAt: at("2026-10-12T08:05:00") }], now);
  assert.deepEqual(g.map((x) => x.label), ["زمان‌بندی برای امروز", "زمان‌بندی برای فردا"]);
  assert.deepEqual(g.map((x) => x.items.length), [1, 2]);
  assert.match(scheduleDayChip(at("2026-10-15T12:00:00"), now), /^زمان‌بندی برای ۲۳ مهر$/);
});

test("custom emoji: :code: becomes an emoticon img, not in code, unknown codes stay text", () => {
  const emotes = new Map([["cat", "mxc://s/cat"], ["cat_big", "mxc://s/big"]]);
  const img = (code: string, url: string) => `<img data-mx-emoticon src="${url}" alt=":${code}:" title=":${code}:" height="32">`;
  assert.equal(formatMessage(":cat:", [], emotes)?.html, img("cat", "mxc://s/cat"));
  assert.equal(formatMessage("hi :cat_big: :dog:", [], emotes)?.html, `hi ${img("cat_big", "mxc://s/big")} :dog:`);
  assert.equal(formatMessage("`:cat:`", [], emotes)?.html, "<code>:cat:</code>");
  assert.equal(formatMessage(":dog: 10:30", [], emotes), null);
});

test("image packs: usage falls back image → pack → both; shortcodes from file names, de-duplicated", () => {
  const p = { pack: { usage: ["sticker" as const] }, images: {
    a: { url: "mxc://s/a" }, b: { url: "mxc://s/b", usage: ["emoticon" as const] }, c: { url: "https://x/c" }, d: { url: "mxc://s/d", usage: [] },
  } };
  assert.deepEqual(packImages(p, "sticker").map(([k]) => k), ["a", "d"]);
  assert.deepEqual(packImages(p, "emoticon").map(([k]) => k), ["b"]);
  assert.deepEqual(packImages({ images: p.images }, "emoticon").map(([k]) => k), ["a", "b", "d"]);
  assert.equal(codeFrom("happy cat:1.png"), "happy_cat_1");
  assert.equal(codeFrom("  <:)> .png"), "emoji");
  assert.equal(codeFrom("خنده‌ی بلند!.gif"), "خنده‌ی_بلند");
  assert.equal(cleanCode("ha ha:<b>😂_x-۲"), "hahab_x-۲");
  assert.equal(cleanCode("x".repeat(40)).length, 32);
  assert.deepEqual(padToRatio(300, 100), { w: 300, h: 150 });
  assert.deepEqual(padToRatio(100, 250), { w: 125, h: 250 });
  assert.deepEqual(padToRatio(200, 100), { w: 200, h: 100 });
  assert.deepEqual(padToRatio(300, 100, 1), { w: 300, h: 300 });
  assert.deepEqual(padToRatio(100, 250, 1), { w: 250, h: 250 });
  assert.equal(freeCode("cat", { cat: 1, cat_2: 1 }), "cat_3");
  assert.equal(freeCode("constructor", {}), "constructor");
});

test("mediaBox keeps odd shapes readable: clamped, then filled", () => {
  assert.deepEqual(mediaBox(1200, 520), { w: 420, h: 182, fill: false });
  assert.deepEqual(mediaBox(400, 1400), { w: 156, h: 546, fill: false });
  assert.deepEqual(mediaBox(300, 2400), { w: 150, h: 546, fill: true }); // a strip widens to the minimum
  assert.deepEqual(mediaBox(2400, 300), { w: 420, h: 100, fill: true }); // a sliver gets taller
  assert.deepEqual(mediaBox(400, 1400, 220), { w: 220, h: 546, fill: true }); // a caption asks for more width
  assert.deepEqual(mediaBox(300, 200), { w: 300, h: 200, fill: false }); // small: never upscaled
  assert.deepEqual(mediaBox(undefined, undefined), { w: 420, h: 315, fill: false });
});

test("drafts: sealed per room, readable only with the same backup key and room", async () => {
  const key = await deriveDraftKey(new Uint8Array(32).fill(7));
  const sealed = await sealDraft(key, "!a:x", { body: "سلام", reply: "$e" });
  assert.deepEqual(await openDraft(key, "!a:x", sealed), { body: "سلام", reply: "$e" });
  await assert.rejects(openDraft(key, "!b:x", sealed)); // moved to another room
  await assert.rejects(openDraft(await deriveDraftKey(new Uint8Array(32).fill(8)), "!a:x", sealed)); // another account's backup
});

test("isDarkMono: dark gray art yes; colored, light or empty no", () => {
  const px = (...cols: number[][]) => cols.flat();
  const clear = [255, 0, 0, 0]; // fully transparent pixels don't count, whatever their color
  assert.equal(isDarkMono(px([0, 0, 0, 255], [0, 0, 0, 255], [120, 120, 120, 255], clear, clear)), true); // black + gray shading
  assert.equal(isDarkMono(px([0, 0, 0, 255], [230, 20, 20, 255])), false); // half red
  assert.equal(isDarkMono(px([240, 240, 240, 255], [200, 200, 200, 255])), false); // light gray
  assert.equal(isDarkMono(px(clear, clear)), false);
  assert.equal(tintOf({ pack: { "app.panbeh.tint": "never" } }, { url: "mxc://a/b" }), "never");
  assert.equal(tintOf({ pack: { "app.panbeh.tint": "never" } }, { url: "mxc://a/b", "app.panbeh.tint": "always" }), "always");
  assert.equal(tintOf({}, { url: "mxc://a/b" }), "auto");
});

test("mentionRe: longest name first, no match inside a longer word", () => {
  const re = mentionRe(["@Ali", "@Ali Reza", "@سیدمحمدعلی آب‌یار", "@"]);
  assert.deepEqual(mentionRanges("hi @Ali Reza and @Ali.", re), [[3, 12], [17, 21]]);
  assert.deepEqual(mentionRanges("@Alireza @Ali", re), [[9, 13]]);
  assert.deepEqual(mentionRanges("به @سیدمحمدعلی آب‌یار بنویسه", re), [[3, 21]]);
  assert.deepEqual(mentionRanges("a (b) @a.b", mentionRe(["@a.b"])), [[6, 10]]); // regex characters in a name
  assert.equal(mentionRe([]), null);
  assert.deepEqual(mentionRanges("@Ali", null), []);
});

test("mentionRanges: not in code, as formatMessage sends it", () => {
  const re = mentionRe(["@Ali"]);
  assert.deepEqual(mentionRanges("`@Ali` ```\n@Ali\n``` @Ali", re), [[20, 24]]);
  assert.deepEqual(formatMessage("`@Ali`", [{ name: "Ali", id: "@a:b" }])?.ids, []);
});

test("mentions: underlined and italic ones count, snake_case doesn't; an unpaired ` before a fence", () => {
  const re = mentionRe(["@Ali"]), who = [{ name: "Ali", id: "@a:b" }];
  for (const [s, n] of [["__@Ali__", 1], ["_@Ali_ hi", 1], ["__@Ali__x", 0], ["@Ali_x", 0], ["@Ali__x", 0], ["@Ali___", 0], ["a ` b ``` @Ali\n c ```", 0]] as const) {
    assert.equal(mentionRanges(s, re).length, n, s);
    assert.equal(formatMessage(s, who)?.ids.length ?? 0, n, s);
  }
});

test("formatMessage: a picked name inside a longer word is no mention", () => {
  assert.equal(formatMessage("@Alireza", [{ name: "Ali", id: "@a:b" }]), null);
  assert.deepEqual(formatMessage("@Ali!", [{ name: "Ali", id: "@a:b" }])?.ids, ["@a:b"]);
});

test("deleteBack: a mention pill goes whole", () => {
  const pills: [number, number][] = [[3, 12]];
  assert.deepEqual(deleteBack("hi @Ali Reza x", 12, 12, [], pills), ["hi  x", 3]);
  assert.deepEqual(deleteBack("hi @Ali Reza x", 13, 13, [], pills), ["hi @Ali Rezax", 12]); // the space after it first
  assert.deepEqual(deleteBack("hi @Ali", 7, 7, []), ["hi @Al", 6]); // a name still being typed: a character
});

test("deleteBack: selection, grapheme, custom emoji", () => {
  assert.deepEqual(deleteBack("hello", 1, 3, []), ["hlo", 1]);
  assert.deepEqual(deleteBack("a👨‍👩‍👧b", 9, 9, []), ["ab", 1]);
  assert.deepEqual(deleteBack("x🇮🇷", 5, 5, []), ["x", 1]);
  assert.deepEqual(deleteBack("hi :cat: there", 8, 8, ["cat"]), ["hi  there", 3]);
  assert.deepEqual(deleteBack("hi :dog:", 8, 8, ["cat"]), ["hi :dog", 7]);
  assert.deepEqual(deleteBack("abc", 0, 0, ["cat"]), ["abc", 0]);
});

test("cachedSlice pages the cache, then hands over to the server's token", () => {
  const r = (...ids: string[]) => ids.map((id) => ({ id }));
  assert.deepEqual(cachedSlice(r("c", "b", "a"), 2, "srv", "pb.", "from"), { chunk: r("c", "b"), end: "pb.b" }); // more cached
  assert.deepEqual(cachedSlice(r("b", "a"), 2, "srv", "pb.", "from"), { chunk: r("b", "a"), end: "srv" }); // the cache ends here
  assert.deepEqual(cachedSlice(r("a"), 2, null, "pb.", "from"), { chunk: r("a") }); // the start of the chat
  assert.deepEqual(cachedSlice([], 2, "srv", "pb.", "from"), { chunk: [], end: "srv" });
  assert.equal(cachedSlice(r("a"), 2, "srv", "pb.", "srv"), null); // ends on the token paged from: the server's page instead
});

test("isEmojiOnly: up to 3 emoji, any sequence, nothing else", () => {
  for (const s of ["👍", "❤️", "👍🏽", "🇮🇷", "👨‍👩‍👧", "😂 😂 😂", "1️⃣", "👍\uFE0F", "👎\uFE0F👍\uFE0F"]) assert.ok(isEmojiOnly(s), s);
  for (const s of ["👍👍👍👍", "hi 👍", "1", "#", "", " "]) assert.ok(!isEmojiOnly(s), s);
});

test("unreadSince: counted replies after the newest read one; null when the read point isn't loaded", () => {
  const rs = [{ read: true, n: true }, { read: false, n: true }, { read: false, n: false }, { read: false, n: true }];
  const run = (r: typeof rs, complete: boolean) => unreadSince(r, (e) => e.read, (e) => e.n, complete);
  assert.equal(run(rs, false), 2);
  assert.equal(run([...rs, { read: true, n: true }], false), 0); // read to the end
  assert.equal(run(rs.slice(1), false), null); // read point further back than what's loaded
  assert.equal(run(rs.slice(1), true), 2); // all loaded, none read
});

test("textScale: 14 is 1×, clamped to 12–22, junk falls back, the phone's font scale multiplies", () => {
  assert.equal(textScale(14), 1);
  assert.equal(textScale(21), 1.5);
  assert.equal(textScale(40), 22 / 14);
  assert.equal(textScale(-3), 12 / 14);
  assert.equal(textScale(16.4), 16 / 14);
  for (const junk of [undefined, null, NaN, "big", {}]) assert.equal(textScale(junk), 1, String(junk));
  assert.equal(textScale("18"), 18 / 14); // hand-edited storage
  assert.equal(textScale(14, 1.3), 1.3);
  assert.equal(textScale(21, 2), 3);
  for (const bad of [0, -1, NaN, "x", 99]) assert.equal(textScale(14, bad), 1, String(bad));
});

test("header connection line", async () => {
  const { syncStatusOf } = await import("./logic.ts");
  assert.equal(syncStatusOf(true, null), "updating"); // opening, client not started
  assert.equal(syncStatusOf(true, "PREPARED"), "updating"); // the cache is in, the server isn't
  assert.equal(syncStatusOf(true, "CATCHUP"), "updating");
  assert.equal(syncStatusOf(true, "SYNCING"), null);
  assert.equal(syncStatusOf(true, "RECONNECTING"), "connecting");
  assert.equal(syncStatusOf(true, "ERROR"), "connecting");
  assert.equal(syncStatusOf(false, "SYNCING"), "offline"); // the browser knows before the long poll does
});

test("safeFileName keeps saves in their folder", () => {
  assert.equal(safeFileName("photo.jpg"), "photo.jpg");
  assert.equal(safeFileName("گزارش ۱.pdf"), "گزارش ۱.pdf");
  assert.equal(safeFileName("../../data/data/ir.panbeh.app/files/x"), "_.._data_data_ir.panbeh.app_files_x");
  assert.equal(safeFileName(".."), "file");
  assert.equal(safeFileName(".bashrc"), "bashrc");
  assert.equal(safeFileName("a\\b:c\n.txt"), "a_b_c_.txt");
  assert.equal(safeFileName(""), "file");
  assert.equal(safeFileName("x".repeat(300)).length, 200);
});

test("dlStep maps stored MB to a slider index", () => {
  assert.equal(dlStep(10), 2); assert.equal(dlStep(0), 5); assert.equal(dlStep(7), 2); assert.equal(dlStep(500), 5); assert.equal(dlStep(1), 0);
});

test("dlOn is true when any chat kind is on", () => {
  assert.equal(dlOn({ dm: false, group: true }), true);
  assert.equal(dlOn({ dm: false, group: false }), false);
});

test("setDlKind updates one kind without mutating", () => {
  const before = JSON.stringify(AUTO_DL_DEFAULT);
  const r = setDlKind(AUTO_DL_DEFAULT, "mobile", "videos", { dm: false, group: false });
  assert.deepEqual(r.mobile.videos, { dm: false, group: false, maxMB: 10 });
  assert.deepEqual(r.wifi, AUTO_DL_DEFAULT.wifi);
  assert.equal(JSON.stringify(AUTO_DL_DEFAULT), before);
});

test("devicePlatform guesses from the device name", () => {
  assert.equal(devicePlatform("Panbeh Android"), "android");
  assert.equal(devicePlatform("Panbeh iOS"), "ios");
  assert.equal(devicePlatform("app.element.io: Safari on iOS"), "web");
  assert.equal(devicePlatform("Panbeh Web (Chrome, Linux)"), "web");
  assert.equal(devicePlatform("Panbeh Desktop"), "desktop");
  assert.equal(devicePlatform(undefined), "other");
});

test("viewChain walks parents up to the root", () => {
  assert.deepEqual(viewChain("autodl-mobile-videos", { "autodl-mobile-videos": "autodl-mobile", "autodl-mobile": "data" }, "main"), ["main", "data", "autodl-mobile", "autodl-mobile-videos"]);
  assert.deepEqual(viewChain("main", {}, "main"), ["main"]);
});

test("MXID_SRC finds user IDs, not addresses or their punctuation", () => {
  const ids = (s: string) => [...s.matchAll(new RegExp(MXID_SRC, "giu"))].map((m) => m[0]);
  assert.deepEqual(ids("hi @ali:example.org."), ["@ali:example.org"]);
  assert.deepEqual(ids("(@ali:example.org)، @b:localhost: hi #r:x.org !id:x.org #tag:word #py: hi"), ["@ali:example.org", "@b:localhost", "#r:x.org", "!id:x.org"]);
  assert.deepEqual(ids("@ali:example.org:8448 @c:[::1]:8448 @d:1.2.3.4"), ["@ali:example.org:8448", "@c:[::1]:8448", "@d:1.2.3.4"]);
  assert.deepEqual(ids("ali@example.org @ali @ali: hi @ali:example.org@x"), []);
  assert.deepEqual(ids("سلام @ali:example.org خوبی"), ["@ali:example.org"]);
  assert.deepEqual(extractLinks("@ali:example.org and example.com"), ["https://example.com"]);
});

test("profileGap: only a 404 means the user is missing", () => {
  assert.equal(profileGap({ errcode: "M_NOT_FOUND", httpStatus: 404 }), "missing");
  assert.equal(profileGap({ httpStatus: 404 }), "missing");
  assert.equal(profileGap({ errcode: "M_FORBIDDEN", httpStatus: 403 }), "unknown");
  assert.equal(profileGap({ errcode: "M_UNKNOWN", httpStatus: 500 }), "unknown");
  assert.equal(profileGap(new TypeError("Failed to fetch")), "unknown");
});

import { matchRanges, stepMatch, pushRecent, topByCount } from "./logic.ts";
test("matchRanges: every hit, Persian folding and ZWNJ", () => {
  assert.deepEqual(matchRanges("تست و تست", "تست"), [[0, 3], [6, 9]]);
  assert.deepEqual(matchRanges("كتاب", "کتاب"), [[0, 4]]);
  assert.deepEqual(matchRanges("می‌روم", "میروم"), [[0, 6]]);
  assert.deepEqual(matchRanges("abc", ""), []);
  assert.deepEqual(matchRanges("aaa", "aa"), [[0, 2]]);
});
test("stepMatch: clamps, never wraps", () => {
  assert.equal(stepMatch(0, 3, "older"), 1);
  assert.equal(stepMatch(2, 3, "older"), 2);
  assert.equal(stepMatch(0, 3, "newer"), 0);
  assert.equal(stepMatch(0, 0, "older"), -1);
});
test("pushRecent: moves to top, dedupes, caps", () => {
  assert.deepEqual(pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.deepEqual(pushRecent(["a", "b"], "c", 2), ["c", "a"]);
});
test("topByCount: highest first, capped", () => {
  assert.deepEqual(topByCount({ a: 1, b: 5, c: 3 }, 2), ["b", "c"]);
});
test("recentSenders: distinct, newest first, capped", () => {
  assert.deepEqual(recentSenders(["@a", "@b", "@a", "@c", "@d"]), ["@d", "@c", "@a"]);
  assert.deepEqual(recentSenders(["@a", "@a"]), ["@a"]);
  assert.deepEqual(recentSenders([]), []);
  assert.deepEqual(recentSenders(["@a", "@b", "@c"], 2), ["@c", "@b"]);
});
test("sortThreads: unread first, then latest reply", () => {
  const xs = [{ id: "r", unread: 0, last: 50 }, { id: "u1", unread: 2, last: 10 }, { id: "u2", unread: 1, last: 30 }, { id: "r2", unread: 0, last: 90 }];
  assert.deepEqual(sortThreads(xs).map((x) => x.id), ["u2", "u1", "r2", "r"]);
  assert.equal(xs[0].id, "r"); // input untouched
});

import { albumSpan, shouldDismiss } from "./logic.ts";
test("albumSpan agrees with buildRows, shouldDismiss gates the swipe", () => {
  const at = (id: string, sec: number, album?: string): Msg => ({ id, sender: "@x", ts: T + sec * 1000, kind: "msg", album });
  const list = [at("p", 0), at("a", 10, "t:a"), at("b", 11, "t:a"), at("c", 12, "t:a"), at("q", 20)];
  assert.deepEqual(albumSpan(list, 2), [1, 3]);
  assert.deepEqual(albumSpan(list, 0), [0, 0]);
  const h = [at("a", 0, "h"), at("b", 30, "h")];
  assert.deepEqual([albumSpan(h, 0), albumSpan(h, 1)], [[0, 0], [1, 1]]);
  const big = Array.from({ length: 12 }, (_, k) => at("m" + k, k, "t:big"));
  const ids = buildRows(big, T).flatMap((r) => r.type === "album" ? [r.ids.length] : []);
  assert.deepEqual(ids, [10, 2]);
  assert.deepEqual([albumSpan(big, 9), albumSpan(big, 10), albumSpan(big, 11)], [[0, 9], [10, 11], [10, 11]]);
  assert.ok(shouldDismiss(200, 10, 1, 800));
  assert.ok(!shouldDismiss(100, 10, 1, 800));
  assert.ok(!shouldDismiss(200, 10, 2, 800));
  assert.ok(!shouldDismiss(200, 300, 1, 800));
  assert.ok(!shouldDismiss(-200, 0, 1, 800));
});

test("togglePick appends, removes, and keeps the order of the rest", () => {
  const eq = (a: string, b: string) => a === b;
  assert.deepEqual(togglePick(["a"], "b", eq), ["a", "b"]);
  assert.deepEqual(togglePick(["a", "b"], "b", eq), ["a"]);
  assert.deepEqual(togglePick(["a", "b", "c"], "b", eq), ["a", "c"]);
});

test("galleryView maps each permission state", () => {
  assert.deepEqual(galleryView("granted"), { grid: true, card: "none", manage: false });
  assert.deepEqual(galleryView("partial"), { grid: true, card: "none", manage: true });
  assert.deepEqual(galleryView("unasked"), { grid: false, card: "ask", manage: false });
  assert.deepEqual(galleryView("denied"), { grid: false, card: "denied", manage: false });
  assert.deepEqual(galleryView("blocked"), { grid: false, card: "blocked", manage: false });
});

test("sheetSize is compact only for a fine pointer above 700px", () => {
  assert.equal(sheetSize(1280, true), "compact");
  assert.equal(sheetSize(1280, false), "sheet");
  assert.equal(sheetSize(700, true), "sheet");
  assert.equal(sheetSize(384, false), "sheet");
});

test("albumUploads groups consecutive uploads of one album, even a lone survivor", () => {
  const a1 = { id: 1, album: { id: "a" } }, a2 = { id: 2, album: { id: "a" } }, x = { id: 3 }, b1 = { id: 4, album: { id: "b" } };
  assert.deepEqual(albumUploads([a1, a2, x, b1]), [[a1, a2], x, [b1]]);
  assert.deepEqual(albumUploads([a1, x, b1]), [[a1], x, [b1]]);
  const a3 = { id: 5, album: { id: "a" } };
  assert.deepEqual(albumUploads([a1, x, a3]), [[a1], x, [a3]]);
});

test("settledAlbums: an album leaves the pending list only when every upload of it is done", () => {
  const a1 = { id: 1, album: { id: "a" }, done: true }, a2 = { id: 2, album: { id: "a" } }, a3 = { id: 3, album: { id: "a" }, done: true };
  const x = { id: 4 }, b1 = { id: 5, album: { id: "b" }, done: true };
  assert.deepEqual(settledAlbums([a1, a2, a3, x, b1]), [5]); // a still has a2 pending; singles are never held
  assert.deepEqual(settledAlbums([a1, a3, x, b1]), [1, 3, 5]); // a2 was cancelled: the rest settle together
  assert.deepEqual(settledAlbums([x]), []);
});

test("handOver: a cancelled album photo passes its caption to the last and its reply to the first not-yet-started sibling", () => {
  const u = (id: number, o = {}) => ({ id, album: { id: "a" }, ...o });
  const all = [u(1), u(2), u(3), u(4)];
  assert.deepEqual(handOver(all[3], { caption: true, reply: false }, all), { caption: 3 });
  assert.deepEqual(handOver(all[0], { caption: false, reply: true }, all), { reply: 2 });
  assert.deepEqual(handOver(all[0], { caption: true, reply: true }, [u(1), u(2, { started: true }), u(3, { done: true })]), { asText: true }); // nobody left to carry: text keeps the reply
  assert.deepEqual(handOver(all[3], { caption: true, reply: false }, [u(1, { done: true }), u(2, { started: true }), u(4)]), { asText: true });
  assert.deepEqual(handOver(all[3], { caption: true, reply: false }, [{ id: 9, album: { id: "b" } }, u(4)]), { asText: true }); // other albums don't count
});

test("row keys stay unique when server order goes back a day (federation clock skew)", () => {
  const day = 24 * 60; // minutes
  const rows = buildRows([m("a", "@x", 0), m("b", "@y", day), m("c", "@z", 1), m("d", "@x", day + 1), m("a", "@x", 2)]);
  const keys = rows.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, keys.join());
  assert.equal(rows[0].key, "day-" + rows[0].key.slice(4)); // the usual day row keeps its plain key
});

test("poll helpers: rows, move, max picks", () => {
  assert.deepEqual(pollRows(["a", ""], 1, "b"), ["a", "b", ""]);
  assert.deepEqual(pollRows(["a", "b", ""], 0, "x"), ["x", "b", ""]);
  assert.equal(pollRows(Array(POLL_MAX).fill("q"), POLL_MAX - 1, "z").length, 20);
  assert.deepEqual(dropEmptyRow(["a", "", "c", ""], 1), ["a", "c", ""]);
  const two = ["", ""], last = ["a", "b", ""];
  assert.equal(dropEmptyRow(two, 0), two);
  assert.equal(dropEmptyRow(last, 2), last);
  assert.deepEqual(moveItem([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.equal(pollMaxPicks(5, null), 5);
  assert.equal(pollMaxPicks(3, 4), 3);
  assert.equal(pollMaxPicks(5, 1), 2);
  assert.equal(pollMaxPicks(1, null), 1);
});

test("appDark: the theme attribute wins, else the system", () => {
  assert.ok(appDark("dark", false));
  assert.ok(!appDark("light", true));
  assert.ok(appDark(undefined, true));
  assert.ok(!appDark(undefined, false));
});

test("scheduled types", () => {
  assert.equal(isScheduledType("m.sticker"), true);
  assert.equal(isScheduledType("org.matrix.msc3381.poll.start"), true);
  assert.equal(isScheduledType("m.call.member"), false);
});

test("userCandidate: full ids as typed, bare usernames on my server", () => {
  assert.equal(userCandidate("@ali:example.org", "my.org"), "@ali:example.org");
  assert.equal(userCandidate("  @ali:example.org ", "my.org"), "@ali:example.org");
  assert.equal(userCandidate("ali", "my.org"), "@ali:my.org");
  assert.equal(userCandidate("@ali", "my.org"), "@ali:my.org");
  assert.equal(userCandidate("Ali", "my.org"), "@ali:my.org"); // localparts are lower-case
  assert.equal(userCandidate("ali reza", "my.org"), null);     // a name, not a username
  assert.equal(userCandidate("علی", "my.org"), null);          // localparts are ASCII
  assert.equal(userCandidate("", "my.org"), null);
  assert.equal(userCandidate("@", "my.org"), null);
});

import { withSticker, withoutSticker, stripTone, justifyRows, type StickerRef } from "./logic.ts";
const st = (url: string): StickerRef => ({ url, body: url });
test("withSticker puts newest first, dedupes by url, caps", () => {
  assert.deepEqual(withSticker([st("a"), st("b")], st("b"), 50).map((s) => s.url), ["b", "a"]);
  assert.equal(withSticker(Array.from({ length: 50 }, (_, i) => st("x" + i)), st("n"), 50).length, 50);
  assert.deepEqual(withoutSticker([st("a"), st("b")], "a").map((s) => s.url), ["b"]);
});
test("stripTone removes skin modifiers only", () => {
  assert.equal(stripTone("👋🏽"), "👋");
  assert.equal(stripTone("🧑🏿‍🤝‍🧑🏻"), "🧑‍🤝‍🧑");
  assert.equal(stripTone("❤️"), "❤️");
});
test("justifyRows fills the width and keeps the last row at target", () => {
  const rows = justifyRows([{ w: 200, h: 100 }, { w: 200, h: 100 }, { w: 100, h: 100 }, { w: 100, h: 100 }], 300, 100, 0);
  assert.deepEqual(rows[0], { start: 0, end: 2, height: 75 });       // 2 items of 200@100 → 400 wide, scaled to 300
  assert.deepEqual(rows.at(-1), { start: 2, end: 4, height: 100 });  // last row not stretched
  const sq = justifyRows([{}, { w: 0, h: 0 }, { w: NaN, h: 5 }], 300, 100, 0);
  assert.ok(sq.every((r) => r.height > 0));
});

test("reorderImages moves inside the visible slots only", () => {
  const img = (u: string) => ({ url: "mxc://s/" + u });
  const images = { a: img("a"), x: img("x"), b: img("b"), c: img("c") }; // x is the other usage
  const out = reorderImages(images, ["a", "b", "c"], 2, 0); // c to the front
  assert.deepEqual(Object.keys(out), ["c", "x", "a", "b"]);
  assert.equal(out.c.url, "mxc://s/c");
  assert.deepEqual(Object.keys(reorderImages(images, ["a", "b", "c"], 0, 0)), ["a", "x", "b", "c"]);
});
test("packImages follows the order list: unlisted after, stale ignored", () => {
  const img = (u: string) => ({ url: "mxc://s/" + u });
  const p = { pack: { "app.panbeh.order": ["c", "gone", "a"] }, images: { a: img("a"), b: img("b"), c: img("c"), d: img("d") } } as never;
  assert.deepEqual(packImages(p, "sticker").map(([k]) => k), ["c", "a", "b", "d"]);
  assert.deepEqual(orderedImages(p).map(([k]) => k), ["c", "a", "b", "d"]);
});
test("withOrder sets the list and the key order", () => {
  const img = (u: string) => ({ url: "mxc://s/" + u });
  const out = withOrder({ images: { a: img("a"), b: img("b") } }, ["b", "a"]);
  assert.deepEqual(out.pack?.["app.panbeh.order"], ["b", "a"]);
  assert.deepEqual(Object.keys(out.images!), ["b", "a"]);
});
test("reorderPack in a shared pack keeps the other usage's slot in the list", () => {
  const img = (u: string, usage?: ("sticker" | "emoticon")[]) => ({ url: "mxc://s/" + u, usage });
  // server sorted keys; the list says c, x, a, b (x is the other usage)
  const c = { pack: { "app.panbeh.order": ["c", "x", "a", "b"] }, images: { a: img("a"), b: img("b"), c: img("c"), x: img("x", ["emoticon"]) } } as never;
  const vis = packImages(c, "sticker").map(([k]) => k); // c a b
  const out = reorderPack(c, vis, 2, 0); // b to the front
  assert.deepEqual(out.pack?.["app.panbeh.order"], ["b", "x", "c", "a"]);
  assert.deepEqual(packImages(out, "sticker").map(([k]) => k), ["b", "c", "a"]);
});
test("reorderPack: number-like codes keep their place in the list", () => {
  const img = (u: string) => ({ url: "mxc://s/" + u });
  const c = { pack: { "app.panbeh.order": ["a", "1", "b"] }, images: { a: img("a"), "1": img("1"), b: img("b") } } as never;
  const vis = ["a", "1", "b"];
  assert.deepEqual(reorderPack(c, vis, 2, 0).pack?.["app.panbeh.order"], ["b", "a", "1"]);
  assert.deepEqual(reorderPack(c, vis, 1, 2).pack?.["app.panbeh.order"], ["a", "b", "1"]);
  assert.deepEqual(packImages(reorderPack(c, vis, 1, 2), "emoticon").map(([k]) => k), ["a", "b", "1"]);
});
test("orderPacks: saved keys first, the rest after in their order, unknown keys ignored", () => {
  const p = (key: string) => ({ key });
  assert.deepEqual(orderPacks([p("r1"), p("r2"), p("r3")], ["r3", "gone", "r1"]).map((x) => x.key), ["r3", "r1", "r2"]);
  assert.deepEqual(orderPacks([p("r1")], []).map((x) => x.key), ["r1"]);
});
test("codeErrors flags empty, taken and repeated codes", () => {
  assert.deepEqual(codeErrors(["smile", "", "cat", "smile", "cat"], { cat: 1 }), [null, "empty", "exists", "dup", "exists"]);
});
test("nearestSlot picks the closest center", () => {
  const c = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }];
  assert.equal(nearestSlot(c, { x: 40, y: 5 }), 1);
  assert.equal(nearestSlot(c, { x: 5, y: 40 }), 2);
  assert.equal(nearestSlot([], { x: 0, y: 0 }), -1);
});

test("orderAs: visible images take the wanted order, others keep their slots", () => {
  const img = { url: "mxc://a/b" };
  const c = { images: { a: img, s: img, b: img, c: img } };
  assert.deepEqual(orderedImages(orderAs(c, ["c", "a", "gone"], ["a", "b", "c"])).map(([k]) => k), ["c", "s", "a", "b"]);
});

test("a chat's own choice on voice to text beats Settings'", async () => {
  const { autoVoiceTextIn } = await import("./logic.ts");
  assert.equal(autoVoiceTextIn("default", true), true);
  assert.equal(autoVoiceTextIn("default", false), false);
  assert.equal(autoVoiceTextIn("on", false), true);
  assert.equal(autoVoiceTextIn("off", true), false);
});

test("moveWithin: a bar showing part of the folders reorders just those, in the one saved order", async () => {
  const { moveWithin } = await import("./logic.ts");
  const ids = ["all", "sp1", "unread", "sp2", "dms", "sp3", "groups"];
  // the spaces sidebar: sp3 to the top
  assert.deepEqual(moveWithin(ids, ["sp1", "sp2", "sp3"], 2, 0), ["all", "sp3", "unread", "sp1", "dms", "sp2", "groups"]);
  // the tabs beside it: groups before unread; "all" stays first and can't be displaced
  assert.deepEqual(moveWithin(ids, ["all", "unread", "dms", "groups"], 3, 1), ["all", "sp1", "groups", "sp2", "unread", "sp3", "dms"]);
  assert.deepEqual(moveWithin(ids, ["all", "unread", "dms", "groups"], 2, 0), ids);
  assert.deepEqual(moveWithin(ids, ["sp1", "sp2"], 1, 1), ids);
  assert.deepEqual(moveWithin(ids, ["sp1", "sp2"], 0, 5), ids);
});

test("inSpaceFolder: the space picked in the sidebar, then the folder tab", async () => {
  const { inSpaceFolder } = await import("./logic.ts");
  const team = { id: "!a", isDM: false, unread: 2, spaces: ["!team"] };
  const dm = { id: "!b", isDM: true, unread: 0, spaces: [] };
  const old = { id: "!c", isDM: false, unread: 0, spaces: ["!team"], archived: true };
  assert.equal(inSpaceFolder(team, "home", "all"), true);
  assert.equal(inSpaceFolder(dm, "home", "dms"), true);
  assert.equal(inSpaceFolder(team, "!team", "unread"), true);
  assert.equal(inSpaceFolder(team, "!team", "dms"), false);
  assert.equal(inSpaceFolder(dm, "!team", "all"), false);
  assert.equal(inSpaceFolder(team, "!other", "all"), false);
  assert.equal(inSpaceFolder(old, "!team", "all"), false); // archived: only in the archive
  assert.equal(inSpaceFolder(old, "!team", "archive"), true);
});

test("dmSpaces: a DM joins the spaces its person is in", () => {
  const spaces = [{ id: "!a", people: new Set(["@bob:x", "@me:x"]) }, { id: "!b", people: new Set(["@carol:x"]) }];
  assert.deepEqual(dmSpaces("@bob:x", spaces, []), ["!a"]);
  assert.deepEqual(dmSpaces("@carol:x", spaces, ["!a"]), ["!a", "!b"]);
  assert.deepEqual(dmSpaces("@bob:x", spaces, ["!a"]), ["!a"]);
  assert.deepEqual(dmSpaces("@dan:x", spaces, []), []);
  assert.deepEqual(dmSpaces(undefined, spaces, ["!b"]), ["!b"]);
});


import { PIN_LENGTHS, lockStepBack, pinKey } from "./logic.ts";
test("PIN pad keys: Latin and Persian digits, backspace, enter", () => {
  assert.equal(pinKey({ key: "۳" }), "3");
  assert.equal(pinKey({ key: "7" }), "7");
  assert.equal(pinKey({ key: "Backspace" }), "⌫");
  assert.equal(pinKey({ key: "Enter" }), "ok");
  assert.equal(pinKey({ key: "a" }), null);
});
test("lock steps go back one page; first pages have no back", () => {
  assert.deepEqual([...PIN_LENGTHS], [4, 6]);
  assert.equal(lockStepBack("repeat", false), "create");
  assert.equal(lockStepBack("create", false), "intro");
  assert.equal(lockStepBack("create", true), "options");
  assert.equal(lockStepBack("intro", false), null);
  assert.equal(lockStepBack("options", true), null);
  assert.equal(lockStepBack("verify", true), null);
});

import { whoTabs } from "./logic.ts";
test("who reacted / who has seen: which tabs there are, and the open one", () => {
  assert.deepEqual(whoTabs([], true, "all"), { tabs: [], tab: "seen" }); // my message, no reactions: just the readers
  assert.deepEqual(whoTabs([], false, "all"), { tabs: [], tab: "all" });
  assert.deepEqual(whoTabs(["👍"], false, "all"), { tabs: [], tab: "all" });
  assert.deepEqual(whoTabs(["👍"], true, "seen"), { tabs: ["seen", "all"], tab: "seen" });
  assert.deepEqual(whoTabs(["👍", "❤️"], false, "seen"), { tabs: ["all", "k:👍", "k:❤️"], tab: "all" }); // no Seen on someone else's
  assert.deepEqual(whoTabs(["👍", "❤️"], true, "k:🔥"), { tabs: ["seen", "all", "k:👍", "k:❤️"], tab: "all" }); // its last reaction went away
  assert.equal(whoTabs(["seen", "all"], true, "k:seen").tab, "k:seen"); // reactions can be words
});

import { heldTab, shownCustomKey } from "./logic.ts";
test("holding a reaction pill: the sheet opens on that emoji's tab", () => {
  assert.equal(whoTabs(["👍", "❤️"], false, heldTab("❤️")).tab, "k:❤️");
  assert.equal(whoTabs(["👍", "❤️"], true, heldTab("👍")).tab, "k:👍"); // not Seen, on my own message
  assert.equal(whoTabs(["👍"], true, heldTab("👍")).tab, "all"); // the only reaction: All is its list (no tab of its own)
  assert.equal(whoTabs(["👍"], false, heldTab("👍")).tab, "all");
  assert.equal(whoTabs(["👍", "❤️"], false, heldTab("🔥")).tab, "all"); // it went away as the finger was down
});

test("who reacted: the custom emoji the sheet offers to add", () => {
  const cat = "mxc://x.org/cat";
  assert.equal(shownCustomKey(["👍", cat], "k:" + cat), cat);
  assert.equal(shownCustomKey(["👍", cat], "k:👍"), null);
  assert.equal(shownCustomKey(["👍", cat], "all"), null); // two emoji: All isn't one of them
  assert.equal(shownCustomKey([cat], "all"), cat); // the only one: All is its list
  assert.equal(shownCustomKey([cat], "seen"), null);
  assert.equal(shownCustomKey(["👍"], "k:" + cat), null); // gone
});

import { pageUntil } from "./logic.ts";
test("older history: pages on past hidden-only and failed pages, until something shows or nobody waits", async () => {
  const run = async (results: ("shown" | "hidden" | "start" | "failed")[], stopAfter = Infinity) => {
    const waits: number[] = [];
    let n = 0;
    await pageUntil(async () => results[n++], () => n < stopAfter, async (ms) => { waits.push(ms); });
    return { n, waits };
  };
  assert.deepEqual(await run(["hidden", "hidden", "shown", "hidden"]), { n: 3, waits: [] });
  assert.deepEqual(await run(["hidden", "start", "shown"]), { n: 2, waits: [] });
  assert.deepEqual(await run(["failed", "failed", "hidden", "failed", "shown"]), { n: 5, waits: [1000, 2000, 1000] });
  assert.deepEqual(await run(["hidden", "hidden", "hidden"], 2), { n: 2, waits: [] }); // the reader left the top
  assert.equal((await run(Array(7).fill("failed"), 7)).waits.at(-1), 15_000);
});

test("latestEdit: the newest by the same sender", () => {
  const e = (sender: string, ts: number) => ({ sender, ts });
  assert.deepEqual(latestEdit("@a", [e("@a", 2), e("@a", 5), e("@b", 9), e("@a", 3)]), e("@a", 5));
  assert.equal(latestEdit("@a", [e("@b", 1)]), undefined);
});
