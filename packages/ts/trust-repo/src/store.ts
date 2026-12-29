/**
 * Per-repository consent to run a repository's own scripts.
 *
 * {@link trustStore} answers "has a person agreed to run this repository's
 * scripts?" for any CLI tool, with one store per tool name.
 *
 * Why it exists: some things a tool does to a repository it did not write
 * run that repository's code: its own scripts, its build config, its hooks.
 * A setting inside the repository (its config file, its build config)
 * cannot authorize this, because the repository could grant itself that
 * setting. So the tool asks a person once per repository and stores the
 * answer here.
 *
 * ## Where the store lives
 *
 * In a state directory, not a config directory. Trust is state a program
 * keeps, not configuration a person edits, so it is not stored next to a
 * tool's `config.yaml`. People sync config files between machines, for
 * example in a dotfiles repo. A consent record for one machine that is copied
 * to another is no longer consent.
 *
 * A tool that passes `vendorDirs` gets its store from `@osdlc/tiered-dirs`,
 * like its other machine-local files: `<state home>/<tool>[/<app>]/trusted/`.
 * The convention and the `<PREFIX>_ROOT` and `<PREFIX>_STATE_DIR` overrides
 * of those vendor dirs place it. A tool under a family root passes the family
 * as `tool` and itself as `app`, so its markers stay its own. Consent given
 * to one tool must never cover another.
 *
 * A store that opts in this way reads only its new place. Grants made before,
 * in the old place, are not carried over: the person runs the tool's `trust`
 * again, once per tool per machine. The old markers are never read or
 * touched, so an older release keeps using them. Carrying them over was tried
 * and dropped: each way of telling whether a copy had already been made, and
 * whether the two places differ, had a case that brought back a grant the
 * person had revoked.
 *
 * The new place is the old folder only outside Windows and macOS `native`,
 * with no `app`, no `<PREFIX>_ROOT` or `<PREFIX>_STATE_DIR`, and an
 * `XDG_STATE_HOME` that does not start with `~`. There the grants are already
 * in place; anywhere else the store starts empty.
 *
 * A tool that passes neither `vendorDirs` nor `dir` keeps the old place:
 * `$XDG_STATE_HOME/<tool>/trusted/`, or `~/.local/state/<tool>/trusted/` when
 * the variable is unset, on every platform. A leading `~` in the variable is
 * expanded, because direnv, `.env` loaders and CI YAML pass a literal `~`
 * through. No tool changes place until it opts in.
 *
 * ## What a trust decision is keyed on
 *
 * A key and a scope. The key is a root or a repository. A root is the
 * absolute, symlink-resolved repository root. A repository is
 * `{ repo: 'host/owner/name' }`, for a clone whose folder is made again in
 * another place: a grant on its path would be lost each time.
 *
 * The scope says what the grant covers: {@link WHOLE_REPO_SCOPE} (`*`) is the
 * whole repository, and any other string is one tool, named as the
 * caller chooses (a tool or runner id). This package gives a scope no
 * meaning. A whole-repository grant covers every scope.
 *
 * A tool can run another tool. A mise task runs mise, so it can run mise's
 * hooks. A caller asks about every tool a command will run, not only the one
 * the command names. `resolveExecGate` takes a list of scopes for this.
 *
 * Two paths that lead to one
 * repository (a symlinked checkout, or a `/tmp` that is really
 * `/private/tmp`) share one decision. The person answered about the
 * repository, not about the path they typed.
 *
 * A repository key is lower-cased and checked by {@link parseTrustRepo}. It
 * can never equal a root. A root starts with `/`, or a drive letter and `:`
 * on Windows. A repository key starts with a host name, which is never empty
 * and never holds a `:`. So no folder, whatever it is named, shares a grant
 * with a repository, and a path rule never matches one.
 *
 * The key is a path, not a hash of the repository's contents. mise does the
 * same. A trusted repository stays trusted if it later pulls hostile
 * changes, until {@link TrustStore.untrust} or {@link TrustStore.untrustAll}
 * removes the grant. A hash of every config file in a monorepo would ask
 * again after ordinary edits. People asked that often learn to approve without reading,
 * which is less safe than a simple path rule.
 *
 * ## How it is stored
 *
 * A directory of marker files, one per trusted root, as mise does it.
 * Creating and deleting a file are atomic and independent, so two processes
 * that trust two repositories at the same time cannot lose each other's
 * write. A single JSON file would need a locked read-modify-write, and a bug
 * there would silently drop a trust record. The cost is a directory of
 * opaque names instead of one readable file. {@link TrustStore.list} reads
 * them back.
 *
 * A whole-repository marker is named
 * `${basename(root)}-${sha256(root).slice(0, 16)}`, and a repository's
 * `${name}-${sha256('host/owner/name').slice(0, 16)}`: the same rule, with the
 * key in place of the root. In the name each character outside
 * `A-Za-z0-9._-` becomes `-`, at most 220 characters are kept, and the
 * filesystem root, which has no basename, is `root`. The hash tells apart
 * repositories with the same name. The basename keeps an `ls` of the store
 * readable. The file contains the resolved absolute path and a newline. mise
 * uses a symlink to the path instead, which breaks once the repository is
 * deleted. A plain file keeps {@link TrustStore.list} exact and readable by
 * eye. The write is atomic, so a partial write is never read as a grant. A
 * file counts only when it holds the root it is named after, so a blank,
 * damaged, renamed or copied marker is no grant. A
 * repository's marker holds its key the same way, so an older release lists
 * it as a root named `host/owner/name` and never reads it as a grant on a
 * folder.
 *
 * A grant for one scope lives in `<marker>.scopes/`, in a file named
 * `${slug(scope)}-${sha256(scope).slice(0, 16)}` that holds the root and the
 * scope on two lines. That folder's name keeps up to 231 characters of the
 * basename, not 220. Whole-repository markers keep the name and content they
 * have always had, so a store written by an older release reads as it is.
 *
 * The store directory is mode 0700 and each marker 0600, because the list of
 * trusted repositories is private. A store left looser by an older release is
 * tightened on the next {@link TrustStore.trust}, or by
 * {@link TrustStore.tighten}.
 */

import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rm, rmdir, stat } from 'node:fs/promises'
import { basename, join, win32 } from 'node:path'

import { atomicWriteAsync } from '@osdlc/etag-write'
import { systemBaseDirs, TieredDirs, type EnvVars, type ResolveOptions } from '@osdlc/tiered-dirs'

import { homeDir } from './home.ts'
import { resolveTrustRoot } from './paths.ts'
import { isStoreInside, mainCheckoutOf, TrustStoreInRepositoryError } from './placement.ts'
import { xdgHome } from './xdg.ts'

/**
 * The directory that holds the marker files, under the tool's state
 * directory.
 *
 * @experimental
 */
export const TRUST_MARKER_DIR = 'trusted'

/**
 * Whose state home a store lives in: the vendor and its override variables.
 * The same shape `@osdlc/config-layers`' `machineConfigFile` takes as
 * `vendorDirs`, so a tool passes one value to both.
 *
 * @experimental
 */
export interface TrustVendorDirs {
  /** The vendor segment, e.g. `com.example`. */
  vendor: string
  /** The override variables, e.g. `envVars('TOOLY')` from `@osdlc/tiered-dirs`. */
  envVars: EnvVars
}

/** The old place: `$XDG_STATE_HOME/<tool>/trusted/`, else `~/.local/state/<tool>/trusted/`. */
function legacyStoreDir(
  tool: string,
  env: Record<string, string | undefined>,
  home: string,
): string {
  return join(xdgHome(env, home, 'XDG_STATE_HOME', '.local', 'state'), tool, TRUST_MARKER_DIR)
}

/**
 * Refuse options that would be silently ignored: `app` or `dirs` without
 * `vendorDirs`, and `env` or `home` beside `dirs`, which alone places the
 * store. A `TypeError`, since each is a mistake in the calling code.
 */
function checkOptions(opts: TrustStoreOptions): void {
  if (opts.dir !== undefined) return
  if (opts.vendorDirs === undefined) {
    if (opts.dirs !== undefined || opts.app !== undefined) {
      throw new TypeError(
        `trust store: ${opts.dirs !== undefined ? 'dirs' : 'app'} needs vendorDirs; without it the store keeps its old place, which has no app directory`,
      )
    }
  } else if (opts.dirs !== undefined && (opts.env !== undefined || opts.home !== undefined)) {
    throw new TypeError(
      `trust store: ${opts.env !== undefined ? 'env' : 'home'} is ignored when dirs is given; close over it in the dirs factory instead`,
    )
  }
}

/** The store's directory for `opts`. See "Where the store lives" above. */
function locateStore(opts: TrustStoreOptions): string {
  if (opts.dir !== undefined) return opts.dir
  checkOptions(opts)
  if (opts.vendorDirs === undefined) {
    return legacyStoreDir(opts.tool, opts.env ?? process.env, opts.home ?? homeDir())
  }
  // Only what the caller injected is passed, so tiered-dirs' test rules still
  // apply to a store built from the real environment.
  const resolveOpts: ResolveOptions = {
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.home !== undefined ? { home: opts.home } : {}),
  }
  const dirs =
    opts.dirs?.() ??
    new TieredDirs(opts.vendorDirs.vendor, systemBaseDirs(opts.vendorDirs.envVars, resolveOpts))
  const state = dirs.standalone(opts.tool).state()
  return join((opts.app !== undefined ? state.app(opts.app) : state).path, TRUST_MARKER_DIR)
}

/**
 * Where a tool's store lives. Pure: it reads nothing on disk. `env` and
 * `home` are parameters because a test that read the real environment would
 * read the developer's own trust store, and a test that wrote would grant
 * trust on their machine.
 *
 * Given a tool name, the old place: `$XDG_STATE_HOME/<tool>/trusted/`, or
 * `~/.local/state/<tool>/trusted/` when the variable is unset. Given
 * {@link TrustStoreOptions}, the directory {@link trustStore} uses for them:
 * `dir` when set, else `<state home>/<tool>[/<app>]/trusted/` through
 * `@osdlc/tiered-dirs` when `vendorDirs` is set, else the old place.
 *
 * Throws a `TypeError` for `app` or `dirs` without `vendorDirs`, or for
 * `env` or `home` beside `dirs`, and tiered-dirs' `TieredDirsError` when the
 * state home cannot be resolved, such as for a relative `<PREFIX>_ROOT` or a
 * `tool` or `app` that is not one path segment.
 * @experimental
 */
export function trustStoreDir(opts: TrustStoreOptions): string
export function trustStoreDir(
  tool: string,
  env?: Record<string, string | undefined>,
  home?: string,
): string
export function trustStoreDir(
  tool: string | TrustStoreOptions,
  env: Record<string, string | undefined> = process.env,
  home?: string,
): string {
  if (typeof tool !== 'string') return locateStore(tool)
  return legacyStoreDir(tool, env, home ?? homeDir())
}

/**
 * The scope of a grant that covers the whole repository: every tool in it.
 * A store written before scopes existed holds only grants of this scope.
 *
 * @experimental
 */
export const WHOLE_REPO_SCOPE = '*'

/** Whether `c` is a control character: U+0000-U+001F or U+007F-U+009F. */
function isControl(c: string): boolean {
  return /\p{Cc}/u.test(c)
}

/** Whether `scope`, already trimmed, can name a grant. */
function isScope(scope: string): boolean {
  return scope !== '' && scope.length <= 200 && ![...scope].some(isControl)
}

/**
 * `scope` with leading and trailing whitespace removed, so `'just '` and
 * `'just'` name one grant. Throws a `TypeError` unless the result can name a
 * grant: 1-200 characters with no control characters. An empty or
 * whitespace-only scope throws.
 */
export function normalizeScope(scope: string): string {
  const trimmed = typeof scope === 'string' ? scope.trim() : scope
  if (typeof trimmed !== 'string' || !isScope(trimmed)) {
    throw new TypeError(
      `trust scope must be 1-200 characters with no control characters: ${JSON.stringify(scope)}`,
    )
  }
  return trimmed
}

/**
 * A scope a person typed (a `--scope` value), ready to grant: trimmed and
 * checked as every store method checks it. `*` is refused, because a
 * whole-repository grant is made by calling `trust(root)` with no scope, not
 * by naming one. Throws a `TypeError` naming the problem, which a CLI can
 * report as a usage error.
 *
 * @example
 * ```ts
 * parseTrustScope(' just ') // 'just'
 * parseTrustScope('*') // throws TypeError
 * ```
 * @experimental
 */
export function parseTrustScope(input: string): string {
  const scope = normalizeScope(input)
  if (scope === WHOLE_REPO_SCOPE) {
    throw new TypeError(
      `trust scope "*" is reserved for the whole repository; trust it without a scope instead`,
    )
  }
  return scope
}

/**
 * A repository a grant can name instead of a root: `{ repo: 'host/owner/name' }`.
 * For a clone, whose folder changes each time it is made again. See
 * {@link parseTrustRepo} for the form `repo` must have.
 *
 * @experimental
 */
export interface TrustRepoKey {
  repo: string
}

/**
 * What a grant is keyed on: a root (a path, resolved through symlinks) or a
 * repository ({@link TrustRepoKey}).
 *
 * @experimental
 */
export type TrustKey = string | TrustRepoKey

/**
 * Which kind of key a grant has: a `path` (a root) or a `repo`.
 *
 * @experimental
 */
export type TrustKeyKind = 'path' | 'repo'

/**
 * The longest owner or name a repository key takes. The name is the marker file's prefix, so
 * this keeps the file name short.
 */
const MAX_REPO_SEGMENT = 200

/** One DNS label: letters, digits and `-`, not at either end. */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Why `key`, already lower-cased, is not `host/owner/name`; null when it is. */
function repoProblem(key: string): string | null {
  const parts = key.split('/')
  if (parts.length !== 3) return 'it needs exactly three parts, host/owner/name'
  if (parts.some((p) => p === '')) return 'a part is empty'
  if (parts.some((p) => p === '.' || p === '..')) return 'a part is . or ..'
  if (/[\s\\]/.test(key) || [...key].some(isControl)) {
    return 'it holds a space, a backslash or a control character'
  }
  const [host, owner, name] = parts as [string, string, string]
  if (host.length > 253 || !host.split('.').every((label) => HOST_LABEL.test(label))) {
    return `${JSON.stringify(host)} is not a host name`
  }
  if (owner.length > MAX_REPO_SEGMENT || name.length > MAX_REPO_SEGMENT) {
    return `the owner and the name take at most ${MAX_REPO_SEGMENT} characters each`
  }
  // `api.git` and `api` would be two grants on one repository.
  if (name.endsWith('.git')) return 'the name ends in .git; pass the name without .git'
  return null
}

/**
 * A repository key, ready to grant: `input` trimmed and lower-cased, as
 * every store method reads `{ repo }`. Throws a `TypeError` naming the
 * problem, which a CLI can report as a usage error, unless the result is
 * `host/owner/name`:
 *
 * - exactly three parts, none empty, `.` or `..`;
 * - no space, backslash or control character anywhere;
 * - the host a host name: dot-separated labels of letters, digits and `-`,
 *   so it has no `:` and no port;
 * - the owner and the name 1-200 characters each;
 * - the name not ending in `.git`, so a clone URL's name and the bare name
 *   are never two grants. Pass the name without it.
 *
 * No root can pass: a root starts with `/` (an empty first part), or with a
 * drive letter and `:`, which no host holds.
 *
 * @example
 * ```ts
 * parseTrustRepo('GitHub.com/Acme/API') // 'github.com/acme/api'
 * parseTrustRepo('/srv/acme/api') // throws TypeError
 * ```
 * @experimental
 */
export function parseTrustRepo(input: string): string {
  const key = typeof input === 'string' ? input.trim().toLowerCase() : ''
  const problem = typeof input === 'string' ? repoProblem(key) : 'it is not a string'
  if (problem !== null) {
    throw new TypeError(
      `trust repository must be host/owner/name, such as github.com/acme/api; ${problem}: ${JSON.stringify(input)}`,
    )
  }
  return key
}

/** Whether a stored key is a repository key. A root never is. */
function isRepoKey(key: string): boolean {
  return repoProblem(key) === null && key === key.toLowerCase()
}

/** Whether a stored key is one the store takes: a repository key or an absolute root, a Windows one too. */
function isKey(key: string): boolean {
  return isRepoKey(key) || win32.isAbsolute(key)
}

/** The kind of a stored key. */
function kindOf(key: string): TrustKeyKind {
  return isRepoKey(key) ? 'repo' : 'path'
}

/**
 * The string a grant is stored under: a root resolved by
 * {@link resolveTrustRoot}, or a repository key read by {@link parseTrustRepo}.
 */
async function resolveKey(key: TrustKey): Promise<string> {
  return typeof key === 'string' ? resolveTrustRoot(key) : parseTrustRepo(key.repo)
}

/** {@link TrustStore.resolveRoot}: the resolved key, in the kind it was given. */
function resolveRoot(key: string): Promise<string>
function resolveRoot(key: TrustRepoKey): Promise<TrustRepoKey>
function resolveRoot(key: TrustKey): Promise<string | TrustRepoKey>
async function resolveRoot(key: TrustKey): Promise<string | TrustRepoKey> {
  return typeof key === 'string' ? resolveTrustRoot(key) : { repo: parseTrustRepo(key.repo) }
}

/** A name safe on every filesystem, from any string. */
function slug(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, '-')
}

/** The first 16 hex characters of the SHA-256 of `text`. */
function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** Owner read and write only: no other local user can read a marker. */
const MARKER_MODE = 0o600
/** Owner only: no other local user can list the trusted repositories. */
const DIR_MODE = 0o700
/** The suffix of the folder that holds a root's per-scope grants. */
const SCOPES_SUFFIX = '.scopes'

/**
 * The most characters of a folder's name a marker's name takes. With the 17 of
 * `-<digest>` and the 18 a temp file adds, it is the 255 a file name can have.
 * A shorter limit would rename markers {@link TrustStore.trust} has written,
 * and so lose their grants.
 */
const MAX_SLUG = 220
/** {@link MAX_SLUG} for a folder of per-scope grants: 255 less the 17 and the 7 of `.scopes`. */
const MAX_SCOPES_SLUG = 231

/** The marker filename for an already-resolved root. */
function markerName(resolved: string, max = MAX_SLUG): string {
  const raw = basename(resolved)
  return `${slug(raw === '' ? 'root' : raw).slice(0, max)}-${digest(resolved)}`
}

/** The name of the folder of per-scope grants for an already-resolved root. */
function scopesName(resolved: string): string {
  return `${markerName(resolved, MAX_SCOPES_SLUG)}${SCOPES_SUFFIX}`
}

/** The form of every name {@link markerName} and {@link scopeFileName} make. */
const MARKER_NAME = /^[A-Za-z0-9._-]+-[0-9a-f]{16}$/
/** The form of the name of a folder of per-scope grants. */
const SCOPES_NAME = /^[A-Za-z0-9._-]+-[0-9a-f]{16}\.scopes$/

/** The file name of a per-scope grant, inside its root's `.scopes` folder. */
function scopeFileName(scope: string): string {
  return `${slug(scope)}-${digest(scope)}`
}

/** `key` as a UTF-8 file gives it back: half a surrogate pair becomes U+FFFD. */
function asStored(key: string): string {
  return Buffer.from(key).toString()
}

/**
 * The root that the marker `name`, holding `text`, is a whole-repository grant
 * for: the one it holds and is named after. Null for a blank or damaged
 * marker, for one that was renamed or copied, and for a key the store refuses.
 *
 * A root can hold a line break, so the whole text but its last newline is
 * tried first. Then, for a marker edited by hand, its first line, as it is and
 * without a carriage return.
 */
function wholeGrantRoot(name: string, text: string): string | null {
  const first = text.split('\n', 1)[0] ?? ''
  const held = [text.replace(/\n$/, ''), first, first.replace(/\r$/, '')]
  return held.find((root) => isKey(root) && markerName(root) === name) ?? null
}

/**
 * The root and scope that the marker `name` in `folder`, holding `text`, is a
 * per-scope grant for, or null. Its file name must be the one its scope maps
 * to. A marker written for `'just '` without trimming holds a scope that reads
 * as `just` but sits under another name, so it is no grant. Its folder must be
 * its root's, too. A key or scope the store refuses is no grant either.
 *
 * A root can hold a line break and a scope cannot, so the text is first cut at
 * its last line. Then, for a marker edited by hand, its first two lines are
 * read.
 */
function scopeGrant(
  folder: string,
  name: string,
  text: string,
): { root: string; scope: string } | null {
  const body = text.replace(/\n$/, '')
  const cut = body.lastIndexOf('\n')
  if (cut === -1) return null
  const [first = '', second = ''] = text.split('\n')
  const held: [string, string][] = [
    [body.slice(0, cut), body.slice(cut + 1)],
    [first, second],
    [first.replace(/\r$/, ''), second],
  ]
  for (const [root, line] of held) {
    const scope = line.trim()
    if (
      isKey(root) &&
      isScope(scope) &&
      scope !== WHOLE_REPO_SCOPE &&
      name === scopeFileName(scope) &&
      folder === scopesName(root)
    ) {
      return { root, scope }
    }
  }
  return null
}

/** The text of a marker for `root` and `scope`. */
function markerText(root: string, scope: string): string {
  return scope === WHOLE_REPO_SCOPE ? `${root}\n` : `${root}\n${scope}\n`
}

/**
 * Options for opening a trust store: the tool name, where its state home is,
 * and the environment and home directory for tests.
 * @experimental
 */
export interface TrustStoreOptions {
  /**
   * The tool's standalone name: the directory segment under the state home.
   * For a tool under a family root, the family's root (`osdlc`), with the
   * tool itself as {@link app}.
   */
  tool: string
  /**
   * The tool's own directory under a family root `tool`:
   * `<state home>/<tool>/<app>/trusted/`. Its grants are its own: no other
   * app, and not the family root, sees them. Needs {@link vendorDirs}.
   */
  app?: string
  /**
   * Resolve the store through `@osdlc/tiered-dirs`:
   * `<state home>/<tool>[/<app>]/trusted/`, honouring the convention and the
   * `<PREFIX>_ROOT` and `<PREFIX>_STATE_DIR` overrides these name. The
   * convention is tiered-dirs' default, `native`, unless
   * `<PREFIX>_CONVENTION` or {@link dirs} says otherwise. Such a store reads
   * only its new place: grants in the old place are not carried over (see
   * "Where the store lives" in this module).
   * Without it the store keeps its old place:
   * `$XDG_STATE_HOME/<tool>/trusted/`, or `~/.local/state/<tool>/trusted/`.
   */
  vendorDirs?: TrustVendorDirs
  /**
   * Build the directories per call instead, as `machineConfigFile` takes
   * them: a tool pins its convention here (with `conventionFromEnv: false`),
   * and a test injects a rooted one. The factory alone places the store, so
   * it closes over the environment and home it resolves from, and passing
   * {@link env} or {@link home} beside it throws a `TypeError`. Needs
   * {@link vendorDirs}.
   */
  dirs?: () => TieredDirs
  /**
   * The environment that places the store; defaults to `process.env`.
   * Injected for tests, or a tool's run environment. Not with {@link dirs}:
   * pass it to the factory instead.
   */
  env?: Record<string, string | undefined>
  /**
   * The home directory; defaults to {@link homeDir}. Injected for tests. Not
   * with {@link dirs}: pass it to the factory instead.
   */
  home?: string
  /**
   * Sets the store's directory directly and skips every other lookup. For a
   * tool with its own environment variable (for example
   * `TOOLY_TRUST_STATE`) that names the marker directory itself, not a state
   * home to add `tool` and `trusted` to.
   */
  dir?: string
  /**
   * Let a linked worktree share the grant of its main checkout. Off by
   * default, since it widens what a grant covers: one grant then covers every
   * branch checked out in a worktree. The main checkout's own `.git` must have
   * the worktree registered. `isTrusted` then also takes the main checkout's
   * grants, `trust` records the grant for the main checkout, and `untrust` and
   * `untrustAll` remove both.
   */
  shareWorktrees?: boolean
}

/**
 * What {@link TrustStore.trust} reports about a grant.
 *
 * @experimental
 */
export interface TrustResult {
  /**
   * The key the grant is stored under: the resolved root, or for a
   * repository the key {@link parseTrustRepo} made of it.
   */
  root: string
  /** Whether {@link root} is a root (`path`) or a repository (`repo`). */
  kind: TrustKeyKind
  /** The scope granted: {@link WHOLE_REPO_SCOPE} or one tool. */
  scope: string
  /** The marker file's path. */
  marker: string
  /**
   * Whether this exact grant existed before the call. Trusting it again
   * leaves the marker as it was, so a caller can tell the person that nothing
   * changed. A whole-repository grant does not make a scope's grant exist.
   */
  alreadyTrusted: boolean
}

/**
 * One grant in a store: its key, the kind of key, the scope it covers and
 * its marker file.
 *
 * @experimental
 */
export interface TrustGrant {
  /** The resolved root, or the repository key (`host/owner/name`). */
  root: string
  /** Whether {@link root} is a root (`path`) or a repository (`repo`). */
  kind: TrustKeyKind
  scope: string
  marker: string
}

/**
 * A store of the grants a person has given to run a repository's commands,
 * kept as marker files under the state home.
 *
 * Each method takes a {@link TrustKey}: a root (a path, resolved through
 * symlinks first) or `{ repo: 'host/owner/name' }`, read by
 * {@link parseTrustRepo}, which throws a `TypeError` for a bad key. The two
 * kinds never share a grant: a folder named like a repository is still a
 * path. Scopes work the same for both.
 *
 * Every `scope` defaults to {@link WHOLE_REPO_SCOPE}. A scope is trimmed
 * first, so `'just '` is `'just'`. A scope that is then empty, longer than
 * 200 characters or holds a control character throws a `TypeError`.
 * @experimental
 */
export interface TrustStore {
  /** The `tool` this store was built for: the tool, or its family root when it has an `app`. */
  readonly tool: string
  /**
   * The store's directory, as {@link trustStoreDir} resolves it from the
   * options. Resolved on each call, so a store follows a change to `env`.
   */
  dir(): string
  /**
   * The key a grant is stored under, in the kind it was given: a root
   * becomes the absolute, symlink-resolved root, and `{ repo }` becomes
   * `{ repo }` with the lower-cased key. Either can be passed back to every
   * other method. A repository stays an object because a plain string is
   * always read as a path.
   */
  resolveRoot(key: string): Promise<string>
  resolveRoot(key: TrustRepoKey): Promise<TrustRepoKey>
  resolveRoot(key: TrustKey): Promise<string | TrustRepoKey>
  /**
   * The marker file's path for `key` and `scope`, without creating it. For a
   * `--show` command that reports where a grant would be stored, trusted or
   * not.
   */
  markerPath(key: TrustKey, scope?: string): Promise<string>
  /**
   * Whether `scope` is trusted for `key`: it has a whole-repository grant or
   * a grant for `scope`. A marker is a grant only when it holds the key and
   * scope it is named after, so an empty, blank or damaged one is not, nor
   * one whose key or scope this method refuses, as an older release could write.
   * {@link list} and {@link listGrants} skip such markers too, so they agree.
   * Nothing in a store that is inside the root is a grant for it, since the
   * repository could have written it.
   */
  isTrusted(key: TrustKey, scope?: string): Promise<boolean>
  /**
   * Record a grant. With no `scope`, the grant covers the whole repository.
   * An explicit `'*'` throws a `TypeError`: a typed scope must never widen
   * into a whole-repository grant (see {@link parseTrustScope}). See
   * {@link TrustResult.alreadyTrusted}.
   */
  trust(key: TrustKey, scope?: string): Promise<TrustResult>
  /**
   * Remove one grant, exactly the one `scope` names. `false` when it did not
   * exist. Removing the whole-repository grant leaves per-scope grants.
   */
  untrust(key: TrustKey, scope?: string): Promise<boolean>
  /**
   * Remove every grant for `key`: its marker and its whole folder of
   * per-scope markers. Returns the scopes {@link listGrants} listed for it,
   * sorted.
   */
  untrustAll(key: TrustKey): Promise<string[]>
  /**
   * Every key with a whole-repository grant: roots first, then repositories,
   * each sorted. A repository key never starts with `/` or a drive letter, so
   * the two read apart. Throws only when {@link dir} does.
   */
  list(): Promise<string[]>
  /**
   * Every grant, whole-repository and per-scope, with its `kind`: roots
   * first, then repositories, each sorted by key and then scope, with `*`
   * first. Throws only when {@link dir} does.
   */
  listGrants(): Promise<TrustGrant[]>
  /**
   * Set the store directory and each folder of per-scope grants to 0700, and
   * every marker to 0600, where they are looser. Returns the paths it changed.
   * Anything else in the directory is left alone: a file not named as a
   * marker, any other folder, and a symlink, whose target can be outside the
   * store. {@link trust} calls it. Changes nothing on Windows, where these
   * modes do not apply. Throws only when {@link dir} does, on every platform.
   */
  tighten(): Promise<string[]>
}

/** Change `path` to `mode` when its permission bits are looser. True when it changed. */
async function tightenOne(path: string, mode: number): Promise<boolean> {
  try {
    const bits = (await stat(path)).mode & 0o777
    if ((bits & ~mode) === 0) return false
    await chmod(path, mode)
    return true
  } catch {
    return false
  }
}

/** What `path` itself is, a symlink not followed; `null` for anything but a file or a folder. */
async function entryKind(path: string): Promise<'file' | 'folder' | null> {
  try {
    const info = await lstat(path)
    return info.isFile() ? 'file' : info.isDirectory() ? 'folder' : null
  } catch {
    return null
  }
}

/** Directory entries, or `[]` when the directory cannot be read. */
async function entries(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/**
 * Build a trust store scoped to one tool. Two stores for two different
 * `tool` names, or two `app`s under one `tool`, never share a directory and
 * so never see each other's grants, even when `env`/`home` are the same.
 * @experimental
 */
export function trustStore(opts: TrustStoreOptions): TrustStore {
  const { tool } = opts
  checkOptions(opts)

  const dir = (): string => locateStore(opts)
  const scopesDir = (resolved: string): string => join(dir(), scopesName(resolved))
  /** `scope` must already be normalized. */
  const markerPath = (resolved: string, scope: string): string => {
    return scope === WHOLE_REPO_SCOPE
      ? join(dir(), markerName(resolved))
      : join(scopesDir(resolved), scopeFileName(scope))
  }

  /**
   * The stored keys whose grants cover `key`: first the one a new grant is
   * written for, and after it the folder itself, when it is a worktree that
   * shares.
   */
  const covering = async (key: TrustKey): Promise<[string, ...string[]]> => {
    const resolved = await resolveKey(key)
    if (typeof key !== 'string' || opts.shareWorktrees !== true) return [resolved]
    const main = await mainCheckoutOf(resolved)
    return main === null ? [resolved] : [main, resolved]
  }
  /** The root in `keys` that the store is inside, if any. A `{ repo }` key has no folder. */
  const holderOfStore = async (key: TrustKey, keys: string[]): Promise<string | undefined> => {
    if (typeof key !== 'string') return undefined
    for (const root of keys) if (await isStoreInside(dir(), root)) return root
    return undefined
  }

  /** A marker's text; empty, which is no grant, when it cannot be read. */
  const readMarker = async (path: string): Promise<string> => {
    try {
      return await readFile(path, 'utf-8')
    } catch {
      return ''
    }
  }
  const hasGrant = async (resolved: string, scope: string): Promise<boolean> => {
    const text = await readMarker(markerPath(resolved, scope))
    const root =
      scope === WHOLE_REPO_SCOPE
        ? wholeGrantRoot(markerName(resolved), text)
        : scopeGrant(scopesName(resolved), scopeFileName(scope), text)?.root
    return root === asStored(resolved)
  }

  const tighten = async (): Promise<string[]> => {
    // Resolve first, so a store that cannot be placed throws on Windows too.
    const d = dir()
    if (process.platform === 'win32') return []
    const changed: string[] = []
    const fix = async (path: string, mode: number): Promise<void> => {
      if (await tightenOne(path, mode)) changed.push(path)
    }
    await fix(d, DIR_MODE)
    for (const name of await entries(d)) {
      const path = join(d, name)
      const kind = await entryKind(path)
      if (kind === 'folder' && SCOPES_NAME.test(name)) {
        await fix(path, DIR_MODE)
        for (const inner of await entries(path)) {
          const marker = join(path, inner)
          if (MARKER_NAME.test(inner) && (await entryKind(marker)) === 'file') {
            await fix(marker, MARKER_MODE)
          }
        }
      } else if (kind === 'file' && MARKER_NAME.test(name)) {
        await fix(path, MARKER_MODE)
      }
    }
    return changed
  }

  const removeGrant = async (resolved: string, scope: string): Promise<boolean> => {
    if (!(await hasGrant(resolved, scope))) return false
    await rm(markerPath(resolved, scope), { force: true })
    if (scope !== WHOLE_REPO_SCOPE) {
      // Drop the root's scope folder once its last grant is gone.
      await rmdir(scopesDir(resolved)).catch(() => {})
    }
    return true
  }

  const listGrants = async (): Promise<TrustGrant[]> => {
    const d = dir()
    const grants: TrustGrant[] = []
    for (const name of await entries(d)) {
      // A temp file left by a killed process is not a grant.
      if (name.endsWith('.tmp')) continue
      const path = join(d, name)
      if (name.endsWith(SCOPES_SUFFIX)) {
        for (const inner of await entries(path)) {
          if (inner.endsWith('.tmp')) continue
          const grant = scopeGrant(name, inner, await readMarker(join(path, inner)))
          if (grant !== null) {
            grants.push({ ...grant, kind: kindOf(grant.root), marker: join(path, inner) })
          }
        }
        continue
      }
      // A stray or renamed file (`old-repo`, an editor's `repo~`) is never what
      // `isTrusted` reads, nor what `untrustAll` removes.
      const root = wholeGrantRoot(name, await readMarker(path))
      if (root !== null) {
        grants.push({ root, kind: kindOf(root), scope: WHOLE_REPO_SCOPE, marker: path })
      }
    }
    // Roots before repositories, then code-unit order, as `Array.prototype.sort`
    // uses, with `*` first within a key.
    const key = (g: TrustGrant): string =>
      `${g.kind === 'repo' ? 1 : 0}\0${g.root}\0${g.scope === WHOLE_REPO_SCOPE ? '' : g.scope}`
    return grants.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  }

  return {
    tool,
    dir,
    resolveRoot,

    async markerPath(key, scope = WHOLE_REPO_SCOPE) {
      const normalized = normalizeScope(scope)
      return markerPath((await covering(key))[0], normalized)
    },

    async isTrusted(key, given = WHOLE_REPO_SCOPE) {
      const scope = normalizeScope(given)
      const keys = await covering(key)
      if ((await holderOfStore(key, keys)) !== undefined) return false
      for (const resolved of keys) {
        if (await hasGrant(resolved, WHOLE_REPO_SCOPE)) return true
        if (scope !== WHOLE_REPO_SCOPE && (await hasGrant(resolved, scope))) return true
      }
      return false
    },

    // The check and the write are separate steps, not one atomic step.
    // Overlapping calls for one grant can each report `alreadyTrusted: false`.
    // The store still ends with one marker. Only a caller that counts new
    // grants needs to care.
    async trust(key, given) {
      const scope = given === undefined ? WHOLE_REPO_SCOPE : parseTrustScope(given)
      const keys = await covering(key)
      const holder = await holderOfStore(key, keys)
      if (holder !== undefined) throw new TrustStoreInRepositoryError(dir(), holder)
      const [resolved] = keys
      const marker = markerPath(resolved, scope)
      const alreadyTrusted = await hasGrant(resolved, scope)
      if (!alreadyTrusted) {
        await mkdir(dir(), { recursive: true, mode: DIR_MODE })
        if (scope !== WHOLE_REPO_SCOPE)
          await mkdir(scopesDir(resolved), { mode: DIR_MODE }).catch(() => {})
        // A marker that exists is a grant, so it must never be observable half-written.
        // On Windows a rename onto a marker another call is writing can fail
        // with EPERM. The other call wrote the same grant, so that is success.
        await atomicWriteAsync(marker, markerText(resolved, scope), { mode: MARKER_MODE }).catch(
          async (error: unknown) => {
            if (!(await hasGrant(resolved, scope))) throw error
          },
        )
      }
      await tighten()
      return { root: resolved, kind: kindOf(resolved), scope, marker, alreadyTrusted }
    },

    async untrust(key, scope = WHOLE_REPO_SCOPE) {
      const normalized = normalizeScope(scope)
      let removed = false
      for (const resolved of await covering(key)) {
        if (await removeGrant(resolved, normalized)) removed = true
      }
      return removed
    },

    // Removes by path, not by scope name: the root's marker and its whole
    // `.scopes` folder. A marker whose name no scope maps to (one written
    // for `'just '` without trimming) goes too.
    async untrustAll(key) {
      const keys = await covering(key)
      const removed = (await listGrants()).filter((g) => keys.includes(g.root)).map((g) => g.scope)
      for (const resolved of keys) {
        await rm(join(dir(), markerName(resolved)), { force: true })
        await rm(scopesDir(resolved), { recursive: true, force: true })
      }
      return keys.length === 1 ? removed : [...new Set(removed)].sort()
    },

    // A missing store directory is an empty list, not an error. A machine
    // where nothing has been trusted yet is normal.
    async list() {
      return (await listGrants()).filter((g) => g.scope === WHOLE_REPO_SCOPE).map((g) => g.root)
    },

    listGrants,
    tighten,
  }
}
