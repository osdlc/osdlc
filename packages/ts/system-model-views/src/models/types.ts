/**
 * View-model shapes: what a view shows, independent of how it is drawn. Every element
 * appears as a {@link Ref}; the host decides where a ref links (a docs page, an app
 * route, nowhere), so the models carry no URLs.
 */
import type {
  Evidence,
  LocStats,
  NodeLoc,
  OnDemandRun,
  ProducerRun,
} from '@osdlc/system-model-contract'

/**
 * A reference to a model element: its id, kind and label.
 *
 * @experimental
 */
export interface Ref {
  id: string
  kind: string
  label: string
  /** The repo node id, for repo-scoped elements of a combined model. */
  repo?: string
}

/**
 * One aspect of an element, with its evidence.
 *
 * @experimental
 */
export interface AspectRow {
  id: string
  evidence: Evidence[]
}

/**
 * A tool that an element uses, with its roles and evidence.
 *
 * @experimental
 */
export interface ToolUse {
  tool: Ref
  roles: string[]
  evidence: Evidence[]
}

/**
 * One task of a package, with its runner and command.
 *
 * @experimental
 */
export interface TaskRow {
  task: Ref
  runner: string
  /** What it executes, or the command as the runner shows it when the two are the same. */
  runs: string
  requires: Ref[]
  /** Keeps running until stopped: a dev server or a watcher. */
  service: boolean
  /** Where it runs: on this machine, in CI (`remote`) or in a container. */
  executes: 'local' | 'remote' | 'container'
  /** Named parameters it takes. */
  parameters: string[]
}

/**
 * One dependency edge of a package: the target and the range.
 *
 * @experimental
 */
export interface Dependency {
  target: Ref
  scope: string
  range: string
}

/**
 * The page model of one package.
 *
 * @experimental
 */
export interface PackageView {
  ref: Ref
  description: string
  dir: string
  ecosystem: string
  private: boolean
  repo?: Ref
  parent?: Ref
  /** The library identity this package is a source of, when it has an `alias_of` edge to one. */
  publishedAs?: Ref
  /** Other packages that are sources of the same identity: copies in other repos. */
  mirrors: Ref[]
  /** Packages in other repos that depend on this package's published identity. */
  usedByElsewhere: { source: Ref; scope: string; range: string }[]
  aspects: AspectRow[]
  tools: ToolUse[]
  /** On demand: resolved when the view was built, never stored. */
  tasks: TaskRow[]
  dependsOn: Dependency[]
  libraries: Dependency[]
  usedBy: { source: Ref; scope: string }[]
  /**
   * What the package's code imports from other packages and libraries, from the code
   * index's roll-up; absent when the index did not run, or read no imports for the
   * package's ecosystem. Each row says where the dependency is declared, if anywhere.
   */
  imports?: ImportUse[]
  /** Declared dependencies no module imports: unused, or used by tooling only. */
  unusedDeps?: Dependency[]
  /** Packages (or a repo, for code outside any package) whose code imports this one. */
  importedBy?: { source: Ref; modules: number; sites: number }[]
  /**
   * What the package's functions call in other packages and libraries, from SCIP; absent
   * when the index has no symbols. `version` is the callee's, as the indexer saw it.
   */
  calls?: { target: Ref; calls: number; modules: number; version?: string }[]
  /** Packages (or a repo, for code outside any package) whose functions call into this one. */
  calledBy?: { source: Ref; calls: number; modules: number }[]
  contains: Ref[]
  realizes: Ref[]
  /** Lines of code, when the loc producer ran: own leaves out nested packages. */
  loc?: NodeLoc
  /** The package's code by directory and module, for a treemap; see `moduleTree`. */
  modules?: ModuleCell
}

/**
 * One package or library a package's code imports.
 *
 * @experimental
 */
export interface ImportUse {
  target: Ref
  /** Modules that import it, and import sites in all. */
  modules: number
  sites: number
  /** Every import of it is `import type`. */
  typeOnly: boolean
  /**
   * Where it is declared: `self` in this package's manifest (with the scope), `ancestor`
   * in an enclosing package's (a hoisted monorepo root), or `undeclared`. The scope of one
   * declared in two is the one that is not `dev`.
   */
  declared: 'self' | 'ancestor' | 'undeclared'
  scope?: string
}

/**
 * One cell of a package's module tree: a directory, a module (a source or test file),
 * or a nested package or repo drawn as one block. A directory's
 * `logic` and `files` sum the cells below it.
 *
 * @experimental
 */
export interface ModuleCell {
  name: string
  /** Root-relative path; a root repo's label; empty for an `N more` block. */
  path: string
  kind: 'dir' | 'module' | 'package'
  logic: number
  files: number
  /** A module's language; a nested package's or repo's largest. */
  language?: string
  /** A module's file role: `source` or `tests`. */
  role?: string
  /** The nested package or repo, for a `package` cell. */
  ref?: Ref
  children?: ModuleCell[]
}

/**
 * One row of the packages index.
 *
 * @experimental
 */
export interface PackageRow {
  ref: Ref
  dir: string
  aspects: string[]
  tools: string[]
  deps: number
  libraries: number
  tasks: number
  /** What the package realizes: capabilities, or components, services and interface contracts. */
  capabilities: number
}

/**
 * All packages grouped by area.
 *
 * @experimental
 */
export interface PackagesIndex {
  total: number
  /** Grouped by repo, then by the first two directories of the path. */
  areas: { repo?: Ref; area: string; rows: PackageRow[] }[]
}

/**
 * One library with the packages that use it, each listed once.
 *
 * @experimental
 */
export interface LibraryRow {
  ref: Ref
  usedBy: Ref[]
  /** Distinct declared ranges; more than one means the packages declare it inconsistently. */
  ranges: string[]
  /** Packages in the model that are this library's source. */
  sources: Ref[]
}

/**
 * The libraries view.
 *
 * @experimental
 */
export interface LibrariesView {
  total: number
  ecosystems: { ecosystem: string; rows: LibraryRow[] }[]
}

/**
 * One tool with its roles and the number of packages and repos that use it.
 *
 * @experimental
 */
export interface ToolRow {
  ref: Ref
  roles: string[]
  usedBy: number
  /** Tasks this tool defines, or `undefined` when its tasks could not be read. */
  tasks: number | undefined
}

/**
 * The tools view.
 *
 * @experimental
 */
export interface ToolsView {
  rows: ToolRow[]
  skipped: string[]
}

/**
 * The number of elements of one kind.
 *
 * @experimental
 */
export interface KindCount {
  kind: string
  count: number
  materialization: string
}

/**
 * One repo with its counts.
 *
 * @experimental
 */
export interface RepoRow {
  ref: Ref
  url?: string
  revision: string
  packages: number
}

/**
 * Counts of repos and kinds across the model.
 *
 * @experimental
 */
export interface SummaryView {
  repos: RepoRow[]
  revision: string
  producedAt: string
  kinds: KindCount[]
  relations: { rel: string; count: number }[]
  aspects: { id: string; count: number }[]
  producers: ProducerRun[]
  onDemand: OnDemandRun[]
}

/**
 * One dependency that crosses from one repo to another.
 *
 * @experimental
 */
export interface CrossRepoDependency {
  from: Ref
  /** The library identity depended on. */
  identity: Ref
  /** Its source packages, in other repos. */
  sources: Ref[]
  scope: string
  range: string
}

/**
 * Dependencies and mirrored packages across repos.
 *
 * @experimental
 */
export interface CrossRepoView {
  repos: Ref[]
  /**
   * Repo to repo, with how many package dependencies make up each link; one declared in two
   * scopes counts once.
   */
  links: { from: Ref; to: Ref; count: number }[]
  dependencies: CrossRepoDependency[]
  /**
   * Identities with a source package in more than one repo. `basis` says how strong
   * the match is: `consumed` and `scoped` name one published thing, `name` is a bare
   * name two repos happen to share and needs confirming.
   */
  mirrors: { identity: Ref; sources: Ref[]; basis: string }[]
}

/**
 * Where a level of containment sits: a repo (`dir` empty), a directory inside
 * one, or a package. `repo` is absent for a single-repo model, and for the workspace root of a
 * combined one (`dir` empty too). `dir` is a path from the root of the repo that was walked, so
 * a level of a repo nested in it can also give that repo's own directory.
 *
 * @experimental
 */
export interface LevelSpec {
  id: string
  label: string
  repo?: string
  dir: string
}

/**
 * Rollups for everything at or below one level.
 *
 * @experimental
 */
export interface LevelView {
  level: LevelSpec
  packages: number
  ecosystems: { id: string; count: number }[]
  aspects: { id: string; count: number }[]
  tools: { tool: Ref; packages: number }[]
  /**
   * The tasks that target a package at or below the level, each counted once; a task that
   * targets the repo itself is not counted. On demand: resolved when the view was built.
   */
  tasks: {
    total: number
    /** Tasks that run until stopped (dev servers, watchers). */
    services: number
    /** Tasks that run in CI rather than on this machine. */
    ci: number
    byRunner: { runner: string; count: number }[]
    skipped: string[]
  }
  /** What the packages realize: capabilities, or components, services and interface contracts. */
  capabilities: number
  libraries: number
  /**
   * Lines of code at or below the level, when the loc producer ran. `tree` counts every
   * file beneath the directory; `packages` sums the packages inside it, for a directory
   * where neither the level's repo nor, below the root, a package has counts, so files
   * outside any package are left out.
   */
  loc?: LocStats & { basis: 'tree' | 'packages' }
  /** The code at the level by directory and module, for a treemap; see `codeTree`. */
  modules?: ModuleCell
}
