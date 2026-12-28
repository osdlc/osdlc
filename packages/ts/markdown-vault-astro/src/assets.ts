import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, posix } from 'node:path'
import { noteBasename as basename } from '@osdlc/markdown-render/plugins'
import { byCodeUnit, isMarkdown, walkFiles } from './walk.ts'
import type { LinkBoundary } from './walk.ts'

interface AssetRef {
  /** Path of the asset relative to the vault root (the copy source). */
  vaultPath: string
  /** Path under the site's public asset base (the copy dest + URL tail). */
  outSub: string
  /** False when the embed could not be matched to a real file in the vault. */
  resolved: boolean
}

export interface AssetIndex {
  /** Resolve an embed target (a path or a bare basename) to a concrete asset. */
  resolve(target: string): AssetRef
}

/** The index of a real vault, which also answers the other way round. */
export interface VaultAssetIndex extends AssetIndex {
  /** The vault file published at `outSub` under the public asset base, if there is one. */
  vaultPathOf(outSub: string): string | undefined
}

/**
 * The vault's asset dir as the prefix of a vault-relative path: `_attachments/`,
 * also when it is configured as `./_attachments`, and `''` for the vault root.
 */
export function assetDirPrefix(vaultAssetDir: string): string {
  const dir = posix.normalize(vaultAssetDir).replace(/\/+$/, '')
  return dir === '.' ? '' : `${dir}/`
}

/** `path` with `.`, `..` and empty segments resolved. A leading `/` or `..` is dropped, as for note links. */
function cleanPath(path: string): string {
  const segs: string[] = []
  for (const seg of path.trim().split('/')) {
    if (seg === '..') segs.pop()
    else if (seg && seg !== '.') segs.push(seg)
  }
  return segs.join('/')
}

/** The one spelling of a name that can be stored composed (`é`) or decomposed (`e` and an accent). */
const nfc = (s: string): string => s.normalize('NFC')
/** A path as the fallback lookup compares it: any case, any normalization form. */
const fold = (path: string): string => nfc(path).toLowerCase()

/**
 * Index every non-markdown file in the vault so embeds can be resolved the way
 * Obsidian resolves them — by explicit vault-relative path OR by bare basename
 * found anywhere in the vault. Assets under `vaultAssetDir` (e.g. `_attachments`)
 * map to a flat URL (the prefix is stripped, unless a file outside the asset
 * dir already has the stripped path); assets elsewhere keep their
 * vault-relative sub-path, so `images/diagram.png` → `/base/images/diagram.png`.
 * When the stripped path is another asset's too (`_attachments/x.png` beside a
 * vault-root `x.png`), the `vaultAssetDir` asset keeps its full path, so no two
 * assets share a URL. `boundary` says where symlinks may lead.
 */
export function buildAssetIndex(
  vaultRoot: string,
  vaultAssetDir: string,
  boundary?: LinkBoundary,
): VaultAssetIndex {
  const byBasename = new Map<string, string[]>()
  const allPaths = new Set<string>()
  const byNfc = new Map<string, string>()

  if (existsSync(vaultRoot)) {
    for (const { rel } of walkFiles(vaultRoot, boundary)) {
      if (isMarkdown(rel)) continue
      allPaths.add(rel)
      if (!byNfc.has(nfc(rel))) byNfc.set(nfc(rel), rel)
      const key = fold(basename(rel))
      ;(byBasename.get(key) ?? byBasename.set(key, []).get(key)!).push(rel)
    }
  }

  const assetPrefix = assetDirPrefix(vaultAssetDir)
  const outSubs = new Map<string, string>()
  for (const rel of allPaths) {
    outSubs.set(rel, rel.startsWith(assetPrefix) ? rel.slice(assetPrefix.length) : rel)
  }
  // Each pass reverts at least one stripped path to its full, unique one, so this ends.
  for (let changed = true; changed;) {
    changed = false
    const claims = new Map<string, number>()
    for (const sub of outSubs.values()) claims.set(sub, (claims.get(sub) ?? 0) + 1)
    for (const [rel, sub] of outSubs) {
      if (sub !== rel && claims.get(sub)! > 1) {
        outSubs.set(rel, rel)
        changed = true
      }
    }
  }
  const byOutSub = new Map([...outSubs].map(([rel, sub]) => [sub, rel]))
  const toOutSub = (rel: string): string => outSubs.get(rel) ?? rel
  const found = (rel: string): AssetRef => ({
    vaultPath: rel,
    outSub: toOutSub(rel),
    resolved: true,
  })

  /** The file at a vault-relative path, whichever normalization form its name is stored in. */
  const at = (path: string): string | undefined =>
    allPaths.has(path) ? path : byNfc.get(nfc(path))

  const lookup = (clean: string): string | undefined => {
    // 1. exact vault-relative path
    // 2. a path under the asset dir written without its prefix, the way
    //    export-vault writes it (the inverse of toOutSub)
    const exact = at(clean) ?? at(assetPrefix + clean)
    if (exact !== undefined) return exact
    // 3. basename found anywhere. A written directory part picks the files
    //    whose path ends with it, as Obsidian does; among the rest, prefer
    //    one already under _attachments.
    const cands = byBasename.get(fold(basename(clean)))
    if (!cands) return undefined
    const folded = fold(clean)
    const bySuffix = clean.includes('/')
      ? cands.filter((p) => fold(p) === folded || fold(p).endsWith(`/${folded}`))
      : []
    const pool = bySuffix.length ? bySuffix : cands
    return pool.find((p) => p.startsWith(assetPrefix)) ?? pool[0]
  }

  return {
    resolve(target: string): AssetRef {
      // A `#` starts a fragment, unless a file has it in its name. An embed
      // cannot name such a file, but a frontmatter path or URL can.
      const clean = cleanPath(target.split('#')[0]!)
      const whole = target.includes('#') ? lookup(cleanPath(target)) : undefined
      const rel = whole?.includes('#') ? whole : lookup(clean)
      if (rel !== undefined) return found(rel)
      // 4. unresolved — assume the conventional _attachments location so the URL
      //    is still sensible and run() reports the missing copy.
      const base = basename(clean)
      return { vaultPath: `${assetPrefix}${base}`, outSub: base, resolved: false }
    },
    vaultPathOf: (outSub) => byOutSub.get(outSub),
  }
}

/**
 * Where the transform records which file each media embed resolved to,
 * relative to the Astro root. The build-time remark plugin reads it, so the
 * placement rule above runs once, in the transform.
 */
export const ASSET_MANIFEST = '.markdown-vault-astro/assets.json'

/** Write the media manifest: embed target as written -> path under the public asset dir. */
export function writeAssetManifest(file: string, assets: Map<string, string>): void {
  const sorted = Object.fromEntries([...assets].sort(([a], [b]) => byCodeUnit(a, b)))
  mkdirSync(dirname(file), { recursive: true })
  // Written beside and renamed into place, so a reader never sees half a file.
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(sorted, null, 2)}\n`)
  renameSync(tmp, file)
}

/**
 * `target` as Astro's smartypants leaves it, so a target can be compared with
 * the manifest's, which are as written: quotes straight, `--` a dash, three or
 * more dots an ellipsis.
 */
function smartFold(target: string): string {
  return target
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/--/g, '\u2014')
    .replace(/\.{3,}/g, '\u2026')
}

/** How long a reader answers from memory before it stats the manifest again. */
const MANIFEST_RECHECK_MS = 250

/**
 * Look a media embed target up in the manifest. The file is re-read when its
 * mtime, size or inode changes (the writer renames into place, so a rewrite
 * is a new inode even within one timestamp tick), so a long-lived `astro dev`
 * server sees media the transform copies after it started. The file is stat'ed
 * at most once per `recheckMs`, not once per lookup. A missing manifest
 * answers `null` for everything. A target that is not listed as written is
 * looked up once more as smartypants would have changed it (see {@link smartFold}).
 */
export function assetManifestReader(
  file: string,
  { recheckMs = MANIFEST_RECHECK_MS }: { recheckMs?: number } = {},
): (target: string) => string | null {
  let loadedStamp = ''
  let checkedAt = -Infinity
  let present = false
  let assets: Record<string, string> = {}
  let folded = new Map<string, string>()
  return (target) => {
    const now = Date.now()
    // `now < checkedAt` is a clock that stepped back: stat again.
    if (!(now - checkedAt < recheckMs && now >= checkedAt)) {
      checkedAt = now
      try {
        const st = statSync(file)
        present = true
        const stamp = `${st.mtimeMs}:${st.size}:${st.ino}`
        if (stamp !== loadedStamp) {
          try {
            assets = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
            folded = new Map(Object.entries(assets).map(([t, sub]) => [smartFold(t), sub]))
            loadedStamp = stamp
          } catch {
            assets = {} // unreadable now: answer nothing, and read again on the next check
            folded = new Map()
            loadedStamp = ''
          }
        }
      } catch {
        present = false
      }
    }
    if (!present) return null
    if (Object.hasOwn(assets, target)) return assets[target] ?? null
    return folded.get(smartFold(target)) ?? null
  }
}
