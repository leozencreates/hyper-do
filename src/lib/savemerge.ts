import type { AppData, Settings, Task } from './types'
import { mergeData, toSyncDoc } from './sync'

/**
 * Stale window saves (spec docs/2026-11-29-save-revisions-design.md).
 *
 * Every commit of the platform has a revision number. A window saves its whole document together with the
 * revision it last saw (`baseRev`). When the platform has moved on in the meantime (a reminder was counted,
 * Telegram added a task, the other window saved), overwriting would drop those changes — so the save is merged
 * instead. Pure: used by the Electron main process and Vitest.
 */

/** What `HyperDoApi.save` resolves with on platforms that number their commits. */
export interface SaveResult {
  /** Revision of the platform's data after this save. */
  rev: number
  /** Present when the save was merged with newer platform-side changes: the window must show this instead. */
  data?: AppData
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Per top-level key: the window's value when the window changed it since `base`, otherwise the current one. */
function mergeSettings(current: Settings, incoming: Settings, base: Settings): Settings {
  const out = { ...current } as Record<string, unknown>
  const inc = incoming as unknown as Record<string, unknown>
  const old = base as unknown as Record<string, unknown>
  for (const k of new Set([...Object.keys(inc), ...Object.keys(old)])) {
    if (!same(inc[k], old[k])) out[k] = inc[k]
  }
  return out as unknown as Settings
}

/**
 * `nagCount` is the one task field that changes without an `updatedAt` bump (`markNagged`), so the timestamp
 * merge cannot see it. With a base: a window that left the count as it found it keeps the platform's count.
 * Without one: on equal timestamps the higher count stands (a reset bumps `updatedAt`, so it never ties).
 */
function mergeNag(merged: Task[], current: Task[], incoming: Task[], base: Task[] | undefined): Task[] {
  const cur = new Map(current.map((t) => [t.id, t]))
  const inc = new Map(incoming.map((t) => [t.id, t]))
  const old = base && new Map(base.map((t) => [t.id, t]))
  return merged.map((t) => {
    const c = cur.get(t.id)
    if (!c || c.nagCount === t.nagCount) return t
    if (old) {
      const i = inc.get(t.id)
      const b = old.get(t.id)
      return i && b && i.nagCount === b.nagCount ? { ...t, nagCount: c.nagCount } : t
    }
    return c.updatedAt === t.updatedAt && c.nagCount > t.nagCount ? { ...t, nagCount: c.nagCount } : t
  })
}

/**
 * Merges a window's save made against an older revision into the platform's current data.
 * Tasks / tombstones / completion counters / focus log follow the sync rules (`mergeData`: the newer
 * `updatedAt` wins, a tie goes to the window; tasks only the platform knows survive unless tombstoned).
 * Settings and the Hyper Focus session are merged three-way against `base` (the data of the revision the
 * window started from); when that revision is no longer known the window's values win, as before.
 */
export function mergeStaleSave(current: AppData, incoming: AppData, base: AppData | undefined, nowMs: number): AppData {
  const { merged } = mergeData(toSyncDoc(incoming, 'window', nowMs), toSyncDoc(current, 'platform', nowMs), nowMs)
  return {
    ...incoming,
    tasks: mergeNag(merged.tasks, current.tasks, incoming.tasks, base?.tasks),
    deleted: merged.deleted,
    dailyDone: merged.dailyDone,
    focusLog: merged.focusLog,
    settings: base ? mergeSettings(current.settings, incoming.settings, base.settings) : incoming.settings,
    hyperFocus: base && same(incoming.hyperFocus, base.hyperFocus) ? current.hyperFocus : incoming.hyperFocus,
  }
}

/** The last `limit` revisions of a document, so a stale save can be merged three-way. */
export class RevisionLog<T> {
  private readonly items = new Map<number, T>()
  constructor(private readonly limit = 64) {}

  set(rev: number, value: T) {
    this.items.delete(rev)
    this.items.set(rev, value)
    while (this.items.size > this.limit) this.items.delete(this.items.keys().next().value as number)
  }

  get(rev: number): T | undefined {
    return this.items.get(rev)
  }
}
