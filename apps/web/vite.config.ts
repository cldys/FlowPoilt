import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const local = {
  host: '127.0.0.1',
  strictPort: true,
  port: 5187,
  proxy: { '/api': 'http://127.0.0.1:4187' },
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@flowpilot/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)),
    },
  },
  server: local,
  preview: local,
})
