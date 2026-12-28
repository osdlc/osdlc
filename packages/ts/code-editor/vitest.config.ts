import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// One config for the tests and the library build (`vite build --config vitest.config.ts`).
// Both compile the single-file component with the same plugin. jsdom is the test environment:
// the theme, diff and CodeSurface tests mount a real EditorView and read the rules it writes
// into the document.
export default defineConfig({
  plugins: [vue()],
  build: {
    // dist/index.js, dist/vue/index.js and dist/style.css. vue-tsc writes the declarations
    // beside them afterwards.
    lib: {
      entry: { index: path('./src/index.ts'), 'vue/index': path('./src/vue/index.ts') },
      formats: ['es'],
      cssFileName: 'style',
    },
    // A consumer installs these; none is bundled. A second copy of @codemirror/state would
    // reject the host's extensions.
    rollupOptions: { external: ['vue', /^@codemirror\//, /^@lezer\//, /^@replit\//] },
    target: 'es2022',
    minify: false,
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    // The examples import the package by name; run them on the source.
    alias: [
      { find: /^@osdlc\/code-editor\/vue$/, replacement: path('./src/vue/index.ts') },
      { find: /^@osdlc\/code-editor$/, replacement: path('./src/index.ts') },
    ],
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.vue'],
      reporter: ['text'],
    },
  },
})
