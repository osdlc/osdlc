/**
 * The module runtime: fibers and their states, `setup` in an effect
 * scope, LIFO disposal, typed services with `inject`, and the restart of
 * dependents when a provider is replaced or withdrawn.
 */
import { nextTick, ref, watch, computed } from 'vue'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'

import {
  defineServiceKey,
  disposeModules,
  registerModule,
  unregisterModule,
  useContributions,
  useModuleStates,
  type ModuleManifest,
  type ModuleState,
} from '../app/composables/useContributions'
import { contextMenuItemsFor, registerContextMenu } from '../app/composables/useContextMenu'
import { useDocs } from '../app/composables/useDocs'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerSettings, useSettings } from '../app/composables/useSettings'

beforeAll(() => {
  // `registerModule` fans out through Nuxt auto-imports, i.e. free identifiers on `globalThis`.
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink })
})

afterEach(() => {
  disposeModules()
  vi.restoreAllMocks()
})

const noop = () => {}
const mod = (id: string, extra: Partial<ModuleManifest> = {}): ModuleManifest => ({
  id,
  title: id,
  ...extra,
})

/** Every state a module passes through, in order, recorded synchronously. */
function trace(id: string): ModuleState[] {
  const seen: ModuleState[] = []
  const states = useModuleStates()
  watch(
    () => states.value.find((m) => m.id === id)?.state,
    (state) => {
      if (state) seen.push(state)
    },
    { flush: 'sync' },
  )
  return seen
}

const stateOf = (id: string) => useModuleStates().value.find((m) => m.id === id)?.state

describe('fiber states', () => {
  test('a plain module goes PENDING, LOADING, ACTIVE and useModuleStates reports it', () => {
    const seen = trace('a')
    const handle = registerModule(mod('a'))
    expect(seen).toEqual(['PENDING', 'LOADING', 'ACTIVE'])
    expect(handle.state).toBe('ACTIVE')
    expect(useModuleStates().value).toEqual([
      { id: 'a', title: 'a', state: 'ACTIVE', error: undefined, waitingOn: [] },
    ])
  })

  test('an async setup holds the module in LOADING until it settles', async () => {
    let finish!: () => void
    const handle = registerModule(
      mod('a', { setup: () => new Promise<void>((resolve) => (finish = resolve)) }),
    )
    expect(handle.state).toBe('LOADING')
    finish()
    await nextTick()
    expect(handle.state).toBe('ACTIVE')
  })

  test('unregister walks UNLOADING then DISPOSED and drops the module from the states', () => {
    const seen = trace('a')
    const handle = registerModule(mod('a'))
    seen.length = 0
    handle.unregister()
    expect(seen).toEqual(['UNLOADING', 'DISPOSED'])
    expect(handle.state).toBe('DISPOSED')
    expect(useModuleStates().value).toEqual([])
  })

  test('registering an id twice keeps the first and returns an inert handle', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop)
    const first = registerModule(mod('a'))
    const second = registerModule(mod('a'))
    expect(warn).toHaveBeenCalled()
    second.unregister()
    expect(first.state).toBe('ACTIVE')
  })

  test('unregisterModule says whether there was anything to remove', () => {
    registerModule(mod('a'))
    expect(unregisterModule('a')).toBe(true)
    expect(unregisterModule('a')).toBe(false)
  })

  test('the id can be registered again after it was disposed', () => {
    registerModule(mod('a')).unregister()
    expect(registerModule(mod('a')).state).toBe('ACTIVE')
  })
})

describe('manifest contributions follow the fiber', () => {
  const full = (id: string): ModuleManifest =>
    mod(id, {
      contributes: {
        nav: [{ label: id, to: `/apps/${id}` }],
        commands: [{ id: `${id}.run`, title: 'Run', run: noop }],
        extensions: { point: [{ id: `${id}.ext`, component: {} }] },
        settings: [{ id: `${id}.settings`, title: 'S', component: {} }],
        contextMenus: { thing: [{ id: `${id}.row`, label: 'Row', run: noop }] },
        docs: [{ id: 'intro', title: 'Intro', source: () => '# hi' }],
      },
    })

  test('an active module contributes and an unregistered one does not', () => {
    const platform = useContributions()
    const handle = registerModule(full('a'))
    expect(platform.experiences.map((m) => m.id)).toEqual(['a'])
    expect(platform.commands.map((c) => c.id)).toEqual(['a.run'])
    expect(platform.extensions.point?.map((e) => e.id)).toEqual(['a.ext'])
    expect(platform.extensions.point?.[0]?.from).toBe('a')
    expect(useSettings().sections.map((s) => s.id)).toEqual(['a.settings'])
    expect(contextMenuItemsFor('thing', {}).map((r) => r.id)).toEqual(['a.row'])
    expect(useDocs().value.map((d) => d.id)).toEqual(['intro'])
    handle.unregister()
    expect(platform.experiences).toEqual([])
    expect(platform.commands).toEqual([])
    expect(platform.extensions).toEqual({})
    expect(useSettings().sections).toEqual([])
    expect(contextMenuItemsFor('thing', {})).toEqual([])
    expect(useDocs().value).toEqual([])
  })

  test('unregistering one module leaves another module’s contributions alone', () => {
    registerModule(full('a'))
    registerModule(full('b'))
    unregisterModule('a')
    const platform = useContributions()
    expect(platform.experiences.map((m) => m.id)).toEqual(['b'])
    expect(platform.commands.map((c) => c.id)).toEqual(['b.run'])
    expect(platform.extensions.point?.map((e) => e.id)).toEqual(['b.ext'])
  })
})

describe('disposal order', () => {
  test('ctx.effect disposers and registrations run newest first', () => {
    const order: string[] = []
    registerModule(
      mod('a', {
        setup(ctx) {
          ctx.effect(() => () => order.push('first'))
          ctx.registerCommand({ id: 'c', title: 'C', run: noop })
          ctx.effect(() => () => order.push('second'))
          ctx.effect(() => () => order.push('third'))
        },
      }),
    )
    unregisterModule('a')
    expect(order).toEqual(['third', 'second', 'first'])
  })

  test('the manifest’s own contributions come out after what setup added', () => {
    const platform = useContributions()
    let sawModuleDuringDispose: boolean | undefined
    registerModule(
      mod('a', {
        setup(ctx) {
          ctx.effect(
            () => () => (sawModuleDuringDispose = platform.experiences.some((m) => m.id === 'a')),
          )
        },
      }),
    )
    unregisterModule('a')
    // setup's effect is newer than everything the manifest recorded, so it is disposed
    // first and still sees the module registered.
    expect(sawModuleDuringDispose).toBe(true)
    expect(platform.experiences).toEqual([])
  })

  test('an effect that returns nothing records nothing', () => {
    const ran = vi.fn()
    registerModule(mod('a', { setup: (ctx) => void ctx.effect(ran) }))
    unregisterModule('a')
    expect(ran).toHaveBeenCalledTimes(1)
  })

  test('the function ctx.effect returns disposes early, once', () => {
    const dispose = vi.fn()
    let early!: () => void
    registerModule(mod('a', { setup: (ctx) => (early = ctx.effect(() => dispose)) }))
    early()
    early()
    unregisterModule('a')
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  test('a throwing disposer is logged and the rest still run', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(noop)
    const ran: string[] = []
    registerModule(
      mod('a', {
        setup(ctx) {
          ctx.effect(() => () => ran.push('older'))
          ctx.effect(() => () => {
            throw new Error('boom')
          })
        },
      }),
    )
    unregisterModule('a')
    expect(ran).toEqual(['older'])
    expect(error).toHaveBeenCalledWith(expect.stringContaining('boom'))
  })

  test('disposeModules unregisters the last registered module first', () => {
    const order: string[] = []
    for (const id of ['a', 'b', 'c']) {
      registerModule(mod(id, { setup: (ctx) => void ctx.effect(() => () => order.push(id)) }))
    }
    disposeModules()
    expect(order).toEqual(['c', 'b', 'a'])
    expect(useModuleStates().value).toEqual([])
  })
})

describe('setup runs in an effect scope', () => {
  test('watchers and computeds created in setup die with the module', async () => {
    const source = ref(0)
    const seen: number[] = []
    registerModule(mod('a', { setup: () => void watch(source, (v) => seen.push(v)) }))
    source.value = 1
    await nextTick()
    unregisterModule('a')
    source.value = 2
    await nextTick()
    expect(seen).toEqual([1])
  })

  test('the scope is detached from the caller’s', async () => {
    const { effectScope } = await import('vue')
    const source = ref(0)
    const seen: number[] = []
    const outer = effectScope()
    outer.run(() =>
      registerModule(mod('a', { setup: () => void watch(source, (v) => seen.push(v)) })),
    )
    outer.stop()
    source.value = 1
    await nextTick()
    expect(seen).toEqual([1])
    expect(stateOf('a')).toBe('ACTIVE')
  })
})

describe('services and inject', () => {
  const Greeter = defineServiceKey<{ hello(): string }>('greeter')

  const provider = (hello = 'hi', id = 'provider'): ModuleManifest =>
    mod(id, { setup: (ctx) => void ctx.provide(Greeter, { hello: () => hello }) })

  const dependent = (log: string[] = []): ModuleManifest =>
    mod('dependent', {
      inject: [Greeter],
      contributes: { commands: [{ id: 'dependent.run', title: 'Run', run: noop }] },
      setup(ctx) {
        log.push(`setup:${ctx.use(Greeter).hello()}`)
        ctx.effect(() => () => log.push('dispose'))
      },
    })

  test('a module that injects an unprovided key stays PENDING and contributes nothing', () => {
    registerModule(dependent())
    expect(stateOf('dependent')).toBe('PENDING')
    expect(useModuleStates().value[0]!.waitingOn).toEqual(['greeter'])
    expect(useContributions().commands).toEqual([])
    expect(useContributions().experiences).toEqual([])
  })

  test('it becomes ACTIVE once a provider runs', () => {
    const log: string[] = []
    registerModule(dependent(log))
    registerModule(provider('hello'))
    expect(stateOf('dependent')).toBe('ACTIVE')
    expect(log).toEqual(['setup:hello'])
    expect(useModuleStates().value.find((m) => m.id === 'dependent')!.waitingOn).toEqual([])
    expect(useContributions().commands.map((c) => c.id)).toEqual(['dependent.run'])
  })

  test('a module registered after its provider activates at once', () => {
    registerModule(provider())
    expect(registerModule(dependent()).state).toBe('ACTIVE')
  })

  test('a chain resolves in one go: a waits on b, which waits on c', () => {
    const A = defineServiceKey<string>('a')
    const B = defineServiceKey<string>('b')
    registerModule(mod('a', { inject: [A], setup: (ctx) => void ctx.provide(B, ctx.use(A) + 'b') }))
    registerModule(mod('b', { inject: [B] }))
    registerModule(mod('root', { setup: (ctx) => void ctx.provide(A, 'a') }))
    expect(useModuleStates().value.map((m) => m.state)).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE'])
  })

  test('replacing a provider sends dependents through UNLOADING and back to PENDING', () => {
    const log: string[] = []
    registerModule(provider('old', 'p1'))
    registerModule(dependent(log))
    const seen = trace('dependent')
    registerModule(provider('new', 'p2'))
    expect(seen).toEqual(['UNLOADING', 'PENDING', 'LOADING', 'ACTIVE'])
    expect(log).toEqual(['setup:old', 'dispose', 'setup:new'])
    expect(useContributions().commands.map((c) => c.id)).toEqual(['dependent.run'])
  })

  test('a provider that re-provides its own key restarts dependents too', () => {
    const log: string[] = []
    let again!: () => void
    registerModule(
      mod('p', {
        setup(ctx) {
          ctx.provide(Greeter, { hello: () => 'one' })
          again = () => void ctx.provide(Greeter, { hello: () => 'two' })
        },
      }),
    )
    registerModule(dependent(log))
    again()
    expect(log).toEqual(['setup:one', 'dispose', 'setup:two'])
  })

  test('the replaced provider’s later disposal does not take the new service away', () => {
    registerModule(provider('old', 'p1'))
    registerModule(dependent())
    registerModule(provider('new', 'p2'))
    unregisterModule('p1')
    expect(stateOf('dependent')).toBe('ACTIVE')
  })

  test('withdrawing the provider returns dependents to PENDING; a new one revives them', () => {
    const log: string[] = []
    registerModule(provider('one', 'p1'))
    registerModule(dependent(log))
    unregisterModule('p1')
    expect(stateOf('dependent')).toBe('PENDING')
    expect(useContributions().commands).toEqual([])
    registerModule(provider('two', 'p2'))
    expect(stateOf('dependent')).toBe('ACTIVE')
    expect(log).toEqual(['setup:one', 'dispose', 'setup:two'])
  })

  test('a module that does not inject the key is left alone when its provider changes', () => {
    const setup = vi.fn()
    registerModule(provider('one', 'p1'))
    registerModule(mod('bystander', { setup }))
    registerModule(provider('two', 'p2'))
    expect(setup).toHaveBeenCalledTimes(1)
  })

  test('a provide made after setup, from a later call, wakes waiting modules', () => {
    let late!: () => void
    registerModule(
      mod('p', {
        setup: (ctx) => (late = () => void ctx.provide(Greeter, { hello: () => 'late' })),
      }),
    )
    registerModule(dependent())
    expect(stateOf('dependent')).toBe('PENDING')
    late()
    expect(stateOf('dependent')).toBe('ACTIVE')
  })

  test('two keys with the same name are different keys', () => {
    const Other = defineServiceKey<string>('greeter')
    registerModule(mod('p', { setup: (ctx) => void ctx.provide(Other, 'x') }))
    registerModule(dependent())
    expect(stateOf('dependent')).toBe('PENDING')
  })

  test('ctx.use throws for a key nobody provides', () => {
    registerModule(mod('a', { setup: (ctx) => void ctx.use(Greeter) }))
    expect(stateOf('a')).toBe('FAILED')
  })
})

describe('failure states', () => {
  test('a setup that throws leaves the module FAILED with its partial registrations withdrawn', () => {
    vi.spyOn(console, 'error').mockImplementation(noop)
    const disposed = vi.fn()
    const handle = registerModule(
      mod('a', {
        contributes: { commands: [{ id: 'a.run', title: 'R', run: noop }] },
        setup(ctx) {
          ctx.effect(() => disposed)
          throw new Error('nope')
        },
      }),
    )
    expect(handle.state).toBe('FAILED')
    expect(useModuleStates().value[0]!.error).toBe('nope')
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(useContributions().commands).toEqual([])
    expect(useContributions().experiences).toEqual([])
  })

  test('a rejected async setup fails the module', async () => {
    vi.spyOn(console, 'error').mockImplementation(noop)
    const handle = registerModule(mod('a', { setup: () => Promise.reject(new Error('late')) }))
    expect(handle.state).toBe('LOADING')
    await nextTick()
    await Promise.resolve()
    expect(handle.state).toBe('FAILED')
  })

  test('a failed module does not keep its service, and dependents wait', () => {
    vi.spyOn(console, 'error').mockImplementation(noop)
    const Key = defineServiceKey<number>('k')
    registerModule(
      mod('p', {
        setup(ctx) {
          ctx.provide(Key, 1)
          throw new Error('after provide')
        },
      }),
    )
    registerModule(mod('d', { inject: [Key] }))
    expect(stateOf('p')).toBe('FAILED')
    expect(stateOf('d')).toBe('PENDING')
  })

  test('a failed module can be unregistered and its id reused', () => {
    vi.spyOn(console, 'error').mockImplementation(noop)
    registerModule(
      mod('a', {
        setup() {
          throw new Error('x')
        },
      }),
    )
    expect(unregisterModule('a')).toBe(true)
    expect(registerModule(mod('a')).state).toBe('ACTIVE')
  })

  test('a setup that settles after the module was unregistered changes nothing', async () => {
    let finish!: () => void
    const handle = registerModule(
      mod('a', {
        contributes: { commands: [{ id: 'a.run', title: 'R', run: noop }] },
        setup: () => new Promise<void>((resolve) => (finish = resolve)),
      }),
    )
    handle.unregister()
    finish()
    await Promise.resolve()
    expect(handle.state).toBe('DISPOSED')
    expect(useContributions().commands).toEqual([])
  })

  test('a context used after its module unloaded throws and registers nothing', () => {
    let ctx!: Parameters<NonNullable<ModuleManifest['setup']>>[0]
    registerModule(mod('a', { setup: (c) => void (ctx = c) }))
    unregisterModule('a')
    expect(() => ctx.registerCommand({ id: 'late', title: 'L', run: noop })).toThrow(
      /no longer loaded/,
    )
    expect(() => ctx.effect(noop)).toThrow(/no longer loaded/)
    expect(useContributions().commands).toEqual([])
  })
})

describe('leaks', () => {
  test('listeners, watchers, extensions and registry entries return to their pre-register counts', async () => {
    const add = vi.spyOn(window, 'addEventListener')
    const remove = vi.spyOn(window, 'removeEventListener')
    const platform = useContributions()
    const source = ref(0)
    let watcherRuns = 0
    const before = {
      commands: platform.commands.length,
      extensions: Object.values(platform.extensions).flat().length,
      experiences: platform.experiences.length,
      settings: useSettings().sections.length,
      docs: useDocs().value.length,
      menu: contextMenuItemsFor('leak', {}).length,
    }

    const handle = registerModule(
      mod('leaky', {
        contributes: {
          commands: [{ id: 'leaky.run', title: 'R', run: noop }],
          extensions: { 'leak.point': [{ id: 'leaky.ext', component: {} }] },
          settings: [{ id: 'leaky.settings', title: 'S', component: {} }],
          contextMenus: { leak: [{ id: 'leaky.row', label: 'Row', run: noop }] },
          docs: [{ id: 'd', title: 'D', source: () => '' }],
        },
        setup(ctx) {
          const onKey = () => {}
          ctx.effect(() => {
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          })
          watch(source, () => watcherRuns++)
          const doubled = computed(() => source.value * 2)
          watch(doubled, () => watcherRuns++)
          ctx.registerExtension('leak.point', { id: 'leaky.ext2', component: {} })
        },
      }),
    )
    expect(add.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1)
    source.value = 1
    await nextTick()
    expect(watcherRuns).toBe(2)

    handle.unregister()
    source.value = 2
    await nextTick()

    expect(watcherRuns).toBe(2)
    expect(remove.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1)
    expect(platform.commands.length).toBe(before.commands)
    expect(Object.values(platform.extensions).flat().length).toBe(before.extensions)
    expect(platform.experiences.length).toBe(before.experiences)
    expect(useSettings().sections.length).toBe(before.settings)
    expect(useDocs().value.length).toBe(before.docs)
    expect(contextMenuItemsFor('leak', {}).length).toBe(before.menu)
  })
})

describe('scope ownership and loading contributions', () => {
  test('a watcher made in ctx.effect after an await dies with the module', async () => {
    const source = ref(0)
    let runs = 0
    const handle = registerModule(
      mod('late', {
        async setup(ctx) {
          await Promise.resolve()
          ctx.effect(() => {
            watch(source, () => runs++)
          })
        },
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    source.value = 1
    await nextTick()
    expect(runs).toBe(1)
    handle.unregister()
    source.value = 2
    await nextTick()
    expect(runs).toBe(1)
  })

  test('manifest contributions are visible while an async setup is still LOADING', () => {
    registerModule(
      mod('slow', {
        contributes: { commands: [{ id: 'slow.run', title: 'R', run: noop }] },
        setup: () => new Promise<void>(() => {}),
      }),
    )
    expect(useModuleStates().value.find((m) => m.id === 'slow')?.state).toBe('LOADING')
    expect(useContributions().commands.some((c) => c.id === 'slow.run')).toBe(true)
  })
})

describe('command ids stay unique across a provider that comes and goes', () => {
  // The terminal's shape: a host module provides the transport while the viewer
  // is allowed, and the terminal module registers its commands in `setup`.
  test('every restart of a dependent removes the commands it registered', async () => {
    const Transport = defineServiceKey<string>('transport')
    const allowed = ref(false)
    registerModule(
      mod('host', {
        setup(ctx) {
          ctx.effect(() => {
            let withdraw: (() => void) | undefined
            const stop = watch(
              allowed,
              (on) => {
                withdraw?.()
                withdraw = on ? ctx.provide(Transport, 't') : undefined
              },
              { immediate: true, flush: 'sync' },
            )
            return () => {
              stop()
              withdraw?.()
            }
          })
        },
      }),
    )
    registerModule(
      mod('terminal', {
        inject: [Transport],
        setup(ctx) {
          ctx.registerCommand({ id: 'terminal.toggle', title: 'Toggle', run: noop })
        },
      }),
    )
    for (const on of [true, false, true, true, false, true]) {
      allowed.value = on
      await nextTick()
      const ids = useContributions().commands.map((c) => c.id)
      expect(ids).toEqual(on ? ['terminal.toggle'] : [])
    }
  })
})

describe('a command id registered twice', () => {
  test('warns, so a double registration is seen rather than silently shadowed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = { id: 'x.run', title: 'Run', run: noop }
    registerModule(mod('a', { contributes: { commands: [run] } }))
    registerModule(mod('b', { contributes: { commands: [run] } }))
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('command x.run is already registered'),
    )
  })
})
