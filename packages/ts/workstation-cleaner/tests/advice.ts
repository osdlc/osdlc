/**
 * Checks the steps a plan's view tells a reader to type: each one that picks,
 * allows or spares, followed for its row, must not make any other row run.
 */
import type { Plan } from '../src/plan.ts'
import { addedBy, planView, runsWith } from '../src/view.ts'

/** One step that picks or allows, as a row's explanation gives it. */
export interface Step {
  row: string
  flag: string
}

/** Every step in `plan`'s view that picks, allows or spares. */
export function stepsOf(plan: Plan): Step[] {
  return planView(plan).groups.flatMap((g) =>
    g.candidates.flatMap((c) =>
      (c.explain?.todo ?? []).flatMap((t) =>
        t.flag !== undefined && addedBy(t.flag) !== undefined ? [{ row: c.id, flag: t.flag }] : [],
      ),
    ),
  )
}

/**
 * The steps in `plan`'s view that, added to the plan, run a row other than
 * their own, each as `<row>: <flag> runs <ids>`. Empty when every step keeps
 * to its row.
 */
export function stepsThatWiden(plan: Plan): string[] {
  const base = runsWith(plan)
  return stepsOf(plan).flatMap(({ row, flag }) => {
    const added = [...runsWith(plan, addedBy(flag)!)].filter((id) => !base.has(id))
    return added.some((id) => id !== row) ? [`${row}: ${flag} runs ${added.join(', ')}`] : []
  })
}
