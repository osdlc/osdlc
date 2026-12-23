import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// One config for the tests and the library build (`vite build --config vitest.config.ts`).
// Both compile the single-file component with the same plugin.
export default defineConfig({
  plugins: [vue()],
  build: {
    // Two ES modules and one stylesheet: dist/index.js, dist/palette.js and
    // dist/style.css. vue-tsc writes the declarations beside them afterwards.
    lib: {
      entry: { index: path('./src/index.ts'), palette: path('./src/palette.ts') },
      formats: ['es'],
      cssFileName: 'style',
    },
    rollupOptions: {
      // A consumer installs these; none is bundled. The renderers load on demand.
      external: ['vue', 'force-graph', '3d-force-graph', /^three(\/.*)?$/],
    },
    target: 'es2022',
    minify: false,
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    // The examples import the package by name; run them on the source, so a
    // fresh checkout needs no build first.
    alias: [
      { find: /^@osdlc\/graph-canvas-vue$/, replacement: path('./src/index.ts') },
      { find: /^@osdlc\/graph-canvas-vue\/palette$/, replacement: path('./src/palette.ts') },
    ],
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.vue'],
      reporter: ['text'],
    },
  },
})
