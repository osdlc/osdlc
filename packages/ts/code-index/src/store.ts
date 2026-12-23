/**
 * Opening and writing one index file. `node:sqlite` serves both Node and Bun, so the
 * store needs no native dependency. A writer builds into a temporary file and renames it
 * over the target when done, so a reader never sees half an index.
 */
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.ts'

/**
 * What an index says about itself.
 *
 * @experimental
 */
export interface IndexMeta {
  /** The repository's identity, such as `github.com/osdlc/osdlc`, or its directory name. */
  repo: string
  /** Absolute path of the checkout indexed; snippets are read from it. */
  root: string
  revision: string
  indexedAt: string
  /** Which extractors ran, with counts: `imports-ts 1234`. */
  extractors: string[]
}

/** @experimental */
export interface DocumentRow {
  path: string
  language: string
  role: string
  lines: number
}

/**
 * How a module names what it imports: `imports.kind`.
 *
 * @experimental
 */
export const IMPORT_KINDS = ['import', 'export', 'dynamic', 'require', 'type'] as const
/**
 * What an import's specifier resolved to: `imports.resolution`.
 *
 * @experimental
 */
export const IMPORT_RESOLUTIONS = ['file', 'package', 'builtin', 'virtual', 'unresolved'] as const

/** @experimental */
export interface ImportRow {
  specifier: string
  kind: (typeof IMPORT_KINDS)[number]
  line: number
  resolution: (typeof IMPORT_RESOLUTIONS)[number]
  targetPath?: string | undefined
  targetPackage?: string | undefined
}

/** @experimental */
export interface SymbolRow {
  symbol: string
  kind?: string | undefined
  displayName: string
  packageManager?: string | undefined
  packageName?: string | undefined
  packageVersion?: string | undefined
  descriptor: string
  documentation?: string | undefined
}

/** @experimental */
export interface OccurrenceRow {
  symbol: string
  line: number
  col: number
  endLine: number
  endCol: number
  roles: number
  enclosing?: string | undefined
}

/**
 * Writes one index. Call {@link IndexWriter.finish} to publish it.
 *
 * @experimental
 */
export interface IndexWriter {
  addDocument(doc: DocumentRow, text?: string): number
  addImports(document: number, rows: ImportRow[]): void
  /** Inserts or updates a symbol; returns its row id. */
  upsertSymbol(row: SymbolRow): number
  /** Marks where a symbol is defined. */
  defineSymbol(symbol: string, document: number, line: number): void
  addOccurrences(document: number, rows: OccurrenceRow[]): void
  /** Derives the `calls` table from occurrences. */
  deriveCalls(): number
  /** Runs `fn` in one transaction. */
  batch<T>(fn: () => T): T
  finish(meta: IndexMeta): void
  abort(): void
}

/** @experimental */
export function createIndex(path: string): IndexWriter {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  rmSync(tmp, { force: true })
  const db = new DatabaseSync(tmp)
  db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;')
  db.exec(SCHEMA_SQL)
  const insDoc = db.prepare(
    'INSERT INTO documents (path, language, role, lines) VALUES (?, ?, ?, ?)',
  )
  const insText = db.prepare('INSERT INTO text_fts (rowid, body) VALUES (?, ?)')
  const insImport = db.prepare(
    'INSERT INTO imports (document, specifier, kind, line, resolution, target_path, target_package) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const getSym = db.prepare('SELECT id FROM symbols WHERE symbol = ?')
  const insSym = db.prepare(
    `INSERT INTO symbols (symbol, kind, display_name, package_manager, package_name, package_version, descriptor, documentation)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const updSym = db.prepare(
    `UPDATE symbols SET kind = coalesce(?, kind), documentation = coalesce(?, documentation),
       display_name = CASE WHEN ? != '' THEN ? ELSE display_name END WHERE id = ?`,
  )
  const insSymFts = db.prepare('INSERT INTO symbol_fts (rowid, name, descriptor) VALUES (?, ?, ?)')
  const defSym = db.prepare('UPDATE symbols SET document = ?, line = ? WHERE symbol = ?')
  const insOcc = db.prepare(
    'INSERT INTO occurrences (document, symbol, line, col, end_line, end_col, roles, enclosing) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const symbolIds = new Map<string, number>()
  const idOf = (row: SymbolRow): number => {
    const known = symbolIds.get(row.symbol)
    if (known !== undefined) {
      if (row.kind || row.documentation || row.displayName)
        updSym.run(
          row.kind ?? null,
          row.documentation ?? null,
          row.displayName,
          row.displayName,
          known,
        )
      return known
    }
    const hit = getSym.get(row.symbol) as { id: number } | undefined
    if (hit) {
      symbolIds.set(row.symbol, hit.id)
      return hit.id
    }
    const r = insSym.run(
      row.symbol,
      row.kind ?? null,
      row.displayName,
      row.packageManager ?? null,
      row.packageName ?? null,
      row.packageVersion ?? null,
      row.descriptor,
      row.documentation ?? null,
    )
    const id = Number(r.lastInsertRowid)
    insSymFts.run(id, row.displayName, row.descriptor)
    symbolIds.set(row.symbol, id)
    return id
  }
  const bare = (symbol: string): SymbolRow => ({ ...parseSymbol(symbol), symbol })
  let done = false
  return {
    addDocument(doc, text) {
      const r = insDoc.run(doc.path, doc.language, doc.role, doc.lines)
      const id = Number(r.lastInsertRowid)
      if (text !== undefined) insText.run(id, text)
      return id
    },
    addImports(document, rows) {
      for (const i of rows)
        insImport.run(
          document,
          i.specifier,
          i.kind,
          i.line,
          i.resolution,
          i.targetPath ?? null,
          i.targetPackage ?? null,
        )
    },
    upsertSymbol: idOf,
    defineSymbol(symbol, document, line) {
      idOf(bare(symbol))
      defSym.run(document, line, symbol)
    },
    addOccurrences(document, rows) {
      for (const o of rows)
        insOcc.run(
          document,
          idOf(bare(o.symbol)),
          o.line,
          o.col,
          o.endLine,
          o.endCol,
          o.roles,
          o.enclosing ? idOf(bare(o.enclosing)) : null,
        )
    },
    deriveCalls() {
      db.exec('DELETE FROM calls')
      // A reference (not a definition) to a callable from inside another callable.
      const r = db
        .prepare(
          `INSERT INTO calls (caller, callee, document, line)
           SELECT o.enclosing, o.symbol, o.document, o.line FROM occurrences o
           JOIN symbols s ON s.id = o.symbol
           WHERE o.enclosing IS NOT NULL AND (o.roles & 1) = 0 AND o.enclosing != o.symbol
             AND (s.kind IN ('function', 'method', 'constructor') OR (s.kind IS NULL AND s.descriptor LIKE '%).'))`,
        )
        .run()
      return Number(r.changes)
    },
    batch(fn) {
      db.exec('BEGIN')
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
    finish(meta) {
      if (done) return
      done = true
      const put = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      put.run('schema', String(SCHEMA_VERSION))
      put.run('meta', JSON.stringify(meta))
      db.exec("INSERT INTO text_fts(text_fts) VALUES ('optimize')")
      db.close()
      renameSync(tmp, path)
    },
    abort() {
      if (done) return
      done = true
      db.close()
      rmSync(tmp, { force: true })
    },
  }
}

/**
 * Opens an index read-only.
 *
 * @experimental
 */
export function openIndexFile(path: string): { db: DatabaseSync; meta: IndexMeta } {
  if (!existsSync(path)) throw new Error(`no code index at ${path}`)
  const db = new DatabaseSync(path, { readOnly: true })
  const row = db.prepare("SELECT value FROM meta WHERE key = 'meta'").get() as
    { value: string } | undefined
  if (!row) throw new Error(`${path} is not a finished code index`)
  return { db, meta: JSON.parse(row.value) as IndexMeta }
}

/**
 * The parts of a SCIP symbol string: `<scheme> <manager> <name> <version> <descriptors>`,
 * or `local <id>`. Spaces inside a part are escaped by doubling. The display name is the
 * last descriptor's name.
 *
 * @experimental
 *
 * @experimental
 */
export function parseSymbol(symbol: string): Omit<SymbolRow, 'symbol'> {
  if (symbol.startsWith('local ')) return { displayName: symbol.slice(6), descriptor: symbol }
  const parts: string[] = []
  let cur = ''
  let i = 0
  while (i < symbol.length && parts.length < 4) {
    const c = symbol[i]!
    if (c === ' ') {
      if (symbol[i + 1] === ' ') {
        cur += ' '
        i += 2
        continue
      }
      parts.push(cur)
      cur = ''
      i++
      continue
    }
    cur += c
    i++
  }
  const descriptor = symbol.slice(i)
  const name = (pkg: string | undefined) => (pkg === '.' || pkg === '' ? undefined : pkg)
  return {
    packageManager: name(parts[1]),
    packageName: name(parts[2]),
    packageVersion: name(parts[3]),
    descriptor,
    displayName: lastDescriptorName(descriptor),
  }
}

function lastDescriptorName(descriptor: string): string {
  // Descriptors end in a suffix: `/` namespace, `#` type, `.` term, `().` method, `:` meta,
  // `[x]` type parameter, `(x)` parameter. Names may be backtick-quoted.
  const m = /(?:`([^`]+)`|([^/#.:()[\]`]+))(?:\(\w*\)\.|[/#.:]|\[[^\]]*\]|\([^)]*\))?$/.exec(
    descriptor,
  )
  return m ? (m[1] ?? m[2] ?? descriptor) : descriptor
}
