import { posix } from 'node:path'

import { CodeStatsError } from '../error.ts'
import type { CountReport } from './schema.ts'
import { createTally, type CountTotals, type Tally } from './tally.ts'

/** The counts of one owner directory, from {@link countByOwner}. */
export interface OwnerCounts {
  /** The directory, relative to what the report's paths are relative to; `''` is its top. */
  dir: string
  /** The files whose deepest owner this is. */
  own: CountTotals
  /** Every file under the directory, those of owners below it included. */
  total: CountTotals
}

/** `dir` as the prefix of the report's paths: `.` is `''`, and `./a/` is `a`. */
function ownerDir(dir: string): string {
  const path = posix.normalize(dir).replace(/\/$/, '')
  if (posix.isAbsolute(dir) || path === '..' || path.startsWith('../')) {
    throw new CodeStatsError(`not a directory inside the one counted: ${dir}`, {
      kind: 'bad-input',
    })
  }
  return path === '.' ? '' : path
}

/** Every directory holding `path`, deepest first, ending with `''`. */
function* directoriesOf(path: string): Generator<string> {
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    yield path.slice(0, i)
  }
  yield ''
}

/**
 * A count rolled up by owner directory, such as each package's: for each, the
 * files it is the deepest owner of (`own`) and everything under it (`total`),
 * with the fields of the report's own totals. The top, `''`, is always an
 * owner, so the `own` counts add up to the report's. Sorted by directory. An
 * owner with no files counts zero.
 *
 * The report must have its per-file rows (`detail: true`). `owners` are
 * `/`-separated and relative to the directory counted, or to the repository's
 * root for a commit, as the rows' paths are.
 */
export function countByOwner(
  report: Pick<CountReport, 'fileList'>,
  owners: Iterable<string>,
): OwnerCounts[] {
  if (report.fileList === null) {
    throw new CodeStatsError('the count has no rows per file: count with `detail: true`', {
      kind: 'bad-input',
    })
  }
  const tallies = new Map<string, { own: Tally; total: Tally }>()
  for (const dir of new Set(['', ...[...owners].map(ownerDir)].sort())) {
    tallies.set(dir, { own: createTally(), total: createTally() })
  }
  for (const file of report.fileList) {
    let deepest = true
    for (const dir of directoriesOf(file.path)) {
      const tally = tallies.get(dir)
      if (tally === undefined) continue
      if (deepest) tally.own.add(file)
      deepest = false
      tally.total.add(file)
    }
  }
  return [...tallies].map(([dir, t]) => ({ dir, own: t.own.counts(), total: t.total.counts() }))
}
