import { defineConfig } from 'vite'
import { version } from './package.json'

// Sync server (server/cli.ts) → dist-server/hyperdo-server.mjs: one self-contained Node file, no node_modules needed.
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: 'server/cli.ts',
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rolldownOptions: { output: { entryFileNames: 'hyperdo-server.mjs' } }, // Vite 8 = rolldown
  },
})
