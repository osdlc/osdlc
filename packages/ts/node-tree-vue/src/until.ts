import { effect, effectScope, nextTick } from 'vue'

/**
 * Wait for a reactive condition. `done` resolves once `test` holds, after the
 * flush that made it so. `test` is asked now and once per tick after a change,
 * so a flag that drops and rises again in one tick does not count. After
 * `stop`, `done` may never resolve.
 *
 * An `effect` in a scope of its own, not a `watch`: it outlives a component
 * that unmounts while it waits, and it runs in a server render, where a
 * `watch` made while a component is being set up does nothing.
 */
export function until(test: () => boolean): { done: Promise<void>; stop: () => void } {
  const scope = effectScope(true)
  const done = new Promise<void>((resolve) => {
    let queued = false
    const ask = (): void => {
      queued = false
      if (!scope.active || !run()) return
      scope.stop()
      // Watchers that the same change set off may still be waiting to run.
      resolve(nextTick())
    }
    const run = scope.run(() =>
      effect(test, {
        scheduler: () => {
          if (queued) return
          queued = true
          void nextTick(ask)
        },
      }),
    )!
    ask()
  })
  return { done, stop: () => scope.stop() }
}
