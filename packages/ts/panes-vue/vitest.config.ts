import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// One config for the tests and the library build (`vite build --config vitest.config.ts`).
// Both compile the single-file components with the same plugin. jsdom is the test
// environment: under the Node environment vitest transforms for SSR, and the Vue plugin
// then compiles templates to `ssrRender` functions the client renderer cannot mount.
export default defineConfig({
  plugins: [vue()],
  build: {
    // dist/index.js, dist/testing/headlessRenderer.js and dist/style.css.
    // vue-tsc writes the declarations beside them afterwards.
    lib: {
      entry: {
        index: path('./src/index.ts'),
        'testing/headlessRenderer': path('./src/testing/headlessRenderer.ts'),
      },
      formats: ['es'],
      cssFileName: 'style',
    },
    rollupOptions: { external: ['vue'] },
    target: 'es2022',
    minify: false,
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    // Compile the components' styles into the test page, so a test can read which rules apply.
    css: true,
    // The examples and the smoke test import the package by name; run them on the source.
    alias: [
      {
        find: /^@osdlc\/panes-vue\/testing\/headlessRenderer$/,
        replacement: path('./src/testing/headlessRenderer.ts'),
      },
      { find: /^@osdlc\/panes-vue$/, replacement: path('./src/index.ts') },
    ],
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.vue'],
      reporter: ['text'],
    },
  },
})
