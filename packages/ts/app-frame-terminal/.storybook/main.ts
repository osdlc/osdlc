import type { StorybookConfig } from '@storybook/vue3-vite'
import vue from '@vitejs/plugin-vue'

/**
 * Plain Vue 3 + Vite Storybook: the package's harness. Stories live in `stories/`, outside `app/`, so they never ship.
 * `@vitejs/plugin-vue` is added by hand: the preset
 * does not reliably register it under pnpm's isolated store.
 */
const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.ts'],
  addons: ['@storybook/addon-a11y'],
  framework: {
    name: '@storybook/vue3-vite',
    options: {},
  },
  viteFinal: async (config) => {
    config.plugins = config.plugins ?? []
    config.plugins.push(vue())
    return config
  },
}

export default config
