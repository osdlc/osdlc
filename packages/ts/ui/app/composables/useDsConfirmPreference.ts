/**
 * useDsConfirmPreference — the stored "hide this message in the future" set
 * behind `DsConfirmDialog`'s `rememberKey` checkbox.
 *
 * A key lands here once: the user checks the box on a `DsConfirmDialog` and
 * confirms (see `useDsConfirm`'s `handleConfirm(remember)`), and every future
 * `confirm({ rememberKey })` call sharing that key resolves `true`
 * immediately, no dialog shown. `resetAll()` is the "Show confirmations
 * again" a settings page offers; `show(key)` un-hides one key without
 * touching the rest.
 *
 * Persisted as JSON under `localStorage['osdlc-ui.confirm-hidden']` — the
 * same `osdlc-ui.` prefix and defensive access `useAppearance`'s
 * localStorage-backed store uses (no window, quota, or malformed-JSON
 * failure ever throws; each degrades to an empty set instead). Plain
 * `window.localStorage`, not `useAppearance`'s swappable `DsAppearanceStore`:
 * one string set has no per-host backend to swap.
 *
 * Module-scope shared `ref`, not Nuxt's `useState`, for the same reason
 * `useDsToast`/`useDsConfirm` are: this package runs identically under Nuxt
 * and under its own plain-Vite Storybook rig, which has no Nuxt runtime to
 * auto-import `useState`.
 *
 * @experimental
 */

import { ref, type Ref } from 'vue'
import { readWithLegacy, STORAGE_PREFIX } from '../utils/legacyStorage'

const STORAGE_NAME = 'confirm-hidden'
const STORAGE_KEY = STORAGE_PREFIX + STORAGE_NAME

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    // Accessing `localStorage` can throw in locked-down environments.
    return null
  }
}

function load(): string[] {
  const s = storage()
  if (!s) return []
  try {
    const raw = readWithLegacy(s, STORAGE_PREFIX, STORAGE_NAME)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

function persist(keys: readonly string[]): void {
  const s = storage()
  if (!s) return
  try {
    s.setItem(STORAGE_KEY, JSON.stringify(keys))
  } catch {
    // Quota exceeded / serialization failure — drop the write silently,
    // same as `createLocalStorageAppearanceStore`'s `set`.
  }
}

// Module-scope: every `useDsConfirmPreference()` call site (a `DsConfirmDialog`
// checking a box, a settings page listing/resetting keys) reads and writes
// this one set.
// Loaded on the first call, not at import, so a host can set the legacy storage
// prefix first.
const hiddenKeys: Ref<string[]> = ref([])
let loaded = false

function isHidden(key: string): boolean {
  return hiddenKeys.value.includes(key)
}

function hide(key: string): void {
  if (hiddenKeys.value.includes(key)) return
  hiddenKeys.value = [...hiddenKeys.value, key]
  persist(hiddenKeys.value)
}

function show(key: string): void {
  if (!hiddenKeys.value.includes(key)) return
  hiddenKeys.value = hiddenKeys.value.filter((k) => k !== key)
  persist(hiddenKeys.value)
}

/** "Show confirmations again": un-hides every key at once. */
function resetAll(): void {
  hiddenKeys.value = []
  persist([])
}

export function useDsConfirmPreference() {
  if (!loaded) {
    loaded = true
    hiddenKeys.value = load()
  }
  return { hiddenKeys, isHidden, hide, show, resetAll }
}
