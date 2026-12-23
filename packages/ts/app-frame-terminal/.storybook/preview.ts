import type { Preview } from '@storybook/vue3'
import { watchEffect } from 'vue'
import '@osdlc/ui/app/assets/css/tokens.css'
import '@osdlc/terminal-vue/style.css'
import '../app/assets/terminal-theme.css'
import './preview.css'

/**
 * The `theme` global toggles `.dark` on `<html>`, which the `--ds-*` tokens
 * key on, so `iframe.html?globals=theme:dark` renders dark as the baseline
 * runner expects.
 */
const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
  },
  initialGlobals: {
    theme: 'light',
  },
  globalTypes: {
    theme: {
      description: 'Colour theme (toggles `.dark` on <html>)',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: [
          { value: 'light', icon: 'sun', title: 'Light' },
          { value: 'dark', icon: 'moon', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  decorators: [
    (story, context) => ({
      components: { Story: story() },
      setup() {
        watchEffect(() => {
          document.documentElement.classList.toggle('dark', context.globals['theme'] === 'dark')
        })
      },
      template: '<Story />',
    }),
  ],
}

export default preview
