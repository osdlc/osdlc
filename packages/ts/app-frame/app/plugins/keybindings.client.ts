/* oxlint-disable no-console -- a conflict is a contract violation the host's developer has to see */
// Client-only boot plugin: loads the person's own shortcuts and, in development,
// warns when two commands claim one chord.
//
// Loaded at `app:created`, not here: the host's plugin that calls
// `provideTransport` runs after the frame's own.
import {
  KEYBINDINGS_NAMESPACE,
  loadKeybindingOverrides,
} from '../composables/useKeybindingOverrides'
import { describeConflict, findChordConflicts } from '../utils/keybindingRegistry'

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('app:created', () => void loadKeybindingOverrides())
  // Another window's save arrives as this hook (`settings-saved.client.ts`).
  nuxtApp.hook(
    'settings:saved' as never,
    ((namespace: string) => {
      if (namespace === KEYBINDINGS_NAMESPACE) void loadKeybindingOverrides()
    }) as never,
  )

  if (!import.meta.dev) return
  const entries = useKeybindingRegistry()
  const { os } = useDsOs()
  const warned = new Set<string>()
  watch(
    () => findChordConflicts(entries.value, os.value),
    (conflicts) => {
      for (const conflict of conflicts) {
        const message = describeConflict(conflict)
        if (conflict.kind !== 'conflict' || warned.has(message)) continue
        warned.add(message)
        console.warn(`[keybindings] ${message}`)
      }
    },
    { immediate: true },
  )
})
