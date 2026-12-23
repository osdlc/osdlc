import { ref, watch } from 'vue'
import type { DetailsClient, LevelView, ModuleCell, PackageView } from '@osdlc/system-model-views'

/**
 * Loads an element's package view and level view whenever `id` or `client` changes, and drops
 * the result of a request that a later change has overtaken. A failed load clears both views,
 * so nothing from the previous element shows under the error.
 */
export function useEntityLoad(client: () => DetailsClient, id: () => string) {
  const pkg = ref<PackageView>()
  const level = ref<LevelView>()
  const loading = ref(false)
  const error = ref('')
  let seq = 0
  watch(
    [client, id] as const,
    async ([c, current]) => {
      const mine = ++seq
      loading.value = true
      error.value = ''
      try {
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

/** 12,345 becomes 12.3k, for compact stats. From 999,950 on, one decimal of k rounds to 1.0M. */
export const short = (n: number) =>
  n >= 999_950 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : fmt(n)

const SCOPE_ORDER = ['prod', 'dev', 'peer', 'optional', 'build']

/** What the blocks in a treemap are: at a workspace root they are repos, not packages. */
export function blockNouns(blocks: ModuleCell[]): { one: string; many: string } {
  const repos = blocks.some((b) => b.ref?.kind === 'repo')
  if (!repos) return { one: 'package', many: 'packages' }
  return blocks.every((b) => b.ref?.kind === 'repo')
    ? { one: 'repo', many: 'repos' }
    : { one: 'package or repo', many: 'packages and repos' }
}

/** The packages and repos that a treemap draws as one block each. */
export function blocksIn(root: ModuleCell | undefined): ModuleCell[] {
  const out: ModuleCell[] = []
  const walk = (c: ModuleCell) => (c.kind === 'package' ? out.push(c) : c.children?.forEach(walk))
  if (root) walk(root)
  return out
}

/**
 * Libraries grouped by dependency scope (prod first, then dev, peer, and so on). A scope can
 * hold a library twice, with two ranges, so the target's id is no key for a row.
 */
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
