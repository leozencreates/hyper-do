import { describe, it, expect } from 'vitest'
import { mergeStaleSave, RevisionLog } from './savemerge'
import { normalizeData } from './data'
import { normalizeTask, touchTask } from './tasks'
import { markNagged, resetNag } from './reminder'
import { addTombstones } from './sync'
import type { AppData, Task } from './types'

// Sunday, 29 November 2026, 10:00 local time
const NOW = new Date(2026, 10, 29, 10, 0).getTime()
const MIN = 60_000
const DAY = 24 * 60 * MIN

const task = (o: Partial<Task> & { id: string }): Task => normalizeTask({ title: o.id, createdAt: NOW - DAY, order: NOW - DAY, updatedAt: NOW - DAY, ...o })
const doc = (tasks: Task[], o: Partial<AppData> = {}): AppData => ({ ...normalizeData(null), tasks, ...o })
const byId = (d: AppData, id: string) => d.tasks.find((t) => t.id === id)
const edit = (d: AppData, id: string, patch: Partial<Task>, at = NOW): AppData => ({
  ...d,
  tasks: d.tasks.map((t) => (t.id === id ? touchTask({ ...t, ...patch }, at) : t)),
})

describe('mergeStaleSave: tasks', () => {
  it('a reminder counted while the window was editing another task survives the save', () => {
    const base = doc([task({ id: 'a' }), task({ id: 'b' })])
    const current = { ...base, tasks: markNagged(base.tasks, ['a']) }
    const incoming = edit(base, 'b', { title: 'renamed' })
    const out = mergeStaleSave(current, incoming, base, NOW)
    expect(byId(out, 'a')!.nagCount).toBe(1)
    expect(byId(out, 'b')!.title).toBe('renamed')
  })

  it('the window edits the very task that was just nagged: edit and count both stand', () => {
    const base = doc([task({ id: 'a', nagCount: 2 })])
    const current = { ...base, tasks: markNagged(base.tasks, ['a']) }
    const incoming = edit(base, 'a', { title: 'renamed' })
    const out = mergeStaleSave(current, incoming, base, NOW)
    expect(byId(out, 'a')).toMatchObject({ title: 'renamed', nagCount: 3 })
  })

  it('a reaction in the window (resetNag) beats the count delivered meanwhile', () => {
    const base = doc([task({ id: 'a', nagCount: 2 })])
    const current = { ...base, tasks: markNagged(base.tasks, ['a']) }
    const incoming = { ...base, tasks: base.tasks.map((t) => resetNag(t, NOW)) }
    expect(byId(mergeStaleSave(current, incoming, base, NOW), 'a')!.nagCount).toBe(0)
  })

  it('unknown base: on equal timestamps the higher count stands, a newer window edit keeps its own', () => {
    const base = doc([task({ id: 'a' }), task({ id: 'b', nagCount: 1 })])
    const current = { ...base, tasks: markNagged(base.tasks, ['a', 'b']) }
    const incoming = { ...base, tasks: base.tasks.map((t) => (t.id === 'b' ? resetNag(t, NOW) : t)) }
    const out = mergeStaleSave(current, incoming, undefined, NOW)
    expect(byId(out, 'a')!.nagCount).toBe(1)
    expect(byId(out, 'b')!.nagCount).toBe(0)
  })

  it('a task added on the platform side (Telegram, quick add) is not dropped by the window save', () => {
    const base = doc([task({ id: 'a' })])
    const current = { ...base, tasks: [task({ id: 'tg', updatedAt: NOW }), ...base.tasks] }
    const incoming = edit(base, 'a', { notes: 'x' })
    const out = mergeStaleSave(current, incoming, base, NOW)
    expect(out.tasks.map((t) => t.id).sort()).toEqual(['a', 'tg'])
    expect(byId(out, 'a')!.notes).toBe('x')
  })

  it('a task deleted in the window stays deleted; one deleted on the platform side too', () => {
    const base = doc([task({ id: 'a' }), task({ id: 'b' }), task({ id: 'c' })])
    const current = { ...base, tasks: base.tasks.filter((t) => t.id !== 'b'), deleted: addTombstones(base.deleted, ['b'], NOW) }
    const incoming = { ...base, tasks: base.tasks.filter((t) => t.id !== 'a'), deleted: addTombstones(base.deleted, ['a'], NOW) }
    const out = mergeStaleSave(current, incoming, base, NOW)
    expect(out.tasks.map((t) => t.id)).toEqual(['c'])
    expect(out.deleted.map((t) => t.id).sort()).toEqual(['a', 'b'])
  })

  it('both sides changed the same task: the newer edit wins', () => {
    const base = doc([task({ id: 'a' })])
    const current = edit(base, 'a', { title: 'from telegram' }, NOW)
    const incoming = edit(base, 'a', { title: 'from window' }, NOW - MIN)
    expect(byId(mergeStaleSave(current, incoming, base, NOW), 'a')!.title).toBe('from telegram')
    expect(byId(mergeStaleSave(incoming, current, base, NOW), 'a')!.title).toBe('from telegram')
  })
})

describe('mergeStaleSave: settings and Hyper Focus', () => {
  it('settings changed on the platform side survive a window save that did not touch them', () => {
    const base = doc([task({ id: 'a' })])
    const current = { ...base, settings: { ...base.settings, mutedUntil: NOW + 60 * MIN } }
    const incoming = edit(base, 'a', { title: 'x' })
    expect(mergeStaleSave(current, incoming, base, NOW).settings.mutedUntil).toBe(NOW + 60 * MIN)
  })

  it('each side keeps the settings it changed', () => {
    const base = doc([])
    const current = { ...base, settings: { ...base.settings, mutedUntil: NOW + 60 * MIN } }
    const incoming = { ...base, settings: { ...base.settings, sounds: !base.settings.sounds } }
    const out = mergeStaleSave(current, incoming, base, NOW)
    expect(out.settings.mutedUntil).toBe(NOW + 60 * MIN)
    expect(out.settings.sounds).toBe(!base.settings.sounds)
  })

  it('unknown base: the window settings win, as before', () => {
    const base = doc([])
    const current = { ...base, settings: { ...base.settings, mutedUntil: NOW + 60 * MIN } }
    expect(mergeStaleSave(current, base, undefined, NOW).settings.mutedUntil).toBe(base.settings.mutedUntil)
  })

  it('Hyper Focus: untouched in the window → the current session stays; changed in the window → the window wins', () => {
    const base = doc([])
    const session = { taskId: 'a' } as unknown as AppData['hyperFocus']
    const running = { ...base, hyperFocus: session }
    expect(mergeStaleSave(running, base, base, NOW).hyperFocus).toBe(session) // started elsewhere, window untouched
    expect(mergeStaleSave(base, running, base, NOW).hyperFocus).toBe(session) // started in the window
    expect(mergeStaleSave(running, { ...base, hyperFocus: null }, running, NOW).hyperFocus).toBeNull() // ended in the window
  })
})

describe('RevisionLog', () => {
  it('keeps the newest revisions only', () => {
    const log = new RevisionLog<string>(3)
    for (let i = 1; i <= 5; i++) log.set(i, `r${i}`)
    expect(log.get(1)).toBeUndefined()
    expect(log.get(2)).toBeUndefined()
    expect(log.get(3)).toBe('r3')
    expect(log.get(5)).toBe('r5')
  })
})
