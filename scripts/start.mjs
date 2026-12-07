#!/usr/bin/env node
// One-command start: `npm start`, or double-click "Hyper Do.command" (macOS) / "Hyper Do.bat" (Windows).
// 1. installs dependencies when node_modules is missing or older than package-lock.json
// 2. builds dist-web (Telegram Mini App files) when it is missing; a failure here only warns
// 3. runs `npm run dev` (Electron + Vite with hot reload), or `npm run dev:web` with --web
import { spawnSync, spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const web = process.argv.includes('--web')

const [major] = process.versions.node.split('.').map(Number)
if (major < 20) {
  console.error(`Hyper Do needs Node.js 20 or newer (found ${process.versions.node}). Get it from https://nodejs.org`)
  process.exit(1)
}

function run(args, { optional = false } = {}) {
  console.log(`\n> npm ${args.join(' ')}`)
  const r = spawnSync(npm, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) {
    if (optional) {
      console.warn(`! npm ${args.join(' ')} failed; continuing without it`)
      return false
    }
    process.exit(r.status ?? 1)
  }
  return true
}

const mtime = (p) => (existsSync(p) ? statSync(p).mtimeMs : 0)
const installed = join(root, 'node_modules', '.package-lock.json')
if (!existsSync(installed) || mtime(join(root, 'package-lock.json')) > mtime(installed)) {
  run(['install'])
}

if (!web && !existsSync(join(root, 'dist-web', 'tg.html'))) {
  run(['run', 'build:web'], { optional: true })
}

console.log(`\n> npm run ${web ? 'dev:web' : 'dev'}  (Ctrl+C to stop)\n`)
const child = spawn(npm, ['run', web ? 'dev:web' : 'dev'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig))
child.on('exit', (code) => process.exit(code ?? 0))
