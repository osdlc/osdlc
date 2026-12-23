/**
 * The frame's `useScopedRead` wrapper, and the one thing it adds: a default
 * transport. Why it is forwarded as a getter: see `useScopedRead` in
 * ../app/composables/useScopedRead.ts.
 */
import { describe, expect, test } from 'vitest'
import { effectScope } from 'vue'
import {
  useScopedRead,
  type ScopeTarget,
  type UseScopedRead,
} from '../app/composables/useScopedRead'

/** A transport the frame knows nothing about, which is the point. */
interface NamedTransport {
  name: string
}

const readsTransportName = {
  id: 'probe',
  async read({ transport }: { transport: NamedTransport }): Promise<string[]> {
    return [transport.name]
  },
}

describe('useScopedRead (frame wrapper)', () => {
  test('a transport swapped behind the options getter is honoured on the next run', async () => {
    const scope: ScopeTarget[] = [{ id: 'one' }]
    let transport: NamedTransport = { name: 'A' }

    const owner = effectScope()
    let read!: UseScopedRead<string, ScopeTarget>
    owner.run(() => {
      read = useScopedRead<string, ScopeTarget, NamedTransport>(readsTransportName, () => scope, {
        get transport() {
          return transport
        },
      })
    })

    await read.refresh()
    expect(read.rows.value.map((tagged) => tagged.row)).toEqual(['A'])

    transport = { name: 'B' }
    await read.refresh()
    expect(read.rows.value.map((tagged) => tagged.row)).toEqual(['B'])

    owner.stop()
  })

  test('an options object with no transport still resolves the frame default', async () => {
    const scope: ScopeTarget[] = [{ id: 'one' }]

    const owner = effectScope()
    let read!: UseScopedRead<{ ok: boolean }, ScopeTarget>
    owner.run(() => {
      read = useScopedRead<{ ok: boolean }, ScopeTarget, { settingGetNamespace: unknown }>(
        {
          id: 'default-transport',
          async read({ transport }) {
            return [{ ok: typeof transport?.settingGetNamespace === 'function' }]
          },
        },
        () => scope,
      )
    })

    await read.refresh()
    expect(read.rows.value.map((tagged) => tagged.row)).toEqual([{ ok: true }])

    owner.stop()
  })
})
