/**
 * The shell channel — the bus, and the shared-state slices riding it.
 *
 * A realm is exactly what a module singleton is one of, so a single test
 * process cannot hold two of them. What it CAN do is hold one realm and a
 * backend that speaks for the others: `remote()` builds a channel that records
 * what this realm published and can hand this realm a message bearing someone
 * else's origin. Every case below is written in those terms: the second window
 * is not simulated, it is stood in for at the one seam the design has for it.
 *
 * The echo is asserted twice over, once per guard in the source's "Echo"
 * section: the bus's origin filter and the shared-state `apply` guard.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { effectScope, nextTick, reactive, ref } from 'vue'
import {
  createMemoryBackend,
  publishShell,
  registerSharedState,
  resetShellChannel,
  setShellChannelBackend,
  shellRealmId,
  subscribeShell,
  type ShellChannelBackend,
  type ShellMessage,
} from '../app/composables/useShellChannel'

/** A backend standing in for every other window. */
function remote() {
  const sent: ShellMessage[] = []
  let receive: ((message: ShellMessage) => void) | null = null
  const backend: ShellChannelBackend = {
    publish(message) {
      sent.push(message)
    },
    subscribe(handler) {
      receive = handler
      return () => {
        receive = null
      }
    },
    close() {
      receive = null
    },
  }
  setShellChannelBackend(backend)
  return {
    sent,
    /** Deliver a message as if another window had published it. */
    deliver(topic: string, value?: unknown, origin = 'other-realm') {
      receive?.({ topic, value, origin })
    },
    /** Deliver this realm's OWN message back — what Tauri's `emit` does. */
    echo(index = sent.length - 1) {
      const message = sent[index]
      if (message) receive?.(message)
    },
  }
}

afterEach(() => {
  resetShellChannel()
})

describe('the bus', () => {
  test('publish carries the topic, the value and this realm as the origin', () => {
    const channel = remote()
    publishShell('shell.appearance', { theme: 'graphite' })
    expect(channel.sent).toEqual([
      { topic: 'shell.appearance', value: { theme: 'graphite' }, origin: shellRealmId },
    ])
  })

  test('a topic with no value is a pure invalidation, and stays one', () => {
    const channel = remote()
    publishShell('vaults.changed')
    expect(channel.sent[0]).toEqual({
      topic: 'vaults.changed',
      value: undefined,
      origin: shellRealmId,
    })
  })

  test('a subscriber hears its topic and no other', () => {
    const channel = remote()
    const heard: unknown[] = []
    subscribeShell('settings.shell', (value) => heard.push(value))

    channel.deliver('settings.shell', { compactMode: true })
    channel.deliver('settings.checks', { compactMode: false })

    expect(heard).toEqual([{ compactMode: true }])
  })

  test('a message from this realm never reaches a handler', () => {
    const channel = remote()
    const heard: unknown[] = []
    subscribeShell('shell.appearance', (value) => heard.push(value))

    publishShell('shell.appearance', { theme: 'mono' })
    channel.echo()

    expect(heard).toEqual([])
  })

  test('disposing a subscriber stops it, and leaves its siblings alone', () => {
    const channel = remote()
    const first: unknown[] = []
    const second: unknown[] = []
    const stop = subscribeShell('t', (value) => first.push(value))
    subscribeShell('t', (value) => second.push(value))

    stop()
    channel.deliver('t', 1)

    expect(first).toEqual([])
    expect(second).toEqual([1])
  })

  test('a disposer called twice does not evict the topic out from under a later subscriber', () => {
    const channel = remote()
    const gone: unknown[] = []
    const stopFirst = subscribeShell('settings.shell', (value) => gone.push(value))
    stopFirst()

    const heard: unknown[] = []
    subscribeShell('settings.shell', (value) => heard.push(value))

    stopFirst()
    channel.deliver('settings.shell', { compactMode: true })

    expect(heard).toEqual([{ compactMode: true }])
    expect(gone).toEqual([])
  })

  test('one handler throwing does not rob the next of its message', () => {
    const channel = remote()
    const heard: unknown[] = []
    subscribeShell('t', () => {
      throw new Error('handler blew up')
    })
    subscribeShell('t', (value) => heard.push(value))

    channel.deliver('t', 'delivered anyway')

    expect(heard).toEqual(['delivered anyway'])
  })

  test('subscriptions survive a backend swap', () => {
    remote()
    const heard: unknown[] = []
    subscribeShell('t', (value) => heard.push(value))

    // A host installing its own channel late must not silently unsubscribe
    // everything registered before it.
    const late = remote()
    late.deliver('t', 'still listening')

    expect(heard).toEqual(['still listening'])
  })

  test('a reactive value goes on the wire as plain data', () => {
    // `postMessage` throws `DataCloneError` on a Vue proxy; see `snapshot` in
    // ../app/composables/useShellChannel.ts.
    const channel = remote()
    const state = reactive({ theme: 'mono', nested: { deep: true } })

    publishShell('shell.appearance', state)

    const published = channel.sent[0]?.value
    expect(published).toEqual({ theme: 'mono', nested: { deep: true } })
    // Not merely equal — actually clonable, which is the property that matters.
    expect(() => structuredClone(published)).not.toThrow()
  })

  test('a value that cannot be serialized publishes nothing rather than half of itself', () => {
    const channel = remote()
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic

    publishShell('t', cyclic)

    expect(channel.sent[0]?.value).toBeUndefined()
  })

  test('the memory backend reaches nobody, because there is nobody', () => {
    setShellChannelBackend(createMemoryBackend())
    const heard: unknown[] = []
    subscribeShell('t', (value) => heard.push(value))

    publishShell('t', 'into the void')

    expect(heard).toEqual([])
  })
})

describe('shared state', () => {
  test('a local change publishes', () => {
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    theme.value = 'graphite'

    expect(channel.sent).toEqual([
      { topic: 'shell.appearance', value: 'graphite', origin: shellRealmId },
    ])
    stop()
  })

  test('a remote change applies', () => {
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    channel.deliver('shell.appearance', 'mono')

    expect(theme.value).toBe('mono')
    stop()
  })

  test('applying a remote change publishes nothing back', () => {
    // `apply` writes the ref the watcher watches. The guard holds only because
    // the watcher is `flush: 'sync'` — see registerSharedState in
    // ../app/composables/useShellChannel.ts.
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    channel.deliver('shell.appearance', 'contrast')

    expect(theme.value).toBe('contrast')
    expect(channel.sent).toEqual([])
    stop()
  })

  test('the guard is released, so the next local change still publishes', () => {
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    channel.deliver('shell.appearance', 'flat')
    theme.value = 'mono'

    expect(channel.sent.map((message) => message.value)).toEqual(['mono'])
    stop()
  })

  test('a value that comes back round is publishable again later', () => {
    // A one-shot "did we just receive this?" guard would swallow this: the user
    // returns to a value another window had already sent, and the change never
    // leaves. Holding the flag across `apply` rather than remembering values is
    // what keeps this working.
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    channel.deliver('shell.appearance', 'graphite')
    theme.value = 'platinum'
    theme.value = 'graphite'

    expect(channel.sent.map((message) => message.value)).toEqual(['platinum', 'graphite'])
    stop()
  })

  test('a nested change publishes — the watch is deep', async () => {
    const channel = remote()
    const state = ref({ theme: 'platinum', density: 'cozy' })
    const stop = registerSharedState<Record<string, string>>({
      topic: 'shell.appearance',
      read: () => state.value,
      apply: (value) => {
        state.value = { ...value }
      },
    })

    state.value.density = 'compact'
    await nextTick()

    expect(channel.sent.at(-1)?.value).toEqual({ theme: 'platinum', density: 'compact' })
    stop()
  })

  test('disposing stops both directions', () => {
    const channel = remote()
    const theme = ref('platinum')
    const stop = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })

    stop()
    theme.value = 'graphite'
    channel.deliver('shell.appearance', 'mono')

    expect(channel.sent).toEqual([])
    expect(theme.value).toBe('graphite')
  })

  test('two slices on two topics do not cross', () => {
    const channel = remote()
    const theme = ref('platinum')
    const mode = ref('system')
    const stopTheme = registerSharedState<string>({
      topic: 'shell.appearance',
      read: () => theme.value,
      apply: (value) => {
        theme.value = value
      },
    })
    const stopMode = registerSharedState<string>({
      topic: 'shell.colorMode',
      read: () => mode.value,
      apply: (value) => {
        mode.value = value
      },
    })

    channel.deliver('shell.colorMode', 'dark')

    expect(mode.value).toBe('dark')
    expect(theme.value).toBe('platinum')
    expect(channel.sent).toEqual([])
    stopTheme()
    stopMode()
  })

  test('a DETACHED scope keeps a slice alive — what the boot plugin relies on', () => {
    // The appearance slices are registered inside a detached scope so they
    // outlive every component; see ../app/plugins/shell-channel.client.ts.
    const channel = remote()
    const theme = ref('platinum')
    const outer = effectScope()
    outer.run(() => {
      effectScope(true).run(() => {
        registerSharedState<string>({
          topic: 'shell.appearance',
          read: () => theme.value,
          apply: (value) => {
            theme.value = value
          },
        })
      })
    })

    outer.stop()
    theme.value = 'graphite'
    channel.deliver('shell.appearance', 'mono')

    expect(channel.sent.map((message) => message.value)).toEqual(['graphite'])
    expect(theme.value).toBe('mono')
  })

  test('a slice registered inside a scope comes down with it', () => {
    const channel = remote()
    const theme = ref('platinum')
    const scope = effectScope()
    scope.run(() => {
      registerSharedState<string>({
        topic: 'shell.appearance',
        read: () => theme.value,
        apply: (value) => {
          theme.value = value
        },
      })
    })

    scope.stop()
    theme.value = 'graphite'
    channel.deliver('shell.appearance', 'mono')

    // Both directions, not just the watch: a slice that stopped publishing but
    // kept applying would still be writing to state nobody watches.
    expect(channel.sent).toEqual([])
    expect(theme.value).toBe('graphite')
  })
})
