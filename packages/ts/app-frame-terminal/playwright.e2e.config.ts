import { defineStoryConfig } from '@osdlc/story-harness/playwright'

// Host specs against the static build.
// The global setup builds the dev server once: the specs run in parallel workers.
export default {
  ...defineStoryConfig({ port: 14747, mode: 'e2e', configDir: import.meta.dirname }),
  globalSetup: './tests-stories/globalSetup.ts',
}
