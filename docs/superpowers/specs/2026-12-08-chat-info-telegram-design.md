# Chat info, Telegram layout: design

Date: 2026-12-08 · Status: waiting for approval

## Why

This is the third screen of the app-wide redesign, after the chat list (`feat/chat-list-tg`) and the chat screen (`feat/chat-screen-tg`). It covers the group, one-on-one and person info pages (`src/ui/ChatInfo.tsx`). The references are the user's Telegram Android screenshots of a group's info and a person's profile, taken on an S24 FE (384 × 832 CSS px).

Approved preview: https://claude.ai/artifact/TtykmyCSaMPGofqym2uCtA (6A, 7A).

## Goals

- The info pages look like Telegram's, in our colours, in both dark and light.
- Farsi RTL first, then English LTR mirrored from it.
- Nothing is lost. Every row, tile, tab, menu item and sub-page that exists today stays.

## Non-goals

- Telegram features Matrix can't back: stories, the Saved/Posts/Music tabs, birthday, "when?".
- The ⋮ menu's content (that's the "menus" round).
- The sub-pages under ✎ (edit, admins, permissions…) beyond what follows from the shared row and card styles.
- A Kotlin port in this round.

## Decisions (the user's)

0. **Base:** the Telegram-style info page from PR #130 (8f5e1ad), ported onto main without #130's release note and with the old RoomInfo/Profile CSS removed (89d9213). If #130 merges first, 8f5e1ad is dropped from it.
1. **No bar at rest.** A frosted back circle, and one frosted pill holding the end buttons (✎ ⋮, or ⋮ alone). Scrolling fades in a frosted title pill (avatar, name, subtitle) between them, over the chat screen's shade. Same sizes and recipe as the chat screen header.
2. **Inset rounded cards on a ground.** The hero sits on the page ground. The tiles, the info card, the invite card, the tabs and the member list are cards with 12px side margins and 18px corners. Ground: `--hover` in light, `--bg` in dark; cards: `--panel`. The tiles take the card colour with text-coloured icons and labels (disabled: muted).
3. **Tiles keep our set.** One-on-one: Mute, Voice, Video, Search. Group: Mute, Call, Search, Invite (or Link).
4. **"Invite member" gets its own card** above the tabs, instead of being the first row of the Members tab.
5. **Tabs: the chat list's pill tabs.** A track pill with the chosen tab's filled pill sliding (same values as `.folders`). They stay pinned under the header pills.
6. **Member rows (6A):** one card; dividers that start after the avatar; the role as a tinted pill at the end ("Owner", "Moderator"); "online" in accent.
7. **Info rows (7A):** value on top, label under it, no leading icons; the QR button stays at the end.
8. **Member search stays,** above the member list.

## Approach

Restyle in place: CSS in the info page's section of `styles.css`, plus small JSX moves in `ChatInfo.tsx` (the end-button pill in `Bar`, the invite card above `Tabs`). No new components. The frost recipe and shade are copied from the chat screen branch; whichever branch merges second moves them into one shared rule.

## Left to the builder

- Whether the person page (UserPage) and the ✎ page take the same cards (expected: yes, they share `.ti-card` and `.ti-row`).
- Admin and Banned lists (they use `MemberRow` too) get the 6A look.
- A fa+en entry in `src/releaseNotes.json` (0.13.0, next to the other redesign lines).
- Wide screens (420px side panel): checked at 1200px.
