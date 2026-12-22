import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { configDefaults, defineConfig } from 'vitest/config'

// happy-dom so `@vue/runtime-dom` initialises against a document; @vitejs/plugin-vue compiles the
// SFCs the suites mount. The Nuxt UI primitives are stubbed by tests/setup/mountComponent.ts.
//
// `import.meta.client` is a replacement the Nuxt bundler performs; there is no Nuxt build here, so
// it reads `undefined` and client-only branches stay off. The `client` project defines it the way a
// client build does, for the suites that pin those branches (useAppearance's persist watcher). It
// is scoped to those files so every other suite keeps the client-only effects out. A new suite that
// needs the client branches must be added to CLIENT_SUITES; anywhere else it runs with them off.
const CLIENT_SUITES = ['tests/composables/useAppearance.persist.test.ts']

// Timing budgets. Their own project, under Node with no DOM, and the `test` script runs it in a
// second `vitest run` after the others: run beside the other suites' workers they time the
// contention, not the code (a 50k/10k ratio of 10 where alone it is 6).
const PERF_SUITES = ['tests/dataGridPerf.test.ts']

export default defineConfig({
  plugins: [vue()],
  resolve: {
    // `@osdlc/ui` names this package's own folder, so the examples import the layer by the name a
    // consumer uses. A layer has no `exports` map: the rest of the specifier is a path.
    alias: {
      '#imports': fileURLToPath(new URL('./tests/setup/nuxtImports.ts', import.meta.url)),
      '@osdlc/ui': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    projects: [
      {
        extends: true,
        test: {
          name: 'default',
          include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...CLIENT_SUITES, ...PERF_SUITES],
        },
      },
      {
        extends: true,
        define: { 'import.meta.client': 'true' },
        test: { name: 'client', include: CLIENT_SUITES },
      },
      {
        extends: true,
        test: { name: 'perf', include: PERF_SUITES, environment: 'node' },
      },
    ],
  },
})
