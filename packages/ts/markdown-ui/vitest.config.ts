import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// Component suites mount real SFCs (MdSurface and friends) and drive CodeMirror views, so they
// run under happy-dom with the Vue plugin compiling `.vue` files. `@osdlc/markdown-ui` names this
// package's own folder, so the examples import the layer by the name a consumer uses. A layer has
// no `exports` map: the rest of the specifier is a path.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@osdlc/markdown-ui': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
  },
})
