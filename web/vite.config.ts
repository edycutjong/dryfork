import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const page = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineConfig({
  base: '/',
  build: {
    target: 'esnext',
    rollupOptions: { input: { main: page('index.html'), proof: page('proof/index.html') } },
  },
  worker: { format: 'es' },
})
