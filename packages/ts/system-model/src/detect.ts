/**
 * `detect`: what a repository contains, read from one file listing.
 *
 *   1. List the files once.
 *   2. Match every ecosystem manifest and every tool marker against the list.
 *   3. Make a package of the root and of each directory with a manifest or a
 *      lockfile. Every other marker belongs to the nearest package above it.
 *   4. Parse each manifest once.
 *   5. Run each tool's `detect` (files only), then each detected tool's
 *      `describe` (which may spawn a process only when execution is allowed).
 *   6. Work out each package's ecosystems and languages.
 *
 * No step runs a repository's own tools unless `allowExec` is set.
 */

import { resolve } from 'node:path'

import {
  boundRunners,
  createContext,
  createContextState,
  DEFAULT_PROBE_TIMEOUT_MS,
  GIT_TIMEOUT_MS,
} from './context.ts'
import type { DetectOptions, ProviderContext } from './contract.ts'
import {
  createLister,
  excludeList,
  matchesExclude,
  normalizeExcludes,
  resolveDiscovery,
  type WalkLimit,
} from './discovery.ts'
import type { CargoFact, ManifestFacts } from './manifests.ts'
import type { Evidence } from './aspect.ts'
import { evidence, type Diagnostic } from './model.ts'
import { compilePattern, dirOf, joinRel } from './pattern.ts'
import { readBounded } from './read.ts'
import { markersOf, rolesOf, type Registry } from './registry.ts'
import type {
  Detected,
  EcosystemDef,
  MalformedManifest,
  Package,
  ProjectProfile,
  ToolDef,
  ToolFact,
} from './tool.ts'
import { defaultRunner, which as whichOnPath } from './which.ts'

interface Hit {
  path: string
  /** The directory the match is relative to. */
  base: string
}

interface Builder {
  dir: string
  manifests: ManifestFacts
  manifestFiles: string[]
  ecosystems: Set<string>
  tools: Map<string, { evidence: Evidence[]; facts: ToolFact[] }>
}

export async function detectProject(
  registry: Registry,
  root: string,
  opts: DetectOptions = {},
): Promise<ProjectProfile> {
  const absRoot = resolve(root)
  const allowExec = opts.allowExec ?? false
  const makeRunner = opts.makeRunner ?? defaultRunner
  const which = opts.which ?? whichOnPath
  const signal = opts.signal ?? new AbortController().signal
  const excludePaths = opts.excludePaths ?? []
  const useBuiltinExcludes = opts.useBuiltinExcludes ?? true

  const git = boundRunners(makeRunner, signal, GIT_TIMEOUT_MS)
  const discovery = await resolveDiscovery(absRoot, opts.discovery ?? 'auto', git('git'))
  const lister = createLister(absRoot, discovery, git('git'), excludePaths, useBuiltinExcludes)
  const state = createContextState(lister)
  const ctx = createContext({
    absRoot,
    allowExec,
    makeRunner: boundRunners(makeRunner, signal, DEFAULT_PROBE_TIMEOUT_MS),
    which,
    signal,
    discovery,
    state,
  })
  const { files: all, index } = await lister.index()
  const listed = new Set(all)
  const excludes = normalizeExcludes(excludeList(excludePaths, useBuiltinExcludes))
  const diagnostics: Diagnostic[] = []
  const limit = lister.limit()
  if (limit !== undefined) diagnostics.push(walkLimitDiagnostic(limit))

  const hits = async (pattern: string): Promise<Hit[]> => {
    const compiled = compilePattern(pattern)
    const out: Hit[] = []
    const seen = new Set<string>()
    for (const i of index.candidates(compiled)) {
      const path = all[i]!
      const base = compiled.base(path)
      if (base === null) continue
      // A directory pattern is one piece of evidence, not one per file under it.
      const shown = compiled.directory ? joinRel(base, dirName(compiled)) : path
      if (seen.has(shown)) continue
      seen.add(shown)
      out.push({ path: shown, base })
    }
    // An anchored literal is also checked on disk, so a gitignored local file
    // such as `mise.local.toml` still counts. An excluded one does not.
    if (
      out.length === 0 &&
      compiled.anchored &&
      compiled.literal &&
      !listed.has(compiled.path) &&
      !matchesExclude(compiled.path, excludes) &&
      (await ctx.exists(compiled.path))
    ) {
      out.push({ path: compiled.path, base: '.' })
    }
    return out
  }

  const manifestHits: Array<Hit & { eco: EcosystemDef; index: number }> = []
  for (const eco of registry.ecosystems) {
    for (const [index, def] of eco.manifests.entries()) {
      for (const hit of await hits(def.files)) manifestHits.push({ ...hit, eco, index })
    }
  }

  const markerHits: Array<Hit & { tool: string; ev: Evidence; lockfile: boolean }> = []
  for (const tool of registry.tools) {
    for (const marker of markersOf(tool)) {
      for (const hit of await hits(marker.files)) {
        markerHits.push({
          ...hit,
          tool: tool.id,
          ev: evidence(marker.tier, hit.path, marker.files),
          lockfile: marker.lockfile,
        })
      }
    }
  }

  const builders = new Map<string, Builder>()
  const builderFor = (dir: string): Builder => {
    let b = builders.get(dir)
    if (b === undefined) {
      b = { dir, manifests: {}, manifestFiles: [], ecosystems: new Set(), tools: new Map() }
      builders.set(dir, b)
    }
    return b
  }
  builderFor('.')
  for (const hit of manifestHits) builderFor(hit.base)
  for (const hit of markerHits) if (hit.lockfile) builderFor(hit.base)

  const nearest = (dir: string): Builder => {
    for (let current = dir; ; current = dirOf(current)) {
      const b = builders.get(current)
      if (b !== undefined) return b
      if (current === '.') return builderFor('.')
    }
  }
  const addEvidence = (b: Builder, tool: string, ev: Evidence): void => {
    if (!registry.byId.has(tool)) return
    let entry = b.tools.get(tool)
    if (entry === undefined) {
      entry = { evidence: [], facts: [] }
      b.tools.set(tool, entry)
    }
    if (!entry.evidence.some((e) => e.source === ev.source && e.found === ev.found)) {
      entry.evidence.push(ev)
    }
  }

  const malformed: MalformedManifest[] = []
  manifestHits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.index - b.index))
  for (const hit of manifestHits) {
    const def = hit.eco.manifests[hit.index]!
    const b = builderFor(hit.base)
    if (!b.manifestFiles.includes(hit.path)) b.manifestFiles.push(hit.path)
    b.ecosystems.add(hit.eco.id)
    if (def.tool !== undefined) addEvidence(b, def.tool, evidence('manifest', hit.path, def.files))
    if (def.parse === undefined || def.slot === undefined) continue
    const read = await readBounded(absRoot, hit.path)
    if ('skipped' in read) {
      malformed.push({ path: hit.path, error: `unreadable: ${read.skipped}` })
      continue
    }
    try {
      ;(b.manifests as Record<string, unknown>)[def.slot] = def.parse(read.text, hit.path)
    } catch (err) {
      malformed.push({ path: hit.path, error: `parse failed: ${message(err)}` })
    }
  }

  inheritFromWorkspaces(builders)

  for (const hit of markerHits) addEvidence(nearest(hit.base), hit.tool, hit.ev)

  // One snapshot serves every `detect`: they read only manifests, and no later
  // loop changes those.
  const beforeDetect = snapshot(registry, builders, all)
  for (const tool of registry.tools) {
    if (tool.detect === undefined) continue
    for (const ev of await tool.detect(ctx, beforeDetect)) {
      addEvidence(nearest(dirOf(ev.source.split('#')[0]!)), tool.id, ev)
    }
  }

  // A describe function gets its runner's probe timeout, the same one collect
  // uses (moon's `query projects` can be slow on a large workspace). Without
  // execution, the context's own runner stays: it refuses every call.
  const describeCtx = (tool: ToolDef): ProviderContext => {
    const ms = tool.roles.runner?.probe?.timeoutMs
    if (!allowExec || ms === undefined) return ctx
    return { ...ctx, runner: boundRunners(makeRunner, signal, ms) }
  }
  await describeTools(registry, describeCtx, builders, all, nearest, addEvidence)

  const packages = snapshot(registry, builders, all)
  const union = (pick: (p: Package) => string[], order: readonly string[]): string[] => {
    const found = new Set(packages.flatMap(pick))
    return [
      ...order.filter((id) => found.has(id)),
      ...[...found].filter((id) => !order.includes(id)),
    ]
  }
  const profile: ProjectProfile = {
    root: absRoot,
    generatedAt: new Date().toISOString(),
    discovery,
    allowExec,
    excludePaths: [...excludePaths],
    useBuiltinExcludes,
    packages,
    ecosystems: union(
      (p) => p.ecosystems,
      registry.ecosystems.map((e) => e.id),
    ),
    languages: union((p) => p.languages, []),
    tools: union(
      (p) => p.tools.map((t) => t.tool),
      registry.tools.map((t) => t.id),
    ),
    malformed,
    diagnostics,
  }
  return profile
}

/**
 * Give each crate what it takes from its workspace root: for a
 * `foo = { workspace = true }`, the real name that `[workspace.dependencies]`
 * renames `foo` to, and for `publish = { workspace = true }`, whether
 * `[workspace.package]` makes it private. The root is the nearest
 * `[workspace]` manifest at or above the crate; an explicit
 * `package.workspace` path is not followed. The crate's own file holds
 * neither, so its parser cannot apply them.
 */
function inheritFromWorkspaces(builders: ReadonlyMap<string, Builder>): void {
  for (const b of builders.values()) {
    if (b.manifests.cargo === undefined) continue
    const workspace = nearestWorkspace(builders, b.dir)
    if (b.manifests.cargo.inheritsPublish === true && workspace?.workspacePrivate === true) {
      b.manifests.cargo = { ...b.manifests.cargo, private: true }
    }
    const cargo = b.manifests.cargo
    const renames = workspace?.workspaceRenames
    if (renames === undefined || cargo.deps === undefined) continue
    const deps = cargo.deps.map((dep) =>
      dep.specifierKind === 'workspace' && Object.hasOwn(renames, dep.name)
        ? { ...dep, name: renames[dep.name]! }
        : dep,
    )
    b.manifests.cargo = { ...cargo, deps }
  }
}

/** The nearest parsed `Cargo.toml` with a `[workspace]` at or above `dir`. */
function nearestWorkspace(
  builders: ReadonlyMap<string, Builder>,
  dir: string,
): CargoFact | undefined {
  for (let current = dir; ; current = dirOf(current)) {
    const cargo = builders.get(current)?.manifests.cargo
    if (cargo?.workspace === true && cargo.error === undefined) return cargo
    if (current === '.') return undefined
  }
}

async function describeTools(
  registry: Registry,
  ctxFor: (tool: ToolDef) => ProviderContext,
  builders: Map<string, Builder>,
  all: readonly string[],
  nearest: (dir: string) => Builder,
  addEvidence: (b: Builder, tool: string, ev: Evidence) => void,
): Promise<void> {
  const afterDetect = snapshot(registry, builders, all)
  for (const tool of registry.tools) {
    if (tool.describe === undefined) continue
    const packages = afterDetect.filter((p) => p.tools.some((t) => t.tool === tool.id))
    if (packages.length === 0) continue
    for (const fact of await tool.describe(ctxFor(tool), packages)) {
      const b = nearest(fact.dir)
      addEvidence(b, tool.id, fact.evidence)
      b.tools.get(tool.id)?.facts.push(fact)
    }
  }
}

/** The packages as they are now, in `dir` order with the root first. */
function snapshot(
  registry: Registry,
  builders: Map<string, Builder>,
  all: readonly string[],
): Package[] {
  const listed = new Set(all)
  return [...builders.values()]
    .sort((a, b) => (a.dir === '.' ? -1 : b.dir === '.' ? 1 : a.dir.localeCompare(b.dir)))
    .map((b): Package => {
      const tools: Detected[] = []
      for (const tool of registry.tools) {
        const entry = b.tools.get(tool.id)
        if (entry === undefined || entry.evidence.length === 0) continue
        tools.push({
          tool: tool.id,
          ...(tool.ecosystem ? { ecosystem: tool.ecosystem.id } : {}),
          roles: rolesOf(tool),
          evidence: [...entry.evidence],
          ...(entry.facts.length > 0 ? { facts: [...entry.facts] } : {}),
        })
      }
      const ecoIds = new Set(b.ecosystems)
      for (const t of tools) if (t.ecosystem !== undefined) ecoIds.add(t.ecosystem)
      const ecosystems = registry.ecosystems.filter((e) => ecoIds.has(e.id))
      const pkg: Package = {
        dir: b.dir,
        ecosystems: ecosystems.map((e) => e.id),
        languages: [],
        manifests: { ...b.manifests },
        manifestFiles: [...b.manifestFiles],
        tools,
      }
      pkg.languages = languagesOf(pkg, ecosystems, listed)
      return pkg
    })
}

function languagesOf(pkg: Package, ecosystems: EcosystemDef[], listed: Set<string>): string[] {
  const deps = dependencyNames(pkg)
  const out: string[] = []
  for (const eco of ecosystems) {
    const rule = eco.languages.find(
      (r) =>
        (r.files === undefined && r.dependencies === undefined && r.tools === undefined) ||
        (r.files ?? []).some((f) => listed.has(joinRel(pkg.dir, f))) ||
        (r.dependencies ?? []).some((d) => deps.has(d)) ||
        (r.tools ?? []).some((t) => pkg.tools.some((d) => d.tool === t)),
    )
    if (rule !== undefined && !out.includes(rule.id)) out.push(rule.id)
  }
  return out
}

/** Every dependency name any of the package's manifests declares, an npm alias under both its names. */
function dependencyNames(pkg: Package): Set<string> {
  const names = new Set<string>(pkg.manifests.packageJson?.dependencies)
  for (const fact of Object.values(pkg.manifests) as Array<{ deps?: { name: string }[] }>) {
    for (const dep of fact?.deps ?? []) names.add(dep.name)
  }
  return names
}

function dirName(compiled: { path: string; anchored: boolean }): string {
  return compiled.anchored ? compiled.path : compiled.path.split('/').pop()!
}

function walkLimitDiagnostic(limit: WalkLimit): Diagnostic {
  return {
    severity: 'warning',
    message:
      limit.cap === 'files'
        ? `the directory walk stopped after ${limit.value} files, so files past that were not seen; ` +
          'use git discovery or exclude large trees'
        : `the directory walk did not enter directories deeper than ${limit.value} levels`,
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
