import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { parse } from 'yaml'

import { isInside } from './walk.ts'

export interface CollectionMapping {
  /** Collection name (matches Astro `collections` key). */
  name: string
  /** Folder inside the vault that holds this collection's notes. */
  vaultDir: string
  /** Astro content directory the notes are written to, relative to astroRoot. */
  contentDir: string
  /**
   * Route template for build-time [[wikilink]] resolution, e.g.
   * `/posts/:slug`. `:slug` is the note's path under `contentDir` without
   * `.md`, as written, not Astro's slugged `entry.id`. `null` (or omitted) means the collection has no page
   * route, so links to it render as a non-clickable relation span.
   */
  route?: string | null
  /**
   * Short identifier used as the `type` prefix in typed `[[type/slug]]`
   * wikilinks (e.g. `"health"`, `"event"`). A typed prefix selects this
   * collection deterministically, bypassing first-match-by-config-order. Omit
   * for collections that are not the target of typed foreign-key references.
   */
  type?: string
}

export interface AssetsConfig {
  /** Filesystem dir assets are written to (transform) / read from (export), relative to astroRoot. */
  publicDir: string
  /** URL prefix used in rewritten markdown image `src` values. */
  publicBase: string
  /** Folder inside the vault that stores embedded assets. */
  vaultDir: string
}

/**
 * What a dangling wikilink in a note's body, typed or not (its target names
 * no note and no published media file), does at build time. `error` hard-fails
 * the build naming the offending link; `warn` degrades to a `wikilink-missing`
 * span (the legacy behaviour).
 */
export type DanglingRefPolicy = 'error' | 'warn'

/**
 * Which symlinks in the vault the transform publishes. `inside`: those that
 * lead to a place in the vault that is not a dot file or in a dot folder.
 * `follow`: all of them, wherever they lead.
 */
export type SymlinkPolicy = 'inside' | 'follow'

export interface MarkdownVaultAstroConfig {
  /** Absolute path to the Astro project root. The file's other paths resolve from here. */
  astroRoot: string
  /** Absolute path to the Obsidian vault root. */
  vault: string
  assets: AssetsConfig
  /** Frontmatter keys whose value is a single asset reference (e.g. `cover`). */
  frontmatterAssets: string[]
  collections: CollectionMapping[]
  /** Build-time behaviour for dangling wikilinks. Default `error`. */
  danglingRefPolicy: DanglingRefPolicy
  /**
   * Which symlinks in the vault are published. Default `inside`. A collection's
   * `vaultDir` and `assets.vaultDir` may be symlinks out of the vault themselves.
   */
  symlinks?: SymlinkPolicy
}

interface RawConfig {
  astroRoot?: string
  vault?: string
  assets?: Partial<AssetsConfig>
  frontmatterAssets?: string[]
  collections?: CollectionMapping[]
  danglingRefPolicy?: DanglingRefPolicy
  symlinks?: SymlinkPolicy
}

/** The config file the CLI reads when `--config` is not given. */
export const DEFAULT_CONFIG_NAME = 'markdown-vault-astro.config.yaml'

/** The default config path under `dir`. */
export function resolveDefaultConfig(dir: string = process.cwd()): string {
  return resolve(dir, DEFAULT_CONFIG_NAME)
}

/** What a caller can decide instead of the config file. */
export interface LoadConfigOptions {
  /**
   * The vault directory, absolute or relative to the working directory. Wins over the file's
   * `vault:` key; a host with its own vault lookup passes its answer here.
   */
  vault?: string
}

/**
 * Load and normalise the YAML config, resolving all paths to absolute. The vault is
 * `options.vault`, else the file's `vault:` (relative to `astroRoot`), else `<astroRoot>/vault`.
 */
export function loadConfig(
  configPath: string,
  options: LoadConfigOptions = {},
): MarkdownVaultAstroConfig {
  const abs = isAbsolute(configPath) ? configPath : resolve(process.cwd(), configPath)
  const raw = (parse(readFileSync(abs, 'utf8')) ?? {}) as RawConfig
  const baseDir = dirname(abs)

  const astroRoot = resolve(baseDir, raw.astroRoot ?? '.')
  const vault =
    options.vault !== undefined
      ? resolve(process.cwd(), options.vault)
      : resolve(astroRoot, raw.vault ?? 'vault')

  const assets: AssetsConfig = {
    publicDir: raw.assets?.publicDir ?? 'public/assets',
    publicBase: raw.assets?.publicBase ?? '/assets',
    vaultDir: raw.assets?.vaultDir ?? '_attachments',
  }

  for (const key of ['publicDir', 'publicBase', 'vaultDir'] as const) {
    if (typeof assets[key] !== 'string')
      throw new Error(`markdown-vault-astro config: assets.${key} must be a string in ${abs}`)
  }

  if (!assets.publicBase.replace(/\/+$/, '')) {
    throw new Error(
      `markdown-vault-astro config: assets.publicBase must not be \`/\` or empty in ${abs}`,
    )
  }

  if (!raw.collections?.length) {
    throw new Error(`markdown-vault-astro config: no \`collections\` defined in ${abs}`)
  }
  validateConfig(raw, abs)
  if (
    raw.frontmatterAssets !== undefined &&
    (!Array.isArray(raw.frontmatterAssets) ||
      raw.frontmatterAssets.some((k) => typeof k !== 'string'))
  ) {
    throw new Error(
      `markdown-vault-astro config: frontmatterAssets must be a list of keys in ${abs}`,
    )
  }
  rejectNestedDirs(raw.collections, 'vaultDir', vault, abs)
  rejectNestedDirs(raw.collections, 'contentDir', astroRoot, abs)

  return {
    astroRoot,
    vault,
    assets,
    frontmatterAssets: raw.frontmatterAssets ?? [],
    collections: raw.collections.map((c) => ({ route: null, ...c })),
    danglingRefPolicy: raw.danglingRefPolicy ?? 'error',
    symlinks: raw.symlinks ?? 'inside',
  }
}

/** Throw a message naming the field and the config file for a collection or policy of the wrong shape. */
function validateConfig(raw: RawConfig, configPath: string): void {
  const bad = (what: string): never => {
    throw new Error(`markdown-vault-astro config: ${what} in ${configPath}`)
  }
  const collections: unknown = raw.collections
  if (!Array.isArray(collections)) return bad('`collections` must be a list')
  ;(collections as CollectionMapping[]).forEach((c, i) => {
    if (typeof c !== 'object' || c === null) bad(`collections[${i}] must be a mapping`)
    for (const key of ['name', 'vaultDir', 'contentDir'] as const) {
      if (typeof c[key] !== 'string' || !c[key]) {
        bad(`collections[${i}] needs a non-empty string \`${key}\``)
      }
    }
  })
  const policy = raw.danglingRefPolicy
  if (policy !== undefined && policy !== 'error' && policy !== 'warn') {
    bad(`danglingRefPolicy must be \`error\` or \`warn\`, got ${JSON.stringify(policy)}`)
  }
  const { symlinks } = raw
  if (symlinks !== undefined && symlinks !== 'inside' && symlinks !== 'follow') {
    bad(`symlinks must be \`inside\` or \`follow\`, got ${JSON.stringify(symlinks)}`)
  }
}

/** True when `a` and `b` are the same dir or one contains the other. */
export function overlaps(a: string, b: string): boolean {
  return isInside(a, b) || isInside(b, a)
}

/**
 * Reject collections whose `key` dirs are equal or nested. `--clean` empties
 * each destination dir, which would delete another collection's notes inside it.
 */
function rejectNestedDirs(
  collections: CollectionMapping[],
  key: 'vaultDir' | 'contentDir',
  root: string,
  configPath: string,
): void {
  const dirs = collections
    .filter((c) => typeof c[key] === 'string')
    .map((c) => ({ name: c.name, dir: resolve(root, c[key]) }))
  for (const [i, a] of dirs.entries()) {
    for (const b of dirs.slice(i + 1)) {
      if (overlaps(a.dir, b.dir)) {
        throw new Error(
          `markdown-vault-astro config: collections "${a.name}" and "${b.name}" have equal or nested ${key}s (${a.dir}, ${b.dir}) in ${configPath}`,
        )
      }
    }
  }
}
