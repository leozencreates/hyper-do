/**
 * Sync server against a temp data / static directory on 127.0.0.1 (port 0): accounts (scrypt, users.json reload),
 * Basic auth (401, lockout 429), the document API (404 → 201 → 204, ETag, 304, 412, 400, per-account isolation),
 * CORS, static files (index, traversal) and the real `WebDavTransport` (mode `server`) talking to it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FAILURE_WINDOW_MS, MAX_FAILURES, UserStore, etagMatches, etagOf, hashPassword, normalizeUsername, parseBasicAuth, resolveFile, startSyncServer, verifyPassword, type SyncServer } from './hyperdo-server'
import { addTombstones, emptySyncDoc, parseSyncDoc } from '../src/lib/sync'
import { SyncEngine } from '../src/lib/syncengine'
import { SyncConflictError, SyncTransportError, remoteTransport, syncServerUrl, toBase64 } from '../src/lib/synctransport'
import { normalizeData, normalizeSyncSettings } from '../src/lib/data'
import { DEFAULT_SETTINGS } from '../src/lib/types'
import { normalizeTask } from '../src/lib/tasks'

const NOW = new Date(2026, 11, 9, 12, 0).getTime()

let dir = ''
let server: SyncServer | null = null
let clock = NOW

const basic = (user: string, pass: string) => ({ authorization: 'Basic ' + toBase64(`${user}:${pass}`) })
const LEO = basic('leo', 'correct horse')

function doc(titles: string[], deviceId = 'dev-a'): string {
  const tasks = titles.map((title, i) => normalizeTask({ id: `t${i}-${title}`, title, createdAt: NOW - 1000, updatedAt: NOW - 1000, order: i }))
  return JSON.stringify({ ...emptySyncDoc(deviceId, NOW), tasks })
}

async function start(extra: { trustProxy?: boolean } = {}) {
  server = await startSyncServer({ dataDir: path.join(dir, 'data'), staticDir: path.join(dir, 'web'), now: () => clock, version: '9.9.9', ...extra })
  return `http://127.0.0.1:${server.port}`
}

beforeEach(() => {
  clock = NOW
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperdo-server-'))
  fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), '<!doctype html><title>Hyper Do</title>')
  fs.writeFileSync(path.join(dir, 'web', 'assets', 'main-abc.js'), 'console.log(1)')
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside')
  new UserStore(path.join(dir, 'data')).set('leo', 'correct horse', NOW)
})

afterEach(async () => {
  await server?.close()
  server = null
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('accounts', () => {
  it('normalizes user names and rejects unsafe ones', () => {
    expect(normalizeUsername('  Leo ')).toBe('leo')
    expect(normalizeUsername('a.b_c-1')).toBe('a.b_c-1')
    for (const bad of ['', '.hidden', '../x', 'a/b', 'a b', 'x'.repeat(33), 'é', 42, null]) expect(normalizeUsername(bad)).toBeNull()
  })

  it('hashes with a random salt and verifies in constant shape', () => {
    const a = hashPassword('pw-one-two')
    const b = hashPassword('pw-one-two')
    expect(a.hash).not.toBe(b.hash)
    expect(verifyPassword('pw-one-two', a)).toBe(true)
    expect(verifyPassword('pw-one-twO', a)).toBe(false)
  })

  it('stores no plain password, validates input, changes and removes accounts', () => {
    const store = new UserStore(path.join(dir, 'data'))
    expect(fs.readFileSync(path.join(dir, 'data', 'users.json'), 'utf8')).not.toContain('correct horse')
    expect(() => store.set('bad name', 'long enough')).toThrow('invalid_username')
    expect(() => store.set('ada', 'short')).toThrow('weak_password')
    expect(store.set('Ada', 'first password')).toBe('ada')
    expect(store.list()).toEqual(['ada', 'leo'])
    expect(store.verify('ADA', 'first password')).toBe('ada')
    store.set('ada', 'second password')
    expect(store.verify('ada', 'first password')).toBeNull()
    expect(store.verify('ada', 'second password')).toBe('ada')
    expect(store.verify('nobody', 'second password')).toBeNull()
    expect(store.verify('__proto__', 'x')).toBeNull()
    expect(store.remove('ada')).toBe(true)
    expect(store.remove('ada')).toBe(false)
    expect(store.verify('ada', 'second password')).toBeNull()
  })

  it('parses Basic credentials (UTF-8, colon in the password)', () => {
    expect(parseBasicAuth(basic('leo', 'a:b:ç').authorization)).toEqual({ username: 'leo', password: 'a:b:ç' })
    expect(parseBasicAuth('Bearer x')).toBeNull()
    expect(parseBasicAuth(undefined)).toBeNull()
    expect(parseBasicAuth('Basic ' + toBase64('nocolon'))).toBeNull()
  })
})

describe('helpers', () => {
  it('matches ETag lists, weak prefixes and *', () => {
    const e = etagOf('x')
    expect(e).toMatch(/^"[0-9a-f]{32}"$/)
    expect(etagMatches(e, e)).toBe(true)
    expect(etagMatches(`"other", W/${e}`, e)).toBe(true)
    expect(etagMatches('*', e)).toBe(true)
    expect(etagMatches('"other"', e)).toBe(false)
  })

  it('keeps static paths inside the directory', () => {
    const root = path.join(dir, 'web')
    expect(resolveFile(root, '/')).toBe(path.join(root, 'index.html'))
    expect(resolveFile(root, '/assets/main-abc.js')).toBe(path.join(root, 'assets', 'main-abc.js'))
    expect(resolveFile(root, '/../secret.txt')).toBeNull()
    expect(resolveFile(root, '/%2e%2e/secret.txt')).toBeNull()
    expect(resolveFile(root, '/%E0%A4%A')).toBeNull()
    expect(resolveFile(root, '/a%00b')).toBeNull()
  })

  it('derives the document address from the server address', () => {
    expect(syncServerUrl(' Https://do.example.com/ ')).toBe('https://do.example.com/api/sync')
    expect(syncServerUrl('https://do.example.com/api/sync')).toBe('https://do.example.com/api/sync')
    expect(syncServerUrl('https://do.example.com/api/health?x=1')).toBe('https://do.example.com/api/sync')
    expect(syncServerUrl('http://192.168.1.5:8787/hyperdo/')).toBe('http://192.168.1.5:8787/hyperdo/api/sync')
    expect(syncServerUrl('do.example.com')).toBe('')
    expect(syncServerUrl('')).toBe('')
  })

  it('gives old settings an empty server address', () => {
    expect(normalizeSyncSettings({ mode: 'webdav', webdavUrl: 'https://x/y.json', folder: '' })).toEqual({ mode: 'webdav', webdavUrl: 'https://x/y.json', folder: '', serverUrl: '' })
    expect(normalizeSyncSettings({ mode: 'server', serverUrl: 'https://do.example.com' }).mode).toBe('server')
  })
})

describe('http api', () => {
  it('answers the health probe without credentials', async () => {
    const base = await start()
    const res = await fetch(`${base}/api/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, name: 'hyper-do-server', version: '9.9.9' })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('rejects missing and wrong credentials without a browser login prompt', async () => {
    const base = await start()
    for (const headers of [{}, basic('leo', 'wrong password'), basic('nobody', 'correct horse'), { authorization: 'Bearer x' }]) {
      const res = await fetch(`${base}/api/sync`, { headers })
      expect(res.status).toBe(401)
      expect(res.headers.get('www-authenticate')).toBeNull()
    }
    expect((await fetch(`${base}/api/sync`, { method: 'PUT', headers: {}, body: doc(['a']) })).status).toBe(401)
    expect(fs.existsSync(path.join(dir, 'data', 'docs'))).toBe(false)
  })

  it('locks an address out after repeated failures and lets it back in after the window', async () => {
    const base = await start()
    for (let i = 0; i < MAX_FAILURES; i++) expect((await fetch(`${base}/api/sync`, { headers: basic('leo', `guess-${i}`) })).status).toBe(401)
    const blocked = await fetch(`${base}/api/sync`, { headers: LEO })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    clock += FAILURE_WINDOW_MS + 1
    expect((await fetch(`${base}/api/sync`, { headers: LEO })).status).toBe(404)
  })

  it('does not count requests without credentials or successful logins', async () => {
    const base = await start()
    for (let i = 0; i < MAX_FAILURES + 5; i++) await fetch(`${base}/api/sync`)
    for (let i = 0; i < MAX_FAILURES + 5; i++) expect((await fetch(`${base}/api/sync`, { headers: LEO })).status).toBe(404)
  })

  it('stores, returns and conditionally replaces the document', async () => {
    const base = await start()
    expect((await fetch(`${base}/api/sync`, { headers: LEO })).status).toBe(404)

    const first = doc(['one'])
    const created = await fetch(`${base}/api/sync`, { method: 'PUT', headers: { ...LEO, 'if-none-match': '*' }, body: first })
    expect(created.status).toBe(201)
    const etag = created.headers.get('etag')!
    expect(etag).toBe(etagOf(first))

    const got = await fetch(`${base}/api/sync`, { headers: LEO })
    expect(got.status).toBe(200)
    expect(got.headers.get('etag')).toBe(etag)
    expect(got.headers.get('cache-control')).toBe('no-store')
    expect(await got.text()).toBe(first)

    expect((await fetch(`${base}/api/sync`, { headers: { ...LEO, 'if-none-match': etag } })).status).toBe(304)
    const head = await fetch(`${base}/api/sync`, { method: 'HEAD', headers: LEO })
    expect(head.status).toBe(200)
    expect(head.headers.get('etag')).toBe(etag)

    // A second "create" and a stale If-Match both lose; the stored document is untouched.
    expect((await fetch(`${base}/api/sync`, { method: 'PUT', headers: { ...LEO, 'if-none-match': '*' }, body: doc(['two']) })).status).toBe(412)
    expect((await fetch(`${base}/api/sync`, { method: 'PUT', headers: { ...LEO, 'if-match': '"stale"' }, body: doc(['two']) })).status).toBe(412)
    expect(await (await fetch(`${base}/api/sync`, { headers: LEO })).text()).toBe(first)

    const second = doc(['one', 'two'])
    const replaced = await fetch(`${base}/api/sync`, { method: 'PUT', headers: { ...LEO, 'if-match': etag }, body: second })
    expect(replaced.status).toBe(204)
    expect(replaced.headers.get('etag')).toBe(etagOf(second))
    expect(await (await fetch(`${base}/api/sync`, { headers: LEO })).text()).toBe(second)
  })

  it('requires an existing document for If-Match', async () => {
    const base = await start()
    expect((await fetch(`${base}/api/sync`, { method: 'PUT', headers: { ...LEO, 'if-match': '"x"' }, body: doc(['a']) })).status).toBe(412)
  })

  it('refuses bodies that are not sync documents and other methods', async () => {
    const base = await start()
    for (const body of ['', 'not json', '[]', '{"tasks":"x"}']) {
      expect((await fetch(`${base}/api/sync`, { method: 'PUT', headers: LEO, body })).status).toBe(400)
    }
    expect((await fetch(`${base}/api/sync`, { method: 'DELETE', headers: LEO })).status).toBe(405)
    expect((await fetch(`${base}/api/other`, { headers: LEO })).status).toBe(404)
    expect(fs.existsSync(path.join(dir, 'data', 'docs', 'leo.json'))).toBe(false)
  })

  it('keeps accounts apart and picks up accounts added while running', async () => {
    const base = await start()
    await fetch(`${base}/api/sync`, { method: 'PUT', headers: LEO, body: doc(['leo task']) })
    const ADA = basic('ada', 'another password')
    expect((await fetch(`${base}/api/sync`, { headers: ADA })).status).toBe(401)
    new UserStore(path.join(dir, 'data')).set('ada', 'another password')
    expect((await fetch(`${base}/api/sync`, { headers: ADA })).status).toBe(404)
    await fetch(`${base}/api/sync`, { method: 'PUT', headers: ADA, body: doc(['ada task']) })
    expect(await (await fetch(`${base}/api/sync`, { headers: LEO })).text()).toContain('leo task')
    expect(await (await fetch(`${base}/api/sync`, { headers: ADA })).text()).not.toContain('leo task')
    // A changed password locks the old one out at once (the verified-login cache is keyed by the stored hash).
    new UserStore(path.join(dir, 'data')).set('ada', 'brand new password')
    expect((await fetch(`${base}/api/sync`, { headers: ADA })).status).toBe(401)
  })

  it('answers CORS preflights and exposes the ETag', async () => {
    const base = await start()
    const pre = await fetch(`${base}/api/sync`, { method: 'OPTIONS', headers: { origin: 'https://app.example.com', 'access-control-request-method': 'PUT' } })
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-methods')).toContain('PUT')
    expect(pre.headers.get('access-control-allow-headers')).toContain('if-match')
    const res = await fetch(`${base}/api/sync`, { headers: LEO })
    expect(res.headers.get('access-control-expose-headers')).toBe('etag')
  })

  it('serves the web build and nothing outside it', async () => {
    const base = await start()
    const index = await fetch(`${base}/`)
    expect(index.status).toBe(200)
    expect(index.headers.get('content-type')).toContain('text/html')
    expect(await index.text()).toContain('Hyper Do')
    const asset = await fetch(`${base}/assets/main-abc.js`)
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect((await fetch(`${base}/missing.js`)).status).toBe(404)
    expect((await fetch(`${base}/..%2fsecret.txt`)).status).toBe(404)
    expect((await fetch(`${base}/..%2fdata/users.json`)).status).toBe(404)
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405)
  })
})

describe('the app transport against the server', () => {
  const settings = (serverUrl: string) => normalizeSyncSettings({ mode: 'server', serverUrl })

  it('builds nothing without an address and reports its kind', async () => {
    expect(remoteTransport(settings(''), { username: 'leo', password: 'x' })).toBeNull()
    expect(remoteTransport(settings('https://do.example.com'), { username: 'leo', password: 'x' })?.kind).toBe('server')
  })

  it('pulls, pushes and detects a conflict between two devices', async () => {
    const base = await start()
    const creds = { username: 'Leo', password: 'correct horse' }
    const a = remoteTransport(settings(base), creds)!
    const b = remoteTransport(settings(base + '/'), creds)!

    expect(await a.pull()).toEqual({ status: 'missing' })
    const t1 = await a.push(doc(['from a']), null)
    expect(t1).toBe(etagOf(doc(['from a'])))
    expect(await a.pull(t1)).toEqual({ status: 'unchanged' })

    const seen = await b.pull()
    expect(seen.status).toBe('ok')
    if (seen.status !== 'ok') return
    expect(parseSyncDoc(seen.body, NOW)?.tasks.map((t) => t.title)).toEqual(['from a'])

    const t2 = await b.push(doc(['from a', 'from b'], 'dev-b'), seen.token)
    await expect(a.push(doc(['from a', 'late']), t1)).rejects.toBeInstanceOf(SyncConflictError)
    await expect(b.push(doc(['again']), null)).rejects.toBeInstanceOf(SyncConflictError)
    const fresh = await a.pull(t1)
    expect(fresh.status === 'ok' && fresh.token).toBe(t2)
  })

  it('reports a wrong password as unauthorized', async () => {
    const base = await start()
    const t = remoteTransport(settings(base), { username: 'leo', password: 'nope nope' })!
    await expect(t.pull()).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(t.pull()).rejects.toBeInstanceOf(SyncTransportError)
  })
})

describe('two devices syncing through the server (SyncEngine end to end)', () => {
  const engines: SyncEngine[] = []
  afterEach(() => engines.splice(0).forEach((e) => e.stop()))

  function device(base: string, titles: string[]) {
    let state: string | null = JSON.stringify({ credentials: { username: 'leo', password: 'correct horse' } })
    const dev = {
      data: normalizeData(
        {
          tasks: titles.map((title, i) => normalizeTask({ id: title, title, createdAt: NOW - 5000, updatedAt: NOW - 5000, order: i })),
          settings: { ...DEFAULT_SETTINGS, sync: { mode: 'server' as const, webdavUrl: '', folder: '', serverUrl: base } },
        },
        DEFAULT_SETTINGS,
        NOW,
      ),
      engine: null as unknown as SyncEngine,
      titles: () => dev.data.tasks.map((t) => t.title).sort(),
    }
    dev.engine = new SyncEngine({
      getData: () => dev.data,
      mutate: (fn) => {
        dev.data = fn(dev.data)
      },
      transport: (s, c) => remoteTransport(s, c),
      loadState: () => state,
      saveState: (j) => {
        state = j
      },
      onStatus: () => {},
      now: () => clock,
      intervalMs: 2_000_000_000,
      startDelayMs: 2_000_000_000,
      debounceMs: 2_000_000_000,
    })
    engines.push(dev.engine)
    return dev
  }

  it('merges both ways, carries edits and deletions, and reports the server transport', async () => {
    const base = await start()
    const a = device(base, ['a1', 'a2'])
    const b = device(base, ['b1'])
    await a.engine.start()
    await b.engine.start()

    await a.engine.syncNow()
    await b.engine.syncNow()
    await a.engine.syncNow()
    expect(a.titles()).toEqual(['a1', 'a2', 'b1'])
    expect(b.titles()).toEqual(['a1', 'a2', 'b1'])
    expect(a.engine.status()).toMatchObject({ enabled: true, transport: 'server', lastError: null })

    // B renames a1, A deletes b1 (tombstone): both changes survive on both sides
    clock += 60_000
    b.data = { ...b.data, tasks: b.data.tasks.map((t) => (t.id === 'a1' ? { ...t, title: 'a1 renamed', updatedAt: clock } : t)) }
    a.data = { ...a.data, tasks: a.data.tasks.filter((t) => t.id !== 'b1'), deleted: addTombstones(a.data.deleted, ['b1'], clock) }
    await b.engine.syncNow()
    await a.engine.syncNow()
    await b.engine.syncNow()
    expect(a.titles()).toEqual(['a1 renamed', 'a2'])
    expect(b.titles()).toEqual(['a1 renamed', 'a2'])

    const stored = parseSyncDoc(fs.readFileSync(path.join(dir, 'data', 'docs', 'leo.json'), 'utf8'), clock)
    expect(stored?.tasks.map((t) => t.title).sort()).toEqual(['a1 renamed', 'a2'])
    expect(stored?.deleted.map((d) => d.id)).toEqual(['b1'])
  })

  it('surfaces a wrong password as the translated error code and leaves local data alone', async () => {
    const base = await start()
    const a = device(base, ['keep me'])
    await a.engine.start()
    a.engine.setCredentials('leo', 'not the password')
    await a.engine.syncNow()
    expect(a.engine.status().lastError).toBe('unauthorized')
    expect(a.titles()).toEqual(['keep me'])
  })
})
