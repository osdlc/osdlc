/**
 * dossier: what a repository's code holds, asked of its code indexes. One command tree,
 * declared once, served as a CLI (`--json`, `schema`), as MCP tools (`dossier mcp`) and
 * over local HTTP (`dossier serve-api`); `App.call` runs it in process.
 *
 * Indexes live in one directory, one file per repository revision
 * (`<repo>@<revision>.sqlite`); every query reads the newest file of each repository
 * there, so a question about a package another repository defines is answered from that
 * repository's index too.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  CodeIndex,
  indexFileName,
  indexRepo,
  repoOfIndexFile,
  type ImportHit as ImportHitIn,
  type SymbolHit,
} from '@osdlc/code-index'
import { CommandError, commandKit, defineApp } from '@osdlc/cli-tool/command'
import { httpApiCommand } from '@osdlc/cli-tool/http'
import { mcpCommand } from '@osdlc/cli-tool/mcp'
import { Git } from '@osdlc/typed-git'
import { z } from 'zod'
import { VERSION } from './version.generated.ts'

const GLOBALS = {
  indexDir: {
    kind: 'string',
    valueName: 'dir',
    help: 'where the indexes are (default: $DOSSIER_INDEX_DIR, else the nearest .dossier/ above the working directory)',
  },
} as const

const { command } = commandKit({ globals: GLOBALS })

/** The index directory a command reads and writes. */
function indexDir(
  globals: { indexDir?: string | undefined },
  cwd: string,
  env: Record<string, string | undefined>,
): string {
  if (globals.indexDir) return resolve(cwd, globals.indexDir)
  if (env.DOSSIER_INDEX_DIR) return resolve(cwd, env.DOSSIER_INDEX_DIR)
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (existsSync(join(d, '.dossier'))) return join(d, '.dossier')
    if (dirname(d) === d) return join(resolve(cwd), '.dossier')
  }
}

/** The newest index file of each repository in a directory. */
function indexFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const newest = new Map<string, { file: string; mtime: number }>()
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.sqlite')) continue
    const repo = repoOfIndexFile(f)
    const file = join(dir, f)
    const mtime = statSync(file).mtimeMs
    const prev = newest.get(repo)
    if (!prev || mtime > prev.mtime) newest.set(repo, { file, mtime })
  }
  return [...newest.values()].map((v) => v.file)
}

function open(
  globals: { indexDir?: string | undefined },
  ctx: { cwd: string; env: Record<string, string | undefined> },
): CodeIndex {
  const dir = indexDir(globals, ctx.cwd, ctx.env)
  const files = indexFiles(dir)
  if (!files.length)
    throw new CommandError(`no code indexes in ${dir}`, {
      hint: "run 'dossier index <repo>' first, or pass --index-dir",
      code: 'no-index',
    })
  return CodeIndex.open(files)
}

const limitFlag = {
  kind: 'string',
  valueName: 'n',
  help: 'at most this many results (default 50)',
} as const
const limitOf = (s: string | undefined, d = 50) => {
  const n = s === undefined ? d : Number(s)
  if (!Number.isInteger(n) || n < 1)
    throw new CommandError(`--limit wants a positive whole number, not ${s}`, { exit: 1 })
  return n
}

const Location = z.object({ repo: z.string(), path: z.string(), line: z.number() })
// `kind` is the document's own field in every output, so an import's and a symbol's are
// renamed: `form` (import, export, dynamic, require, type) and `symbolKind`.
const ImportHit = Location.extend({
  specifier: z.string(),
  form: z.string(),
  resolution: z.string(),
  targetPath: z.string().nullable(),
  targetPackage: z.string().nullable(),
})
const SymbolHitSchema = z.object({
  repo: z.string(),
  symbol: z.string(),
  name: z.string(),
  symbolKind: z.string().nullable(),
  package: z.string().nullable(),
  version: z.string().nullable(),
  definedAt: Location.nullable(),
  documentation: z.string().nullable().optional(),
})
const CallHit = z.object({ symbol: SymbolHitSchema, at: Location })

type ImportOut = Omit<ImportHitIn, 'kind'> & { form: string }
type SymbolOut = Omit<SymbolHit, 'kind'> & { symbolKind: string | null }
const imp = ({ kind, ...rest }: ImportHitIn): ImportOut => ({ ...rest, form: kind })
const sym = ({ kind, ...rest }: SymbolHit): SymbolOut => ({ ...rest, symbolKind: kind })
const call = (c: { symbol: SymbolHit; at: { repo: string; path: string; line: number } }) => ({
  symbol: sym(c.symbol),
  at: c.at,
})

/** The first line of a symbol's documentation that is not a code fence: its signature. */
const signature = (doc: string | null | undefined) => {
  const line = doc?.split('\n').find((l) => l.trim() && !l.startsWith('```'))
  return line ? `  ${line.trim()}\n` : ''
}

const loc = (l: { repo: string; path: string; line: number }) => `${l.path}:${l.line}`
const symText = (s: SymbolOut) =>
  `${s.name}${s.symbolKind ? ` (${s.symbolKind})` : ''}${s.definedAt ? `  ${loc(s.definedAt)}` : s.package ? `  ${s.package}${s.version ? `@${s.version}` : ''}` : ''}\n`

/**
 * A symbol argument: a full SCIP symbol as given, else the symbols defined with that
 * name (a callable first), so `dossier callers runEngine` works without the symbol.
 */
function symbolsFor(q: CodeIndex, arg: string): SymbolHit[] {
  if (arg.includes(' ')) return [{ symbol: arg } as SymbolHit]
  const exact = q.symbols(arg, { limit: 200 }).filter((s) => s.name === arg && s.definedAt)
  if (!exact.length)
    throw new CommandError(`no symbol named ${arg} is defined in the indexes`, {
      hint: "try 'dossier symbol <prefix>', or index with SCIP ('dossier index --scip')",
      code: 'no-symbol',
    })
  return exact.slice(0, 10)
}

const index = command({
  summary: 'index a repository into the index directory',
  description:
    'Lists the source and test files (git-tracked, else a walk), records each with its text for search, and resolves TypeScript, JavaScript, Vue, Svelte and Astro imports. --scip loads a SCIP index for symbols, references and calls. The file is named for the repository and its revision.',
  positionals: [{ name: 'path', help: 'the repository (default: the working directory)' }],
  flags: {
    repo: {
      kind: 'string',
      valueName: 'id',
      help: "the repository's identity (default: its origin remote, else its directory name)",
    },
    scip: {
      kind: 'list',
      valueName: 'file[:prefix]',
      help: 'SCIP index files to load, each with the directory its paths are relative to',
    },
  },
  output: z.object({
    file: z.string(),
    repo: z.string(),
    revision: z.string(),
    documents: z.number(),
    imports: z.number(),
    symbols: z.number(),
    calls: z.number(),
    ms: z.number(),
  }),
  kind: 'indexed',
  run: async ({ flags, globals, positionals }, ctx) => {
    const root = resolve(ctx.cwd, positionals[0] ?? '.')
    const git = new Git(root)
    const revision = git.soft.revParse('HEAD') ?? ''
    const remote = git.soft.remoteGetUrl('origin') ?? ''
    const m = remote.match(/^(?:git@|https?:\/\/)([^:/]+)[:/](.+?)(?:\.git)?$/)
    const repo = flags.repo ?? (m ? `${m[1]}/${m[2]}` : basename(root))
    const dir = indexDir(globals, ctx.cwd, ctx.env)
    const file = join(dir, indexFileName(repo, revision))
    const scip = (flags.scip ?? []).map((s) => {
      const i = s.lastIndexOf(':')
      return i > 0
        ? { file: resolve(ctx.cwd, s.slice(0, i)), prefix: s.slice(i + 1) }
        : { file: resolve(ctx.cwd, s), prefix: '' }
    })
    const r = await indexRepo(root, {
      out: file,
      repo,
      revision,
      scip,
      onProgress: (l) => ctx.note(l),
    })
    return {
      file,
      repo,
      revision,
      documents: r.documents,
      imports: r.imports,
      symbols: r.symbols,
      calls: r.calls,
      ms: Math.round(r.ms),
    }
  },
  text: (o) =>
    `${o.repo}@${o.revision.slice(0, 12)}: ${o.documents} documents, ${o.imports} imports, ${o.symbols} symbols, ${o.calls} calls in ${o.ms} ms\n${o.file}\n`,
})

const repos = command({
  summary: 'the indexes the queries read',
  readOnly: true,
  output: z.object({
    dir: z.string(),
    repos: z.array(
      z.object({
        repo: z.string(),
        revision: z.string(),
        indexedAt: z.string(),
        root: z.string(),
        extractors: z.array(z.string()),
      }),
    ),
  }),
  items: { field: 'repos', kind: 'repo' },
  run: ({ globals }, ctx) => {
    const dir = indexDir(globals, ctx.cwd, ctx.env)
    const files = indexFiles(dir)
    if (!files.length) return { dir, repos: [] }
    const q = CodeIndex.open(files)
    try {
      return { dir, repos: q.repos() }
    } finally {
      q.close()
    }
  },
  text: (o) =>
    o.repos
      .map(
        (r) => `${r.repo}@${r.revision.slice(0, 12)}  ${r.indexedAt}  ${r.extractors.join(', ')}\n`,
      )
      .join('') || `no indexes in ${o.dir}\n`,
})

const imports = command({
  summary: 'what one module imports',
  readOnly: true,
  positionals: [
    { name: 'path', required: true, help: 'the module, relative to its repository root' },
  ],
  flags: { repo: { kind: 'string', valueName: 'id', help: 'only this repository' } },
  output: z.object({ imports: z.array(ImportHit) }),
  items: { field: 'imports', kind: 'import' },
  run: ({ flags, globals, positionals }, ctx) => {
    const q = open(globals, ctx)
    try {
      return { imports: q.imports(positionals[0]!, flags.repo).map(imp) }
    } finally {
      q.close()
    }
  },
  text: (o) =>
    o.imports
      .map(
        (i) =>
          `${i.line}\t${i.specifier}\t${i.targetPath ?? i.targetPackage ?? i.resolution}${i.form === 'import' ? '' : `\t(${i.form})`}\n`,
      )
      .join(''),
})

const importers = command({
  summary: 'who imports a module or a package, across every index',
  readOnly: true,
  positionals: [
    { name: 'target', required: true, help: 'a module path, or a package name with --package' },
  ],
  flags: {
    package: {
      kind: 'boolean',
      help: 'the target is a package name (default: a name with no file extension that does not start with a dot is a package)',
    },
    limit: limitFlag,
  },
  output: z.object({ importers: z.array(ImportHit) }),
  items: { field: 'importers', kind: 'import' },
  run: ({ flags, globals, positionals }, ctx) => {
    const t = positionals[0]!
    const isPackage = flags.package || !/\.[a-z]+$/i.test(t)
    const q = open(globals, ctx)
    try {
      return {
        importers: q
          .importers(isPackage ? { package: t } : { path: t }, limitOf(flags.limit, 500))
          .map(imp),
      }
    } finally {
      q.close()
    }
  },
  text: (o) => o.importers.map((i) => `${i.repo}  ${loc(i)}\t${i.specifier}\n`).join(''),
})

const search = command({
  summary: 'modules holding every word, with the matching lines',
  readOnly: true,
  positionals: [{ name: 'words', variadic: true, required: true, help: 'words to find' }],
  flags: {
    repo: { kind: 'string', valueName: 'id', help: 'only this repository' },
    path: { kind: 'string', valueName: 'prefix', help: 'only modules under this path' },
    limit: limitFlag,
  },
  output: z.object({
    hits: z.array(
      z.object({
        repo: z.string(),
        path: z.string(),
        matches: z.array(z.object({ line: z.number(), text: z.string() })),
      }),
    ),
  }),
  items: { field: 'hits', kind: 'hit' },
  run: ({ flags, globals, positionals }, ctx) => {
    const q = open(globals, ctx)
    try {
      return {
        hits: q.search(positionals.join(' '), {
          repo: flags.repo,
          pathPrefix: flags.path,
          limit: limitOf(flags.limit),
        }),
      }
    } finally {
      q.close()
    }
  },
  text: (o) =>
    o.hits
      .map(
        (h) => `${h.repo}  ${h.path}\n${h.matches.map((m) => `  ${m.line}: ${m.text}\n`).join('')}`,
      )
      .join(''),
})

const symbol = command({
  summary: 'symbols whose name starts with a prefix',
  readOnly: true,
  positionals: [{ name: 'name', required: true, help: 'a name or its start' }],
  flags: {
    kind: {
      kind: 'string',
      valueName: 'kind',
      help: 'function, method, class, interface, type, variable…',
    },
    limit: limitFlag,
  },
  output: z.object({ symbols: z.array(SymbolHitSchema) }),
  items: { field: 'symbols', kind: 'symbol' },
  run: ({ flags, globals, positionals }, ctx) => {
    const q = open(globals, ctx)
    try {
      return {
        symbols: q
          .symbols(positionals[0]!, { kind: flags.kind, limit: limitOf(flags.limit) })
          .map(sym),
      }
    } finally {
      q.close()
    }
  },
  text: (o) => o.symbols.map(symText).join(''),
})

const def = command({
  summary: 'where a symbol is defined',
  readOnly: true,
  positionals: [{ name: 'symbol', required: true, help: 'a name, or a full SCIP symbol' }],
  output: z.object({ definitions: z.array(SymbolHitSchema) }),
  run: ({ globals, positionals }, ctx) => {
    const q = open(globals, ctx)
    try {
      return {
        definitions: symbolsFor(q, positionals[0]!).flatMap((s) => q.definition(s.symbol).map(sym)),
      }
    } finally {
      q.close()
    }
  },
  text: (o) => o.definitions.map((s) => `${symText(s)}${signature(s.documentation)}`).join(''),
})

const refs = command({
  summary: 'every reference to a symbol, across every index',
  readOnly: true,
  positionals: [{ name: 'symbol', required: true, help: 'a name, or a full SCIP symbol' }],
  flags: { limit: limitFlag },
  output: z.object({
    references: z.array(Location.extend({ symbol: z.string(), roles: z.number() })),
  }),
  items: { field: 'references', kind: 'reference' },
  run: ({ flags, globals, positionals }, ctx) => {
    const q = open(globals, ctx)
    try {
      return {
        references: symbolsFor(q, positionals[0]!).flatMap((s) =>
          q
            .references(s.symbol, limitOf(flags.limit, 500))
            .map((r) => ({ ...r, symbol: s.symbol })),
        ),
      }
    } finally {
      q.close()
    }
  },
  text: (o) => o.references.map((r) => `${r.repo}  ${loc(r)}\n`).join(''),
})

const callCommand = (way: 'callers' | 'callees') =>
  command({
    summary: way === 'callers' ? 'the callables that call this one' : 'what this callable calls',
    readOnly: true,
    positionals: [{ name: 'symbol', required: true, help: 'a name, or a full SCIP symbol' }],
    flags: { limit: limitFlag },
    output: z.object({ calls: z.array(CallHit) }),
    items: { field: 'calls', kind: 'call' },
    run: ({ flags, globals, positionals }, ctx) => {
      const q = open(globals, ctx)
      try {
        return {
          calls: symbolsFor(q, positionals[0]!).flatMap((s) =>
            q[way](s.symbol, limitOf(flags.limit, 200)).map(call),
          ),
        }
      } finally {
        q.close()
      }
    },
    text: (o) => o.calls.map((c) => `${loc(c.at)}\t${symText(c.symbol)}`).join(''),
  })

const brief = command({
  summary: "a module's dossier: what it imports, who imports it, what it defines",
  readOnly: true,
  positionals: [
    { name: 'path', required: true, help: 'the module, relative to its repository root' },
  ],
  flags: { repo: { kind: 'string', valueName: 'id', help: 'only this repository' } },
  output: z.object({
    path: z.string(),
    imports: z.array(ImportHit),
    importers: z.array(ImportHit),
    defines: z.array(SymbolHitSchema),
  }),
  run: ({ flags, globals, positionals }, ctx) => {
    const path = positionals[0]!
    const q = open(globals, ctx)
    try {
      return {
        path,
        imports: q.imports(path, flags.repo).map(imp),
        importers: q
          .importers({ path }, 200)
          .filter((i) => !flags.repo || i.repo === flags.repo)
          .map(imp),
        defines: q.definedIn(path, flags.repo).map(sym),
      }
    } finally {
      q.close()
    }
  },
  text: (o) =>
    [
      `${o.path}\n`,
      `\nimports (${o.imports.length})\n`,
      ...o.imports.map(
        (i) => `  ${i.specifier}  ${i.targetPath ?? i.targetPackage ?? i.resolution}\n`,
      ),
      `\nimported by (${o.importers.length})\n`,
      ...o.importers.map((i) => `  ${loc(i)}\n`),
      ...(o.defines.length
        ? [`\ndefines (${o.defines.length})\n`, ...o.defines.map((s) => `  ${symText(s)}`)]
        : []),
    ].join(''),
})

/** @experimental */
export const app = defineApp({
  name: 'dossier',
  version: VERSION,
  summary: 'ask a repository about its code: imports, importers, text, symbols, calls',
  globals: GLOBALS,
  commands: {
    index,
    repos,
    brief,
    imports,
    importers,
    search,
    symbol,
    def,
    refs,
    callers: callCommand('callers'),
    callees: callCommand('callees'),
    mcp: mcpCommand({ globals: GLOBALS }),
    'serve-api': httpApiCommand({ globals: GLOBALS }),
  },
})
