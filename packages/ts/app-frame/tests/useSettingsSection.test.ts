/**
 * The declarative settings section, and the namespace it is bound to.
 *
 * Why the namespace is a moving value: see "The namespace MOVES" in
 * ../app/composables/useSettingsSection.ts.
 *
 * `useSettingsSection` is a Nuxt-context composable: `useTransport`,
 * `useNuxtApp`, `ref`, `onMounted`, `publishShell` and `subscribeShell` all
 * arrive as auto-imports, i.e. as free identifiers resolved off `globalThis` at
 * call time. That is the seam this file uses — the globals are installed here
 * and the composable runs unmodified, with no Nuxt runtime.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

type Handler = (value: unknown) => void

interface Harness {
  /** What the backend holds, by namespace. */
  stored: Record<string, Record<string, unknown>>
  /** Every `settingSetNamespace` call, in order. */
  saved: { namespace: string; values_json: string }[]
  /** Every `settings:saved` hook payload, in order. */
  hooks: string[]
  /** Every `publishShell` call, in order. */
  published: { topic: string; value: unknown }[]
  /** Live channel subscriptions, by topic. */
  subscriptions: Map<string, Set<Handler>>
  /** Deliver a value as if another window had published it. */
  deliver(topic: string, value: unknown): void
}

let harness: Harness
const globals = globalThis as Record<string, unknown>
const installed = [
  'ref',
  'onMounted',
  'useTransport',
  'useNuxtApp',
  'publishShell',
  'subscribeShell',
]

beforeEach(() => {
  const subscriptions = new Map<string, Set<Handler>>()
  harness = {
    stored: {},
    saved: [],
    hooks: [],
    published: [],
    subscriptions,
    deliver(topic, value) {
      for (const handler of subscriptions.get(topic) ?? []) handler(value)
    },
  }

  globals.ref = ref
  // Stands in for the mount, which fires the first load.
  globals.onMounted = (fn: () => void) => void fn()
  globals.useTransport = () => ({
    settingGetNamespace: async (namespace: string) => ({
      values_json: JSON.stringify(harness.stored[namespace] ?? {}),
    }),
    settingSetNamespace: async (input: { namespace: string; values_json: string }) => {
      harness.saved.push({ ...input })
      harness.stored[input.namespace] = JSON.parse(input.values_json)
    },
  })
  globals.useNuxtApp = () => ({
    callHook: (_name: string, payload: string) => void harness.hooks.push(payload),
  })
  globals.publishShell = (topic: string, value: unknown) =>
    void harness.published.push({ topic, value })
  globals.subscribeShell = (topic: string, handler: Handler) => {
    const set = subscriptions.get(topic) ?? new Set<Handler>()
    set.add(handler)
    subscriptions.set(topic, set)
    return () => set.delete(handler)
  }
})

afterEach(() => {
  for (const name of installed) delete globals[name]
})

/**
 * `load` is async and fires from `onMounted`, so the model settles a
 * microtask later; a watcher-triggered reload costs one `nextTick` first.
 */
async function settle(): Promise<void> {
  await nextTick()
  await nextTick()
}

/** Poll until `condition` holds, or throw naming what never arrived. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  throw new Error(`timed out waiting for ${what}`)
}

describe('useSettingsSection namespace binding', () => {
  test('a plain-string namespace still loads, saves and announces under itself', async () => {
    const { useSettingsSection, settingsTopic, SETTINGS_SAVED_TOPIC } =
      await import('../app/composables/useSettingsSection')
    harness.stored.shell = { vimMode: true }

    const scope = effectScope()
    const section = scope.run(() => useSettingsSection('shell'))!
    await settle()
    expect(section.model.value).toEqual({ vimMode: true })

    section.model.value = { vimMode: false }
    expect(await section.save()).toBe(true)
    expect(harness.saved).toEqual([{ namespace: 'shell', values_json: '{"vimMode":false}' }])
    expect(harness.hooks).toEqual(['shell'])
    expect(harness.published).toEqual([
      { topic: settingsTopic('shell'), value: { vimMode: false } },
      { topic: SETTINGS_SAVED_TOPIC, value: 'shell' },
    ])
    scope.stop()
  })

  // THE defect: the reused section instance is handed a new namespace, and the
  // save has to follow it. Captured-once, the Notes form is written into
  // `shell` — destroying the shell's settings and losing the Notes ones.
  test('switching the namespace re-targets the save, not just the form', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    harness.stored.shell = { vimMode: true }
    harness.stored.notes = { defaultVault: 'work' }

    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()
    expect(section.model.value).toEqual({ vimMode: true })

    namespace.value = 'notes'
    await settle()
    // The new namespace's values are loaded, not the old one's left standing.
    expect(section.model.value).toEqual({ defaultVault: 'work' })

    section.model.value = { defaultVault: 'personal' }
    expect(await section.save()).toBe(true)
    expect(harness.saved).toEqual([
      { namespace: 'notes', values_json: '{"defaultVault":"personal"}' },
    ])
    // And the shell's namespace is untouched by the Notes save.
    expect(harness.stored.shell).toEqual({ vimMode: true })
    scope.stop()
  })

  test('switching the namespace re-targets the announcements too', async () => {
    const { useSettingsSection, settingsTopic, SETTINGS_SAVED_TOPIC } =
      await import('../app/composables/useSettingsSection')
    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()

    namespace.value = 'notes'
    await settle()

    section.model.value = { defaultVault: 'personal' }
    await section.save()
    expect(harness.hooks).toEqual(['notes'])
    expect(harness.published).toEqual([
      { topic: settingsTopic('notes'), value: { defaultVault: 'personal' } },
      { topic: SETTINGS_SAVED_TOPIC, value: 'notes' },
    ])
    scope.stop()
  })

  test('switching the namespace moves the channel subscription with it', async () => {
    const { useSettingsSection, settingsTopic } =
      await import('../app/composables/useSettingsSection')
    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()

    namespace.value = 'notes'
    await settle()

    // Another window saves the namespace we have LEFT: nothing of it may land
    // in a form that is now showing a different section.
    harness.deliver(settingsTopic('shell'), { vimMode: false })
    expect(section.model.value).not.toEqual({ vimMode: false })

    harness.deliver(settingsTopic('notes'), { defaultVault: 'archive' })
    expect(section.model.value).toEqual({ defaultVault: 'archive' })
    scope.stop()
  })

  // The reporting refs describe the section ON SCREEN. An in-flight save
  // belongs to the section you left, so its outcome must not land here — and
  // its `saving` must not be left standing on a pane that is not saving.
  test('a save still in flight when the namespace changes leaves the new section idle', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    let release: (() => void) | null = null
    const transport = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...transport,
      settingSetNamespace: async (input: { namespace: string; values_json: string }) => {
        await new Promise<void>((resolve) => {
          release = resolve
        })
        harness.saved.push({ ...input })
      },
    })

    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()

    const pending = section.save()
    expect(section.saving.value).toBe(true)

    namespace.value = 'notes'
    await settle()
    expect(section.saving.value).toBe(false)

    release!()
    await pending
    // The stale save neither re-flags the pane nor reports its status onto it.
    expect(section.saving.value).toBe(false)
    expect(section.status.value).toBe('success')
    // It still landed where it was aimed.
    expect(harness.saved).toEqual([{ namespace: 'shell', values_json: '{}' }])
    scope.stop()
  })

  // The same ordering one step further on: the pane the stale save left is not
  // idle any more, because the user started a save on the section they moved
  // to. An unguarded `finally` reports THAT save as finished.
  test('a stale save settling does not clear a newer save still in flight', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    const releases: Array<() => void> = []
    const base = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...base,
      settingSetNamespace: async (input: { namespace: string; values_json: string }) => {
        await new Promise<void>((resolve) => releases.push(resolve))
        harness.saved.push({ ...input })
      },
    })

    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()

    const stale = section.save()
    namespace.value = 'notes'
    await settle()
    expect(section.saving.value).toBe(false)

    const current = section.save()
    expect(section.saving.value).toBe(true)

    // The save aimed at the namespace we LEFT settles first.
    releases[0]!()
    await stale
    expect(section.saving.value).toBe(true)

    releases[1]!()
    await current
    expect(section.saving.value).toBe(false)
    expect(harness.saved.map((entry) => entry.namespace)).toEqual(['shell', 'notes'])
    scope.stop()
  })

  // A failed persist is the one outcome that must reach a human WHEREVER the
  // pane has moved to. `save()`'s `false` return is discarded by the form's
  // `@submit="save"`, so `error`/`status` are the only surface there is: a
  // write that silently fails is a setting the user believes they changed.
  test('a save that fails after the namespace moved still reports the failure', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    let reject: ((err: unknown) => void) | null = null
    const base = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...base,
      settingSetNamespace: () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail
        }),
    })

    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()

    const pending = section.save()
    namespace.value = 'notes'
    await settle()

    reject!(new Error('disk full'))
    expect(await pending).toBe(false)
    expect(section.status.value).toBe('error')
    expect(section.error.value).toBeInstanceOf(Error)
    expect(section.saving.value).toBe(false)
    scope.stop()
  })

  // Between the switch and the incoming load resolving, `save()` already aims
  // at the NEW namespace. Leaving the outgoing section's values in `model` for
  // that window is the original defect in miniature.
  test('switching the namespace clears the form before the new values arrive', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    harness.stored.shell = { vimMode: true }
    let release: (() => void) | null = null
    const base = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...base,
      settingGetNamespace: async (ns: string) => {
        if (ns === 'notes')
          await new Promise<void>((resolve) => {
            release = resolve
          })
        return { values_json: JSON.stringify(harness.stored[ns] ?? {}) }
      },
    })

    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()
    expect(section.model.value).toEqual({ vimMode: true })

    namespace.value = 'notes'
    await settle()
    expect(section.model.value).toEqual({})
    expect(section.status.value).toBe('pending')

    release!()
    await settle()
    scope.stop()
  })

  // The read reached the backend before another window's save did, and its
  // answer arrives after that window's broadcast. The broadcast is the newer
  // value; letting the read land would put the old one back in the form, and
  // the next save here would write it over the other window's change.
  test('a load still in flight when another window broadcasts does not undo the broadcast', async () => {
    const { useSettingsSection, settingsTopic } =
      await import('../app/composables/useSettingsSection')
    harness.stored.notes = { theme: 'old' }
    let release: (() => void) | null = null
    const base = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...base,
      settingGetNamespace: async (ns: string) => {
        // The backend is read now, before the other window's write lands.
        const values_json = JSON.stringify(harness.stored[ns] ?? {})
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return { values_json }
      },
    })

    const scope = effectScope()
    const section = scope.run(() => useSettingsSection('notes'))!
    await nextTick()
    expect(release).not.toBeNull()

    harness.stored.notes = { theme: 'new' }
    harness.deliver(settingsTopic('notes'), { theme: 'new' })
    expect(section.model.value).toEqual({ theme: 'new' })

    release!()
    await settle()
    expect(section.model.value).toEqual({ theme: 'new' })
    expect(section.status.value).toBe('success')

    section.model.value = { ...section.model.value, other: 2 }
    await section.save()
    expect(harness.saved.map((s) => s.values_json)).toEqual(['{"theme":"new","other":2}'])
    scope.stop()
  })

  // The same race, but the overruled read fails. Its error describes a read
  // the broadcast already superseded, so it must not paint an error banner
  // over the correct values the form now holds.
  test('a load overruled by a broadcast does not report its failure', async () => {
    const { useSettingsSection, settingsTopic } =
      await import('../app/composables/useSettingsSection')
    harness.stored.notes = { theme: 'old' }
    let reads = 0
    let fail: ((error: Error) => void) | null = null
    const base = (globals.useTransport as () => Record<string, unknown>)()
    globals.useTransport = () => ({
      ...base,
      settingGetNamespace: async (ns: string) => {
        reads += 1
        // The mount's read answers; the retry below hangs until it fails.
        if (reads === 1) return { values_json: JSON.stringify(harness.stored[ns] ?? {}) }
        return new Promise((_resolve, reject) => {
          fail = reject
        })
      },
    })

    const scope = effectScope()
    const section = scope.run(() => useSettingsSection('notes'))!
    await until(() => section.status.value === 'success', 'the mount load to succeed')

    const retry = section.load()
    expect(fail).not.toBeNull()
    harness.deliver(settingsTopic('notes'), { theme: 'new' })
    fail!(new Error('backend unreachable'))
    await retry

    expect(section.model.value).toEqual({ theme: 'new' })
    expect(section.status.value).toBe('success')
    expect(section.error.value).toBeNull()
    scope.stop()
  })

  test('leaving the scope drops the subscription for whichever namespace is current', async () => {
    const { useSettingsSection, settingsTopic } =
      await import('../app/composables/useSettingsSection')
    const namespace = ref('shell')
    const scope = effectScope()
    const section = scope.run(() => useSettingsSection(namespace))!
    await settle()
    namespace.value = 'notes'
    await settle()

    scope.stop()
    harness.deliver(settingsTopic('notes'), { defaultVault: 'archive' })
    expect(section.model.value).not.toEqual({ defaultVault: 'archive' })
    // No handler is left behind on either topic.
    expect(harness.subscriptions.get(settingsTopic('shell'))?.size ?? 0).toBe(0)
    expect(harness.subscriptions.get(settingsTopic('notes'))?.size ?? 0).toBe(0)
  })
})

/**
 * Hand every message this realm published to the subscriptions, as another
 * realm's channel would. The harness has one subscription map, so "another
 * realm" is this one after its own form has gone.
 */
function relayPublished(): void {
  const sent = harness.published.splice(0)
  for (const { topic, value } of sent) harness.deliver(topic, value)
}

/** Boot the frame's relay plugin the way Nuxt would. */
async function bootRelay(): Promise<void> {
  globals.defineNuxtPlugin = (fn: unknown) => fn
  const plugin = (await import('../app/plugins/settings-saved.client')).default as unknown as (
    nuxtApp: unknown,
  ) => void
  plugin((globals.useNuxtApp as () => unknown)())
}

describe('settings:saved across windows', () => {
  afterEach(() => {
    delete globals.defineNuxtPlugin
  })

  // The workbench shows notes but has no notes FORM mounted: the form lives in
  // the settings window. Its caches are stale all the same.
  test('a save in another window fires the hook in a window with no form for it', async () => {
    const { useSettingsSection } = await import('../app/composables/useSettingsSection')
    await bootRelay()

    const settingsWindow = effectScope()
    const section = settingsWindow.run(() => useSettingsSection('notes'))!
    await settle()
    section.model.value = { hiddenPatterns: ['*.tmp'] }
    await section.save()
    expect(harness.hooks).toEqual(['notes'])
    settingsWindow.stop()

    harness.hooks.splice(0)
    relayPublished()
    expect(harness.hooks).toEqual(['notes'])
  })

  test('a window with the form mounted fires the hook once, not twice', async () => {
    const { useSettingsSection, settingsTopic } =
      await import('../app/composables/useSettingsSection')
    await bootRelay()

    const sender = effectScope()
    const section = sender.run(() => useSettingsSection('notes'))!
    await settle()
    section.model.value = { theme: 'new' }
    await section.save()
    sender.stop()

    const receiver = effectScope()
    const form = receiver.run(() => useSettingsSection('notes'))!
    await settle()
    harness.hooks.splice(0)
    relayPublished()
    expect(form.model.value).toEqual({ theme: 'new' })
    expect(harness.hooks).toEqual(['notes'])
    expect(harness.subscriptions.get(settingsTopic('notes'))?.size).toBe(1)
    receiver.stop()
  })

  // The values and the hook travel as two messages, and nothing here relies on
  // the backend delivering them in publish order. Every hook consumer re-reads
  // the backend (`useEditorSettings` reloads its form, notes drops its cache),
  // and the backend was written before either message went out.
  test.each([
    ['values before the hook', ['values', 'hook']],
    ['the hook before the values', ['hook', 'values']],
  ] as const)('a form reloaded by the hook ends on the saved values: %s', async (_name, order) => {
    const { useSettingsSection, settingsTopic, SETTINGS_SAVED_TOPIC } =
      await import('../app/composables/useSettingsSection')
    harness.stored.editor = { vimMode: false }
    const listeners: ((namespace: string) => void)[] = []
    globals.useNuxtApp = () => ({
      callHook: (_name: string, payload: string) => {
        harness.hooks.push(payload)
        for (const listener of listeners) listener(payload)
      },
    })
    await bootRelay()

    const scope = effectScope()
    const form = scope.run(() => useSettingsSection('editor'))!
    await until(() => form.status.value === 'success', 'the mount load to succeed')
    expect(form.model.value).toEqual({ vimMode: false })
    // The `useEditorSettings` shape: the hook reloads the form.
    const reloads: Promise<void>[] = []
    listeners.push((namespace) => {
      if (namespace === 'editor') reloads.push(form.load())
    })

    // Another window persisted, then published both messages.
    harness.stored.editor = { vimMode: true }
    for (const message of order) {
      if (message === 'hook') harness.deliver(SETTINGS_SAVED_TOPIC, 'editor')
      else harness.deliver(settingsTopic('editor'), { vimMode: true })
    }
    expect(reloads).toHaveLength(1)
    await Promise.all(reloads)

    expect(harness.hooks).toEqual(['editor'])
    expect(form.model.value).toEqual({ vimMode: true })
    expect(form.status.value).toBe('success')
    scope.stop()
  })
})
