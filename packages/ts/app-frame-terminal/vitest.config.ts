import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// jsdom for the glue suites. `<TerminalView>` is replaced by a fake (see
// tests/fakeTerminalView.ts); real xterm runs in the Playwright specs under
// tests-stories/.
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
  },
})
