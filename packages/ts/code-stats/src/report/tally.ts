import { FILE_GROUPS, isUnreviewed } from '../groups.ts'
import { addKindCounts, emptyKindCounts } from '../scan/kinds.ts'
import type { CountReport } from './schema.ts'

/** A file's row in a report: what a tally adds up. */
export type CountedFile = NonNullable<CountReport['fileList']>[number]

/** The totals of a count: its files, and their lines by kind, language and file group. */
export type CountTotals = Pick<CountReport, 'files' | 'lines' | 'kinds' | 'languages' | 'groups'>

/** A running {@link CountTotals}. */
export interface Tally {
  add(file: CountedFile): void
  counts(): CountTotals
}

/** An empty {@link Tally}. Files with no kinds, the unreviewed groups, add to no kind or language. */
export function createTally(): Tally {
  let files = 0
  let lines = 0
  const kinds = emptyKindCounts()
  const languages = new Map<string | null, CountTotals['languages'][number]>()
  const groups = Object.fromEntries(
    FILE_GROUPS.map((g) => [
      g,
      { files: 0, lines: 0, kinds: isUnreviewed(g) ? null : emptyKindCounts() },
    ]),
  ) as CountTotals['groups']

  return {
    add(file) {
      files += 1
      lines += file.lines
      const group = groups[file.group]
      group.files += 1
      group.lines += file.lines
      if (file.kinds === null || group.kinds === null) return
      addKindCounts(group.kinds, file.kinds)
      addKindCounts(kinds, file.kinds)
      let row = languages.get(file.language)
      if (row === undefined) {
        row = { language: file.language, files: 0, lines: 0, kinds: emptyKindCounts() }
        languages.set(file.language, row)
      }
      row.files += 1
      row.lines += file.lines
      addKindCounts(row.kinds, file.kinds)
    },
    counts: () => ({
      files,
      lines,
      kinds,
      languages: [...languages.values()].sort(
        (a, b) => b.lines - a.lines || (a.language ?? '').localeCompare(b.language ?? ''),
      ),
      groups,
    }),
  }
}
