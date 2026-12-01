/**
 * What a survey of one plugin decides, so a test can show a change of cost
 * label changes none of it, by surveying the plugin as it labels candidates
 * now and as it labelled them before (`relabelled`).
 */
import {
  DEFAULT_SELECTION,
  decide,
  survey,
  type CostDescription,
  type Plugin,
  type RunCtx,
} from '../src/index.ts'

/** `plugin`, its candidates labelled `from` labelled `to` instead, as before a label changed. */
export const relabelled = (plugin: Plugin, from: CostDescription, to: CostDescription): Plugin => ({
  ...plugin,
  discover: async (ctx) =>
    ((await plugin.discover?.(ctx)) ?? []).map((c) =>
      c.costDescription === from ? { ...c, costDescription: to } : c,
    ),
})

/**
 * What a survey of `plugin` holds, objects to and runs: by default, with
 * every candidate picked, and picked with each of `allow` given.
 */
export async function decisions(plugin: Plugin, ctx: RunCtx, allow: readonly string[]) {
  const s = await survey([plugin], ctx)
  const ids = s.candidates.map((c) => c.id)
  const runs = (pick: string[], allowed: readonly string[]): string[] =>
    decide(s.candidates, s.objections, { ...DEFAULT_SELECTION, pick }, allowed).run.map((c) => c.id)
  return {
    held: s.candidates.map((c) => [c.id, c.held === true]),
    objections: s.objections.map((o) => [o.candidate, o.by, o.level, o.code]),
    byDefault: runs([], []),
    picked: runs(ids, []),
    allowed: runs(ids, allow),
  }
}
