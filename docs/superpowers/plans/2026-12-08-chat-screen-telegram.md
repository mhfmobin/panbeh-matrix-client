# Chat screen, Telegram layout: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the chat screen to Telegram's layout with our colors. That means floating header pills on a shade, the ⋮ menu, a floating pinned pill, tails, tinted quotes, reactions inside the bubble, a frosted composer and frosted chips.

**Architecture:** The change is made in place.
- `Room.tsx` gathers the header and everything that sits under it into one absolutely positioned `.room-top`: Now Playing, the call bar, the live-location banner, the pinned pill and the identity banner. A ResizeObserver publishes the stack's height as `--top-h` on the room, the same way `Composer.tsx:88` publishes `--composer-h`.
- Virtuoso's `Header` (`Timeline.tsx:594`) grows by `--top-h`.
- The ⋮ menu reuses `ContextMenu` from `common.tsx:316`.
- Everything else is CSS, plus small JSX moves in `Message.tsx`, `Pinned.tsx` and `Call.tsx`.

**Tech Stack:** React + TypeScript, react-virtuoso, plain CSS, vite, node:test.

**Spec:** `docs/superpowers/specs/2026-12-08-chat-screen-telegram-design.md`

## Global Constraints

- Telegram layout with Panbeh's own colors, font and `--accent`. New colors come only from `color-mix` with the existing tokens.
- Farsi RTL first, English LTR mirrored. Use logical properties, except where bubbles are physically placed (theirs on the left, mine on the right), as today.
- Dark and light share one layout. Font sizes use `calc(Npx * var(--text-scale))`.
- Frost recipe: `color-mix(in srgb, var(--panel) 78%, transparent)` with `blur(18px) saturate(1.4)`, and an opaque `var(--panel)` under `prefers-reduced-transparency: reduce`. These are the same values as the chat list's `.sidebar-top` on `feat/chat-list-tg`. Don't change them here.
- Motion reuses `--dur-*` and `--ease-out`, and is off under `prefers-reduced-motion` (`src/styles.css:1420`).
- Only this screen's files may change: Room, Timeline, Message, Composer, Pinned, Call, `icons.tsx`, the lang files, `releaseNotes.json`, and this screen's sections of `styles.css`. Don't touch `Sidebar.tsx`.
- Commits use `git commit -S`, and files are staged by name. Nothing is pushed until the user says so.

## Review Focus

1. **Jumps land below the pills.** A pinned message, a reply quote, search results and the unread divider must stop under `.room-top`, not behind it. This means `scroll-padding-top: var(--top-h)` on the timeline, plus checking the `scrollIntoView` and offset maths in `Timeline.tsx` (Task 1).
2. **`--top-h` changes.** A call starting or ending, the pinned pill appearing or disappearing, the identity banner, and the live-location banner. The first message must never hide (Task 1).
3. **No call feature lost.** Voice and video calls in groups and one-on-one chats, plus developer mode's legacy calls, are all still reachable. With no SFU there are no call items at all (Task 2).
4. **The reactor-avatar rule** counts the whole message (all chips), not each chip. It also flips back to avatars when reactions are removed (Task 5).
5. **The read position.** `Timeline.tsx:200` measures what's on screen against `--composer-h`. It must also leave out `--top-h`, or messages under the pills count as read (Task 1).

## Setup (once, before Task 1)

- Worktree `/home/mhfmobin/Projects/panbe-chatscreen`, branch `feat/chat-screen-tg` from origin/main, with `node_modules` symlinked and the untracked `vite.local.config.ts` already in place.
- Run `npx vite --config vite.local.config.ts --port 5231 --host`. `--host` is for the phone test.
- Start Conduit with `docker start panbe-test-conduit`.
- Test user `maryam1664` / `qa-pass-123` has the group "گروه کوه‌نوردی" (replies, reactions, a pin) and a one-on-one chat with "سارا". The seed scripts are `seed.py` and `seed_dm.py` in the session scratchpad. Copy them to `temp/redesign/chat-screen/` so they survive the session.
- Screenshots come from headless Chrome on :9334 (384 × 832 @2.8125). Headless capture draws frosted pills over the masked timeline wrongly, so judge the blur on the phone, not in headless screenshots.
- Each task ends with `npx tsc --noEmit` and `npm test` passing, plus fa dark and fa light screenshots of both chats compared against the preview.

---

### Task 1: The floating top (`.room-top`, shade, `--top-h`)

**Files:** `src/ui/Room.tsx` (the room header at `:165-178`; NowPlaying, CallBar, live-loc, PinnedBar and IdentityBanner at `:180-201`), `src/ui/Timeline.tsx` (`:200`, `:594`), `src/styles.css` (`.room-head` `:268-281`, `.timeline` `:286`, `.banner` `:190`).

- [ ] Wrap the header and the bars under it in `<div className="room-top">`, in today's order. It's absolutely positioned at the top of `.room-main`, above the timeline, with `pointer-events: none` on itself and `auto` on its children.
- [ ] Add the shade as `.room-top::before`. It's a gradient from `rgb(0 0 0 / .65)` (dark) or `rgb(255 255 255 / .8)` (light) to transparent, and reaches about 24px below the stack. The light/dark switch must follow both `[data-theme]` and `prefers-color-scheme`, as `:root` tokens do (`styles.css:33-45`).
- [ ] Publish `--top-h` on `.room-main` with a ResizeObserver, like `Composer.tsx:88`.
- [ ] Change the Timeline `Header` to `height: calc(var(--top-h, 0px) + 12px)`. Add `scroll-padding-top: var(--top-h, 0px)` to `.timeline`.
- [ ] At `Timeline.tsx:200`, also skip the top `--top-h` pixels when deciding what's on screen.
- [ ] Header pills: `.back` becomes a 48px frosted circle, `.room-head-info` a 48px-high frosted pill, and the end buttons sit in a frosted `.room-head-end` pill. `.room-head` loses its background and border.
- [ ] The selection bar and the thread panel header get the same pill look.
- [ ] Check: scroll so messages pass under the stack; jump to a pin and to a reply; start and end a call bar (CallBar with an ongoing call); `--top-h` follows.
- [ ] Commit: `Chat screen: floating header pills on a shade`

### Task 2: End buttons and the ⋮ menu

**Files:** `src/ui/Call.tsx:42-69`, `src/ui/Room.tsx`, `src/icons.tsx`, `src/lang/fa.ts`, `src/lang/en.ts`.

- [ ] Add a `more` icon (three dots, 24-unit stroke paths in the existing style).
- [ ] Refactor `CallButtons` into `useCalls(room)`, which returns `{ ok, legacy, voice(), video(), voiceLegacy(), videoLegacy() }` built from today's `sfu`, `dm` and `dev` logic. The voice/video buttons it renders today are replaced by the following.
- [ ] One-on-one chats: the end pill gets a 📞 circle (when `ok`, with today's long-press legacy menu in developer mode) and ⋮. The ⋮ menu holds Video call (when `ok`), Search, and Voice/Video "legacy" when `legacy`.
- [ ] Groups: the end pill gets only ⋮. The ⋮ menu holds Voice call and Video call (when `ok`), and Search.
- [ ] Open the menu with `ContextMenu` anchored under ⋮: x at the button's end edge, y at its bottom plus 6.
- [ ] Add the strings `room.more` ("بیشتر" / "More") and `call.legacyVoice` / `call.legacyVideo`, Farsi first.
- [ ] Invites keep today's rule: no call or search items.
- [ ] Check: with and without an SFU, with developer mode on and off, in fa and en.
- [ ] Commit: `Chat screen: call and search move into the ⋮ menu`

### Task 3: Name fade and the pinned pill

**Files:** `src/ui/Room.tsx` (`.room-head-text b`), `src/ui/Pinned.tsx:13-38`, `src/styles.css` (`:278-280`, `.pinned-*` `:842-848`).

- [ ] Name: give it `dir={textDir(name)}` (the existing direction helper used for messages) and `text-overflow: clip`. A ResizeObserver toggles `.long` when `scrollWidth > clientWidth`. `.long` masks the last 28px at the name's own end: `to left` for ltr, `to right` for rtl.
- [ ] Pinned: `.pinned-bar` becomes a frosted pill (radius 22px, 8px side gutters, no border).
- [ ] Add a 36px rounded thumbnail when the pinned event is an image or video, using the same thumbnail source the timeline uses.
- [ ] Check: long and short names in fa and en; one pin and several pins; an image pin.
- [ ] Commit: `Chat screen: name fade and a floating pinned pill`

### Task 4: Bubbles: tails, quotes, chips

**Files:** `src/ui/Message.tsx:913-917` (ReplyQuote), `src/styles.css` (`.bubble` `:308-319`, `.reply-quote` `:405`, `.pill` `:293-297`).

- [ ] Tails: on `.msg.last:not(:has(.bubble.media:not(:has(.caption)))) .bubble`, add a masked `::before` tail (9 × 17, `background: inherit`). It sits on the left for theirs and on the right for mine, and the corner it sits on gets no radius.
- [ ] Quote: ReplyQuote sets `--q: colorFor(sender)` instead of inline border and name colors. CSS uses `var(--q)` for the bar, the name, and a 14% background tint. In `.msg.mine` bubbles, `--q` becomes `currentColor`.
- [ ] Chips (`.pill`): `rgb(0 0 0 / .32)` with `blur(12px)` and white text, in both themes. Under reduced transparency, `rgb(0 0 0 / .55)`.
- [ ] Check: runs of 1, 2 and 3 messages from one sender, mine and theirs; media with and without a caption; a reply in mine and in theirs.
- [ ] Commit: `Chat screen: bubble tails, tinted quotes, frosted chips`

### Task 5: Reactions inside the bubble

**Files:** `src/ui/Message.tsx` (`:350`, Reactions `:967-990`, ReactionChip `:992-1001`), `src/styles.css` (`.reactions` `:412-421`, `.msg-text::after` `:332`, `.msg-meta` `:337`).

- [ ] Render `items.map(<Reactions/>)` inside `.bubble`, just before `.msg-meta`. Keep it under the bubble for stickers, jumbo emoji and media without a caption.
- [ ] In `Reactions`, compute `faces = total reactors across all chips ≤ 3` and pass it to every chip. When `faces` is set, a chip shows up to 3 overlapping 22px `Avatar`s of its reactors (senderMember mxc) instead of the number.
- [ ] CSS: inside the bubble, chips get no shadow, a 14% accent background (the "on" chip stays filled), and `padding-inline-end` so the time sits on the same line. Hide `.msg-text::after` in a bubble that has reactions, and move `.msg-meta` to that line's middle.
- [ ] Keep the pop-in, bump and scroll-into-view behaviour.
- [ ] Check: 1, 3 and 4 reactors (the switch to counts); my own chip; adding and removing a reaction live; an album.
- [ ] Commit: `Chat screen: reactions inside the bubble with reactor avatars`

### Task 6: Composer

**Files:** `src/styles.css` (`.composer-field` `:457`, `.send-btn` `:471-476`).

- [ ] `.composer-field` gets the frost recipe.
- [ ] `.send-btn` is always accent with white (the recording red at `:765` stays). Check that the ripple at `:1486` still shows on accent.
- [ ] Check: typing, reply and edit modes, the format bar, the emoji panel docked, recording.
- [ ] Commit: `Chat screen: frosted composer, accent mic`

### Task 7: Release note and QA

- [ ] Add a fa+en entry in `src/releaseNotes.json` for the next version (same format as the entries already there).
- [ ] Screenshots of both chats in fa dark, fa light, en dark and en light; 1200px wide; reduced motion and reduced transparency.
- [ ] Send the user screenshots and a LAN link (`http://<lan-ip>:5231`) for the phone check: real blur, shade, ⋮ menu, keyboard, jumps.
- [ ] Commit: `Release notes: Telegram chat screen`
