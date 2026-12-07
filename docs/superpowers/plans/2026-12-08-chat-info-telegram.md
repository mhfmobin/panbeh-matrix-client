# Chat info, Telegram layout: implementation plan

> **For agentic workers:** use superpowers:executing-plans; steps use checkboxes.

**Goal:** Restyle `ChatInfo.tsx`'s pages to the approved preview (decisions 0–8 in the spec).

**Spec:** `docs/superpowers/specs/2026-12-08-chat-info-telegram-design.md`

## Global constraints

- Panbeh's own colours, font and `--accent`; new colours only via `color-mix` of existing tokens. Font sizes use `calc(Npx * var(--text-scale))`.
- Logical properties (RTL first). Dark and light share one layout.
- Frost: `color-mix(in srgb, var(--panel) 78%, transparent)` + `blur(18px) saturate(1.4)`, opaque under `prefers-reduced-transparency: reduce`. Shade: the chat screen's `.room-top::before` values.
- Motion reuses `--dur-*`/`--ease-out` and is off under `prefers-reduced-motion`.
- Only touch `ChatInfo.tsx`, `Admin.tsx` (MemberRow only if needed), the lang files, `releaseNotes.json`, and the info page's section of `styles.css` (`.ti-*`). Not `Sidebar.tsx`, `Room.tsx`.
- `git commit -S`, stage by name, nothing pushed until the user says so.
- Each task ends with `npx tsc --noEmit`, `npm test`, and fa light + dark phone screenshots (384 × 832) of group, DM and person pages compared with the preview. Judge blur on the phone, not headless.

## Setup

Worktree `/home/mhfmobin/Projects/panbe-chatinfo`; vite `--config vite.local.config.ts --port 5215`; Conduit; seed `temp/redesign/chat-info/seed.py`; headless Chrome :9335.

### Task 1: Ground, cards, tiles (2, 3)
- [ ] `.ti-page` ground (`--hover` light / `--bg` dark), `.ti-hero` and `.ti-actions` without the panel band.
- [ ] `.ti-card`: 12px side margins, 18px radius, `--panel`. Tiles: card colour, text-coloured icon and label, 16px radius.
- [ ] `.ti-panel` without the panel band; the media grid and empty states still read on the ground.
- [ ] Commit `Chat info: inset cards on a ground`

### Task 2: Header pills (1)
- [ ] `Bar`: wrap the end buttons in `.ti-end-pill`; back = 48px frosted circle; title = frosted pill whose opacity follows `--p`.
- [ ] Shade `.ti-bar::before` with opacity `--p`. `.ti-scroll` margin-top follows the 64px bar; the `plain` bar on sub-pages keeps its solid look.
- [ ] The big-photo state (`.ti-hero.big`) still shows white buttons over the photo.
- [ ] Commit `Chat info: floating header pills`

### Task 3: Invite card and pill tabs (4, 5, 8)
- [ ] Move the invite `Row` out of `MembersTab` into its own `.ti-card` above `Tabs` (group/space only, same permission check).
- [ ] `.ti-tabs` gets the `.folders` look; `::after` becomes the filled pill using `useSlider`'s `--px`/`--pw`; sticky offset follows the header.
- [ ] Member search stays above the list, on the card colour.
- [ ] Commit `Chat info: invite card and pill tabs`

### Task 4: Member rows and info rows (6A, 7A)
- [ ] Member list in one card; dividers inset after the avatar; role `em` as a tinted pill; invited stays muted.
- [ ] Info card rows: no leading icon, value over label, end buttons (QR, Verify) at the end. Rows outside the info card (✎ page lists, admin) keep their icons unless they look wrong.
- [ ] Commit `Chat info: member and info rows`

### Task 5: Release note and QA
- [ ] fa+en line in `releaseNotes.json` 0.13.0.
- [ ] QA: fa RTL + en LTR, light + dark, group / DM / person / space, 1200px side panel, big-photo pull, tab swipe, long names.
- [ ] Commit `Release notes: chat info redesign`
