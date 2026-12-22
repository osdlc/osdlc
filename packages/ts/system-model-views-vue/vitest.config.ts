import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// One config for the tests and both builds. All compile the single-file components with the
// same plugin.
//
// - `vite build --config vitest.config.ts` builds the library.
// - `vite build --config vitest.config.ts --mode element` builds `<system-model-graph>` into
//   dist/element, with Vue and the graph renderer bundled in. It runs after the library build,
//   so it leaves the rest of dist/ in place.
export default defineConfig(({ mode }) => {
  if (mode === 'element') {
    return {
      plugins: [vue()],
      define: { 'process.env.NODE_ENV': '"production"' },
      build: {
        outDir: 'dist/element',
        emptyOutDir: true,
        lib: {
          entry: path('./src/element/system-model-graph.ts'),
          formats: ['es'],
          fileName: () => 'system-model-graph.js',
          cssFileName: 'system-model-graph',
        },
        cssCodeSplit: false,
        // Writes dist/element/THIRD-PARTY-LICENSES.md with the notices of the bundled Vue, three.js and friends.
        license: { fileName: 'THIRD-PARTY-LICENSES.md' },
      },
    }
  }
  return {
    plugins: [vue()],
    build: {
      // dist/index.js, dist/render/treemap-svg.js and dist/style.css. vue-tsc writes the
      // declarations beside them afterwards.
      lib: {
        entry: {
          index: path('./src/index.ts'),
          'render/treemap-svg': path('./src/render/treemap-svg.ts'),
        },
        formats: ['es'],
        cssFileName: 'style',
      },
      rollupOptions: {
        // A consumer installs these; none is bundled.
        external: ['vue', /^@osdlc\/graph-canvas-vue(\/.*)?$/, '@osdlc/system-model-views'],
      },
      target: 'es2022',
      minify: false,
      sourcemap: false,
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./tests/setup.ts'],
      // The examples import the package by name; run them on the source, so a fresh
      // checkout needs no build first.
      alias: [
        {
          find: /^@osdlc\/system-model-views-vue\/render\/treemap-svg$/,
          replacement: path('./src/render/treemap-svg.ts'),
        },
        {
          find: /^@osdlc\/system-model-views-vue\/element$/,
          replacement: path('./src/element/system-model-graph.ts'),
        },
        { find: /^@osdlc\/system-model-views-vue$/, replacement: path('./src/index.ts') },
      ],
      include: ['tests/**/*.test.ts', 'examples/**/*.test.ts'],
      coverage: {
        provider: 'v8',
        include: ['src/**/*.ts', 'src/**/*.vue'],
        reporter: ['text'],
      },
    },
  }
})
