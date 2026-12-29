import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, parse, resolve } from 'node:path'
import {
  ASSET_MANIFEST,
  assetDirPrefix,
  assetManifestReader,
  buildAssetIndex,
  writeAssetManifest,
} from './assets.ts'
import type { VaultAssetIndex } from './assets.ts'
import { overlaps } from './config.ts'
import type { MarkdownVaultAstroConfig } from './config.ts'
import type { CopyOp } from './markdown.ts'
import { rewriteFile } from './rewrite.ts'
import { isInside, walkFiles } from './walk.ts'
import type { LinkBoundary } from './walk.ts'
import { listMarkdown as listMarkdownIn } from './wikilink-ref.ts'
import type { Direction } from './rewrite.ts'

export interface RunStats {
  direction: Direction
  files: number
  /** Asset files copied, or that a dry run would copy. */
  assetsCopied: number
  /** Assets the notes name that match no file. */
  assetsMissing: string[]
  /** Files written per collection name; a collection with none has no entry. */
  byCollection: Record<string, number>
  /** Output files that were new, i.e. not in the destination before the run. */
  added: number
  /** Output files whose text differs from the destination's copy. */
  changed: number
  /** With `clean`: destination files with no counterpart in the build, as paths that start with the destination dir. A dry run only reports them; a real run deletes them (needs `yes`). */
  removed: string[]
  /** Without `clean`: destination files with no counterpart in the build, as paths that start with the destination dir; left in place. */
  orphans: string[]
}

/** Options for {@link transform} and {@link exportVault}. */
export interface RunOptions {
  /** Print per-step progress. */
  verbose?: boolean
  /** Resolve targets but write nothing. */
  dryRun?: boolean
  /**
   * Replace the destination collection/vault dir with a fresh build: built
   * aside in a sibling dir, then swapped in; skipped when the source has no
   * notes. A destination that is a symlink stays one, and the directory it
   * names is replaced. A real run that would remove destination files with no counterpart
   * in the build throws, naming them, unless `yes` is set.
   */
  clean?: boolean
  /** Let `clean` remove destination files that have no counterpart in the build. */
  yes?: boolean
  /**
   * Keep a note? Called with its collection, collection-relative path and
   * rewritten text. A rejected note is not written and its assets are not copied.
   */
  include?: (collection: string, rel: string, text: string) => boolean
}

/** Suffix of the sibling directory a `--clean` build is written to before it replaces the destination. */
const TMP_SUFFIX = '.markdown-vault-astro-tmp'
/** Suffix of the sibling dir {@link swapIn} parks the previous destination in until the new build is in place. */
const OLD_SUFFIX = '.markdown-vault-astro-old'

/** Every file under `dir` (dot files included, links not followed), as `/`-separated relative paths. */
function listAllFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name
    if (ent.isDirectory()) out.push(...listAllFiles(join(dir, ent.name), rel))
    else out.push(rel)
  }
  return out
}

/** Restore `dst` from its {@link OLD_SUFFIX} sibling when a run was killed between the two renames of {@link swapIn}. */
function recoverInterruptedSwap(dst: string): void {
  const old = `${dst}${OLD_SUFFIX}`
  if (existsSync(old) && !existsSync(dst)) renameSync(old, dst)
}

/** Put the built `tmp` dir in place of `dst`. The previous `dst` is restored if the move fails and deleted only after it succeeds. */
function swapIn(dst: string, tmp: string): void {
  const old = `${dst}${OLD_SUFFIX}`
  if (existsSync(old)) {
    throw new Error(`--clean: ${old} exists from an earlier run; restore or delete it`)
  }
  const hadDst = existsSync(dst)
  if (hadDst) renameSync(dst, old)
  try {
    renameSync(tmp, dst)
  } catch (err) {
    if (hadDst) {
      try {
        renameSync(old, dst)
      } catch (rollbackErr) {
        throw new AggregateError(
          [err, rollbackErr],
          `--clean: the swap failed and ${old} could not be put back; the next run restores it`,
        )
      }
    }
    throw err
  }
  rmSync(old, { recursive: true, force: true })
}

const listMarkdown = (dir: string, boundary?: LinkBoundary): string[] =>
  existsSync(dir) ? listMarkdownIn(dir, boundary) : []

/** `path` with links resolved, or undefined when nothing is there. */
function realPath(path: string): string | undefined {
  return existsSync(path) ? realpathSync.native(path) : undefined
}

/**
 * Where links in the vault may lead, by `config.symlinks`; undefined for
 * anywhere. The vault, and each folder the config names when a link takes it
 * out of the vault: the folder itself, or one above it (`A` for `A/B`).
 */
function vaultBoundary(config: MarkdownVaultAstroConfig): LinkBoundary | undefined {
  if (config.symlinks === 'follow') return undefined
  const vault = realPath(config.vault)
  const folders = new Set(vault === undefined ? [] : [vault])
  for (const named of [config.assets.vaultDir, ...config.collections.map((c) => c.vaultDir)]) {
    let dir = resolve(config.vault, named)
    for (;;) {
      const real = realPath(dir)
      if (real !== undefined && !(vault !== undefined && isInside(vault, real))) folders.add(real)
      const above = dirname(dir)
      if (!isInside(config.vault, above) || above === resolve(config.vault)) break
      dir = above
    }
  }
  return [...folders]
}

function collectionDirs(
  config: MarkdownVaultAstroConfig,
  direction: Direction,
  col: MarkdownVaultAstroConfig['collections'][number],
): [src: string, dst: string] {
  const vaultSide = resolve(config.vault, col.vaultDir)
  const astroSide = resolve(config.astroRoot, col.contentDir)
  return direction === 'toAstro' ? [vaultSide, astroSide] : [astroSide, vaultSide]
}

/** `realpath` of `path`, or of its nearest existing ancestor plus the rest when it does not exist yet. */
function realish(path: string): string {
  const p = resolve(path)
  try {
    return realpathSync.native(p)
  } catch {
    const parent = dirname(p)
    return parent === p ? p : join(realish(parent), basename(p))
  }
}

/** The path a symlink at `path` leads to, whether or not it exists; `path` itself when it is no symlink. */
function followLink(path: string): string {
  let at = path
  // 40 is Linux's own limit; more than that is a loop.
  for (let hops = 0; hops < 40; hops++) {
    let target: string
    try {
      target = readlinkSync(at)
    } catch {
      return at
    }
    at = resolve(realish(dirname(at)), target)
  }
  return path
}

/** A collection's source, its links resolved once for every {@link assertCleanSafe} check. */
interface CleanSource {
  src: string
  real: string
  /** Where each file the walk reaches really is; one removed since the walk is left out. */
  files: string[]
}

function cleanSource(src: string): CleanSource {
  const files: string[] = []
  for (const { full } of existsSync(src) ? walkFiles(src) : []) {
    try {
      files.push(realpathSync.native(full))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
  return { src, real: realish(src), files }
}

/**
 * Refuse `--clean` when deleting `dst` would delete more than the collection:
 * notes in one of `srcs`, every collection's source (the two are the same or
 * nested once links are resolved, or a file the walk of the source reaches
 * lives inside `dst`), or a directory that is, or contains, the vault, the Astro project, an asset directory, the working
 * directory, the home directory or a filesystem root, or that is a git root.
 */
function assertCleanSafe(
  config: MarkdownVaultAstroConfig,
  srcs: readonly CleanSource[],
  dst: string,
): void {
  const realDst = realish(followLink(dst))
  for (const { src, real, files } of srcs) {
    if (overlaps(real, realDst) || files.some((f) => isInside(realDst, f))) {
      throw new Error(`--clean refused: ${src} and ${dst} are the same or nested (links resolved)`)
    }
  }
  const protectedDirs = [
    config.vault,
    config.astroRoot,
    resolve(config.astroRoot, config.assets.publicDir),
    resolve(config.vault, config.assets.vaultDir),
    process.cwd(),
    homedir(),
  ].map(realish)
  const guarded = protectedDirs.some((p) => isInside(realDst, p))
  if (guarded || realDst === parse(realDst).root || existsSync(join(realDst, '.git'))) {
    throw new Error(
      `--clean refused: ${dst} is, or contains, the vault, the Astro project, an asset directory, the working directory or the home directory`,
    )
  }
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

/** True when `path` is a regular file, or a link to one. A path no file system takes is none. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** True when both files exist and hold the same bytes. */
function sameFile(a: string, b: string): boolean {
  if (!isFile(a) || !isFile(b) || statSync(a).size !== statSync(b).size) return false
  const [fa, fb] = [openSync(a, 'r'), openSync(b, 'r')]
  try {
    const [ba, bb] = [Buffer.alloc(1 << 16), Buffer.alloc(1 << 16)]
    for (;;) {
      const n = readSync(fa, ba)
      if (n !== readSync(fb, bb) || !ba.subarray(0, n).equals(bb.subarray(0, n))) return false
      if (n === 0) return true
    }
  } finally {
    closeSync(fa)
    closeSync(fb)
  }
}

/** A place for one published file in the vault, or `null` when another file has it. */
interface VaultPlace {
  to: { root: string; rel: string } | null
  /** The vault's own file, kept, that the exported `![[embed]]` names instead of the published one. */
  taken?: string
}

/**
 * Where export-vault puts the file published at `sub`, so that the vault's
 * `![[sub]]` names it again. That is the asset dir, except for:
 *
 *   - a file the vault already has, with the same bytes, at the path the
 *     transform publishes there (`images/d.png`): it stays the only copy.
 *   - `x.png` published beside `_attachments/x.png`, which has that prefix
 *     only because the flat path was taken: `x.png` goes to the vault root and
 *     the other to the asset dir.
 *
 * The one file this replaces with another is the file in the asset dir that the
 * transform publishes at `sub`, or that `sub` names in full. `removed` holds
 * what `--clean` takes out of the vault, which a dry run still finds there.
 */
function vaultPlace(
  config: MarkdownVaultAstroConfig,
  index: VaultAssetIndex,
  published: ReadonlySet<string>,
  removed: ReadonlySet<string>,
  from: string,
  sub: string,
): VaultPlace {
  const prefix = assetDirPrefix(config.assets.vaultDir)
  const vaultFile = (rel: string): string => join(config.vault, rel)
  const inVault = (rel: string) => ({ to: { root: config.vault, rel } })
  const isGone = (rel: string) => removed.has(vaultFile(rel)) || !existsSync(vaultFile(rel))
  if (prefix && published.has(prefix + sub)) {
    const free = isGone(sub) || sameFile(from, vaultFile(sub))
    return free ? inVault(sub) : { to: null, taken: sub }
  }
  const existing = index.vaultPathOf(sub)
  if (existing?.startsWith(prefix)) return inVault(existing)
  const rel = sub.startsWith(prefix) ? sub.slice(prefix.length) : sub
  const to = { root: resolve(config.vault, config.assets.vaultDir), rel }
  if (existing === undefined) return { to }
  const gone = isGone(existing)
  if (!gone && sameFile(from, vaultFile(existing))) return inVault(existing)
  const target = join(to.root, rel)
  const free = !existsSync(target) || sameFile(from, target)
  if (gone) return free ? { to } : { to: null, taken: prefix + rel }
  return { to: free ? to : null, taken: existing }
}

/** Core engine shared by `transform` (toAstro) and `exportVault` (toVault). */
function run(config: MarkdownVaultAstroConfig, direction: Direction, opts: RunOptions): RunStats {
  const log = (msg: string) => {
    if (opts.verbose) console.log(msg)
  }

  // toAstro: assets live anywhere in the vault, so the source root is the vault
  // root (embeds are resolved to vault-relative paths). toVault: pull from the
  // published public dir; vaultPlace says where each file goes.
  const publicDir = resolve(config.astroRoot, config.assets.publicDir)
  const copySrcRoot = direction === 'toAstro' ? config.vault : publicDir

  const boundary = direction === 'toAstro' ? vaultBoundary(config) : undefined
  const vaultIndex = buildAssetIndex(config.vault, config.assets.vaultDir, boundary)
  const assetIndex = direction === 'toAstro' ? vaultIndex : undefined
  // toVault: the transform's manifest says where each media embed was published.
  const mediaPath =
    direction === 'toVault'
      ? assetManifestReader(resolve(config.astroRoot, ASSET_MANIFEST))
      : undefined

  const stats: RunStats = {
    direction,
    files: 0,
    assetsCopied: 0,
    assetsMissing: [],
    byCollection: {},
    added: 0,
    changed: 0,
    removed: [],
    orphans: [],
  }
  const swapClean = Boolean(opts.clean && !opts.dryRun)
  const staged: Array<{ dst: string; tmp: string }> = []
  const copies = new Map<string, CopyOp>()
  const missing = new Set<string>()
  const assets = new Map<string, string>()

  // Checked before anything is deleted, so a bad collection cannot leave a half-cleaned tree.
  if (opts.clean && !opts.dryRun) {
    const dirs = config.collections.map((col) => collectionDirs(config, direction, col))
    const srcs = dirs.map(([src]) => cleanSource(src))
    for (const [i, [, dst]] of dirs.entries()) {
      assertCleanSafe(config, srcs, dst)
      // Links can make two destinations one, and each swap would delete the other's build.
      for (const [, other] of dirs.slice(i + 1)) {
        if (overlaps(realish(followLink(dst)), realish(followLink(other)))) {
          throw new Error(
            `--clean refused: ${dst} and ${other} are the same or nested (links resolved)`,
          )
        }
      }
    }
  }

  try {
    for (const col of config.collections) {
      const [srcDir, dstDir] = collectionDirs(config, direction, col)

      // Only the swap needs the link's target: reads and writes go through the link.
      const realDst = followLink(dstDir)
      if (!opts.dryRun) recoverInterruptedSwap(realDst)
      const files = listMarkdown(srcDir, boundary)
      if (!files.length) {
        log(`  · ${col.name}: no files in ${srcDir}`)
        // A missing or empty source never cleans: a wrong path or a fresh clone would wipe the output.
        if (opts.clean && existsSync(dstDir) && listMarkdown(dstDir).length) {
          console.warn(`${col.name}: --clean skipped, ${srcDir} has no notes; ${dstDir} kept`)
        }
        continue
      }

      const outDir = swapClean ? `${realDst}${TMP_SUFFIX}` : dstDir
      if (swapClean) {
        rmSync(outDir, { recursive: true, force: true })
        ensureDir(outDir)
        staged.push({ dst: realDst, tmp: outDir })
      }
      const existing = new Set(listAllFiles(dstDir))
      const built = new Set<string>()

      for (const rel of files) {
        const text = readFileSync(join(srcDir, rel), 'utf8')
        const res = rewriteFile(text, {
          direction,
          publicBase: config.assets.publicBase,
          frontmatterAssets: config.frontmatterAssets,
          ...(assetIndex ? { assetIndex } : {}),
          ...(mediaPath ? { mediaPath } : {}),
        })
        if (opts.include && !opts.include(col.name, rel, res.text)) continue
        for (const c of res.copies) copies.set(`${c.srcRel}\u0000${c.destRel}`, c)
        res.missing.forEach((m) => missing.add(m))
        for (const [target, outSub] of Object.entries(res.assets)) assets.set(target, outSub)

        built.add(rel)
        if (!existing.has(rel)) stats.added += 1
        else if (readFileSync(join(dstDir, rel), 'utf8') !== res.text) stats.changed += 1

        if (!opts.dryRun) {
          const outPath = join(outDir, rel)
          ensureDir(join(outPath, '..'))
          writeFileSync(outPath, res.text)
        }
        stats.files += 1
        stats.byCollection[col.name] = (stats.byCollection[col.name] ?? 0) + 1
      }
      const unmatched = [...existing]
        .filter((rel) => !built.has(rel))
        .map((rel) => join(dstDir, rel))
      if (opts.clean) stats.removed.push(...unmatched)
      else {
        stats.orphans.push(...unmatched)
        if (unmatched.length) {
          console.warn(
            `${col.name}: ${unmatched.length} file(s) in ${dstDir} have no source; --clean would remove them`,
          )
        }
      }
      log(`  · ${col.name}: ${stats.byCollection[col.name] ?? 0} files`)
    }

    if (swapClean && stats.removed.length && !opts.yes) {
      throw new Error(
        `--clean would remove ${stats.removed.length} file(s) with no source; nothing was changed. Pass --yes to remove them, or --dry-run for the report:\n${stats.removed.map((f) => `  ${f}`).join('\n')}`,
      )
    }
  } catch (err) {
    for (const { tmp } of staged) rmSync(tmp, { recursive: true, force: true })
    throw err
  }
  try {
    for (const { dst, tmp } of staged) swapIn(dst, tmp)
  } finally {
    for (const { tmp } of staged) rmSync(tmp, { recursive: true, force: true })
  }

  // Copy only the assets actually referenced, preserving sub-paths.
  const failed = new Set<string>()
  const published = new Set(
    [...copies.values()].filter((c) => isFile(join(copySrcRoot, c.srcRel))).map((c) => c.destRel),
  )
  const removed = new Set(stats.removed)
  for (const c of copies.values()) {
    const from = join(copySrcRoot, c.srcRel)
    const { to: place, taken }: VaultPlace =
      direction === 'toAstro'
        ? { to: { root: publicDir, rel: c.destRel } }
        : vaultPlace(config, vaultIndex, published, removed, from, c.destRel)
    // A `..` in a published URL must not reach outside the copy roots.
    if (
      !isInside(copySrcRoot, from) ||
      !isFile(from) ||
      (place && !isInside(place.root, join(place.root, place.rel)))
    ) {
      missing.add(c.srcRel)
      failed.add(c.destRel)
      continue
    }
    if (taken !== undefined) {
      const where = place ? `was put at ${join(place.root, place.rel)}` : 'was not copied'
      console.warn(
        `${join(config.vault, taken)} is not the file published as ${c.destRel} and was kept; the published file ${where}, and the exported notes show the vault's own`,
      )
    }
    if (!place) continue
    if (!opts.dryRun) {
      const to = join(place.root, place.rel)
      ensureDir(dirname(to))
      copyFileSync(from, to)
    }
    stats.assetsCopied += 1
  }

  // The build reads this to point each media embed at its copy. Only files
  // that were copied are listed, so the rest render as missing attachments.
  // Nothing produced (wrong or empty vault) keeps the previous manifest, like the clean guard.
  if (direction === 'toAstro' && !opts.dryRun && stats.files > 0) {
    for (const [target, outSub] of assets) if (failed.has(outSub)) assets.delete(target)
    writeAssetManifest(resolve(config.astroRoot, ASSET_MANIFEST), assets)
  }

  stats.assetsMissing = [...missing]
  return stats
}

/** Map an Obsidian vault into Astro content collections (the build input). */
export function transform(config: MarkdownVaultAstroConfig, opts: RunOptions = {}): RunStats {
  return run(config, 'toAstro', opts)
}

/**
 * Export existing Astro content collections back into a canonical vault.
 *
 * @experimental Outside the stable API; it may change in a minor release.
 */
export function exportVault(config: MarkdownVaultAstroConfig, opts: RunOptions = {}): RunStats {
  return run(config, 'toVault', opts)
}
