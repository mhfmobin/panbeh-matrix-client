# Chat list, Telegram layout: design

Date: 2026-12-07 · Status: waiting for approval

## Why

This is the first screen of the app-wide redesign, which takes Telegram Android's layout but keeps Panbeh's own colors, font and accent. The chat list goes first because every other screen is reached from it. The reference is the user's own Telegram screenshots taken on an S24 FE (384 × 832 CSS px).

Approved previews: https://claude.ai/artifact/7zeHE1BriR4bVGnJa7mxfU (top bar B′, banner B, folding search).

## Goals

- The chat list looks and behaves like Telegram's, in our colors, in both dark and light.
- Farsi RTL first, then English LTR mirrored from it.
- Nothing is lost: archive, spaces, calls, folder reordering, sync status, and the context menu all keep working.

## Non-goals

- No bottom tab bar. The user decided it's useless for now.
- No stories and no camera button.
- The chat screen, menus, info pages and settings come in later rounds.
- No Kotlin port in this round. It goes on the Kotlin follow-up list.

## Anti-goals

- Redrawing the UI from scratch instead of changing the real app.
- Changing a Farsi layout or wording just to suit English.

## Decisions (the user's)

1. **Top bar B′.** In reading order: logo, the title "پنبه" (in English "Panbeh"), then the calls button and the settings button at the end. This replaces today's ☰, logo, search and calls. While the app syncs, the status (for example "در حال به‌روزرسانی…", "Updating…") takes the title's place, as the logo's place shows it today.
2. **Search.** A full-width search pill sits under the bar. When the list is scrolled down, the pill closes up and a 🔍 icon appears in the bar after the title. Tapping the icon opens the pill and focuses it. Scrolling back to the top brings the pill back. The pill stays open while it has focus or text.
3. **Folder tabs.** The tabs sit inside one rounded pill. The selected tab gets its own filled pill (accent at 18%), and that pill slides between tabs, replacing today's sliding underline. Unread counts sit in round badges, as now. Reordering by drag keeps working.
4. **Frosted top.** The bar, search, banner and tabs float over the list. The list scrolls under them behind a blur, and the top padding keeps the first row clear.
5. **Banner B.** Banners (encryption recovery, identity, update, live location) stay fixed between the top bar and the tabs, as now.
6. **Rows: Telegram details.**
   - A pinned chat shows its time in a small pill with a pin icon. This replaces the pin icon in the bottom row.
   - A muted chat keeps the 🔕 after its name and gets grey unread counts. Both exist today.
   - Avatar size, row height and paddings move to Telegram's values, measured from the screenshots (about 54px avatar and 72px rows at 384px wide).
7. **New-chat button.** Keeps our pencil icon (the user tried the chat bubble and preferred the pencil, 2026-12-08). No camera button.
8. **Archive.** Our archive row stays as it is.

## Approaches

- **A. Restyle the existing `Sidebar.tsx` and `styles.css` in place (chosen).** It's the smallest diff and keeps every behaviour, test and hook. The header's JSX changes, the rest is CSS, and the folding search is one scroll listener on the list.
- **B. A new `ChatList` component beside the old one, behind a setting.** It's safer to roll back, but it doubles the code, and the user wants one design, not a toggle.
- **C. Rebuild the list on a new virtual-list layout for the frosted overlay.** Not needed: Virtuoso already scrolls inside `.room-list`, so padding plus a sticky, blurred header covers it.

## Left to the builder

- The exact blur strength and how transparent the header is, tuned so text stays readable in both themes.
- Easing and durations, reusing the existing `--dur-*` and `--ease-out` tokens. Under reduced motion, the folding and pill slide happen without animation.
- A gear icon for settings, since the icon set has none. Its path goes in `src/icons.tsx`.
- New strings go in both `src/lang/fa.ts` and `src/lang/en.ts`. There may be none beyond the title.
- Wide screens (sidebar beside the chat) get the same header. It's checked at 1200px too.
- A fa+en entry in `src/releaseNotes.json` for the next version.

## Checks before merge

- S24 FE size (384 × 832): fa dark, fa light, en dark and en light screenshots, compared against the approved preview.
- On the phone over LAN: scroll feel, folding search, tab pill slide, and archive and spaces views.
- Reduced motion.
