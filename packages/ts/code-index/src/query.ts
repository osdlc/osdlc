/**
 * Questions over one or several code indexes: what a module imports and who imports it,
 * full-text search, symbols by name, definitions, references, callers and callees.
 *
 * Several indexes answer as one. A symbol is matched across them by package manager,
 * package name and descriptor, leaving the version out, so a call from one repository
 * into a package another repository defines finds that definition even when the two pin
 * different versions; each hit says which version it saw.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openIndexFile, parseSymbol, type IndexMeta } from './store.ts'

/** @experimental */
export interface Location {
  repo: string
  path: string
  line: number
}

/** @experimental */
export interface ImportHit extends Location {
  specifier: string
  kind: string
  resolution: string
  targetPath: string | null
  targetPackage: string | null
}

/** @experimental */
export interface SymbolHit {
  repo: string
  symbol: string
  name: string
  kind: string | null
  package: string | null
  version: string | null
  /** Where it is defined, when that is in an index. */
  definedAt: Location | null
  documentation?: string | null | undefined
}

/** @experimental */
export interface CallHit {
  /** The other end: the caller for `callers`, the callee for `callees`. */
  symbol: SymbolHit
  /** Where the call is. */
  at: Location
}

/** @experimental */
export interface CallRollupRow {
  fromPath: string
  /** The callee's module, when this index defines it. */
  toPath: string | null
  /** The package the callee's symbol names, and its version. */
  toPackage: string | null
  toVersion: string | null
  calls: number
}

/** @experimental */
export interface SearchHit {
  repo: string
  path: string
  matches: { line: number; text: string }[]
}

interface Part {
  db: DatabaseSync
  meta: IndexMeta
}

type Row = Record<string, unknown>

const SYMBOL_COLUMNS = `s.id, s.symbol, s.display_name AS name, s.kind, s.package_name AS package,
  s.package_version AS version, s.documentation, d.path AS def_path, s.line AS def_line`

/** @experimental */
export class CodeIndex {
  private constructor(private readonly parts: Part[]) {}

  /** Opens index files read-only. */
  static open(files: string[]): CodeIndex {
    return new CodeIndex(files.map((f) => openIndexFile(f)))
  }

  repos(): IndexMeta[] {
    return this.parts.map((p) => p.meta)
  }

  close(): void {
    for (const p of this.parts) p.db.close()
  }

  private scoped(repo?: string): Part[] {
    return repo ? this.parts.filter((p) => p.meta.repo === repo) : this.parts
  }

  /** What one module imports. */
  imports(path: string, repo?: string): ImportHit[] {
    return this.scoped(repo).flatMap((p) =>
      (
        p.db
          .prepare(
            `SELECT d.path, i.line, i.specifier, i.kind, i.resolution, i.target_path, i.target_package
             FROM imports i JOIN documents d ON d.id = i.document WHERE d.path = ? ORDER BY i.line`,
          )
          .all(path) as Row[]
      ).map((r) => importHit(p, r)),
    )
  }

  /** Who imports a module (by path) or a package (by name), in every index. */
  importers(target: { path?: string; package?: string }, limit = 500): ImportHit[] {
    const where = target.path !== undefined ? 'i.target_path = ?' : 'i.target_package = ?'
    const arg = target.path ?? target.package ?? ''
    return this.parts.flatMap((p) =>
      (
        p.db
          .prepare(
            `SELECT d.path, i.line, i.specifier, i.kind, i.resolution, i.target_path, i.target_package
             FROM imports i JOIN documents d ON d.id = i.document WHERE ${where} ORDER BY d.path LIMIT ?`,
          )
          .all(arg, limit) as Row[]
      ).map((r) => importHit(p, r)),
    )
  }

  /** Every import edge of one index, for a roll-up. */
  allImports(repo: string): ImportHit[] {
    return this.scoped(repo).flatMap((p) =>
      (
        p.db
          .prepare(
            `SELECT d.path, i.line, i.specifier, i.kind, i.resolution, i.target_path, i.target_package
             FROM imports i JOIN documents d ON d.id = i.document`,
          )
          .all() as Row[]
      ).map((r) => importHit(p, r)),
    )
  }

  /**
   * Modules whose text holds every word of `query`, with the matching lines. Read from
   * the checkout each index records as it is now (not at the indexed revision), so a
   * moved checkout yields paths without lines.
   */
  search(
    query: string,
    opts: {
      repo?: string | undefined
      pathPrefix?: string | undefined
      limit?: number | undefined
      linesPerFile?: number | undefined
    } = {},
  ): SearchHit[] {
    const words = query.match(/[\p{L}\p{N}_$]+/gu) ?? []
    if (!words.length) return []
    const fts = words.map((w) => `"${w}"`).join(' ')
    const limit = opts.limit ?? 50
    const out: SearchHit[] = []
    for (const p of this.scoped(opts.repo)) {
      const rows = p.db
        .prepare(
          `SELECT d.path FROM text_fts f JOIN documents d ON d.id = f.rowid
           WHERE text_fts MATCH ? ${opts.pathPrefix ? "AND d.path LIKE ? ESCAPE '\\'" : ''} ORDER BY rank LIMIT ?`,
        )
        .all(
          ...(opts.pathPrefix
            ? [fts, `${opts.pathPrefix.replace(/[\\%_]/g, '\\$&')}%`, limit]
            : [fts, limit]),
        ) as Row[]
      const needles = words.map((w) => w.toLowerCase())
      for (const r of rows) {
        const path = String(r.path)
        let matches: SearchHit['matches'] = []
        try {
          const lines = readFileSync(join(p.meta.root, path), 'utf8').split('\n')
          matches = lines
            .map((text, i) => ({ line: i + 1, text: text.trim().slice(0, 200) }))
            .filter((l) => needles.some((n) => l.text.toLowerCase().includes(n)))
            .slice(0, opts.linesPerFile ?? 5)
        } catch {
          // The checkout moved; the path still answers.
        }
        out.push({ repo: p.meta.repo, path, matches })
      }
    }
    return out.slice(0, limit)
  }

  /** Symbols whose name matches, by prefix; an exact name ranks first. */
  symbols(
    name: string,
    opts: { kind?: string | undefined; repo?: string | undefined; limit?: number | undefined } = {},
  ): SymbolHit[] {
    const limit = opts.limit ?? 50
    const word = name.replace(/"/g, '')
    if (!word) return []
    const out: SymbolHit[] = []
    for (const p of this.scoped(opts.repo)) {
      const rows = p.db
        .prepare(
          `SELECT ${SYMBOL_COLUMNS} FROM symbol_fts f JOIN symbols s ON s.id = f.rowid
           LEFT JOIN documents d ON d.id = s.document
           WHERE symbol_fts MATCH ? ${opts.kind ? 'AND s.kind = ?' : ''}
           ORDER BY (s.display_name = ?) DESC, (s.document IS NOT NULL) DESC, rank LIMIT ?`,
        )
        .all(
          ...(opts.kind
            ? [`name:"${word}"*`, opts.kind, word, limit]
            : [`name:"${word}"*`, word, limit]),
        ) as Row[]
      out.push(...rows.map((r) => symbolHit(p, r)))
    }
    return out
      .sort(
        (a, b) =>
          Number(b.name === word) - Number(a.name === word) ||
          Number(!!b.definedAt) - Number(!!a.definedAt),
      )
      .slice(0, limit)
  }

  /** The rows naming one symbol in each index: the same symbol, any version. */
  private matching(symbol: string): { part: Part; ids: number[] }[] {
    const s = parseSymbol(symbol)
    return this.parts.map((part) => ({
      part,
      ids: (
        part.db
          .prepare(
            `SELECT id FROM symbols WHERE descriptor = ? AND package_manager IS ? AND package_name IS ?`,
          )
          .all(s.descriptor, s.packageManager ?? null, s.packageName ?? null) as Row[]
      ).map((r) => Number(r.id)),
    }))
  }

  /** Where a symbol is defined, in any index. */
  definition(symbol: string): SymbolHit[] {
    return this.matching(symbol).flatMap(({ part, ids }) =>
      ids.flatMap((id) =>
        (
          part.db
            .prepare(
              `SELECT ${SYMBOL_COLUMNS} FROM symbols s LEFT JOIN documents d ON d.id = s.document
               WHERE s.id = ? AND s.document IS NOT NULL`,
            )
            .all(id) as Row[]
        ).map((r) => symbolHit(part, r)),
      ),
    )
  }

  /** Every reference to a symbol (definitions left out), in every index. */
  references(symbol: string, limit = 500): (Location & { roles: number })[] {
    return this.matching(symbol)
      .flatMap(({ part, ids }) =>
        ids.flatMap((id) =>
          (
            part.db
              .prepare(
                `SELECT d.path, o.line, o.roles FROM occurrences o JOIN documents d ON d.id = o.document
                 WHERE o.symbol = ? AND (o.roles & 1) = 0 ORDER BY d.path, o.line LIMIT ?`,
              )
              .all(id, limit) as Row[]
          ).map((r) => ({
            repo: part.meta.repo,
            path: String(r.path),
            line: Number(r.line),
            roles: Number(r.roles),
          })),
        ),
      )
      .slice(0, limit)
  }

  /** The callables that call this one, with where each call is. */
  callers(symbol: string, limit = 200): CallHit[] {
    return this.calls(symbol, 'callee', 'caller', limit)
  }

  /** What this callable calls. */
  callees(symbol: string, limit = 200): CallHit[] {
    return this.calls(symbol, 'caller', 'callee', limit)
  }

  private calls(symbol: string, self: string, other: string, limit: number): CallHit[] {
    return this.matching(symbol)
      .flatMap(({ part, ids }) =>
        ids.flatMap((id) =>
          (
            part.db
              .prepare(
                `SELECT ${SYMBOL_COLUMNS}, cd.path AS at_path, c.line AS at_line
                 FROM calls c JOIN symbols s ON s.id = c.${other}
                 LEFT JOIN documents d ON d.id = s.document
                 JOIN documents cd ON cd.id = c.document
                 WHERE c.${self} = ? ORDER BY cd.path, c.line LIMIT ?`,
              )
              .all(id, limit) as Row[]
          ).map((r) => ({
            symbol: symbolHit(part, r),
            at: { repo: part.meta.repo, path: String(r.at_path), line: Number(r.at_line) },
          })),
        ),
      )
      .slice(0, limit)
  }

  /** Symbols defined in one module. */
  definedIn(path: string, repo?: string): SymbolHit[] {
    return this.scoped(repo).flatMap((p) =>
      (
        p.db
          .prepare(
            `SELECT ${SYMBOL_COLUMNS} FROM symbols s JOIN documents d ON d.id = s.document
             WHERE d.path = ? AND s.kind IS NOT 'parameter' AND s.kind IS NOT 'type-parameter'
             ORDER BY s.line`,
          )
          .all(path) as Row[]
      ).map((r) => symbolHit(p, r)),
    )
  }

  /**
   * One index's calls, grouped by the caller's module and what is called: the callee's
   * module when this index defines it, else the package its SCIP symbol names (another
   * repository's, a library's, or the language's own: `typescript` for `Array.map`).
   * What a package or repository roll-up counts.
   */
  callRollup(repo: string): CallRollupRow[] {
    return this.scoped(repo).flatMap((p) =>
      (
        p.db
          .prepare(
            `SELECT kd.path AS from_path, sd.path AS to_path, s.package_name AS pkg,
               s.package_version AS version, count(*) AS n
             FROM calls c JOIN symbols k ON k.id = c.caller JOIN documents kd ON kd.id = k.document
             JOIN symbols s ON s.id = c.callee LEFT JOIN documents sd ON sd.id = s.document
             GROUP BY kd.path, sd.path, s.package_name, s.package_version`,
          )
          .all() as Row[]
      ).map((r) => ({
        fromPath: String(r.from_path),
        toPath: (r.to_path as string | null) ?? null,
        toPackage: (r.pkg as string | null) ?? null,
        toVersion: (r.version as string | null) ?? null,
        calls: Number(r.n),
      })),
    )
  }
}

function importHit(p: Part, r: Row): ImportHit {
  return {
    repo: p.meta.repo,
    path: String(r.path),
    line: Number(r.line),
    specifier: String(r.specifier),
    kind: String(r.kind),
    resolution: String(r.resolution),
    targetPath: (r.target_path as string | null) ?? null,
    targetPackage: (r.target_package as string | null) ?? null,
  }
}

function symbolHit(p: Part, r: Row): SymbolHit {
  return {
    repo: p.meta.repo,
    symbol: String(r.symbol),
    name: String(r.name),
    kind: (r.kind as string | null) ?? null,
    package: (r.package as string | null) ?? null,
    version: (r.version as string | null) ?? null,
    definedAt:
      r.def_path != null
        ? { repo: p.meta.repo, path: String(r.def_path), line: Number(r.def_line) }
        : null,
    documentation: (r.documentation as string | null) ?? null,
  }
}
