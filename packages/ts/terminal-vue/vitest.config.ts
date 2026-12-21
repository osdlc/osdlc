import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// One config for the tests and the library build (`vite build --config vitest.config.ts`).
// Both compile the single-file component with the same plugin. jsdom is the test
// environment: xterm cannot draw there (no canvas, no layout), so the view is tested
// against injected fakes.
export default defineConfig({
  plugins: [vue()],
  build: {
    // dist/core/index.js, dist/module/index.js, dist/view.js and dist/style.css
    // (the component's styles and xterm's). vue-tsc writes the declarations beside them.
    lib: {
      entry: {
        'core/index': path('./src/core/index.ts'),
        'module/index': path('./src/module/index.ts'),
        view: path('./src/view.ts'),
      },
      formats: ['es'],
      cssFileName: 'style',
    },
    // xterm's JavaScript stays a dependency; its stylesheet is bundled into dist/style.css.
    rollupOptions: {
      external: (id) => id === 'vue' || (id.startsWith('@xterm/') && !id.endsWith('.css')),
    },
    target: 'es2022',
    minify: false,
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['tests/setup.ts'],
    // The examples and the smoke test import the package by name; run them on the source.
    alias: [
      { find: /^@osdlc\/terminal-vue\/core$/, replacement: path('./src/core/index.ts') },
      { find: /^@osdlc\/terminal-vue\/module$/, replacement: path('./src/module/index.ts') },
      { find: /^@osdlc\/terminal-vue\/view$/, replacement: path('./src/view.ts') },
    ],
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.vue'],
      reporter: ['text'],
    },
  },
})
