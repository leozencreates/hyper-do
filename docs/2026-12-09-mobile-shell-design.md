# Mobile shell for the native apps (Android / iOS) — design (9 Dec 2026)

## Problem

The native apps showed the desktop layout squeezed into a phone: the sidebar as wrapped rows on top, the header
tools wrapping over three lines, no thumb-reachable navigation. On a 375 pt screen the page even overflowed sideways.

## Behaviour (`platform.kind === 'capacitor'` → `html.mobile`, `IS_MOBILE` / `HAS_TABS` in App.tsx)

- [x] **Top bar** (`.m-top`, sticky, safe-area aware): ☰ menu, brand, 🔥 streak (opens stats), ⚙ settings.
- [x] **Bottom tab bar**: the Mini App's `.tg-tabs` (All · Today · Week · Board · Done · ＋). ＋ focuses quick add;
      "+ New task" is hidden as in the Mini App.
- [x] **Drawer**: the desktop sidebar unchanged in content (all views incl. Inbox / Archive, routines, tags, energy,
      stats, settings, language), off-canvas from the left with a backdrop; closes on any navigation or dialog.
- [x] **Header**: title, then the tools as one horizontally scrolling row of pills (`.head-chips`), then search +
      sort in one row (`.head-find`). Both wrappers are `display: contents` everywhere else, so desktop, web and the
      Mini App keep their layout. The planning toolbar scrolls the same way.
- [x] Touch rules shared with the Mini App through `:is(.tg, .mobile)`: 16 px inputs (no iOS zoom), 40–44 px
      targets, bottom-sheet modals, larger checkboxes, focus card buttons wrap instead of overflowing.
- [x] Narrow screens in every shell: the single grid column is `minmax(0, 1fr)`, the sidebar footer wraps, header
      tools start at the left, the quick-add hint is cut with an ellipsis.

## Not changed / open

- The web / PWA on a phone keeps the old stacked layout (only the overflow fixes apply).
- Verified on an iPhone simulator (375 pt) with screenshots: main list, focus card, drawer. Not verified: Android,
  tablets / landscape, the Mini App after the shared-rule change, tapping through dialogs.
