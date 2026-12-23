/**
 * `useComponentCommands`: a component's commands resolve from mount to unmount, in its window only.
 */
import { createApp, defineComponent, h, ref } from 'vue'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import {
  resetWindowCommands,
  resolveWindowCommands,
  useComponentCommands,
  type ShellWindowContext,
} from '../app/composables/useShellWindow'

const MAIN: ShellWindowContext = { id: 'main', mode: 'workbench' }

beforeAll(() => {
  const state = new Map<string, unknown>()
  Object.assign(globalThis, {
    useState: (key: string, init: () => unknown) => {
      if (!state.has(key)) state.set(key, ref(init()))
      return state.get(key)
    },
  })
})
afterEach(() => resetWindowCommands())

function mountWith(ids: string[]) {
  const el = document.createElement('div')
  const app = createApp(
    defineComponent({
      setup() {
        useComponentCommands(ids.map((id) => ({ id, title: id, run: () => {} })))
        return () => h('div')
      },
    }),
  )
  app.mount(el)
  return app
}

const resolved = () =>
  resolveWindowCommands([], MAIN, { runtime: 'web', os: 'mac' }).map((c) => c.id)

describe('useComponentCommands', () => {
  test('commands resolve while the component is mounted and leave with it', () => {
    const app = mountWith(['a', 'b'])
    expect(resolved()).toEqual(['a', 'b'])
    app.unmount()
    expect(resolved()).toEqual([])
  })

  test('another window does not see them', () => {
    mountWith(['a'])
    expect(
      resolveWindowCommands(
        [],
        { id: 'focused:v', mode: 'focused' },
        { runtime: 'web', os: 'mac' },
      ),
    ).toEqual([])
  })
})
