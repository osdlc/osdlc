// Declarative/zod-mode settings persistence, with an `error` ref so
// `DsDataState :status :error @retry="load"` can render an error branch.
//
// Backed by the host's settings transport (`SettingsTransport` in
// useTransport.ts): `settingGetNamespace`/`settingSetNamespace`.
//
// # Two announcements, because "who needs to know" has two answers
//
// A save has to reach two audiences, and they are not the same audience:
//
//   - **This window.** An experience that reads its own settings usually
//     caches them (the alternative is a transport round trip per note opened),
//     so it needs telling that its cache is stale. That is the `settings:saved`
//     Nuxt hook — the app already has a hookable, and an experience subscribes
//     from the plugin it already registers in.
//   - **Every OTHER window.** Each is its own JS realm with its own copy of
//     this composable, so a form open on the same namespace elsewhere shows a
//     value the backend no longer holds. That is the shell channel.
//
// Neither substitutes for the other: the channel does NOT deliver to the realm
// that published (a window already applied its own change), and the hook is
// realm-local by construction. So a save fires both, and — the part that is
// easy to miss — **a value arriving FROM another window fires the hook too**.
// The receiving window's caches are every bit as stale as the sending
// window's were; nothing about the change having happened elsewhere makes the
// notes cache in this one more correct.
//
// That remote hook cannot ride on a form's own subscription: the window whose
// caches need it often has no form for the namespace mounted at all (the
// workbench shows notes, the settings window holds the form). So a save also
// publishes the bare namespace on `SETTINGS_SAVED_TOPIC`, and one relay per
// realm (`plugins/settings-saved.client.ts`, via `relaySettingsSaved`) turns
// that into the hook, whether or not any form is mounted.
//
// What goes on the wire is the exact JSON that went to the transport, parsed
// back — not `model.value`. Two things fall out of that. The payload is a
// plain object rather than a Vue reactive proxy, so it survives structured
// clone and Tauri's IPC serialization; and what the other windows apply is
// precisely what was persisted, so a receiver cannot end up holding a value
// the backend never saw.
//
// Values, not a bare invalidation: the backend stores the blob verbatim, so a
// re-read would return the same value at the cost of a round trip per window.
//
// # The namespace MOVES
//
// `SettingsZodSection` is one component instance shared by every declarative
// row of the settings nav — clicking General -> Notes patches its props, it does
// not remount. So the namespace is a moving value, and everything bound to it
// (the load, the save target, the `settings:saved` payload, the channel topic)
// has to move with it. Hence `MaybeRefOrGetter` rather than a plain string, and
// hence the watcher below: a namespace captured once at setup is how one
// section's form gets written into another section's namespace.
import { getCurrentScope, onScopeDispose, toValue, watch, type MaybeRefOrGetter } from 'vue'

/**
 * The channel topic one namespace's values travel on.
 *
 * @experimental
 */
export function settingsTopic(namespace: string): string {
  return `settings.${namespace}`
}

/**
 * The channel topic that names a namespace another window saved. Outside the
 * `settings.` prefix, so no namespace's own topic can collide with it.
 *
 * @experimental
 */
export const SETTINGS_SAVED_TOPIC = 'shell.settingsSaved'

/** Fire `settings:saved` on `nuxtApp` for a namespace's save. */
function callSettingsSaved(nuxtApp: { callHook: unknown }, namespace: string): Promise<void> {
  // `settings:saved` is an app-defined hook, absent from Nuxt's typed hook
  // map, so the call goes through an untyped seam.
  const callHook = nuxtApp.callHook as (name: string, payload: string) => void | Promise<void>
  return Promise.resolve(callHook('settings:saved', namespace))
}

/**
 * Turn every other window's save into this window's `settings:saved` hook.
 * Called once per realm from the frame's boot plugin; returns the disposer.
 *
 * @experimental
 */
export function relaySettingsSaved(nuxtApp: { callHook: unknown }): () => void {
  return subscribeShell(SETTINGS_SAVED_TOPIC, (namespace) => {
    if (typeof namespace === 'string') void callSettingsSaved(nuxtApp, namespace)
  })
}

/**
 * Load and save one settings namespace through the host's transport. The values
 * load when the component mounts, and again when `namespace` changes.
 *
 * - `model` holds the form's values, and `status`, `error` and `saving`
 *   describe the requests.
 * - `save()` persists the whole form. `saveKey(key, value)` persists one key
 *   and leaves the form's other edits unsaved. Both resolve to `false` when the
 *   write fails, with the reason in `error`.
 * - A save runs the `settings:saved` hook in every window and updates forms
 *   open on the namespace in the other windows.
 * - `load()` reads the values again, for a retry after an error, and
 *   `unsubscribe()` stops following the other windows and `namespace`.
 *
 * Call it in a component's `setup`.
 *
 * @experimental
 */
export function useSettingsSection(namespace: MaybeRefOrGetter<string>) {
  const transport = useTransport()
  // Captured during setup, NOT read at the call sites. `useNuxtApp()` resolves
  // off an ambient instance that is gone after the first `await`, and the
  // channel handler below has no Nuxt context at all — it runs from a
  // `BroadcastChannel`/Tauri callback. One capture serves both.
  const nuxtApp = useNuxtApp()
  const model = ref<Record<string, any>>({})
  const status = ref<'pending' | 'error' | 'success'>('pending')
  const error = ref<unknown>(null)
  const saving = ref(false)
  /**
   * What the backend holds for the current namespace, as last loaded, saved or
   * received. `saveKey` writes on top of this, not `model`, so typed edits
   * still waiting for Save are not persisted with it.
   */
  let persisted: Record<string, any> = {}

  /**
   * Bumped on every namespace change, and what an in-flight request checks
   * itself against.
   *
   * Namespace equality would not do: switching away from a section and back to
   * it while its request is still in flight would let the stale result land on
   * the freshly reloaded pane. A counter cannot be walked back into, so a
   * request that started before any switch is rejected either way.
   *
   * It gates SUCCESS, never failure. A stale success would unblock a pane that
   * is still loading its own section; a stale failure is a settings write that
   * did not happen, and `save()`'s `false` return is discarded by the form's
   * `@submit`, so `error`/`status` are the only place it can surface at all.
   */
  let generation = 0

  /**
   * Bumped on every value another window broadcasts for this section. A load
   * that started before one drops its result, success or failure: the
   * broadcast is what that window just persisted, so it is at least as new as
   * anything the read can return. Separate from `generation` because a broadcast does not move the
   * section, so it must not touch `save()`'s bookkeeping.
   */
  let received = 0

  /** Tell THIS window that `target` changed under it. */
  function announceSaved(target: string): Promise<void> {
    return callSettingsSaved(nuxtApp, target)
  }

  async function load(): Promise<void> {
    const target = toValue(namespace)
    const at = generation
    const seen = received
    status.value = 'pending'
    error.value = null
    try {
      const raw = await transport.settingGetNamespace(target)
      if (at !== generation || seen !== received) return
      model.value = raw.values_json ? JSON.parse(raw.values_json) : {}
      persisted = { ...model.value }
      status.value = 'success'
    } catch (err) {
      // Its failure is as stale as its success would have been: an error
      // banner over the values a broadcast just delivered would be wrong.
      if (at !== generation || seen !== received) return
      error.value = err
      status.value = 'error'
    }
  }

  /** Persist the whole form. */
  function save(): Promise<boolean> {
    return write(model.value)
  }

  /**
   * Persist one key on top of what the backend holds, leaving the form's other
   * unsaved edits pending. For a switch or select, where one change is one
   * complete edit.
   */
  function saveKey(key: string, value: unknown): Promise<boolean> {
    if (model.value[key] !== value) model.value = { ...model.value, [key]: value }
    return write({ ...persisted, [key]: value })
  }

  async function write(values: Record<string, any>): Promise<boolean> {
    const target = toValue(namespace)
    const at = generation
    saving.value = true
    // Serialized ONCE: the same string is what the transport persists and what
    // the other windows are told about, so the two cannot disagree.
    const values_json = JSON.stringify(values)
    try {
      await transport.settingSetNamespace({ namespace: target, values_json })
      if (at === generation) persisted = JSON.parse(values_json)
      // The persist itself always stands — it went to `target`, which is the
      // namespace whose values were in the form when the save started. Only the
      // report of its SUCCESS is guarded: it describes the section on screen,
      // and that may have moved to one still loading.
      if (at === generation) status.value = 'success'
      // This window's caches first — they are in-process and cheap — then
      // everyone else's copy of the form, then everyone else's caches. The two
      // messages may arrive in either order: every hook consumer re-reads the
      // backend, which this write already reached, and a form's own reload
      // that a broadcast overtakes yields to it (see `received`).
      await announceSaved(target)
      publishShell(settingsTopic(target), JSON.parse(values_json))
      publishShell(SETTINGS_SAVED_TOPIC, target)
      return true
    } catch (err) {
      // Unguarded, deliberately: see `generation`. A failed write is reported
      // wherever the pane has moved to, because nowhere is worse.
      error.value = err
      status.value = 'error'
      return false
    } finally {
      // Gated exactly like the success report above, and for the same reason:
      // once the section has moved on, `saving` describes whatever save the
      // CURRENT namespace has in flight. A stale call clearing it would report
      // a newer, still-pending save as finished. The namespace watcher already
      // cleared the flag on the way out, so nothing is left stuck.
      if (at === generation) saving.value = false
    }
  }

  // Another window saved this namespace. Adopt the values it persisted. A load
  // still in flight is overruled (see `received`). The hook is not fired here:
  // `relaySettingsSaved` fires it once per realm, form or no form.
  //
  // No echo guard is needed here and none would help: the channel drops this
  // realm's own messages before a handler sees them, and unlike a shared-state
  // slice this one publishes on an explicit save rather than on every change to
  // `model` — so applying a remote value cannot start a round trip back.
  function subscribe(target: string): () => void {
    return subscribeShell(settingsTopic(target), (value) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return
      received += 1
      model.value = { ...(value as Record<string, any>) }
      persisted = { ...model.value }
      status.value = 'success'
      error.value = null
    })
  }

  let detach = subscribe(toValue(namespace))

  // The namespace moved under a reused instance: re-point the subscription and
  // reload, so the form on screen is the one the nav row names.
  const stopWatch = watch(
    () => toValue(namespace),
    (next) => {
      generation += 1
      // Emptied, not left staged. `save()` already aims at `next`, so the
      // outgoing section's values sitting in `model` are exactly the write
      // this whole composable exists to prevent — a narrower window than a
      // captured namespace, and the same data loss.
      model.value = {}
      persisted = {}
      // And the pane on screen is not saving: whatever save is still in flight
      // belongs to the section we left.
      saving.value = false
      detach()
      detach = subscribe(next)
      void load()
    },
  )

  /**
   * Stop receiving other windows' values for this section — and, because the
   * watcher would otherwise re-point (and so re-arm) the subscription on the
   * next namespace change, stop the watcher too. After this the composable no
   * longer follows the namespace; call `load()` by hand if you need it to.
   */
  function unsubscribe(): void {
    stopWatch()
    detach()
  }

  // Guarded: `useSettingsSection` is called from component setup, but a caller
  // outside a scope would otherwise get a Vue warning and a subscription that
  // never comes down.
  if (getCurrentScope()) onScopeDispose(unsubscribe)

  onMounted(load)

  return { model, status, error, saving, save, saveKey, load, unsubscribe }
}
