import { expect, test } from 'vitest'
import { createSSRApp, defineComponent } from 'vue'
import { renderToString } from 'vue/server-renderer'

import { useKeybindings } from '../../src/vue/index.ts'

test('renders on a server, without a document', async () => {
  const App = defineComponent(() => {
    useKeybindings([{ chord: 'mod+k', run: () => {} }])
    return () => 'page'
  })
  expect(await renderToString(createSSRApp(App))).toBe('page')
})
