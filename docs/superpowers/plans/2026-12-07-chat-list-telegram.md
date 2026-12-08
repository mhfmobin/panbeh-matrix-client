# Chat list, Telegram layout: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the chat list to Telegram's layout with our colors: top bar B′, a folding search pill, pill folder tabs, a frosted top, Telegram row details and a new-chat icon.

**Architecture:** The change is made in place in `src/ui/Sidebar.tsx` and `src/styles.css`, plus two icon paths. The header, banner and tabs move into one absolutely positioned, blurred `.sidebar-top`. Its height is published as `--top-h`, and Virtuoso's `Header` adds that much space so the first row starts clear. Virtuoso's `atTopStateChange` drives the search folding, so no scroll listener of our own is needed.

**Tech Stack:** React + TypeScript, react-virtuoso, plain CSS, vite, node:test.

**Spec:** `docs/superpowers/specs/2026-12-07-chat-list-telegram-design.md`

## Global Constraints

- Telegram layout with Panbeh's own colors, font and `--accent`. No new colors beyond `color-mix` with the existing tokens.
- Farsi RTL first, English LTR mirrored. Use logical properties only (`inset-inline-*`, `margin-inline-*`).
- Dark and light share one layout; only the tokens differ.
- Font sizes use `calc(Npx * var(--text-scale))`.
- Motion reuses `--dur-*` and `--ease-out`, and is disabled under `prefers-reduced-motion` (the block at `src/styles.css:1420`).
- `BootSidebar` (the saved list shown at startup) must draw the same header, search pill, tabs and spacing as the live `Sidebar`, so the switch to the live list doesn't jump.
- No bottom tab bar and no camera button.
- Phone checks run at 384 × 832 with deviceScaleFactor 2.8125.
- Commits use `git commit -S`, and files are staged by name. Nothing is pushed until the user says so.

## Review Focus

1. **Searching while scrolled down:** tap 🔍, type, and clear the query. The pill must stay open while it has focus or text, and fold again only after a blur while not at the top. (Task 2 check.)
2. **Sync status during first load:** the status replaces the title, and the search pill under the bar still works. Today the status folds the search, and that coupling must be removed. (Task 1 check.)
3. **Height changes of the top area:** a banner appearing or disappearing, the pill folding, and the archive, calls or space views without tabs. The first row must never hide under the frosted top. (Task 3 check.)
4. **Reordering tabs by drag while the pill indicator is shown:** the pill must follow the selected tab, not the dragged one. (Task 4 check.)
5. **A pinned chat with unread messages:** both the pin pill on the time and the unread badge show. (Task 5 check.)

## Setup (once, before Task 1)

- Worktree: `/home/mhfmobin/Projects/panbe-chatlist`, branch `feat/chat-list-tg`, based on origin/main.
- Symlink `node_modules` from the main checkout.
- Add an untracked `vite.local.config.ts` that merges `vite.config.ts` with `server.fs.allow: [".", "/home/mhfmobin/Projects/panbe-matrix-client/node_modules"]`.
- Run `npx vite --config vite.local.config.ts --port 5211 --host`. `--host` is for the later phone test.
- Start Conduit with `docker start panbe-test-conduit`.
- Test user `maryam2013` / `qa-pass-123` (seeded by `temp/motion-study/seed.py`).
- Screenshots come from headless Chrome on port 9333 via the scratchpad `cdp.mjs` (384 × 832 @2.8125). Sign in with `(await import("/src/matrix.ts")).login("http://localhost:6167","maryam2013","qa-pass-123")`. Set the theme through `localStorage["panbeh.prefs"].theme`.
- Each task ends with `npx tsc --noEmit` and `npm test` passing, plus fa dark and fa light screenshots compared against the approved preview at https://claude.ai/artifact/7zeHE1BriR4bVGnJa7mxfU (variant B′).

---

### Task 1: Top bar B′

**Files:**
- Modify: `src/icons.tsx` (add `gear`)
- Modify: `src/ui/Sidebar.tsx:129-141` (the live header) and `:376-381` (the `BootSidebar` header)
- Modify: `src/styles.css:175-181`

**Interfaces:**
- Produces: icon `gear` (a 24-unit stroke path in the same style as the others). Header markup: `<header className="sidebar-head">` containing, in order:
  - `img.logo`, or the back button in archive and calls views (as today);
  - `h1.sidebar-title`: `t("app.name")`, or `<SyncLabel>` while a status is shown;
  - the slot for the search icon (Task 2);
  - the calls `icon-btn` (`phone`);
  - the settings `icon-btn` (`gear`, `onClick={onSettings}`).

- [ ] **Step 1:** Add `gear` to `P` in `src/icons.tsx`. Use the path from the preview's `GEAR` constant in `scratchpad/topbar/variants.js`.
- [ ] **Step 2:** Rewrite both headers to the order above.
  - The search `<label className="search">` leaves the header. Task 2 places it under the header.
  - Remove the `collapsed` variable's effect on search. The status now only swaps the title.
  - In archive and calls views, the back button replaces the logo. The title stays "پنبه", and the archive and calls headings below stay as they are.
- [ ] **Step 3:** CSS:
  - `.sidebar-head` gets min-height 56px and padding `6px 8px`, with `padding-inline-start: 16px`.
  - `.sidebar-title` gets `flex: 1; margin: 0; font-size: calc(20px * var(--text-scale)); font-weight: 700`.
  - `.sidebar-head .logo` gets `margin-inline-end: 2px`.
- [ ] **Step 4:** Run `npx tsc --noEmit && npm test`. Expected: no errors, and all tests pass.
- [ ] **Step 5:** Take fa dark and fa light screenshots. Expected: the bar matches B′ (logo, پنبه, then calls and gear at the far end). Then call `mx.getSyncState` and force the status: reload with the network throttled, or take a screenshot during the first load. Expected: "در حال به‌روزرسانی…" sits where "پنبه" was.
- [ ] **Step 6:** Commit with `git commit -S -m "Chat list: top bar with logo, title, calls and settings"`.

### Task 2: Search pill that folds into an icon

**Files:**
- Modify: `src/ui/Sidebar.tsx` (search markup, `folded` state, Virtuoso props, `BootSidebar` search)
- Modify: `src/styles.css:182-188`

**Interfaces:**
- Consumes: the header order from Task 1.
- Produces: `const [atTop, setAtTop] = useState(true)` in `Sidebar` and `const folded = !atTop && !searching && !query`. `.sidebar-top` (Task 3) gets the class `folded` while it's true. `<label className="search">` sits right after `<header>`.

- [ ] **Step 1:** Render the existing search `<label className="search">` right after the header, with its input, clear button and Enter/Escape handlers unchanged. Give the header a `button.icon-btn.search-icon` (`search` icon) after the title. Its click runs `setAtTop(true)` and then focuses the input through a ref.
- [ ] **Step 2:** Pass `atTopStateChange={setAtTop}` to every list Virtuoso: the live `Virtuoso` at `Sidebar.tsx:181` and `SnapList`. `SnapList` gains an optional `onAtTop?: (atTop: boolean) => void` prop. For the plain `div.room-list` search-results list (`:172`), pass `onScroll={(e) => setAtTop(e.currentTarget.scrollTop <= 0)}`.
- [ ] **Step 3:** CSS:
  - `.search` gets `margin: 0 12px 6px` and `max-height: 46px; overflow: hidden`, with transitions on max-height, margin and opacity over `var(--dur-slow) var(--ease-out)`.
  - `.folded .search` gets `max-height: 0; margin-block: 0; opacity: 0; border-width: 0`.
  - `.search-icon` gets `width: 0; opacity: 0; overflow: hidden`, transitioning to 40px and opacity 1 under `.folded`.
- [ ] **Step 4:** `BootSidebar` renders the same read-only pill under its header, never folded.
- [ ] **Step 5:** Run `npx tsc --noEmit && npm test`. Expected: pass.
- [ ] **Step 6:** Phone check, with the frame height reduced to 460 so the list scrolls:
  - Scroll the list by 150px. Expected: the pill folds and 🔍 shows.
  - Tap 🔍. Expected: the pill opens focused.
  - Type "سا", then scroll the results. Expected: the pill stays.
  - Clear the query, blur, and scroll down. Expected: it folds.
  - Scroll to the top. Expected: it opens.
- [ ] **Step 7:** Commit with `git commit -S -m "Chat list: search folds into an icon when the list scrolls"`.

### Task 3: Frosted top over the list

**Files:**
- Modify: `src/ui/Sidebar.tsx` (wrap header, search, banner, the archive and calls titles, folders and space/archive rows in `div.sidebar-top`, in both `Sidebar` and `BootSidebar`)
- Modify: `src/styles.css` (sidebar section)

**Interfaces:**
- Consumes: the `folded` boolean from Task 2.
- Produces: the CSS variable `--top-h` on `.sidebar`, the measured height of `.sidebar-top`. `const TopSpace = () => <div style={{ height: "var(--top-h)" }} />` is passed as `components={{ Header: TopSpace }}` to every list Virtuoso. Non-Virtuoso lists (search results, `.empty-list`, the skeleton, `CallsList`) get `padding-top: var(--top-h)`.

- [ ] **Step 1:** Add `div.sidebar-top` (className includes `folded` when it applies). Keep the `.space-row` and `.archive-row` buttons inside it, below the tabs.
- [ ] **Step 2:** A `useLayoutEffect` with a `ResizeObserver` on `.sidebar-top` sets `sidebar.style.setProperty("--top-h", h + "px")`. Measure once synchronously before the first paint so `BootSidebar` and `Sidebar` match.
- [ ] **Step 3:** CSS:
  - `.sidebar-top` gets `position: absolute; inset-inline: 0; top: 0; z-index: 5`.
  - Its background is `color-mix(in srgb, var(--panel) 78%, transparent)`, with `backdrop-filter: blur(18px) saturate(1.4)` (plus the `-webkit-` prefix).
  - Under the reduced-transparency media query, the background becomes solid `var(--panel)`.
  - `.list-swipe` gets `position: relative`.
- [ ] **Step 4:** Apply the `TopSpace` header and padding-top to all lists named above.
- [ ] **Step 5:** Run `npx tsc --noEmit && npm test`. Expected: pass.
- [ ] **Step 6:** Check these cases. Expected in each: the first row is fully visible below the tabs, and scrolled rows show blurred through the top.
  - Rows scrolled under the top, in dark and light.
  - Unlock the banner by setting up recovery, or remove it in DevTools. Expected: rows move up with no gap.
  - Archive view, calls view, a space selected, and a search with results.
- [ ] **Step 7:** Commit with `git commit -S -m "Chat list: frosted top that the list scrolls under"`.

### Task 4: Folder tabs in a pill

**Files:**
- Modify: `src/ui/Sidebar.tsx:308-322` (`useTabLine` → the pill position)
- Modify: `src/styles.css:203-228`

**Interfaces:**
- Consumes: nothing new. The `.folder-indicator` span and `useTabLine(nav, indicator, deps)` keep their names and signature.

- [ ] **Step 1:** In `place()`, set width to `tab.offsetWidth` and transform to `translateX(${tab.offsetLeft}px)`. The ±8 and −16 insets are no longer used.
- [ ] **Step 2:** CSS:
  - `.folders` gets `margin: 4px 12px 8px; padding: 4px; gap: 2px; border: 0; border-radius: 24px; background: var(--hover)`.
  - Drop the end mask but keep `padding-inline-end` small (4px), since the pill clips.
  - `.folders button` gets `padding: 8px 14px; border-radius: 20px; position: relative; z-index: 1`.
  - `.folder-indicator` gets `top: 4px; bottom: 4px; height: auto; border-radius: 20px; background: color-mix(in srgb, var(--accent) 18%, transparent); z-index: 0`.
  - Remove the hover background on `.on`.
- [ ] **Step 3:** Run `npx tsc --noEmit && npm test`. Expected: pass.
- [ ] **Step 4:** Tap three tabs in turn. Expected: the pill slides under each, with text and badges on top. Scroll the tab row sideways: the pill stays under its tab. Long-press and drag a tab to reorder: the pill stays on the selected tab, and the dragged tab floats above (`.dragging` z-index 2). Check fa and en.
- [ ] **Step 5:** Commit with `git commit -S -m "Chat list: folder tabs in a pill with a sliding selection"`.

### Task 5: Telegram rows and the new-chat icon

**Files:**
- Modify: `src/ui/Sidebar.tsx:264-277` (`RoomItem`) and `:332-352` (`SnapItem`)
- Modify: `src/icons.tsx` (add `newChat`)
- Modify: `src/ui/NewChat.tsx:39` (FAB icon)
- Modify: `src/styles.css` (`.room-item`, `.room-time`, `.room-pin`, `.fab.open`)

**Interfaces:**
- Produces: the `.room-time.pinned` class. When `row.pinned` (or `r.pinned`), the time span gets `pinned`, and the pin icon (size 13) is prepended inside it. The bottom-row `.room-pin` branch is removed from both components. Icon `newChat` is a chat bubble with a "+" inside.

- [ ] **Step 1:** Avatars go from 50 to 54 in both `RoomItem` and `SnapItem`. `.room-item` padding becomes `9px 10px`, which keeps a row at about 72px.
- [ ] **Step 2:** Move the pin into the time, as above. CSS for `.room-time.pinned`:
  - `display: inline-flex; align-items: center; gap: 4px`;
  - `padding: 2px 8px; border-radius: 10px`;
  - `background: var(--hover)`.
  - On `.room-item.active`, the pill's background is `rgba(255, 255, 255, .18)`.
- [ ] **Step 3:** Add `newChat` to `P` and use it on the FAB. Drop `.fab.open { transform: rotate(90deg) }`, since a rotated bubble reads wrong. The open state shows through the menu itself.
- [ ] **Step 4:** Run `npx tsc --noEmit && npm test`. Expected: pass.
- [ ] **Step 5:** Pin "سارا" with unread 1, and mute "تیم پنبه". Expected:
  - سارا shows the pin pill with the time and the blue badge.
  - تیم پنبه shows 🔕 and a grey badge.
  - Rows measure 72 ± 2 px in `getBoundingClientRect`.
  - The FAB shows the bubble icon, and its menu still opens.
- [ ] **Step 6:** Commit with `git commit -S -m "Chat list: Telegram row details and new-chat icon"`.

### Task 6: Finish: English, wide screens, motion, release note, phone

**Files:**
- Modify: `src/releaseNotes.json` (add the next version's fa+en entry, or append to an unreleased one)
- Modify: `src/styles.css` (the reduced-motion block at `:1420`, if the new transitions aren't already covered)

- [ ] **Step 1:** Add the reduced-motion rule: `.search, .search-icon, .folder-indicator { transition: none }`.
- [ ] **Step 2:** Add the release note.
  - fa: «فهرست گفتگوها ظاهری تازه گرفت: نوار بالا با نام پنبه، جستجویی که با پایین رفتن فهرست جمع می‌شود، زبانه‌های پوشه در یک قاب، و نوار بالای شیشه‌ای»
  - en: "A fresh chat list: a top bar with the Panbeh name, search that tucks away as you scroll, folder tabs in a pill, and a frosted top"
- [ ] **Step 3:** Run `npx tsc --noEmit && npm test && npm run build`. Expected: all pass.
- [ ] **Step 4:** Screenshot set at 384 × 832: fa dark, fa light, en dark, en light. Add one at 1200 × 800 (sidebar beside the chat) in fa dark, checking the header and tabs inside the sidebar width.
- [ ] **Step 5:** Publish the screenshots as a private comparison page (now / new) for the user, and give them the LAN URL (`http://<machine-ip>:5211`) to try on the phone.
- [ ] **Step 6:** Commit with `git commit -S -m "Chat list: release note and reduced motion"`. Don't push.
