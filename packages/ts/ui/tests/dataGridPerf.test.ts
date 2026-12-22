/**
 * Logic budgets for a table file in the grid: the data cost of a first
 * render, and of one cell or header edit, as a file host (Notes) runs them.
 * DOM rendering is budgeted separately by the perf stories
 * (`DDataGridFile.perf.stories.ts`, measured by `tests/stories/dataGrid.perf.ts`).
 *
 * What runs where:
 * - Always, so in CI: the growth ratios (50k rows against 10k), which hold
 *   on any machine because both sizes run on the same one.
 * - With `PERF_ASSERT=1`, as `storybook:perf` asserts with `PW_PERF_ASSERT=1`:
 *   the absolute budgets in ms, which depend on the machine. `PERF_LOG=1`
 *   runs them too and prints the figures without asserting.
 * - Never asserted: the 100 ms interactive edit target, a `test.todo` with
 *   the figure in its name until the incremental edit path lands.
 *
 * Each budget is checked against the median of `RUNS` runs after a warm-up;
 * each growth ratio against the fastest runs. `PERF_SLACK` multiplies every
 * limit for a slow runner (default 1). The fixtures are generated
 * (`perfCsv`), never committed.
 */
import { describe, expect, test } from 'vitest'
import { readDelimited, rereadDelimited } from '@osdlc/gfm-table'
import { perfCsv } from '../app/components/_explorations/table-rendering/perfCsv'
import { dGridApplyEdit } from '../app/utils/dataGridEdit'
import { dGridFromDelimited } from '../app/utils/dataGridSources'

/**
 * Budgets in ms, about 3× the highest median measured on the dev box (Linux
 * x86-64, 15 GB, Node 24, vitest in its node environment, load average 6 to
 * 10 from other work), 2026-11-02, over five runs:
 *
 * | figure            | 10k rows | 50k rows   |
 * |-------------------|---------:|-----------:|
 * | read + grid       | 43–72 ms | 333–414 ms |
 * | cell edit cycle   | 43–93 ms | 286–377 ms |
 * | header edit cycle | 46–86 ms | 364–454 ms |
 *
 * These guard against regressions. They are not the interactive target:
 * see `INTERACTIVE_EDIT_MS` below, which the edit cycle misses.
 */
const BUDGET_MS = {
  read10k: 220,
  read50k: 1250,
  edit10k: 280,
  edit50k: 1150,
  header10k: 260,
  header50k: 1400,
} as const

/**
 * What one edit should cost to feel immediate (RAIL's 100 ms response).
 * Missed today, at 286 to 377 ms for 50k rows: an edit re-reads the whole
 * file (`rereadDelimited`) and rebuilds every grid row
 * (`dGridFromDelimited`), so it costs as much as a first render. The fix is
 * an incremental path: shift the spans after the change by the length delta,
 * re-coerce only the edited cell, and keep every other `DGridRow` by
 * reference. Until that lands it is a `test.todo` below, and `PERF_LOG=1`
 * prints the edit cycle's figure; it is never asserted, and never scaled.
 */
const INTERACTIVE_EDIT_MS = 100
const INTERACTIVE_EDIT_MEASURED = '286–377 ms'

/**
 * The 50k-row cost may be at most this many times the 10k-row cost. The bar
 * catches a quadratic step, which grows 25× from 10k to 50k rows; linear work
 * grows 5×. It sits well above 5× because the garbage collector adds to the
 * larger runs: allocating the same 50k row objects with no reading at all
 * grows 5.0 to 8.0× over 10k on the dev box, and the cycles measured 5.6 to
 * 7.6, or 10.4 beside other test workers. Fewer objects per row would bring
 * the ratio toward 5: rows built on demand for the window, or columns of
 * values instead of a `cells` record per row. `PERF_SLACK` widens this bar as
 * it does the budgets.
 */
const MAX_GROWTH_50K_OVER_10K = 12

/** Assert the absolute budgets: `PERF_ASSERT=1`. */
const ASSERT = process.env.PERF_ASSERT === '1'
const LOG = !!process.env.PERF_LOG

const SLACK = Number(process.env.PERF_SLACK ?? 1)
if (!(SLACK > 0))
  throw new Error(`PERF_SLACK must be a positive number, got ${process.env.PERF_SLACK}`)

const RUNS = 7

/** Runs of each size for a growth ratio; the fastest of each is compared. */
const GROWTH_RUNS = 11

/** Times in ms of `RUNS` runs of `fn`, after one warm-up run, sorted. */
function times(fn: () => unknown): number[] {
  fn()
  const out: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now()
    fn()
    out.push(performance.now() - start)
  }
  return out.sort((a, b) => a - b)
}

const median = (fn: () => unknown) => times(fn)[Math.floor(RUNS / 2)]!

type Read = ReturnType<typeof readDelimited>

const SIZES = { '10k': 10_000, '50k': 50_000 } as const
type Size = keyof typeof SIZES
const texts: Record<Size, string> = { '10k': perfCsv(SIZES['10k']), '50k': perfCsv(SIZES['50k']) }

/** First render's data: read the file, build the grid source. */
function readCycle(text: string) {
  return dGridFromDelimited(readDelimited(text))
}

/** One cell edit near the end, as Notes runs it: splice, re-read, rebuild. */
function editCycle(text: string, read: Read) {
  const rowKey = `r${read.rows.length - 2}`
  const next = dGridApplyEdit(text, read, { rowKey, columnId: 'c4', text: '12.50' })!
  return dGridFromDelimited(rereadDelimited(next, read))
}

/** One header rename, the same way. */
function headerCycle(text: string, read: Read) {
  const next = dGridApplyEdit(text, read, { columnId: 'c1', text: 'Title' })!
  return dGridFromDelimited(rereadDelimited(next, read))
}

const CYCLES = {
  read: (size: Size) => () => readCycle(texts[size]),
  edit: (size: Size) => {
    const read = readDelimited(texts[size])
    return () => editCycle(texts[size], read)
  },
  header: (size: Size) => {
    const read = readDelimited(texts[size])
    return () => headerCycle(texts[size], read)
  },
} as const

/**
 * The fastest of `GROWTH_RUNS` runs of each of `fns`, after a warm-up,
 * interleaved so a burst of load from elsewhere hits every one alike.
 */
function fastest(fns: (() => unknown)[]): number[] {
  for (const fn of fns) fn()
  const best = fns.map(() => Infinity)
  for (let i = 0; i < GROWTH_RUNS; i++)
    fns.forEach((fn, n) => {
      const start = performance.now()
      fn()
      best[n] = Math.min(best[n]!, performance.now() - start)
    })
  return best
}

function check(name: keyof typeof BUDGET_MS, ms: number) {
  if (LOG) console.info(`[perf] ${name}: ${ms.toFixed(1)} ms`)
  if (ASSERT)
    expect(ms, `${name}: median ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(BUDGET_MS[name] * SLACK)
}

describe('data grid logic budgets', { timeout: 180_000 }, () => {
  test('the fixtures are what the budgets claim', () => {
    for (const size of ['10k', '50k'] as const) {
      const read = readDelimited(texts[size])
      expect(read.rows).toHaveLength(SIZES[size])
      expect(read.width).toBe(8)
      // Ragged rows, each with its read problem.
      expect(read.issues.length).toBeGreaterThan(SIZES[size] / 100)
      expect(dGridFromDelimited(read).columns.map((c) => c.type)).toEqual([
        'number',
        'text',
        'date',
        'checkbox',
        'number',
        // A list column is a host's choice (`types`), never inferred.
        'text',
        'text',
        'link',
      ])
    }
  })

  test('the cycles do what they claim', () => {
    const read = readDelimited(texts['10k'])
    const edited = editCycle(texts['10k'], read)
    expect(edited.rows[edited.rows.length - 2]!.cells['c4']).toBe(12.5)
    expect(headerCycle(texts['10k'], read).columns[1]!.label).toBe('Title')
  })

  // Before the timed budgets, while the heap is small: run after them,
  // the 50k cycles pay for the garbage they left. The ratios are of the
  // fastest runs: two medians taken seconds apart on a loaded machine swing
  // past 7 for a cost that is linear.
  for (const kind of ['read', 'edit', 'header'] as const) {
    test(`${kind} cycle grows no worse than linearly from 10k to 50k rows`, () => {
      const [small, large] = fastest([CYCLES[kind]('10k'), CYCLES[kind]('50k')])
      const growth = large! / small!
      if (LOG) console.info(`[perf] ${kind}: 50k / 10k = ${growth.toFixed(2)}`)
      expect(growth, `${kind}: 50k / 10k`).toBeLessThanOrEqual(MAX_GROWTH_50K_OVER_10K * SLACK)
    })
  }

  // Machine-dependent: asserted with PERF_ASSERT=1, printed with PERF_LOG=1,
  // skipped otherwise (they take most of this file's time).
  for (const size of ['10k', '50k'] as const) {
    for (const kind of ['read', 'edit', 'header'] as const) {
      test.runIf(ASSERT || LOG)(`${size} rows: ${kind} cycle`, () => {
        check(`${kind}${size}`, median(CYCLES[kind](size)))
      })
    }
  }

  // Known miss. When the incremental edit path lands, make it a budget.
  test.todo(
    `50k rows: an edit cycle within ${INTERACTIVE_EDIT_MS} ms (measured ${INTERACTIVE_EDIT_MEASURED}; needs the incremental edit path)`,
  )
})
