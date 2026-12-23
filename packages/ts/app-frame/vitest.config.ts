import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// One runner for the frame's suites, under jsdom. Vue's SFC plugin compiles for server rendering
// in a node environment, which breaks mounting a component, so the suites run with a DOM.
// Component suites mount through the object-backed renderer
// (`@osdlc/panes-vue/testing/headlessRenderer`) or into a real jsdom tree (HelpSurface.test.ts).
// `usePanePersistence.test.ts` asserts the SSR-safe path (`typeof window === 'undefined'`) and
// deletes `globalThis.window` itself, per file, since vitest isolates each file's environment.
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '#components': fileURLToPath(new URL('./tests/stubs/components.ts', import.meta.url)),
      // The ui composables the frame mounts import from `#imports`; ui's own stand-in serves them.
      '#imports': fileURLToPath(new URL('./tests/setup/nuxtImports.ts', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
  },
})
