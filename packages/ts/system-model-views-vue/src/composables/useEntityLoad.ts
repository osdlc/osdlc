import { ref, watch } from 'vue'
import type { DetailsClient, LevelView, PackageView } from '@osdlc/system-model-views'

/**
 * Loads an element's package view and level view whenever `id` changes, and drops the result of
 * a request that a later change has overtaken. A failed load clears both views, so nothing from
 * the previous element shows under the error.
 */
export function useEntityLoad(client: () => DetailsClient, id: () => string) {
  const pkg = ref<PackageView>()
  const level = ref<LevelView>()
  const loading = ref(false)
  const error = ref('')
  let seq = 0
  watch(
    id,
    async (current) => {
      const mine = ++seq
      loading.value = true
      error.value = ''
      try {
        const c = client()
        const [p, l] = await Promise.all([c.entity(current), c.level(current)])
        if (mine !== seq) return
        pkg.value = p
        level.value = l
      } catch (e) {
        if (mine === seq) {
          pkg.value = undefined
          level.value = undefined
          error.value = e instanceof Error ? e.message : String(e)
        }
      } finally {
        if (mine === seq) loading.value = false
      }
    },
    { immediate: true },
  )
  return { pkg, level, loading, error }
}

export const fmt = (n: number) => n.toLocaleString()

/** 12,345 becomes 12.3k, for compact stats. */
export const short = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : fmt(n)

const SCOPE_ORDER = ['prod', 'dev', 'peer', 'optional', 'build']

/** Libraries grouped by dependency scope (prod first, then dev, peer, and so on). */
export function librariesByScope(deps: PackageView['libraries']) {
  const m = new Map<string, PackageView['libraries']>()
  for (const d of deps) m.set(d.scope || 'other', [...(m.get(d.scope || 'other') ?? []), d])
  const rank = (s: string) => SCOPE_ORDER.indexOf(s) + 1 || 99
  return [...m]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([scope, rows]) => ({
      scope,
      rows: [...rows].sort((a, b) => a.target.label.localeCompare(b.target.label)),
    }))
}
