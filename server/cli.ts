/**
 * Command line of the Hyper Do sync server (`npm run build:server` → `dist-server/hyperdo-server.mjs`).
 *
 *   hyperdo-server [serve] [--port 8787] [--host 127.0.0.1] [--data <dir>] [--static <dir>] [--trust-proxy]
 *   hyperdo-server add-user <name> [--password <pw>]     create an account or change its password
 *   hyperdo-server remove-user <name>
 *   hyperdo-server list-users
 *
 * Environment: PORT, HOST, HYPERDO_DATA, HYPERDO_STATIC, HYPERDO_TRUST_PROXY=1, HYPERDO_PASSWORD (for add-user).
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { PASSWORD_MIN_LENGTH, UserStore, startSyncServer } from './hyperdo-server'

declare const __APP_VERSION__: string | undefined
const VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'

const HELP = `Hyper Do sync server ${VERSION}

  hyperdo-server [serve] [--port 8787] [--host 127.0.0.1] [--data <dir>] [--static <dir>] [--trust-proxy]
  hyperdo-server add-user <name> [--password <pw>]   create an account or change its password
  hyperdo-server remove-user <name>
  hyperdo-server list-users

Environment: PORT, HOST, HYPERDO_DATA, HYPERDO_STATIC, HYPERDO_TRUST_PROXY=1, HYPERDO_PASSWORD
Put an HTTPS reverse proxy (Caddy, nginx, a tunnel) in front: the apps send the password with every request.`

interface CliArgs {
  command: string
  positional: string[]
  flags: Record<string, string | true>
}

const BOOLEAN_FLAGS = new Set(['trust-proxy', 'help'])

function parseArgs(argv: string[]): CliArgs {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      positional.push(a)
      continue
    }
    const eq = a.indexOf('=')
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2)
    if (eq > 0) flags[name] = a.slice(eq + 1)
    else if (BOOLEAN_FLAGS.has(name) || i + 1 >= argv.length) flags[name] = true
    else flags[name] = argv[++i]
  }
  return { command: positional[0] ?? 'serve', positional: positional.slice(1), flags }
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined)

/** Asks for the password without echoing it (falls back to a plain line read when stdin is not a terminal). */
function askPassword(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
    const out = rl as unknown as { _writeToOutput(s: string): void }
    let muted = false
    if (process.stdin.isTTY) {
      const write = out._writeToOutput.bind(rl)
      out._writeToOutput = (s: string) => {
        if (!muted) write(s)
      }
    }
    rl.question(prompt, (answer) => {
      rl.close()
      if (process.stdin.isTTY) process.stdout.write('\n')
      resolve(answer)
    })
    muted = true
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.flags.help || args.command === 'help') {
    console.log(HELP)
    return
  }
  const dataDir = path.resolve(str(args.flags.data) ?? process.env.HYPERDO_DATA ?? 'hyperdo-server-data')
  const users = new UserStore(dataDir)

  switch (args.command) {
    case 'add-user': {
      const name = args.positional[0]
      if (!name) throw new Error('usage: hyperdo-server add-user <name> [--password <pw>]')
      const password = str(args.flags.password) ?? process.env.HYPERDO_PASSWORD ?? (await askPassword(`Password for ${name}: `))
      try {
        const existed = users.has(name.trim().toLowerCase())
        const saved = users.set(name, password)
        console.log(existed ? `Password of "${saved}" changed.` : `Account "${saved}" created.`)
      } catch (e) {
        const code = (e as Error).message
        if (code === 'invalid_username') throw new Error('Invalid name: use 1–32 of a-z, 0-9, ".", "_", "-" (starting with a letter or digit).')
        if (code === 'weak_password') throw new Error(`The password needs at least ${PASSWORD_MIN_LENGTH} characters.`)
        throw e
      }
      return
    }
    case 'remove-user': {
      const name = args.positional[0]
      if (!name) throw new Error('usage: hyperdo-server remove-user <name>')
      console.log(users.remove(name) ? `Account "${name}" removed (its document stays in ${path.join(dataDir, 'docs')}).` : `No account "${name}".`)
      return
    }
    case 'list-users': {
      const names = users.list()
      console.log(names.length ? names.join('\n') : '(no accounts yet — run: hyperdo-server add-user <name>)')
      return
    }
    case 'serve': {
      const here = path.dirname(fileURLToPath(import.meta.url))
      const staticDir = path.resolve(str(args.flags.static) ?? process.env.HYPERDO_STATIC ?? path.join(here, '..', 'dist-web'))
      const hasStatic = fs.existsSync(path.join(staticDir, 'index.html'))
      const port = Number(str(args.flags.port) ?? process.env.PORT ?? 8787)
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid --port.')
      const host = str(args.flags.host) ?? process.env.HOST ?? '127.0.0.1'
      const server = await startSyncServer({
        dataDir,
        staticDir: hasStatic ? staticDir : undefined,
        port,
        host,
        trustProxy: !!args.flags['trust-proxy'] || process.env.HYPERDO_TRUST_PROXY === '1',
        version: VERSION,
      })
      console.log(`Hyper Do sync server ${VERSION} on http://${host}:${server.port}`)
      console.log(`  data:     ${dataDir}`)
      console.log(`  web app:  ${hasStatic ? staticDir : `not served (no index.html in ${staticDir}; run npm run build:web)`}`)
      console.log(`  accounts: ${users.list().length || 'none yet — run: hyperdo-server add-user <name>'}`)
      const stop = () => void server.close().then(() => process.exit(0))
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
      return
    }
    default:
      throw new Error(`Unknown command "${args.command}".\n\n${HELP}`)
  }
}

main().catch((e: Error) => {
  console.error(e.message)
  process.exit(1)
})
