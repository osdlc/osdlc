/**
 * Reusable frame measurements: how long the module registry takes to ingest a
 * set of manifests, and how long the keydown dispatcher takes to reach
 * `command.run`, with every command registered.
 *
 * The runtime calls go through `FrameUnderTest`, but the manifest builder is
 * pinned to the `ModuleManifest` contract; a new manifest shape needs a fixture
 * change. Another runtime reruns the same measures by passing its own
 * `FrameUnderTest`; the manifests, the event mix, the iteration counts and the
 * percentile maths stay fixed so before and after are comparable.
 * `tests/metrics/metrics-baseline.md` says how to run it and records the numbers.
 */
import { performance } from 'node:perf_hooks'

import type { CommandContribution, ModuleManifest } from '../../app/composables/useContributions'

/** The seam a frame runtime implements so the same measures run against it. */
export interface FrameUnderTest {
  /** Register one manifest. Returns, or resolves, once the module is usable. */
  register(manifest: ModuleManifest): void | Promise<void>
  /** Empty the registry between runs. */
  reset(): void
  /** Withdraw one module. Absent on a runtime that cannot. */
  unregister?(id: string): void
  /** Deliver one keydown to the frame's dispatcher. */
  keydown(event: KeyboardEvent): void
}

export interface Stats {
  samples: number
  min: number
  p50: number
  p95: number
  p99: number
  max: number
  mean: number
}

/** Nearest-rank percentiles over a copy of `samples`, in the samples' unit. */
export function summarize(samples: readonly number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!
  const sum = sorted.reduce((a, b) => a + b, 0)
  return {
    samples: sorted.length,
    min: sorted[0]!,
    p50: at(50),
    p95: at(95),
    p99: at(99),
    max: sorted[sorted.length - 1]!,
    mean: sum / sorted.length,
  }
}

export interface ManifestShape {
  modules: number
  commandsPerModule: number
  /** How many of each module's commands carry a keybinding. */
  boundPerModule: number
}

/** The shape `tests/metrics/metrics-baseline.md` records; keep it fixed so runs stay comparable. */
export const WORKBENCH_SHAPE: ManifestShape = {
  modules: 21,
  commandsPerModule: 6,
  boundPerModule: 6,
}

/** Chord for the nth bound command of the mth module; unique across the whole registry. */
export function chordFor(moduleIndex: number, commandIndex: number): string {
  // 21 modules x 6 commands = 126 unique chords: 4 modifier sets x 36 keys (a-z, 0-9) = 144.
  const mods = ['mod', 'mod+shift', 'mod+alt', 'mod+shift+alt']
  const keys = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const n = moduleIndex * 6 + commandIndex
  return `${mods[n % mods.length]}+${keys[Math.floor(n / mods.length)]}`
}

/**
 * Synthetic manifests shaped like real ones: nav, commands, settings, an
 * extension and a doc page. Context menus and deep links are left out: their
 * registries have no reset, so repeated boots would accumulate in them.
 */
export function syntheticManifests(
  shape: ManifestShape,
  onRun: (moduleIndex: number, commandIndex: number) => void = () => {},
): ModuleManifest[] {
  return Array.from({ length: shape.modules }, (_, m) => {
    const id = `synthetic-${m}`
    const commands: CommandContribution[] = Array.from(
      { length: shape.commandsPerModule },
      (_, c) => ({
        id: `${id}.cmd-${c}`,
        title: `Command ${c} of ${id}`,
        run: () => onRun(m, c),
        ...(c < shape.boundPerModule ? { keybinding: chordFor(m, c) } : {}),
        // Half of each module's bound commands are when-gated, as in the app.
        ...(c % 2 === 1 ? { when: `activeModule == '${id}'` } : {}),
      }),
    )
    return {
      id,
      title: `Synthetic ${m}`,
      icon: 'i-lucide-box',
      contributes: {
        nav: [{ id: `${id}.nav`, title: `Synthetic ${m}`, to: `/apps/${id}` }],
        commands,
        extensions: { 'synthetic.point': [{ id: `${id}.ext`, component: {} } as never] },
        settings: [{ id: `${id}.settings`, title: `Settings ${m}`, component: {} }],
        docs: [{ id: 'getting-started', title: `Doc ${m}`, source: () => '# doc' }],
      },
    }
  })
}

/** Boot repeated `runs` times; returns the per-run boot times and every per-module sample pooled. */
export async function measureBootRuns(
  frame: FrameUnderTest,
  makeManifests: () => ModuleManifest[],
  runs: number,
): Promise<{ boot: Stats; perModule: Stats }> {
  const boots: number[] = []
  const pooled: number[] = []
  for (let i = 0; i < runs; i++) {
    const manifests = makeManifests()
    frame.reset()
    const each: number[] = []
    const t0 = performance.now()
    for (const manifest of manifests) {
      const s = performance.now()
      await frame.register(manifest)
      each.push(performance.now() - s)
    }
    boots.push(performance.now() - t0)
    pooled.push(...each)
  }
  return { boot: summarize(boots), perModule: summarize(pooled) }
}

/**
 * Time `unregister` over a fully booted registry, `runs` times; per-module
 * samples are pooled and `all` is the whole registry's teardown per run.
 */
export async function measureUnregisterRuns(
  frame: FrameUnderTest,
  makeManifests: () => ModuleManifest[],
  runs: number,
): Promise<{ all: Stats; perModule: Stats }> {
  const unregister = frame.unregister
  if (!unregister) throw new Error('this runtime cannot unregister')
  const alls: number[] = []
  const pooled: number[] = []
  for (let i = 0; i < runs; i++) {
    const manifests = makeManifests()
    frame.reset()
    for (const manifest of manifests) await frame.register(manifest)
    const t0 = performance.now()
    for (const manifest of manifests) {
      const s = performance.now()
      unregister(manifest.id)
      pooled.push(performance.now() - s)
    }
    alls.push(performance.now() - t0)
  }
  return { all: summarize(alls), perModule: summarize(pooled) }
}

/** A KeyboardEvent for a portable chord such as `mod+shift+n`, on the given OS. */
export function eventForChord(chord: string, os: 'mac' | 'other' = 'mac'): KeyboardEvent {
  const tokens = chord.split('+')
  const key = tokens[tokens.length - 1]!
  const mod = tokens.includes('mod')
  return new KeyboardEvent('keydown', {
    key,
    metaKey: mod && os === 'mac',
    ctrlKey: mod && os !== 'mac',
    shiftKey: tokens.includes('shift'),
    altKey: tokens.includes('alt'),
    cancelable: true,
  })
}

export interface DispatchCase {
  name: string
  event: KeyboardEvent
}

/**
 * Keydown-to-`command.run` latency, per case. Each sample is one `keydown()`
 * call, whose `run` is the registered command's (a no-op while timing), so the
 * interval ends when `run` has returned. Warm-up samples are discarded.
 */
export function measureDispatch(
  frame: FrameUnderTest,
  cases: readonly DispatchCase[],
  iterations: number,
  warmup = 2000,
): Record<string, Stats> {
  const out: Record<string, Stats> = {}
  for (const { name, event } of cases) {
    for (let i = 0; i < warmup; i++) frame.keydown(event)
    const samples: number[] = []
    for (let i = 0; i < iterations; i++) {
      const s = performance.now()
      frame.keydown(event)
      samples.push(performance.now() - s)
    }
    out[name] = summarize(samples)
  }
  return out
}
