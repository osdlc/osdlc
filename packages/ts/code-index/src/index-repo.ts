/**
 * Indexes one repository's working tree into one file: lists its files (git's tracked
 * set, or a walk), keeps those whose role is in `roles`, records each as a document with
 * its text for search, and runs the extractors that apply to its language. SCIP indexes,
 * given or produced by `scipTypescript`, add symbols, occurrences and calls.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileRole, languageOf } from '@osdlc/code-classify'
import { ImportResolver, TS_LANGUAGES, importsOf } from './extract/imports-ts.ts'
import { loadScip } from './extract/scip.ts'
import { runScipTypescript, typescriptProjects } from './extract/scip-run.ts'
import { listFiles } from './files.ts'
import { createIndex, type IndexMeta } from './store.ts'

/** @experimental */
export interface IndexRepoOptions {
  /** Where to write the index file. */
  out: string
  /** The repository's identity; defaults to the root's directory name. */
  repo?: string
  revision?: string
  /** Roles to index. Default source and tests. */
  roles?: readonly string[]
  /** Files larger than this are skipped. Default 1 MB. */
  maxBytes?: number
  /**
   * SCIP index files to load symbols from, each with the directory its paths are
   * relative to (`''` for the repository root; `packages/x` for an indexer run there).
   */
  scip?: { file: string; prefix: string }[]
  /**
   * Run scip-typescript over the repository's TypeScript projects first, writing its
   * files to `outDir`, and load them after any given in `scip`.
   */
  scipTypescript?: { outDir: string; concurrency?: number; command?: string[] }
  /** Hears progress, one line at a time. */
  onProgress?: (line: string) => void
}

/** @experimental */
export interface IndexRepoResult {
  meta: IndexMeta
  documents: number
  imports: number
  symbols: number
  calls: number
  /** Projects the SCIP indexer could not index, with why. */
  scipFailed: { project: string; reason: string }[]
  ms: number
}

/** @experimental */
export async function indexRepo(root: string, opts: IndexRepoOptions): Promise<IndexRepoResult> {
  const t0 = performance.now()
  const roles = new Set(opts.roles ?? ['source', 'tests'])
  const maxBytes = opts.maxBytes ?? 1_000_000
  const { paths, source } = await listFiles(root)
  const w = createIndex(opts.out)
  try {
    const resolver = new ImportResolver(root)
    const docIds = new Map<string, number>()
    let imports = 0
    w.batch(() => {
      for (const path of paths) {
        const lang = languageOf(path)
        if (!lang) continue
        let text: string
        try {
          const buf = readFileSync(join(root, path))
          if (buf.length > maxBytes) continue
          text = buf.toString('utf8')
        } catch {
          continue
        }
        const role = fileRole(path, { text, language: lang }).role
        if (!roles.has(role)) continue
        const lines =
          text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
        const id = w.addDocument({ path, language: lang.name, role, lines }, text)
        docIds.set(path, id)
        if (TS_LANGUAGES.has(lang.name)) {
          const rows = importsOf(resolver, path, text)
          w.addImports(id, rows)
          imports += rows.length
        }
      }
    })
    opts.onProgress?.(`${docIds.size} documents, ${imports} imports`)
    let symbols = 0
    let calls = 0
    const scip = [...(opts.scip ?? [])]
    let scipFailed: IndexRepoResult['scipFailed'] = []
    if (opts.scipTypescript) {
      const run = await runScipTypescript(root, typescriptProjects(paths), {
        ...opts.scipTypescript,
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      })
      scip.push(...run.files)
      scipFailed = run.failed
    }
    const loaded = new Set<number>()
    for (const { file, prefix } of scip) {
      const r = w.batch(() => loadScip(file, w, docIds, prefix, loaded))
      symbols += r.symbols
      opts.onProgress?.(
        `${file}: ${r.documents} documents, ${r.symbols} symbols, ${r.occurrences} occurrences`,
      )
    }
    if (scip.length) calls = w.batch(() => w.deriveCalls())
    const meta: IndexMeta = {
      repo: opts.repo ?? root.split('/').filter(Boolean).at(-1) ?? root,
      root,
      revision: opts.revision ?? '',
      indexedAt: new Date().toISOString(),
      extractors: [
        `files ${source} ${docIds.size}`,
        `imports-ts ${imports}`,
        ...(scip.length
          ? [
              `scip ${scip.length} files, ${symbols} symbols, ${calls} calls${scipFailed.length ? `, ${scipFailed.length} projects failed` : ''}`,
            ]
          : []),
      ],
    }
    w.finish(meta)
    return {
      meta,
      documents: docIds.size,
      imports,
      symbols,
      calls,
      scipFailed,
      ms: performance.now() - t0,
    }
  } catch (e) {
    w.abort()
    throw e
  }
}
