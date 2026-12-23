/**
 * Imports of TypeScript and JavaScript modules, and of the script blocks of Vue, Svelte
 * and Astro components, resolved the way the project's own compiler would.
 *
 * Specifiers are found by the TypeScript scanner (`preProcessFile`: no parse, no type
 * check). Each is resolved with the compiler options of the nearest `tsconfig.json` or
 * `jsconfig.json`, so path aliases and workspace packages behave as they do in the
 * project. A workspace package resolves through its `node_modules` link to a file in the
 * repository: that import has both a target file and a package name. A specifier that
 * resolves outside the repository, or not at all, keeps its package name.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import type { ImportRow } from '../store.ts'

/**
 * Languages this extractor reads, as `@osdlc/code-classify` names them.
 *
 * @experimental
 */
export const TS_LANGUAGES = new Set(['TypeScript', 'JavaScript', 'JSX', 'Vue', 'Svelte', 'Astro'])

/** A block of script inside a file, with the line it starts on (0-based offset). */
export interface ScriptBlock {
  text: string
  lineOffset: number
}

const SCRIPT_TAG = /<script\b[^>]*>([\s\S]*?)<\/script>/gi

/**
 * The script blocks of a component file, or the whole file for a plain module.
 *
 * @experimental
 */
export function scriptsOf(path: string, text: string): ScriptBlock[] {
  const lower = path.toLowerCase()
  const component = lower.endsWith('.vue') || lower.endsWith('.svelte') || lower.endsWith('.astro')
  if (!component) return [{ text, lineOffset: 0 }]
  const out: ScriptBlock[] = []
  const lineAt = (i: number) => {
    let n = 0
    for (let p = text.indexOf('\n'); p !== -1 && p < i; p = text.indexOf('\n', p + 1)) n++
    return n
  }
  // Astro's component script is a frontmatter fence at the top.
  if (lower.endsWith('.astro')) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    if (m) out.push({ text: m[1]!, lineOffset: 1 })
  }
  for (const m of text.matchAll(SCRIPT_TAG)) {
    const start = m.index + m[0].indexOf('>') + 1
    out.push({ text: m[1]!, lineOffset: lineAt(start) })
  }
  return out
}

/**
 * The specifiers in one script, with their kind and 1-based line.
 *
 * @experimental
 */
export function findImports(
  block: ScriptBlock,
): { specifier: string; kind: ImportRow['kind']; line: number }[] {
  const info = ts.preProcessFile(block.text, true, true)
  const starts = lineStarts(block.text)
  return info.importedFiles.map((f) => {
    const before = block.text.slice(Math.max(0, f.pos - 400), f.pos)
    let kind: ImportRow['kind']
    if (/\bimport\s*\(\s*['"`]?$/.test(before)) kind = 'dynamic'
    else if (/\brequire\s*\(\s*['"`]?$/.test(before)) kind = 'require'
    else {
      const stmt = /\b(import|export)\b(?![\s\S]*\b(?:import|export)\b)[\s\S]*$/.exec(before)
      const text = stmt?.[0] ?? ''
      kind = /^(?:import|export)\s+type\b/.test(text)
        ? 'type'
        : stmt?.[1] === 'export'
          ? 'export'
          : 'import'
    }
    return { specifier: f.fileName, kind, line: lineOf(starts, f.pos) + block.lineOffset + 1 }
  })
}

function lineStarts(text: string): number[] {
  const out = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) out.push(i + 1)
  return out
}

function lineOf(starts: number[], pos: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}

const BUILTINS = new Set(builtinModules)
const EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.d.ts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.astro',
  '.json',
]

/**
 * The package a bare specifier names: `@scope/name` or `name`; undefined for an alias.
 *
 * @experimental
 */
export function packageOfSpecifier(spec: string): string | undefined {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('#')) return undefined
  if (spec.startsWith('~') || spec.startsWith('$') || spec.startsWith('@/')) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec)) return undefined // `node:fs`, `virtual:x`, URLs
  const parts = spec.split('/')
  if (spec.startsWith('@'))
    return parts.length >= 2 && parts[1] ? `${parts[0]}/${parts[1]}` : undefined
  return parts[0] || undefined
}

/**
 * Resolves specifiers for files under one repository root. Compiler options come from
 * each file's nearest config file and are cached with a resolution cache per config.
 *
 * @experimental
 */
export class ImportResolver {
  private readonly root: string
  private readonly realRoot: string
  private readonly configs = new Map<
    string,
    { options: ts.CompilerOptions; cache: ts.ModuleResolutionCache } | null
  >()
  private readonly nearest = new Map<string, string | null>()

  constructor(root: string) {
    this.root = resolve(root)
    this.realRoot = realpathSync(this.root)
  }

  resolve(fromPath: string, written: string): Omit<ImportRow, 'kind' | 'line' | 'specifier'> {
    if (BUILTINS.has(written) || /^(node|bun):/.test(written))
      return { resolution: 'builtin', targetPackage: written.replace(/^(node|bun):/, '') }
    if (VIRTUAL.test(written)) return { resolution: 'virtual' }
    // A bundler query (`./x.css?raw`, `./w.ts?worker`) names the same file.
    const specifier = written.replace(/\?[^/]*$/, '')
    const abs = join(this.root, fromPath)
    const pkg = packageOfSpecifier(specifier)
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const hit = this.probe(
        specifier.startsWith('/') ? join(this.root, specifier) : join(dirname(abs), specifier),
      )
      return hit ? { resolution: 'file', targetPath: hit } : { resolution: 'unresolved' }
    }
    const resolved = this.viaCompiler(abs, specifier) ?? this.viaNuxt(dirname(abs), specifier)
    if (resolved) {
      const inRepo = this.repoPath(resolved)
      if (inRepo && !inRepo.includes('/node_modules/'))
        return { resolution: 'file', targetPath: inRepo, ...(pkg ? { targetPackage: pkg } : {}) }
    }
    if (pkg) return { resolution: 'package', targetPackage: pkg }
    return { resolution: 'unresolved' }
  }

  /** A file as the repo sees it, following links (a workspace package in node_modules). */
  private repoPath(file: string): string | undefined {
    let real: string
    try {
      real = realpathSync(file)
    } catch {
      return undefined
    }
    const rel = relative(this.realRoot, real)
    if (rel.startsWith('..') || rel === '') return undefined
    return rel.split(sep).join('/')
  }

  /** `./x`, `./x.js` written for `./x.ts`, `./dir` with an index, as the bundlers do. */
  private probe(base: string): string | undefined {
    const tries = [base]
    const js = /\.(m|c)?jsx?$/.exec(base)
    if (js) {
      const stem = base.slice(0, -js[0].length)
      tries.push(...['.ts', '.tsx', '.mts', '.cts'].map((e) => stem + e))
    }
    tries.push(...EXTENSIONS.map((e) => base + e))
    tries.push(...EXTENSIONS.map((e) => join(base, `index${e}`)))
    for (const t of tries) {
      if (!existsSync(t)) continue
      try {
        if (!statSync(t).isFile()) continue
      } catch {
        continue
      }
      return this.repoPath(t)
    }
    return undefined
  }

  private viaCompiler(file: string, specifier: string): string | undefined {
    const cfg = this.configFor(dirname(file))
    const options = cfg?.options ?? DEFAULT_OPTIONS
    const r = ts.resolveModuleName(specifier, file, options, ts.sys, cfg?.cache)
    const name = r.resolvedModule?.resolvedFileName
    if (name) return name
    // A `.vue` or other non-TS target behind an alias: let the compiler map the path,
    // then probe for the file ourselves.
    for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
      const star = pattern.indexOf('*')
      const prefix = star === -1 ? pattern : pattern.slice(0, star)
      if (star === -1 ? specifier !== pattern : !specifier.startsWith(prefix)) continue
      const rest = star === -1 ? '' : specifier.slice(prefix.length)
      for (const t of targets) {
        const base = resolve(options.pathsBasePath as string, t.replace('*', rest))
        const hit = this.probe(base)
        if (hit) return join(this.realRoot, hit)
      }
    }
    return undefined
  }

  /**
   * Nuxt's aliases, for a Nuxt app whose generated `.nuxt/tsconfig.json` is absent: `~`
   * and `@` are the source directory (`app/` when there is one), `~~` and `@@` the root,
   * `#shared` and `#layers/<name>` the Nuxt 4 directories, and each `alias` entry the
   * config spells as a literal path. Tried from the nearest config outward, so a layer's
   * own aliases win and `#layers` reaches the app that holds the layers.
   */
  private viaNuxt(dir: string, specifier: string): string | undefined {
    if (!/^(~|@|#)/.test(specifier)) return undefined
    for (const app of this.nuxtApps(dir)) {
      const src = existsSync(join(app.root, 'app')) ? join(app.root, 'app') : app.root
      const table: [string, string][] = [
        ...app.aliases,
        ['~~', app.root],
        ['@@', app.root],
        ['~', src],
        ['@', src],
        ['#shared', join(app.root, 'shared')],
        ['#layers', join(app.root, 'layers')],
      ]
      for (const [alias, target] of table) {
        if (specifier !== alias && !specifier.startsWith(`${alias}/`)) continue
        const hit = this.probe(join(target, specifier.slice(alias.length)))
        if (hit) return join(this.realRoot, hit)
      }
    }
    return undefined
  }

  private readonly nuxt = new Map<string, NuxtApp[]>()

  private nuxtApps(dir: string): NuxtApp[] {
    const known = this.nuxt.get(dir)
    if (known) return known
    const inside = dir !== this.root && (dir + sep).startsWith(this.root + sep)
    const outer = inside ? this.nuxtApps(dirname(dir)) : []
    const config = ['nuxt.config.ts', 'nuxt.config.js', 'nuxt.config.mjs']
      .map((n) => join(dir, n))
      .find((p) => existsSync(p))
    const apps = config ? [{ root: dir, aliases: nuxtAliases(config, dir) }, ...outer] : outer
    this.nuxt.set(dir, apps)
    return apps
  }

  private configFor(
    dir: string,
  ): { options: ts.CompilerOptions; cache: ts.ModuleResolutionCache } | null {
    const path = this.findConfig(dir)
    if (!path) return null
    let cfg = this.configs.get(path)
    if (cfg !== undefined) return cfg
    try {
      const read = ts.readConfigFile(path, ts.sys.readFile)
      const parsed = ts.parseJsonConfigFileContent(
        read.config ?? {},
        ts.sys,
        dirname(path),
        undefined,
        path,
      )
      const options: ts.CompilerOptions = { ...parsed.options }
      if (
        options.moduleResolution === undefined ||
        options.moduleResolution === ts.ModuleResolutionKind.Classic
      )
        options.moduleResolution = ts.ModuleResolutionKind.Bundler
      if (options.moduleResolution === ts.ModuleResolutionKind.Bundler)
        options.module ??= ts.ModuleKind.ESNext
      options.allowJs = true
      options.pathsBasePath ??= dirname(path)
      cfg = {
        options,
        cache: ts.createModuleResolutionCache(dirname(path), (s) => s, options),
      }
    } catch {
      cfg = null
    }
    this.configs.set(path, cfg)
    return cfg
  }

  private findConfig(dir: string): string | null {
    const known = this.nearest.get(dir)
    if (known !== undefined) return known
    let found: string | null = null
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const p = join(dir, name)
      if (existsSync(p)) {
        found = p
        break
      }
    }
    // Up to the repository root, never past it.
    if (!found && dir !== this.root && (dir + sep).startsWith(this.root + sep))
      found = this.findConfig(dirname(dir))
    this.nearest.set(dir, found)
    return found
  }
}

interface NuxtApp {
  root: string
  aliases: [string, string][]
}

/** `'#x': './types'` and `'#x': join(currentDir, 'types')` entries of a Nuxt config. */
function nuxtAliases(config: string, root: string): [string, string][] {
  let text: string
  try {
    text = readFileSync(config, 'utf8')
  } catch {
    return []
  }
  const out: [string, string][] = []
  const entry = /['"]([#~@][\w@/.-]*)['"]\s*:\s*(?:(?:join|resolve)\([^,]+,\s*)?['"]([^'"]+)['"]/g
  for (const m of text.matchAll(entry)) out.push([m[1]!, resolve(root, m[2]!)])
  return out
}

/** Modules a framework provides at build time: no file stands behind them. */
const VIRTUAL =
  /^(astro:|virtual:|#(app|imports|components|build|internal|vue-router|head|nitro)\b|~icons\/|\$app\/|\$env\/)/

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext,
  allowJs: true,
  resolveJsonModule: true,
}

/**
 * Every import of one file, resolved.
 *
 * @experimental
 */
export function importsOf(resolver: ImportResolver, path: string, text: string): ImportRow[] {
  const out: ImportRow[] = []
  for (const block of scriptsOf(path, text))
    for (const f of findImports(block)) out.push({ ...f, ...resolver.resolve(path, f.specifier) })
  return out
}
