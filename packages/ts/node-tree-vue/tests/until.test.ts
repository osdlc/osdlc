import { describe, expect, test } from 'vitest'
import * as vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { until } from '../src/until.ts'

const { createSSRApp, h, nextTick, ref, watch } = vue
// Exported for compiled components, and left out of the types.
const { withAsyncContext } = vue as unknown as {
  withAsyncContext(get: () => string): [string, () => void]
}

describe('until', () => {
  test('resolves after the flush, and asks no more once it has resolved', async () => {
    const flag = ref(0)
    const order: string[] = []
    let asked = 0
    const { done } = until(() => {
      asked += 1
      return flag.value === 1
    })
    // Set up later than `until`, so the change reaches this watcher last.
    const stop = watch(flag, () => order.push('watcher'))
    void done.then(() => order.push('done'))
    flag.value = 1
    await done
    expect(order).toEqual(['watcher', 'done'])

    const before = asked
    flag.value = 2
    await nextTick()
    expect(asked).toBe(before)
    stop()
  })

  test('a flag that is up only within a tick does not count', async () => {
    const flag = ref(false)
    let resolved = false
    const wait = until(() => flag.value)
    void wait.done.then(() => (resolved = true))
    flag.value = true
    flag.value = false
    await new Promise((done) => setTimeout(done, 5))
    expect(resolved).toBe(false)
    wait.stop()
  })

  test('stop ends the asking', async () => {
    const flag = ref(0)
    let asked = 0
    const wait = until(() => {
      asked += 1
      return flag.value > 5
    })
    wait.stop()
    const before = asked
    flag.value = 1
    await nextTick()
    expect(asked).toBe(before)
  })

  test('resolves in a server render, beside another component with an async setup', async () => {
    // What the compiler makes of `<script setup>` with an `await` of a plain value.
    const Cached = {
      async setup() {
        const [awaited, restore] = withAsyncContext(() => 'x')
        const value = await awaited
        restore()
        return () => h('p', value)
      },
    }
    const Waiting = {
      async setup() {
        const flag = ref(false)
        setTimeout(() => (flag.value = true), 5)
        await until(() => flag.value).done
        return () => h('p', 'waited')
      },
    }
    const app = createSSRApp({ render: () => h('div', [h(Cached), h(Waiting)]) })
    expect(await renderToString(app)).toBe('<div><p>x</p><p>waited</p></div>')
  })
})
