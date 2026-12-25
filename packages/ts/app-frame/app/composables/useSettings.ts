/* oxlint-disable no-console -- the frame reports host contract violations on the console */
import { computed, markRaw, reactive, toValue, type MaybeRefOrGetter } from 'vue'
import { permitted, type SettingsSectionDecl } from './useContributions'

interface SettingsState {
  sections: SettingsSectionDecl[]
}

// SPA-only singleton (ssr: false everywhere), mirroring useContributions.ts.
const state = reactive<SettingsState>({
  sections: [],
})

/**
 * Registers one settings section. Called both imperatively (shell-owned,
 * dynamic/tier-1 sections) and by `registerModule` fanning
 * `contributes.settings` (see useContributions.ts). Dedupes by `id`.
 *
 * `component` AND `schema` are markRaw'd: both are opaque foreign objects
 * that must not be deep-wrapped when pushed into the reactive registry.
 * For zod schemas this is load-bearing, not an optimization — zod defines
 * `_def` as a non-writable, non-configurable property, and the JS Proxy
 * invariant then requires a `get` trap to return the exact target value.
 * Vue's reactive proxy returns a wrapped object instead, so any
 * `schema._def` read (zodToFields) throws a TypeError mid-render.
 *
 * @experimental
 */
export function registerSettings(section: SettingsSectionDecl): () => void {
  if (state.sections.some((s) => s.id === section.id)) {
    console.warn(`[settings] duplicate section id ignored: ${section.id}`)
    return () => {}
  }
  state.sections.push({
    ...section,
    component: section.component ? markRaw(section.component as object) : section.component,
    schema: section.schema ? markRaw(section.schema as object) : section.schema,
  })
  // The disposer is what makes this registry demonstrable: a SHIPPED section
  // proves an app can add one, but only a section that can be taken back again
  // proves the registry is a registry rather than a list that grew. Same shape
  // `registerCapability` and `registerWindowCommand` return. Idempotent, and
  // it removes BY IDENTITY, so a later registration reusing the id is not
  // clobbered by a stale disposer.
  const registered = state.sections[state.sections.length - 1]!
  return () => {
    const index = state.sections.indexOf(registered)
    if (index !== -1) state.sections.splice(index, 1)
  }
}

/**
 * Every registered settings section, as a reactive store with one key,
 * `sections`. It is neither filtered nor sorted: a settings page reads
 * {@link useSettingsSections}.
 *
 * @experimental
 */
export function useSettings() {
  return state
}

/**
 * The registered settings sections the viewer is permitted, stably ordered.
 *
 * `hidden` is a product's own exclude list (`appConfig.shell.hiddenSettings`):
 * section ids that do nothing in that product and are left out of the page.
 * The sections stay registered, so a product that lists none shows them all and
 * an id that names nothing is ignored.
 *
 * @experimental
 */
export function useSettingsSections(hidden?: MaybeRefOrGetter<readonly string[] | undefined>) {
  return computed(() => {
    const excluded = new Set(toValue(hidden) ?? [])
    return state.sections
      .filter((section) => !excluded.has(section.id) && permitted(section.requires))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  })
}
