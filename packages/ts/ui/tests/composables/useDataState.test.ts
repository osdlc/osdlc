/**
 * The rules `useDataState` holds for its callers, with answers that arrive
 * out of order: the newest call wins, a refresh keeps the answer, a change
 * of source starts afresh, and a disposed scope hears nothing.
 */
import { describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import { useDataState, type UseDataStateOptions } from '../../app/composables/useDataState'

/** A read whose calls are answered by hand, in any order. */
function setup(options?: UseDataStateOptions) {
  const calls: { signal: AbortSignal; ok: (v: string) => void; fail: (e: unknown) => void }[] = []
  const read = (signal: AbortSignal) =>
    new Promise<string>((ok, fail) => {
      calls.push({ signal, ok, fail })
    })
  const scope = effectScope()
  const state = scope.run(() => useDataState(read, options))!
  return { calls, scope, state }
}

const settle = () => new Promise((resolve) => setTimeout(resolve))

describe('useDataState', () => {
  test('reads at once, and is pending until the answer', async () => {
    const { calls, state } = setup()
    expect(state.status.value).toBe('pending')
    expect(state.refreshing.value).toBe(false)
    calls[0]!.ok('a')
    await settle()
    expect(state.status.value).toBe('success')
    expect(state.data.value).toBe('a')
  })

  test('with immediate false it waits for load', async () => {
    const { calls, state } = setup({ immediate: false })
    expect(calls).toHaveLength(0)
    void state.load()
    expect(calls).toHaveLength(1)
  })

  test('with immediate false a change of source starts it', async () => {
    const folder = ref('one')
    const { calls } = setup({ immediate: false, sources: folder })
    folder.value = 'two'
    await nextTick()
    expect(calls).toHaveLength(1)
  })

  test('a change of source clears the error of a failed refresh', async () => {
    const folder = ref('one')
    const { calls, state } = setup({ sources: folder })
    calls[0]!.ok('a')
    await settle()
    void state.load()
    calls[1]!.fail('down')
    await settle()
    expect(state.error.value).toBe('down')
    folder.value = 'two'
    await nextTick()
    expect(state.error.value).toBeUndefined()
    expect(state.status.value).toBe('pending')
  })

  test('the newest call wins when an older one answers later', async () => {
    const { calls, state } = setup()
    void state.load()
    expect(calls[0]!.signal.aborted).toBe(true)
    calls[1]!.ok('new')
    await settle()
    calls[0]!.ok('old')
    await settle()
    expect(state.data.value).toBe('new')
  })

  test('the newest call wins when an older one fails later, or first', async () => {
    const { calls, state } = setup()
    void state.load()
    calls[0]!.fail(new Error('old'))
    await settle()
    expect(state.status.value).toBe('pending')
    expect(state.error.value).toBeUndefined()

    void state.load()
    calls[2]!.ok('new')
    await settle()
    calls[1]!.fail(new Error('old'))
    await settle()
    expect(state.status.value).toBe('success')
    expect(state.error.value).toBeUndefined()
    expect(state.data.value).toBe('new')
  })

  test('a refresh keeps the last answer, also when it fails', async () => {
    const { calls, state } = setup()
    calls[0]!.ok('a')
    await settle()

    const loaded = state.load()
    expect(state.status.value).toBe('success')
    expect(state.refreshing.value).toBe(true)
    expect(state.data.value).toBe('a')

    const reason = new Error('gone')
    calls[1]!.fail(reason)
    await loaded
    expect(state.status.value).toBe('success')
    expect(state.refreshing.value).toBe(false)
    expect(state.data.value).toBe('a')
    expect(state.error.value).toBe(reason)

    void state.load()
    expect(state.error.value).toBeUndefined()
    calls[2]!.ok('b')
    await settle()
    expect(state.data.value).toBe('b')
  })

  test('a retry after a first failure is pending again', async () => {
    const { calls, state } = setup()
    calls[0]!.fail('down')
    await settle()
    expect(state.status.value).toBe('error')
    expect(state.error.value).toBe('down')
    void state.load()
    expect(state.status.value).toBe('pending')
    expect(state.refreshing.value).toBe(false)
  })

  test('a change of source drops the old answer and reads again', async () => {
    const folder = ref('one')
    const limit = ref(1)
    const { calls, state } = setup({ sources: [folder, () => limit.value] })
    calls[0]!.ok('a')
    await settle()

    void state.load()
    folder.value = 'two'
    limit.value = 2
    await nextTick()
    expect(calls).toHaveLength(3)
    expect(state.status.value).toBe('pending')
    expect(state.refreshing.value).toBe(false)
    expect(state.data.value).toBeUndefined()

    calls[1]!.ok('of one')
    await settle()
    expect(state.status.value).toBe('pending')
    calls[2]!.ok('of two')
    await settle()
    expect(state.data.value).toBe('of two')
  })

  test('a disposed scope aborts the call and ignores its answer', async () => {
    const { calls, scope, state } = setup()
    scope.stop()
    expect(calls[0]!.signal.aborted).toBe(true)
    calls[0]!.ok('late')
    await settle()
    expect(state.status.value).toBe('pending')
    expect(state.data.value).toBeUndefined()
    await state.load()
    expect(calls).toHaveLength(1)
  })

  test('a read that throws at once is a failed read', async () => {
    const reason = new Error('no folder')
    const state = effectScope().run(() =>
      useDataState((): string => {
        throw reason
      }),
    )!
    await settle()
    expect(state.status.value).toBe('error')
    expect(state.error.value).toBe(reason)
  })
})
