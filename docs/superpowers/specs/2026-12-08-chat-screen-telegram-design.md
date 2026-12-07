# Chat screen, Telegram layout: design

Date: 2026-12-08 · Status: waiting for approval

## Why

This is the second screen of the app-wide redesign, after the chat list (`feat/chat-list-tg`). It takes Telegram Android's chat screen layout but keeps Panbeh's own colors, font and accent. The references are the user's Telegram screenshots of a group chat and a one-on-one chat, taken on an S24 FE (384 × 832 CSS px).

Approved preview: https://claude.ai/artifact/Npq2eYswZhovm12kq4fD4z (the one-on-one chat is D1, the group is G1). Reactions comparison: https://claude.ai/artifact/6znruU9W1AkXc9EhLJ2YjW (variant B).

## Goals

- The chat screen looks like Telegram's, in our colors, in both dark and light.
- Farsi RTL first, then English LTR mirrored from it.
- Nothing is lost. Every button that leaves the header moves into the ⋮ menu. Calls, search, the pinned list, the call bar, Now Playing and live location all keep working.

## Non-goals

- The full Telegram ⋮ menu (mute, clear history and so on) and the long-press and attach menus. Those are the "menus" round.
- Outgoing bubble gradients. Bubbles stay solid.
- A Kotlin port in this round. It goes on the Kotlin follow-up list.

## Anti-goals

- Redrawing the UI instead of changing the real app.
- Changing a Farsi layout or wording just to suit English.

## Decisions (the user's)

1. **Header: three floating pills.** In reading order: a back circle; a pill with the avatar, name and subtitle (tapping it opens chat info, as now); then a pill holding the end buttons.
   - **One-on-one chats (D1):** the end pill holds 📞 (voice call) and ⋮. The ⋮ menu holds Video call and Search.
   - **Groups (G1):** the end pill holds only ⋮. The ⋮ menu holds Voice call, Video call and Search.
   - Call items appear only where calls work today (an SFU is set up, or a one-on-one chat in developer mode). Developer mode keeps its legacy-call choice: today it's a right-click or long-press on the call buttons, and in the ⋮ menu it becomes extra "legacy" items.
2. **Shade behind the header.** A gradient that follows the theme (dark in dark mode, a soft white in light mode). It runs from the top of the screen and fades out below the pinned pill. Messages scroll into it.
3. **Long names fade out** at the end of the name pill instead of ending in "…". This happens only when the name overflows, and the fade sits at the end of the name in its own direction.
4. **Pinned message: a floating frosted pill** under the header. It keeps the segmented "which pin" indicator and the list button, and shows a thumbnail when the pinned message is an image or video.
5. **Tails** on the last bubble of a run from one sender: theirs on the left, mine on the right, as the bubbles sit today. Media bubbles without a caption get no tail, as in Telegram.
6. **Reply quotes.** In other people's bubbles, the quote's bar and background tint use the quoted sender's color. In my own bubbles they use the bubble's text color.
7. **Composer:** a frosted pill. The mic/send circle is filled with the accent color.
8. **Day chips and service lines:** a translucent, blurred dark pill with white text, the same in both themes.
9. **Reactions inside the bubble,** on the time's line. A chip shows reactor avatars instead of a number while the whole message has 3 or fewer reactors in total. Once it has more, every chip on that message shows its count (Telegram's rule).
10. **Frosted look:** the same recipe as the chat list's `.sidebar-top`: the panel color at 78%, `blur(18px) saturate(1.4)`, and an opaque fallback under `prefers-reduced-transparency`. Whichever of the two branches merges second moves it into one shared rule.

## Approaches

- **A. Restyle `Room.tsx`, `Message.tsx`, `Pinned.tsx`, `Call.tsx` and their CSS in place (chosen).** It's the smallest diff and keeps every behaviour. The header, the bars under it and the pinned pill move into one absolutely positioned `.room-top`. Its height is published as `--top-h`, as `--composer-h` is today, and Virtuoso's `Header` adds that much space.
- **B. A new chat-screen component behind a setting.** It doubles the code, and the user wants one design.
- **C. Sticky header in the scroller.** It can't be done: the timeline is a Virtuoso scroller, and the header must stay outside it.

## Left to the builder

- The exact sizes: 48px circles and pills, a 40px avatar and an 8px gutter (the preview's values), checked against the screenshots.
- The shade's strength, tuned so the pills stay readable in both themes.
- A `more` (⋮) icon in `src/icons.tsx`.
- Reactions stay under the bubble where there's no bubble to hold them: stickers, jumbo emoji, and media without a caption (Telegram does the same).
- The selection bar (several messages picked) and the thread panel's header get the same pill look.
- New strings go in `src/lang/fa.ts` and `src/lang/en.ts`: the ⋮ label, and "legacy" call items in developer mode.
- A fa+en entry in `src/releaseNotes.json`.
- Wide screens (chat beside the list, no back button) get the same pills, checked at 1200px.

## Checks before merge

- S24 FE size (384 × 832): one-on-one and group screenshots in fa dark, fa light, en dark and en light, compared against the approved preview.
- On the phone over LAN: the real blur over scrolling messages, the shade, the ⋮ menu, jumping to a pinned or replied message (it must stop below the pills, not under them), and the keyboard and emoji panel opening.
- Reduced motion and reduced transparency.
