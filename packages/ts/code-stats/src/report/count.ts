import type { FileContent, LinguistAttributes } from '../types.ts'
import { createGroupClassifier, isUnreviewed, kindInGroup, type GroupRules } from '../groups.ts'
import { countKinds, firstLine, splitLines } from '../scan/kinds.ts'
import { createScannerRegistry, type ScannerRegistry } from '../scan/registry.ts'
import { listed, READER_NAME } from './notes.ts'
import type { CountReport } from './schema.ts'
import { createTally } from './tally.ts'

/**
 * A file to count: its path, its content as read, and what `.gitattributes` says about it.
 */
export interface CountFile {
  path: string
  /** The path from the repository's root, when `path` is from a directory below it. Default `path`. */
  rootPath?: string | undefined
  content: FileContent
  attributes?: LinguistAttributes | undefined
}

/**
 * Options for {@link buildCountReport}: the scanners, the group rules and whether to list every
 * file.
 */
export interface CountOptions {
  registry?: ScannerRegistry
  groups?: GroupRules
  /** Include a row per file. Default false. */
  detail?: boolean
}

/**
 * Assembles a {@link CountReport} from files read: an array, or any iterable,
 * such as one that reads each file as it is asked for, so only one is held.
 */
export function buildCountReport(
  source: CountReport['source'],
  paths: readonly string[],
  files: Iterable<CountFile>,
  options: CountOptions = {},
): CountReport {
  const registry = options.registry ?? createScannerRegistry()
  const classifyGroup = createGroupClassifier(options.groups)
  const tally = createTally()
  const fileList: NonNullable<CountReport['fileList']> = []
  const skipped: CountReport['skipped'] = []
  let unknown = 0
  const failed: Record<'table' | 'one-line', string[]> = { table: [], 'one-line': [] }

  for (const file of files) {
    if (file.content.kind !== 'text') {
      skipped.push({ path: file.path, reason: file.content.kind })
      continue
    }
    const text = file.content.text
    const language = registry.languageOf(file.path, firstLine(text))
    const group = classifyGroup({
      path: file.path,
      rootPath: file.rootPath,
      category: language.category,
      attributes: file.attributes,
      text,
    })
    // Generated and vendored files are counted by lines only, so they are not scanned.
    const scan = isUnreviewed(group) ? null : registry.scan(text, file.path)
    const lineCount = scan === null ? splitLines(text).length : scan.kinds.length
    const kinds = scan === null ? null : countKinds(scan.kinds.map((k) => kindInGroup(group, k)))
    if (scan?.fallback?.reason === 'unknown-language') unknown += 1
    else if (scan !== null && scan.fallback !== null && scan.reader !== 'scanner') {
      failed[scan.reader].push(`${file.path} (${scan.fallback.detail})`)
    }
    const row = { path: file.path, language: language.name, group, lines: lineCount, kinds }
    tally.add(row)
    if (options.detail === true) fileList.push(row)
  }

  const notes: string[] = []
  if (unknown > 0) {
    notes.push(`${unknown} file(s) of no known language were read with the one-line comment rule`)
  }
  for (const reader of ['table', 'one-line'] as const) {
    const paths = failed[reader]
    if (paths.length > 0) {
      notes.push(
        `a scanner failed on ${paths.length} file(s), which ${READER_NAME[reader]} read instead: ${listed(paths)}`,
      )
    }
  }

  return {
    schema: 1,
    source,
    paths: [...paths],
    ...tally.counts(),
    fileList: options.detail === true ? fileList : null,
    skipped,
    notes,
  }
}
