/**
 * Measurements of the module runtime and keydown dispatcher. Set
 * `FRAME_METRICS_OUT=<path>` to write the JSON that `tests/metrics/metrics-baseline.md`
 * records. The assertions here are correctness checks (every command was
 * registered, the right command ran), never timing thresholds, so the suite is
 * not flaky on a loaded machine.
 */
import { writeFileSync } from 'node:fs'
import { computed, ref } from 'vue'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

// `useKeybindings` mounts its listener from `onMounted`; run it immediately so
// the dispatcher under test is the real one, captured off `window`.
vi.mock('vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue')>()),
  onMounted: (fn: () => void) => fn(),
  onUnmounted: () => {},
}))

import { isAppChord, isEditableEvent, matchChord, parseChord } from '@osdlc/ui/app/utils/chords'
import {
  registerModule,
  disposeModules,
  unregisterModule,
  useContributions,
} from '../app/composables/useContributions'
import { registerSettings } from '../app/composables/useSettings'
import { resolveWindowCommands } from '../app/composables/useShellWindow'
import { useContextKeys } from '../app/composables/useContextKeys'
import { useKeybindings } from '../app/composables/useKeybindings'
import {
  WORKBENCH_SHAPE,
  chordFor,
  eventForChord,
  measureBootRuns,
  measureDispatch,
  measureUnregisterRuns,
  syntheticManifests,
  type FrameUnderTest,
} from './metrics/frameMetrics'

let ran: Array<[number, number]> = []
// Timed phases run a no-op; recording into `ran` is for the correctness check.
let recording = false
const onRun = (m: number, c: number) => {
  if (recording) ran.push([m, c])
}
// Generous so the heavy tests pass on a loaded machine; the assertions are not timings.
const HEAVY_TIMEOUT = 120_000
let listener: ((e: KeyboardEvent) => void) | undefined

const frame: FrameUnderTest = {
  register: (manifest) => {
    registerModule(manifest)
  },
  // Disposal withdraws every registry's entries (commands, settings, docs, ...), so the
  // next boot is as cold as the first and is not skipped by a duplicate-id guard.
  reset: disposeModules,
  unregister: unregisterModule,
  keydown: (e) => listener?.(e),
}

beforeAll(() => {
  // The layer's auto-imports, which Nuxt supplies at runtime.
  vi.stubGlobal('registerSettings', registerSettings)
  vi.stubGlobal('registerContextMenu', () => () => {})
  vi.stubGlobal('registerDeepLink', () => () => {})
  vi.stubGlobal('matchChord', matchChord)
  vi.stubGlobal('parseChord', parseChord)
  vi.stubGlobal('isAppChord', isAppChord)
  vi.stubGlobal('isEditableEvent', isEditableEvent)
  // `plugins/context-keys.client.ts` sets this from the route; here the active module is module 20.
  useContextKeys().set('activeModule', 'synthetic-20')
  vi.stubGlobal('useDsOs', () => ({ os: ref('mac') }))
  vi.stubGlobal('useWindowCommands', () =>
    computed(() =>
      resolveWindowCommands(
        useContributions().commands,
        {
          id: 'main',
          mode: 'workbench',
        } as never,
        { runtime: 'web', os: 'mac' },
      ),
    ),
  )
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: never) => {
    if (type === 'keydown') listener = fn
    else add(type, fn)
  }) as never)
  useKeybindings()
})

afterAll(() => {
  frame.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const report: Record<string, unknown> = {}

afterAll(() => {
  const out = process.env.FRAME_METRICS_OUT
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
})

describe('frame metrics', () => {
  test(
    'boot: 21 modules register, every command lands',
    async () => {
      const make = () => syntheticManifests(WORKBENCH_SHAPE, onRun)
      const bootRuns = Number(process.env.FRAME_METRICS_BOOT_RUNS ?? 200)
      const result = await measureBootRuns(frame, make, bootRuns)
      expect(useContributions().experiences).toHaveLength(WORKBENCH_SHAPE.modules)
      expect(useContributions().commands).toHaveLength(
        WORKBENCH_SHAPE.modules * WORKBENCH_SHAPE.commandsPerModule,
      )
      report.boot = { runs: bootRuns, shape: WORKBENCH_SHAPE, ...result }
    },
    HEAVY_TIMEOUT,
  )

  test(
    'dispatch: every command registered',
    () => {
      ran = []
      const iterations = Number(process.env.FRAME_METRICS_DISPATCH_ITERATIONS ?? 20000)
      // Registry is left populated by the boot test; rebuild so this test stands alone.
      frame.reset()
      for (const m of syntheticManifests(WORKBENCH_SHAPE, onRun)) frame.register(m)
      const total = useContributions().commands.length
      expect(total).toBe(WORKBENCH_SHAPE.modules * WORKBENCH_SHAPE.commandsPerModule)

      // Registration order is module-major, so module 0 command 0 is first scanned,
      // module 20 command 4 (a late ungated one) is near the last.
      const cases = [
        { name: 'hit-first', event: eventForChord(chordFor(0, 0)) },
        { name: 'hit-last-ungated', event: eventForChord(chordFor(20, 4)) },
        { name: 'hit-last-gated', event: eventForChord(chordFor(20, 5)) },
        { name: 'miss-full-scan', event: eventForChord('mod+shift+alt+-') },
      ]
      // A gated hit needs `activeModule` to be that module (synthetic-20).
      const result = measureDispatch(frame, cases, iterations)

      // Correctness: each hit case ran exactly its command; the miss ran nothing.
      ran = []
      recording = true
      frame.keydown(cases[0]!.event)
      frame.keydown(cases[1]!.event)
      frame.keydown(cases[2]!.event)
      frame.keydown(cases[3]!.event)
      recording = false
      expect(ran).toEqual([
        [0, 0],
        [20, 4],
        [20, 5],
      ])
      report.dispatch = { iterations, commandsRegistered: total, cases: result }
    },
    HEAVY_TIMEOUT,
  )

  test(
    'unregister: 21 modules withdrawn, nothing left behind',
    async () => {
      const make = () => syntheticManifests(WORKBENCH_SHAPE)
      const runs = Number(process.env.FRAME_METRICS_BOOT_RUNS ?? 200)
      const result = await measureUnregisterRuns(frame, make, runs)
      expect(useContributions().experiences).toHaveLength(0)
      expect(useContributions().commands).toHaveLength(0)
      report.unregister = { runs, shape: WORKBENCH_SHAPE, ...result }
    },
    HEAVY_TIMEOUT,
  )
})
