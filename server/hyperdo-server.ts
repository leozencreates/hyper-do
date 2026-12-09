/**
 * Hyper Do sync server (spec docs/2026-12-09-sync-server-design.md): an optional, self-hosted hub every device
 * can reach. One small `node:http` process that
 *   - keeps ONE sync document per account (`<dataDir>/docs/<user>.json`, the same `SyncDoc` the WebDAV / folder
 *     transports use) behind HTTP Basic auth, with ETag preconditions, so the existing sync engine talks to it
 *     through `WebDavTransport` unchanged;
 *   - serves the web build (`dist-web/`), so any browser can open the app from the server's own address.
 *
 * The server never merges and never reads task contents beyond validating the shape: devices merge
 * (`mergeData`) and push with `If-Match`; a lost race is a 412 and the device re-pulls. Settings, the Telegram
 * token and calendar credentials never reach it (they are not part of a `SyncDoc`).
 *
 * No `electron` import and no dependencies beyond Node: `server/hyperdo-server.test.ts` runs it under Vitest.
 * TLS is the reverse proxy's job (Caddy / nginx / a tunnel); see the README.
 *
 * Routes
 *   GET     /api/health  → { ok, name, version }            no auth (the app's "is this a Hyper Do server?" probe)
 *   GET     /api/sync    → the document + ETag; 304 on If-None-Match; 404 before the first push
 *   HEAD    /api/sync    → same without the body
 *   PUT     /api/sync    → stores the body; `If-Match: <etag>` / `If-None-Match: *` → 412 when somebody else wrote
 *                          first; 400 when the body is not a sync document; 413 above BODY_MAX_BYTES
 *   OPTIONS /api/*       → CORS preflight (the PWA may be served from another origin)
 *   GET     /<file>      → static file from `staticDir` (`/` → index.html)
 * Every `/api/sync` request needs `Authorization: Basic …` of an account in `<dataDir>/users.json`: 401 otherwise,
 * 429 after too many failures from one address.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { parseSyncDoc } from '../src/lib/sync'
import { contentType } from '../electron/miniapp-server'

/** Largest accepted document (same limit as the Mini App server). */
export const BODY_MAX_BYTES = 20 * 1024 * 1024
/** Failed logins allowed per address inside one window before the server answers 429. */
export const MAX_FAILURES = 10
export const FAILURE_WINDOW_MS = 10 * 60_000
export const PASSWORD_MIN_LENGTH = 8

// ---------- accounts ----------

export interface UserRecord {
  /** hex */
  salt: string
  /** hex, scrypt(password, salt, 64) */
  hash: string
  createdAt: number
}

/** Lower-case letters, digits, `.`, `_`, `-`; starts with a letter or digit; ≤ 32 chars (also a safe file name). */
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/

export function normalizeUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().toLowerCase()
  return USERNAME_RE.test(name) ? name : null
}

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')): { salt: string; hash: string } {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') }
}

export function verifyPassword(password: string, rec: Pick<UserRecord, 'salt' | 'hash'>): boolean {
  const expected = Buffer.from(rec.hash, 'hex')
  const actual = crypto.scryptSync(password, rec.salt, 64)
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
}

/** Verified against when the account does not exist, so an unknown user costs the same time as a wrong password. */
const DUMMY_RECORD = hashPassword('hyperdo-dummy', '00')

/**
 * Accounts in `<dataDir>/users.json` (mode 600). The file is re-read when its mtime changes, so
 * `hyperdo-server add-user` works while the server is running.
 */
export class UserStore {
  private users: Record<string, UserRecord> = {}
  private mtime = -1
  /** Successful logins (digest of name + password + stored hash): scrypt runs once per credential, not per request. */
  private verified = new Set<string>()

  constructor(private readonly dataDir: string) {}

  private get file(): string {
    return path.join(this.dataDir, 'users.json')
  }

  private load() {
    let mtime = 0
    try {
      mtime = fs.statSync(this.file).mtimeMs
    } catch {
      mtime = 0
    }
    if (mtime === this.mtime) return
    this.mtime = mtime
    this.verified.clear()
    this.users = {}
    if (!mtime) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { users?: Record<string, Partial<UserRecord>> }
      for (const [raw, rec] of Object.entries(parsed.users ?? {})) {
        const name = normalizeUsername(raw)
        if (!name || typeof rec?.salt !== 'string' || typeof rec?.hash !== 'string') continue
        this.users[name] = { salt: rec.salt, hash: rec.hash, createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : 0 }
      }
    } catch {
      /* unreadable file = no accounts */
    }
  }

  private save() {
    fs.mkdirSync(this.dataDir, { recursive: true })
    writeAtomic(this.file, JSON.stringify({ users: this.users }, null, 2), 0o600)
    this.mtime = -1
  }

  list(): string[] {
    this.load()
    return Object.keys(this.users).sort()
  }

  has(name: string): boolean {
    this.load()
    return Object.hasOwn(this.users, name)
  }

  /** Creates the account or replaces its password. Throws `invalid_username` / `weak_password`. */
  set(rawName: string, password: string, now = Date.now()): string {
    const name = normalizeUsername(rawName)
    if (!name) throw new Error('invalid_username')
    if (password.length < PASSWORD_MIN_LENGTH) throw new Error('weak_password')
    this.load()
    this.users[name] = { ...hashPassword(password), createdAt: this.users[name]?.createdAt ?? now }
    this.save()
    return name
  }

  remove(rawName: string): boolean {
    const name = normalizeUsername(rawName)
    this.load()
    if (!name || !Object.hasOwn(this.users, name)) return false
    delete this.users[name]
    this.save()
    return true
  }

  /** The normalized account name when the password is right, else null. */
  verify(rawName: string, password: string): string | null {
    this.load()
    const name = normalizeUsername(rawName)
    const rec = name && Object.hasOwn(this.users, name) ? this.users[name] : null
    if (!name || !rec) {
      verifyPassword(password, DUMMY_RECORD)
      return null
    }
    const key = crypto.createHash('sha256').update(`${name}\0${password}\0${rec.hash}`).digest('hex')
    if (this.verified.has(key)) return name
    if (!verifyPassword(password, rec)) return null
    if (this.verified.size > 1000) this.verified.clear()
    this.verified.add(key)
    return name
  }
}

/** `Authorization: Basic base64(user:password)` → the pair (UTF-8; the password may contain `:`). */
export function parseBasicAuth(header: string | undefined): { username: string; password: string } | null {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '')
  if (!m) return null
  const decoded = Buffer.from(m[1], 'base64').toString('utf8')
  const i = decoded.indexOf(':')
  if (i < 0) return null
  return { username: decoded.slice(0, i), password: decoded.slice(i + 1) }
}

// ---------- documents ----------

function writeAtomic(file: string, body: string, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode })
  fs.renameSync(tmp, file)
}

export function etagOf(body: string): string {
  return `"${crypto.createHash('sha256').update(body).digest('hex').slice(0, 32)}"`
}

/** True when `header` (an `If-Match` / `If-None-Match` list, weak prefixes ignored) names `etag`; `*` matches anything. */
export function etagMatches(header: string, etag: string): boolean {
  return header
    .split(',')
    .map((s) => s.trim().replace(/^W\//i, ''))
    .some((s) => s === '*' || s === etag)
}

/** One document per account. All reads / writes are synchronous, so a check + write cannot interleave. */
class DocStore {
  private etags = new Map<string, string>()

  constructor(private readonly dataDir: string) {}

  private file(user: string): string {
    return path.join(this.dataDir, 'docs', `${user}.json`)
  }

  read(user: string): { body: string; etag: string } | null {
    let body: string
    try {
      body = fs.readFileSync(this.file(user), 'utf8')
    } catch {
      this.etags.delete(user)
      return null
    }
    const etag = etagOf(body)
    this.etags.set(user, etag)
    return { body, etag }
  }

  etag(user: string): string | null {
    return this.etags.get(user) ?? this.read(user)?.etag ?? null
  }

  write(user: string, body: string): string {
    fs.mkdirSync(path.join(this.dataDir, 'docs'), { recursive: true })
    writeAtomic(this.file(user), body)
    const etag = etagOf(body)
    this.etags.set(user, etag)
    return etag
  }
}

// ---------- static files ----------

/** Resolves a request path inside `staticDir` (`/` → index.html); null when it would escape the directory. */
export function resolveFile(staticDir: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  if (decoded.endsWith('/')) decoded += 'index.html'
  const root = path.resolve(staticDir)
  const file = path.resolve(root, '.' + (decoded.startsWith('/') ? decoded : '/' + decoded))
  if (!file.startsWith(root + path.sep)) return null
  return file
}

// ---------- server ----------

export interface SyncServerOptions {
  /** Holds `users.json` and `docs/`. */
  dataDir: string
  /** The web build to serve; omitted / missing → the server is API-only (static requests answer 404). */
  staticDir?: string
  /** 0 (default) = a random free port. */
  port?: number
  /** Default 127.0.0.1 (put a TLS reverse proxy in front); 0.0.0.0 inside a container. */
  host?: string
  /** Take the client address from `X-Forwarded-For` (only behind a reverse proxy you control). */
  trustProxy?: boolean
  version?: string
  /** Clock override for tests (epoch ms). */
  now?(): number
}

export interface SyncServer {
  port: number
  users: UserStore
  close(): Promise<void>
}

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, PUT, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, if-match, if-none-match',
  'access-control-expose-headers': 'etag',
  'access-control-max-age': '86400',
}

const API_HEADERS = { ...CORS, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

function json(res: http.ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...API_HEADERS, 'content-type': 'application/json; charset=utf-8', ...extra })
  res.end(JSON.stringify(body))
}

/** The body as text; `null` when it is larger than `max` (the rest of the upload is discarded). */
function readBody(req: http.IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size <= max) chunks.push(c)
      else chunks.length = 0
    })
    req.on('end', () => resolve(size > max ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export async function startSyncServer(opts: SyncServerOptions): Promise<SyncServer> {
  const now = () => opts.now?.() ?? Date.now()
  const users = new UserStore(opts.dataDir)
  const docs = new DocStore(opts.dataDir)
  const failures = new Map<string, { count: number; resetAt: number }>()

  const clientAddress = (req: http.IncomingMessage): string => {
    const forwarded = opts.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : ''
    return forwarded || req.socket.remoteAddress || 'unknown'
  }

  /** The account name, or null after answering 401 / 429. */
  const authenticate = (req: http.IncomingMessage, res: http.ServerResponse): string | null => {
    const ip = clientAddress(req)
    const t = now()
    const f = failures.get(ip)
    if (f && f.resetAt <= t) failures.delete(ip)
    const blocked = failures.get(ip)
    if (blocked && blocked.count >= MAX_FAILURES) {
      json(res, 429, { error: 'too_many_attempts' }, { 'retry-after': String(Math.ceil((blocked.resetAt - t) / 1000)) })
      return null
    }
    const creds = parseBasicAuth(req.headers.authorization)
    const user = creds ? users.verify(creds.username, creds.password) : null
    if (user) return user
    if (creds) {
      if (failures.size > 10_000) failures.clear()
      failures.set(ip, { count: (blocked?.count ?? 0) + 1, resetAt: blocked?.resetAt ?? t + FAILURE_WINDOW_MS })
    }
    // No WWW-Authenticate header on purpose: a browser must not pop up its own login dialog over the app.
    json(res, 401, { error: 'unauthorized' })
    return null
  }

  const serveSync = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD' && method !== 'PUT') return json(res, 405, { error: 'method_not_allowed' }, { allow: 'GET, HEAD, PUT, OPTIONS' })
    const user = authenticate(req, res)
    if (!user) {
      req.resume()
      return
    }

    if (method === 'GET' || method === 'HEAD') {
      const doc = docs.read(user)
      if (!doc) return json(res, 404, { error: 'not_found' })
      const inm = req.headers['if-none-match']
      if (inm && etagMatches(inm, doc.etag)) {
        res.writeHead(304, { ...API_HEADERS, etag: doc.etag })
        return res.end()
      }
      const bytes = Buffer.from(doc.body, 'utf8')
      res.writeHead(200, { ...API_HEADERS, 'content-type': 'application/json; charset=utf-8', 'content-length': String(bytes.length), etag: doc.etag })
      return res.end(method === 'HEAD' ? undefined : bytes)
    }

    const raw = await readBody(req, BODY_MAX_BYTES)
    if (raw === null) return json(res, 413, { error: 'too_large' })
    if (!parseSyncDoc(raw, now())) return json(res, 400, { error: 'invalid_document' })
    // Preconditions and the write happen in one synchronous block: two racing PUTs cannot both pass.
    const current = docs.etag(user)
    const ifMatch = req.headers['if-match']
    const ifNoneMatch = req.headers['if-none-match']
    const stale = (ifNoneMatch && current && etagMatches(ifNoneMatch, current)) || (ifMatch && !(current && etagMatches(ifMatch, current)))
    if (stale) return json(res, 412, { error: 'precondition_failed' }, current ? { etag: current } : {})
    const etag = docs.write(user, raw)
    res.writeHead(current ? 204 : 201, { ...API_HEADERS, etag })
    res.end()
  }

  const serveStatic = (req: http.IncomingMessage, res: http.ServerResponse, urlPath: string) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      return res.end()
    }
    const file = opts.staticDir ? resolveFile(opts.staticDir, urlPath) : null
    let stat: fs.Stats | null = null
    if (file) {
      try {
        stat = fs.statSync(file)
      } catch {
        stat = null
      }
    }
    if (!file || !stat || !stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      return res.end('Not found')
    }
    res.writeHead(200, {
      'content-type': contentType(file),
      'content-length': stat.size,
      'cache-control': urlPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    if (req.method === 'HEAD') return res.end()
    fs.createReadStream(file).pipe(res)
  }

  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0]
    if (urlPath !== '/api' && !urlPath.startsWith('/api/')) return serveStatic(req, res, urlPath)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      return res.end()
    }
    if (urlPath === '/api/health') return json(res, 200, { ok: true, name: 'hyper-do-server', version: opts.version ?? '' })
    if (urlPath !== '/api/sync') return json(res, 404, { error: 'not_found' })
    serveSync(req, res).catch((e: Error) => {
      if (!res.headersSent) json(res, 500, { error: 'internal' })
      else res.end()
      console.error('[hyperdo-server]', e.message)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    port: (server.address() as AddressInfo).port,
    users,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}
