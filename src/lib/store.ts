import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppData, FocusEntry, HfSession, Settings, Task } from './types'
import { normalizeData, normalizeHfSession } from './data'
import { pushFocusEntry } from './stats'
import { bumpChanged } from './tasks'
import { platform } from './platform'

/** Pre-0.2 builds kept the Hyper Focus session here; it is moved into AppData once and the key removed. */
const LEGACY_HF_KEY = 'hyperdo-hyperfocus'

function migrateLegacyHyperFocus(d: AppData): AppData {
  try {
    const raw = localStorage.getItem(LEGACY_HF_KEY)
    if (raw === null) return d
    localStorage.removeItem(LEGACY_HF_KEY)
    if (d.hyperFocus) return d
    return { ...d, hyperFocus: normalizeHfSession(JSON.parse(raw), d.settings.pomodoro) }
  } catch {
    return d
  }
}

/**
 * The app state of one renderer window (main or mini) with debounced persistence.
 * Data arriving from the platform (`onDataChanged`: Telegram, calendar import, another window)
 * replaces the state without being saved back, so windows do not echo each other.
 */
export function useAppData() {
  const [data, setData] = useState<AppData | null>(null)
  const timer = useRef<number | null>(null)
  const loaded = useRef(false)
  // `known` = state objects the platform holds (loaded, broadcast, merged or acknowledged) → their revision.
  // They are never saved back, so windows do not echo each other; any other state carries unsaved edits.
  // Revisions (spec 2026-11-29-save-revisions-design.md, platforms with `revision`): unsaved edits are never
  // replaced by incoming data — their save goes out with `baseRev`, the revision they derive from, and the
  // platform merges it. The state updaters only read `known`, so they stay pure (StrictMode runs them twice).
  const known = useRef(new WeakMap<AppData, number | undefined>())
  const baseRev = useRef<number | undefined>(undefined)
  const replaceNext = useRef(false)

  useEffect(() => {
    // revision first: a commit between the two calls then only makes the first save look stale (harmless merge)
    Promise.resolve(platform.revision?.()).then(async (rev) => {
      const d = migrateLegacyHyperFocus(normalizeData(await platform.load()))
      known.current.set(d, rev) // what was just loaded needs no saving (and no broadcast to other windows)
      setData(d)
      loaded.current = true
    })
    // Ana süreç (Telegram botu, hızlı ekleme / mini penceresi) veriyi değiştirdiyse arayüzü yenile, geri kaydetme
    const off = platform.onDataChanged?.((d, rev) => {
      const next = normalizeData(d)
      known.current.set(next, rev)
      if (rev === undefined) setData(next)
      // unsaved edits here: keep them; their save goes out with the old revision and comes back merged
      else setData((cur) => (cur !== null && !known.current.has(cur) ? cur : next))
    })
    return () => off?.()
  }, [])

  // Debounce'lu kaydetme (ilk yüklemede kaydetme)
  useEffect(() => {
    if (!data || !loaded.current) return
    if (known.current.has(data)) {
      // came from the platform: nothing to save; later edits derive from this revision
      baseRev.current = known.current.get(data)
      return
    }
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(data), 250)

    async function flush(snapshot: AppData) {
      const replace = replaceNext.current
      replaceNext.current = false
      const res = await platform.save(snapshot, replace ? undefined : baseRev.current)
      if (!res) return
      if (!res.data) {
        // stored as sent; anything edited since derives from this snapshot
        known.current.set(snapshot, res.rev)
        baseRev.current = res.rev
        return
      }
      const merged = normalizeData(res.data)
      known.current.set(merged, res.rev)
      setData((cur) => (cur === snapshot ? merged : cur)) // edited again meanwhile: that save is merged in turn
    }
  }, [data])

  /**
   * Whole-document update (completion counters, focus log + tasks in one step).
   * Safety net for sync (#16): every task object replaced by `fn` gets its `updatedAt` bumped, even when the
   * caller forgot to.
   */
  const updateData = useCallback((fn: (d: AppData) => AppData) => {
    setData((d) => {
      if (!d) return d
      const next = fn(d)
      return next.tasks === d.tasks ? next : { ...next, tasks: bumpChanged(d.tasks, next.tasks) }
    })
  }, [])
  const setTasks = useCallback((fn: (t: Task[]) => Task[]) => {
    setData((d) => (d ? { ...d, tasks: bumpChanged(d.tasks, fn(d.tasks)) } : d))
  }, [])
  const setSettings = useCallback((fn: (s: Settings) => Settings) => {
    setData((d) => (d ? { ...d, settings: fn(d.settings) } : d))
  }, [])
  /** Hyper Focus session: part of AppData so the platform's reminder engine sees it. */
  const setHyperFocus = useCallback((fn: (s: HfSession | null) => HfSession | null) => {
    setData((d) => {
      if (!d) return d
      const next = fn(d.hyperFocus)
      return next === d.hyperFocus ? d : { ...d, hyperFocus: next }
    })
  }, [])
  /** Appends a finished Hyper Focus phase to the (capped) focus log. */
  const appendFocusEntry = useCallback((entry: FocusEntry) => {
    setData((d) => (d ? { ...d, focusLog: pushFocusEntry(d.focusLog, entry) } : d))
  }, [])

  /** Yedekten geri yükleme: tüm veriyi değiştirir. */
  const replaceData = useCallback((d: AppData) => {
    replaceNext.current = true // a restore replaces the stored document, it is never merged into it
    setData(normalizeData(d))
  }, [])

  return { data, updateData, setTasks, setSettings, setHyperFocus, appendFocusEntry, replaceData }
}

export type AppStore = ReturnType<typeof useAppData>
