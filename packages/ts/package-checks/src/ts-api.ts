/**
 * Checks that a pull request that breaks the public API of a TypeScript
 * package on npm also has a changeset that says so.
 *
 *   package-checks ts-api [<package dir> ...]
 *
 * For each package named, or every package in `tsDir` when none is:
 *
 * - A private package, and one with no release on npm (none, or only a
 *   pre-release such as the `0.0.1-stage` placeholder), is skipped.
 * - The baseline is the highest release on npm. A breaking change needs a
 *   major bump from 1.0, and a minor bump before it.
 * - The package passes without a check when its package.json version is
 *   already that bump over the baseline (0.11.0 over 0.10.3, as in the
 *   Version Packages pull request), or when a changeset in `.changeset/`
 *   gives it that bump and has a `**Breaking:**` line.
 * - Otherwise the baseline's tarball is downloaded and the type declarations
 *   of each entry point are compared with the built package's, so build
 *   first. A breaking change fails the run, and the message lists each one.
 *
 * A breaking change here is one of: an entry point or an export removed, an
 * export that is no longer a value or no longer a type, a property, method or
 * enum member removed, an optional property made required, a function or
 * method that needs more arguments or takes fewer, a public member made
 * private or protected, and a new required property on an interface or type
 * alias that a function, constructor or method takes as a parameter. It does
 * not compare the types themselves, so a narrowed parameter, return or union
 * type passes, and it does not see an entry point that only a `*` pattern of
 * `exports` covers. Reviewers still check.
 *
 * Prints a table of every package (also to GITHUB_STEP_SUMMARY when set).
 */
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import semver from 'semver'
import ts from 'typescript'

import { packageDirs } from './check-ts.ts'
import { OSDLC, type PackageChecksConfig } from './config.ts'
import { capture, RunFailed } from './run.ts'
import { entryPoints, type ProbedPackage } from './shape-ts.ts'

const OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
}

const DECLARATION = /\.d\.[mc]?ts$/
const DECLARATION_PATH = /\.d\.[mc]?ts\b/

/**
 * The declaration file each entry point of the package in `dir` resolves to,
 * keyed by its specifier (`@acme/lib`, `@acme/lib/plugin`). An entry point
 * without types, such as a stylesheet, is left out, and so is one that only a
 * `*` pattern of `exports` covers, unless `also` names its specifier.
 */
export function typeEntries(dir: string, also: Iterable<string> = []): Map<string, string> {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as ProbedPackage & {
    types?: string
    typings?: string
  }
  const entries = new Map<string, string>()
  if (pkg.exports === undefined) {
    const types = pkg.types ?? pkg.typings ?? pkg.main?.replace(/\.[mc]?js$/, '.d.ts')
    if (types !== undefined && DECLARATION.test(types) && existsSync(join(dir, types)))
      entries.set(pkg.name, join(dir, types))
    return entries
  }
  // A file inside the package resolves the package's own name through its
  // `exports`, with the conditions an ESM consumer uses.
  const from = join(dir, '__entry__.mts')
  for (const spec of new Set([...entryPoints(pkg), ...also])) {
    const file = ts.resolveModuleName(spec, from, OPTIONS, ts.sys).resolvedModule?.resolvedFileName
    if (file !== undefined && DECLARATION.test(file)) entries.set(spec, file)
  }
  return entries
}

/** One side of the comparison: a program over a package's entry points. */
interface Api {
  checker: ts.TypeChecker
  entries: Map<string, ts.Symbol>
}

/**
 * Loads the package in `dir`. With `depsFrom`, an import its declarations
 * cannot resolve from `dir` resolves from `depsFrom` instead, so a baseline
 * unpacked in a temporary folder finds its dependencies in the workspace.
 * `also` is more entry points to load, for those a `*` pattern covers.
 */
function loadApi(dir: string, depsFrom?: string, also: Iterable<string> = []): Api {
  const files = typeEntries(dir, also)
  const host = ts.createCompilerHost(OPTIONS, true)
  if (depsFrom !== undefined) {
    const fallback = join(depsFrom, '__entry__.mts')
    host.resolveModuleNameLiterals = (literals, containingFile, redirected, options, file) =>
      literals.map((literal) => {
        const mode = ts.getModeForUsageLocation(file, literal, options)
        const here = ts.resolveModuleName(
          literal.text,
          containingFile,
          options,
          host,
          undefined,
          redirected,
          mode,
        )
        if (here.resolvedModule !== undefined || literal.text.startsWith('.')) return here
        return ts.resolveModuleName(
          literal.text,
          fallback,
          options,
          host,
          undefined,
          redirected,
          mode,
        )
      })
  }
  const program = ts.createProgram([...files.values()], OPTIONS, host)
  const checker = program.getTypeChecker()
  const entries = new Map<string, ts.Symbol>()
  for (const [spec, file] of files) {
    const source = program.getSourceFile(file)
    const symbol = source && checker.getSymbolAtLocation(source)
    if (symbol !== undefined) entries.set(spec, symbol)
  }
  return { checker, entries }
}

const resolve = (checker: ts.TypeChecker, s: ts.Symbol): ts.Symbol =>
  s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s

const has = (d: ts.Declaration, flags: ts.ModifierFlags): boolean =>
  (ts.getCombinedModifierFlags(d) & flags) !== 0

const isPrivate = (d: ts.Declaration): boolean => has(d, ts.ModifierFlags.Private)

const isPublic = (s: ts.Symbol): boolean =>
  !(s.declarations ?? []).some((d) => has(d, ts.ModifierFlags.NonPublicAccessibilityModifier))

/** A member a consumer cannot reach: private, `#private`, or keyed by a symbol. */
function hidden(s: ts.Symbol): boolean {
  if (s.name.startsWith('#') || s.name.startsWith('__@')) return true
  return (s.declarations ?? []).some(isPrivate)
}

const optional = (s: ts.Symbol): boolean => (s.flags & ts.SymbolFlags.Optional) !== 0

/** How many arguments a signature takes: at least `min`, at most `max`. */
interface Arity {
  min: number
  max: number
}

function arity(checker: ts.TypeChecker, sig: ts.Signature): Arity {
  const params = sig.getParameters()
  let min = params.length
  let max = params.length
  params.forEach((p, i) => {
    const d = p.valueDeclaration
    if (d === undefined || !ts.isParameter(d)) return
    if (d.dotDotDotToken !== undefined) max = Infinity
    if (i < min && (d.dotDotDotToken !== undefined || checker.isOptionalParameter(d))) min = i
  })
  return { min, max }
}

const args = (n: number): string => (n === 1 ? '1 argument' : `${n} arguments`)

/** Built-in types whose argument may gain a required property without breaking a caller. */
const LOOSENING = new Set(['Partial', 'Omit', 'Pick'])

/** The value a CommonJS module assigns to `export =`, or undefined. */
const exportEquals = (module: ts.Symbol): ts.Symbol | undefined =>
  module.exports?.get(ts.InternalSymbolName.ExportEquals)

/** The signatures in an object type: its methods, its function properties and its own. */
const memberSignatures = (members: ts.NodeArray<ts.TypeElement>): ts.SignatureDeclaration[] =>
  members.flatMap((m): ts.SignatureDeclaration[] => {
    if (ts.isMethodSignature(m) || ts.isCallSignatureDeclaration(m)) return [m]
    return ts.isPropertySignature(m) && m.type !== undefined && ts.isFunctionTypeNode(m.type)
      ? [m.type]
      : []
  })

/** The signatures a function type or an object type literal holds. */
const typeSignatures = (type: ts.TypeNode): ts.SignatureDeclaration[] =>
  ts.isFunctionTypeNode(type)
    ? [type]
    : ts.isTypeLiteralNode(type)
      ? memberSignatures(type.members)
      : []

/**
 * The types an exported function, constructor or method takes as a
 * parameter, and the types of their properties in turn. A caller builds
 * these, so a new required property breaks it. A callback's parameters are
 * the library's output, so they are not followed, and neither are the
 * methods of an interface that is itself such a type, unless the library also
 * hands it out: the caller implements those. `Partial`, `Omit` and `Pick` are not followed either, since the
 * property that is new may be one they leave out.
 */
function inputTypes(checker: ts.TypeChecker, modules: Iterable<ts.Symbol>): Set<ts.Symbol> {
  /** Calls `each` with every type `node` names, outside the callbacks in it. */
  const named = (node: ts.Node, each: (s: ts.Symbol) => void): void => {
    if (ts.isFunctionTypeNode(node) || ts.isMethodSignature(node)) return
    // An `extends` clause names its type as an expression.
    const name = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isExpressionWithTypeArguments(node)
        ? node.expression
        : undefined
    if (name !== undefined) {
      if (ts.isIdentifier(name) && LOOSENING.has(name.text)) return
      const s = checker.getSymbolAtLocation(name)
      if (s !== undefined) each(resolve(checker, s))
    }
    ts.forEachChild(node, (child) => named(child, each))
  }
  /** What a type holds: an alias's own type, or what an interface extends and the types of its properties. */
  const holds = (s: ts.Symbol): ts.TypeNode[] =>
    (s.declarations ?? []).flatMap((d) => {
      if (ts.isTypeAliasDeclaration(d)) return [d.type]
      if (!ts.isInterfaceDeclaration(d)) return []
      return [
        ...(d.heritageClauses ?? []).flatMap((clause) => [...clause.types]),
        ...d.members.flatMap((m) =>
          ts.isPropertySignature(m) && m.type !== undefined ? [m.type] : [],
        ),
      ]
    })
  /** Adds the types `node` names to `to`, and those their properties hold in turn. */
  const reach = (node: ts.Node, to: Set<ts.Symbol>): void =>
    named(node, (s) => {
      if (to.has(s)) return
      to.add(s)
      for (const type of holds(s)) reach(type, to)
    })
  const params = (decl: ts.SignatureDeclaration, to: Set<ts.Symbol>): void => {
    for (const p of decl.parameters) if (p.type !== undefined) reach(p.type, to)
  }
  /** The signatures an interface or type alias gives its methods, function properties and itself. */
  const methods = (s: ts.Symbol): ts.SignatureDeclaration[] =>
    (s.declarations ?? []).flatMap((d) =>
      ts.isInterfaceDeclaration(d)
        ? memberSignatures(d.members)
        : ts.isTypeAliasDeclaration(d)
          ? typeSignatures(d.type)
          : [],
    )

  const inputs = new Set<ts.Symbol>()
  /** Types the library hands out: what an exported function, method or variable gives. */
  const handedOut = new Set<ts.Symbol>()
  const called = (decl: ts.SignatureDeclaration): void => {
    params(decl, inputs)
    if (decl.type === undefined) return
    // What a function must be given and returns, such as a config, is still the
    // caller's. A type only an optional argument names can come from the library.
    const given = new Set<ts.Symbol>()
    for (const p of decl.parameters)
      if (p.type !== undefined && !p.questionToken && !p.dotDotDotToken)
        named(p.type, (s) => given.add(s))
    named(decl.type, (s) => given.has(s) || handedOut.add(s))
  }
  const seen = new Set<ts.Symbol>()
  const types: ts.Symbol[] = []
  const walk = (module: ts.Symbol): void => {
    if (seen.has(module)) return
    seen.add(module)
    const assigned = exportEquals(module)
    for (const e of [...checker.getExportsOfModule(module), ...(assigned ? [assigned] : [])]) {
      const s = resolve(checker, e)
      if (s.flags & ts.SymbolFlags.Module) walk(s)
      if (s.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) types.push(s)
      for (const d of s.declarations ?? []) {
        if (ts.isFunctionDeclaration(d)) called(d)
        else if (ts.isClassDeclaration(d)) {
          for (const m of d.members)
            if ((ts.isConstructorDeclaration(m) || ts.isMethodDeclaration(m)) && !isPrivate(m))
              called(m)
            else if (
              (ts.isPropertyDeclaration(m) || ts.isGetAccessorDeclaration(m)) &&
              m.type !== undefined &&
              !isPrivate(m)
            )
              named(m.type, (t) => handedOut.add(t))
        } else if (ts.isVariableDeclaration(d) && d.type !== undefined) {
          typeSignatures(d.type).forEach(called)
          named(d.type, (t) => handedOut.add(t))
        }
      }
    }
  }
  for (const m of modules) walk(m)

  // An exported type no signature takes is the library's too. Another type's
  // methods count here, so a listener that only one of those takes is the
  // caller's. A type's own do not: `equals(other: T)` says nothing about T.
  const taken = new Set(inputs)
  for (const s of types) {
    const own = new Set<ts.Symbol>()
    for (const m of methods(s)) params(m, own)
    for (const t of own) if (t !== s) taken.add(t)
  }
  for (const s of types) if (!taken.has(s)) handedOut.add(s)
  // The caller calls the methods of these types. A Set visits what `called`
  // adds to it while it is iterated.
  // What the exported functions take, before the methods below add to it, so
  // that the order of the declarations does not matter.
  const passed = new Set(inputs)
  for (const s of handedOut) {
    methods(s).forEach(called)
    // The caller fills in the properties of a type it also passes in.
    if (!passed.has(s)) for (const type of holds(s)) named(type, (t) => handedOut.add(t))
  }
  return inputs
}

/** Compares two loaded APIs and collects the breaking changes. */
class Comparison {
  /** A set, since a member of a merged function and namespace is reached twice. */
  private readonly problems = new Set<string>()
  private readonly seen = new Map<ts.Symbol, Set<ts.Symbol>>()
  private readonly inputs: Set<ts.Symbol>
  private entry = ''

  constructor(
    private readonly old: Api,
    private readonly now: Api,
  ) {
    this.inputs = inputTypes(old.checker, old.entries.values())
  }

  run(): string[] {
    for (const [spec, o] of this.old.entries) {
      const n = this.now.entries.get(spec)
      this.entry = spec
      if (n === undefined) this.problems.add(`${spec}: the entry point is removed`)
      else this.module('', o, n)
    }
    return [...this.problems]
  }

  private report(path: string, what: string): void {
    this.problems.add(`${this.entry}: ${path} ${what}`)
  }

  private module(where: string, o: ts.Symbol, n: ts.Symbol): void {
    const was = exportEquals(o)
    const is = exportEquals(n)
    if (was !== undefined && is === undefined) this.report('export =', 'is removed')
    else if (was !== undefined && is !== undefined)
      this.symbol('export =', resolve(this.old.checker, was), resolve(this.now.checker, is))
    const now = new Map(this.now.checker.getExportsOfModule(n).map((s) => [s.name, s]))
    for (const e of this.old.checker.getExportsOfModule(o)) {
      const path = where === '' ? e.name : `${where}.${e.name}`
      const m = now.get(e.name)
      if (m === undefined) this.report(path, 'is removed')
      else this.symbol(path, resolve(this.old.checker, e), resolve(this.now.checker, m))
    }
  }

  private symbol(path: string, o: ts.Symbol, n: ts.Symbol): void {
    // An import one side cannot resolve has no declarations: nothing to compare.
    if (!o.declarations?.length || !n.declarations?.length) return
    // Compared once a pair: one old symbol exported under two names can now be two.
    const against = this.seen.get(o) ?? new Set()
    if (against.has(n)) return
    this.seen.set(o, against.add(n))
    const F = ts.SymbolFlags
    if (o.flags & F.Value && !(n.flags & F.Value)) this.report(path, 'is no longer a value')
    if (o.flags & F.Type && !(n.flags & F.Type)) this.report(path, 'is no longer a type')
    if (o.flags & F.Module && n.flags & F.Module) this.module(path, o, n)
    if (o.flags & F.Enum && n.flags & F.Enum) {
      for (const k of o.exports?.keys() ?? []) {
        if (!n.exports?.has(k))
          this.report(`${path}.${ts.unescapeLeadingUnderscores(k)}`, 'is removed')
      }
      return
    }
    if (
      o.flags & (F.Function | F.Variable | F.Class) &&
      n.flags & (F.Function | F.Variable | F.Class)
    )
      this.value(path, o, n)
    if (
      o.flags & (F.Interface | F.Class | F.TypeAlias) &&
      n.flags & (F.Interface | F.Class | F.TypeAlias)
    )
      this.type(path, o, n)
  }

  /** A function, variable or class constructor: how it is called, and its properties. */
  private value(path: string, o: ts.Symbol, n: ts.Symbol): void {
    const ot = this.old.checker.getTypeOfSymbol(o)
    const nt = this.now.checker.getTypeOfSymbol(n)
    this.signatures(path, ot.getCallSignatures(), nt.getCallSignatures())
    this.signatures(`new ${path}`, ot.getConstructSignatures(), nt.getConstructSignatures())
    this.members(path, ot, nt, false)
  }

  /** An interface, class instance or type alias of an object type, or of a union of them. */
  private type(path: string, o: ts.Symbol, n: ts.Symbol): void {
    const ot = this.old.checker.getDeclaredTypeOfSymbol(o)
    const nt = this.now.checker.getDeclaredTypeOfSymbol(n)
    const objectish = (t: ts.Type): boolean =>
      t.isUnion()
        ? t.types.every(objectish)
        : (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0
    if (!objectish(ot) || !objectish(nt)) return
    this.signatures(path, ot.getCallSignatures(), nt.getCallSignatures())
    const input =
      this.inputs.has(o) && (o.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) !== 0
    this.members(path, ot, nt, true, input)
  }

  private members(path: string, ot: ts.Type, nt: ts.Type, isType: boolean, input = false): void {
    for (const p of this.old.checker.getPropertiesOfType(ot)) {
      if (hidden(p) || p.name === 'prototype') continue
      const at = `${path}.${p.name}`
      const q = this.now.checker.getPropertyOfType(nt, p.name)
      if (q === undefined) {
        // A union has only the properties all its members have, and a caller
        // may still pass the member that has this one.
        if (!input || !nt.isUnion() || !nt.types.some((t) => t.getProperty(p.name)))
          this.report(at, 'is removed')
        continue
      }
      if (hidden(q) || (isPublic(p) && !isPublic(q))) {
        this.report(at, `is now ${hidden(q) ? 'private' : 'protected'}`)
        continue
      }
      if (isType && optional(p) && !optional(q)) this.report(at, 'is now required')
      this.signatures(at, this.callable(this.old.checker, p), this.callable(this.now.checker, q))
    }
    if (!input) return
    for (const q of this.now.checker.getPropertiesOfType(nt)) {
      if (hidden(q) || optional(q) || this.old.checker.getPropertyOfType(ot, q.name) !== undefined)
        continue
      this.report(`${path}.${q.name}`, 'is new and required')
    }
    if (nt.isUnion() && !ot.isUnion()) this.fitsOne(path, ot, nt.types)
  }

  /**
   * An input that became a union: what a caller passed before must fit one of
   * its members. When it fits none, reports what the closest one needs.
   */
  private fitsOne(path: string, ot: ts.Type, members: ts.Type[]): void {
    const needs = members.map((t) =>
      this.now.checker.getPropertiesOfType(t).flatMap((q) => {
        if (hidden(q) || optional(q)) return []
        const p = this.old.checker.getPropertyOfType(ot, q.name)
        if (p !== undefined && !optional(p)) return []
        return [{ name: q.name, what: p === undefined ? 'is new and required' : 'is now required' }]
      }),
    )
    const closest = needs.reduce((a, b) => (b.length < a.length ? b : a))
    for (const { name, what } of closest) this.report(`${path}.${name}`, what)
  }

  /** A member's call signatures; an optional method's type also holds `undefined`. */
  private callable(checker: ts.TypeChecker, member: ts.Symbol): readonly ts.Signature[] {
    return checker.getNonNullableType(checker.getTypeOfSymbol(member)).getCallSignatures()
  }

  /** Every way the old signatures could be called must still be accepted. */
  private signatures(path: string, os: readonly ts.Signature[], ns: readonly ts.Signature[]): void {
    if (os.length === 0) return
    if (ns.length === 0) {
      this.report(
        path,
        path.startsWith('new ') ? 'can no longer be constructed' : 'can no longer be called',
      )
      return
    }
    const now = ns.map((s) => arity(this.now.checker, s))
    for (const s of os) {
      const was = arity(this.old.checker, s)
      if (now.some((a) => a.min <= was.min && a.max >= was.max)) continue
      const first = now[0]!
      if (first.min > was.min) this.report(`${path}()`, `needs ${args(first.min)}, was ${was.min}`)
      else
        this.report(
          `${path}()`,
          `takes at most ${args(first.max)}, was ${was.max === Infinity ? 'any number' : was.max}`,
        )
    }
  }
}

/**
 * The breaking changes from the package in `oldDir` to the one in `newDir`,
 * one line each, or none. Both folders hold a package.json and the built
 * declarations its `exports` name. The old side's imports that it cannot
 * resolve resolve from `newDir`, which is where its dependencies are installed.
 */
export function apiBreaks(oldDir: string, newDir: string): string[] {
  const old = loadApi(oldDir, newDir)
  return new Comparison(old, loadApi(newDir, undefined, old.entries.keys())).run()
}

/** A changeset bump. */
export type Bump = 'none' | 'patch' | 'minor' | 'major'

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 }

/** One file in `.changeset/`: the bump it gives each package, and its summary. */
export interface Changeset {
  file: string
  releases: Record<string, Bump>
  summary: string
}

/** A changeset's front matter and summary, or null when it has none. */
export function parseChangeset(file: string, text: string): Changeset | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (m === null) return null
  const releases: Record<string, Bump> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    const r = /^\s*(["']?)([^"':\s]+)\1\s*:\s*(none|patch|minor|major)\s*$/.exec(line)
    if (r !== null) releases[r[2]!] = r[3] as Bump
  }
  return { file, releases, summary: m[2]!.trim() }
}

/** The pending changesets in `<root>/.changeset/`. */
export function readChangesets(root: string): Changeset[] {
  const dir = join(root, '.changeset')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((f) => parseChangeset(f, readFileSync(join(dir, f), 'utf8')))
    .filter((c): c is Changeset => c !== null)
}

/** A summary line that starts with `**Breaking:**`, before or after its group, as a paragraph or a list item. */
const BREAKING =
  /^\s*(?:[-*]\s+)?(?:(?:Added|Changed|Deprecated|Removed|Fixed|Security):\s+)?\*\*Breaking:\*\*/m

/** The bump a breaking change to a package at `baseline` needs: major from 1.0, minor before. */
export const breakingBump = (baseline: string): 'major' | 'minor' =>
  semver.major(baseline) >= 1 ? 'major' : 'minor'

/** The first version a breaking change to `baseline` may take. */
export function breakingVersion(baseline: string): string {
  const v = semver.parse(baseline)!
  return v.major >= 1 ? `${v.major + 1}.0.0` : `0.${v.minor + 1}.0`
}

/** The highest release in `versions`, without pre-releases, or null. */
export function latestRelease(versions: string[]): string | null {
  const released = versions.filter((v) => semver.valid(v) !== null && semver.prerelease(v) === null)
  return released.length === 0 ? null : semver.rsort(released)[0]!
}

/**
 * Whether package `name`, at `version`, already declares a breaking change
 * over `baseline`: by its version, or by a changeset with the breaking bump
 * and a `**Breaking:**` line.
 */
export function declaresBreak(
  name: string,
  version: string | undefined,
  baseline: string,
  changesets: Changeset[],
): 'version' | 'changeset' | null {
  const local = semver.coerce(version ?? '')
  if (local !== null && semver.gte(local, breakingVersion(baseline))) return 'version'
  const need = RANK[breakingBump(baseline)]
  const found = changesets.some((c) => {
    const bump = c.releases[name]
    return bump !== undefined && RANK[bump] >= need && BREAKING.test(c.summary)
  })
  return found ? 'changeset' : null
}

/** Where the published versions come from: npm, or a fake in tests. */
export interface Registry {
  /** The versions of `name` on the registry, or null when it is not there. */
  versions(name: string): string[] | null
  /** Downloads and unpacks `name@version` in `dest`, and returns its package folder. */
  unpack(name: string, version: string, dest: string): string
}

/** The npm registry, through `npm view` and `npm pack`, run in `cwd`. */
export function npmRegistry(cwd: string): Registry {
  return {
    versions(name) {
      let out: string
      try {
        out = capture('npm', ['view', name, 'versions', '--json'], cwd)
      } catch (e) {
        if (e instanceof RunFailed && /\bE404\b/.test(e.message)) return null
        throw e
      }
      const v = JSON.parse(out) as string | string[]
      return Array.isArray(v) ? v : [v]
    },
    unpack(name, version, dest) {
      // `dest` is a new, empty folder, so the one tarball in it is this one.
      // npm's --json output changed shape between versions, so it is not read.
      capture(
        'npm',
        ['pack', `${name}@${version}`, '--loglevel', 'error', '--pack-destination', dest],
        cwd,
      )
      const tarball = readdirSync(dest).find((f) => f.endsWith('.tgz'))
      if (tarball === undefined) throw new Error(`npm pack ${name}@${version} wrote no tarball`)
      // Only a relative name: GNU tar reads `C:\\…` as a remote host.
      capture('tar', ['-xzf', tarball], dest)
      return join(dest, 'package')
    },
  }
}

/** One package's line in the report. */
export interface TsApiRow {
  name: string
  version: string
  baseline: string
  result: string
}

/** What {@link tsApiCheck} found: a row per package, and the problems that fail the run. */
export interface TsApiReport {
  rows: TsApiRow[]
  problems: string[]
}

/** `exports` without its `*` patterns, which name no entry point to compare. */
const explicit = (exports: unknown): unknown =>
  typeof exports === 'object' && exports !== null
    ? Object.fromEntries(Object.entries(exports).filter(([key]) => !key.includes('*')))
    : exports

/**
 * Checks the packages in `dirs` (every package in `tsDir` when empty) under
 * `root` against their latest release on `registry`, and returns the report.
 */
export function tsApiCheck(
  root: string,
  dirs: string[],
  {
    registry = npmRegistry(root),
    settings = OSDLC,
  }: { registry?: Registry; settings?: Pick<PackageChecksConfig, 'tsDir'> } = {},
): TsApiReport {
  const changesets = readChangesets(root)
  const rows: TsApiRow[] = []
  const problems: string[] = []
  for (const dir of packageDirs(root, dirs, settings).picked) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string
      version?: string
      private?: boolean
      exports?: unknown
      types?: string
    }
    const version = pkg.version ?? '-'
    const row = (baseline: string, result: string) =>
      rows.push({ name: pkg.name, version, baseline, result })
    if (pkg.private === true) {
      row('-', 'skipped: private')
      continue
    }
    const baseline = latestRelease(registry.versions(pkg.name) ?? [])
    if (baseline === null) {
      row('-', 'skipped: not on npm')
      continue
    }
    const declared = declaresBreak(pkg.name, pkg.version, baseline, changesets)
    if (declared !== null) {
      row(baseline, `pass: the ${declared} is already breaking`)
      continue
    }
    if (typeEntries(dir).size === 0) {
      // A package that names declaration files but has none is not built.
      if (DECLARATION_PATH.test(JSON.stringify([explicit(pkg.exports), pkg.types]))) {
        row(baseline, 'error: not built')
        problems.push(`${pkg.name} has no built type declarations; run its build first.`)
      } else row(baseline, 'skipped: no type declarations')
      continue
    }
    const tmp = mkdtempSync(join(tmpdir(), 'package-checks-ts-api-'))
    let breaks: string[]
    try {
      breaks = apiBreaks(registry.unpack(pkg.name, baseline, tmp), dir)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    if (breaks.length === 0) {
      row(baseline, 'pass: no breaking change found')
      continue
    }
    const bump = breakingBump(baseline)
    row(baseline, `fail: breaking, needs a ${bump} changeset`)
    problems.push(
      `${pkg.name} (${relative(root, dir)}) has breaking changes against ${baseline} on npm:\n` +
        breaks.map((b) => `  - ${b}\n`).join('') +
        `Add a changeset that gives ${pkg.name} a ${bump} bump, with a \`**Breaking:**\` line ` +
        `that says what changed and what replaces it.`,
    )
  }
  return { rows, problems }
}

/** The report as a markdown table. */
export function tsApiTable(rows: TsApiRow[]): string {
  return [
    '| package | version | baseline | result |',
    '|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.version} | ${r.baseline} | ${r.result} |`),
  ].join('\n')
}

/**
 * Prints the report, appends it to `$GITHUB_STEP_SUMMARY` when set, writes
 * each problem to stderr (its first line as a GitHub error annotation), and
 * returns the exit code.
 */
export function printTsApiReport({ rows, problems }: TsApiReport): number {
  const table = tsApiTable(rows)
  process.stdout.write(`${table}\n`)
  const summary = process.env['GITHUB_STEP_SUMMARY']
  if (summary) {
    appendFileSync(
      summary,
      `## Breaking changes to TypeScript packages\n\n${table}\n${problems.map((p) => `\n${p}\n`).join('')}`,
    )
  }
  for (const p of problems) {
    const [first, ...rest] = p.split('\n')
    process.stderr.write(`::error::${first}\n${rest.join('\n')}\n`)
  }
  return problems.length > 0 ? 1 : 0
}
