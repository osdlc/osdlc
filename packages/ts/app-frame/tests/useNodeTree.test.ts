/**
 * The frame's `useNodeTree` wrapper, and the one thing it adds: a default transport, taken from
 * the frame's injected one. The tree itself is tested in `@osdlc/node-tree-vue`.
 */
import { describe, expect, test } from 'vitest'
import { effectScope } from 'vue'

import { defineNodeSource, useNodeTree } from '../app/composables/useNodeTree'
import { provideTransport } from '../app/composables/useTransport'

interface NamedTransport {
  name: string
}

describe('useNodeTree (frame wrapper)', () => {
  test('an explicit transport reaches the source', async () => {
    const seen: string[] = []
    const source = defineNodeSource<{ id: string }, NamedTransport>({
      id: 'probe',
      async list({ transport }) {
        seen.push(transport.name)
        return { nodes: [], total: 0 } as never
      },
    })

    const owner = effectScope()
    let tree!: ReturnType<typeof useNodeTree>
    owner.run(() => {
      tree = useNodeTree(source, [{ id: 'one' }], { transport: { name: 'given' } })
    })
    await tree.refresh()
    expect(seen).toContain('given')
    owner.stop()
  })

  test('with no transport it asks the frame for the injected one', async () => {
    const injected = { settingGetNamespace: () => null } as never
    provideTransport({ createHttpTransport: () => injected, createIpcTransport: () => injected })
    const seen: unknown[] = []
    const source = defineNodeSource<{ id: string }, unknown>({
      id: 'default',
      async list({ transport }) {
        seen.push(transport)
        return { nodes: [], total: 0 } as never
      },
    })

    const owner = effectScope()
    let tree!: ReturnType<typeof useNodeTree>
    owner.run(() => {
      tree = useNodeTree(source, [{ id: 'one' }])
    })
    await tree.refresh()
    expect(seen).toContain(injected)
    owner.stop()
  })
})
