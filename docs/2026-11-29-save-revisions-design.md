# Save revisions: no lost changes between windows and the main process — design (29 Nov 2026)

## Problem

A renderer window (main or mini) keeps the whole `AppData` in React state and saves it 250 ms after the last edit.
The Electron main process changes the same data on its own: reminder counters (`markNagged`), Telegram commands,
quick add, deep links, calendar import, sync, the other window. Before this change the two could overwrite each other:

1. **Stale save.** The window's save arrived after a main-side commit and replaced it. Lost: the `nagCount` increment
   (the roadmap's "cross-window race"), but also a task just added from Telegram or the quick-add popup, a snooze
   from a toast button, a setting changed by the bot (`mutedUntil`, the paired `chatId`).
2. **Dropped edit.** `tidi:data-changed` arrived while the window had an unsaved edit and replaced the state. The
   pending timer still saved the old snapshot, so the file had the edit while the window did not show it — and the
   window's next save removed it for good.

## Behaviour

- [x] Every commit in the main process has a revision number (the existing `rev`). `tidi:data-changed` carries it,
      `tidi:revision` returns it, `tidi:save` takes the revision the window last saw (`baseRev`) and answers
      `{ rev }` or, after a merge, `{ rev, data }`.
- [x] `baseRev === rev` → the save replaces the data as before. `baseRev !== rev` → `mergeStaleSave(current,
      incoming, base)` (`src/lib/savemerge.ts`, pure):
  - tasks / tombstones / `dailyDone` / `focusLog`: the sync rules (`mergeData`) — the newer `updatedAt` wins, a tie
    goes to the window, tasks only the main process knows survive unless tombstoned;
  - `nagCount` (the one field that changes without an `updatedAt` bump): a window that left the count as it was at
    its base keeps the main process's count; a reaction (`resetNag`) in the window wins;
  - settings: three-way per top-level key against the base revision; Hyper Focus session: three-way as a whole.
- [x] The main process keeps the data of the last 64 revisions (`RevisionLog`, references only). A base older than
      that: tasks still merge by timestamp, `nagCount` ties take the higher count, settings / Hyper Focus come from
      the window (the old behaviour).
- [x] The merged commit is broadcast to the other windows; the saving window gets it in the reply and shows it,
      unless it was edited again in the meantime (then that edit's save is merged in turn).
- [x] `store.ts`: state objects the platform holds are tracked in a `WeakMap` (`known` → revision). Incoming data
      replaces the state only when the current state is `known`; a state with unsaved edits stays, its save goes out
      with the old `baseRev`. `known` also replaces the old `skipSave` flag (a platform update batched with a user
      edit could swallow that edit's save).
- [x] Restore from backup (`replaceData`) saves without `baseRev`: it replaces, never merges.
- [x] Other platforms (web, Android, Mini App) have no `revision`; their `save` resolves with nothing and the store
      behaves as before. `HyperDoApi.save(data, baseRev?)`, `revision?()`, `onDataChanged(cb(data, rev?))`.

## Not covered

- `dailyDone` merges by maximum (sync rule): a reopen in the window during the race window can keep the higher count.
- Two different edits of the **same** task on both sides: the newer one wins as a whole (no field-level merge);
  the losing version is kept where `preserveVersions` applies.
- Not run in Electron by the automated run; hand test in `docs/MANUAL-TEST-2026-10.md` § G.

## Tests

`src/lib/savemerge.test.ts` (12): reminder counted during an edit (other task / same task), reaction beats the count,
unknown base, task added on the platform side, deletions on both sides, newer edit wins, settings three-way,
Hyper Focus, `RevisionLog` eviction.
