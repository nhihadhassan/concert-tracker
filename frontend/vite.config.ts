import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react(), {
    // The service worker reads this to keep the release available without signal.
    name: 'encore-asset-list',
    generateBundle(_options, bundle) {
      // The video converter is large and only runs during an upload, which needs signal anyway.
      const files = Object.keys(bundle)
        .filter((name) => name.startsWith('assets/') && !name.includes('clipConvert'))
        .map((name) => `/${name}`)
      this.emitFile({ type: 'asset', fileName: 'assets/list.json', source: JSON.stringify(files) })
    },
  }],
  build: {
    sourcemap: false,
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8001',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    // Whole-app tests are slow to start on a busy machine; fewer workers keeps them steady.
    testTimeout: 20_000,
    maxWorkers: 4,
  },
})
