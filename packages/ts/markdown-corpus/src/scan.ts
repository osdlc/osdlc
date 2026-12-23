/**
 * Vault scanner: walk a directory of markdown files and build the in-memory
 * index: file metadata, frontmatter properties, tags (frontmatter and inline),
 * outgoing links and embeds, and backlinks.
 *
 * Node's `fs` and `path` modules load inside `scanVault` (see `nodeIo`), never
 * at the top. The rest of this module — the types, the frontmatter, tag and
 * link helpers, and the link resolver — is environment-free, and
 * `./from-data.ts` reuses it so an index built from caller data is normalized
 * the same way. A browser importing the package for `createVaultIndex`
 * therefore reaches this file, and a top-level
 * `import ... from 'node:fs/promises'` makes that a build error: a bundler
 * stubs the module out and then cannot find `readdir` on the stub.
 */

import { splitLenient } from '@osdlc/frontmatter-lossless'
import { DEFAULT_TAG_DIALECT, type TagDialect, inlineTags } from '@osdlc/markdown-tags'
import { bodyLinksSpanned } from '@osdlc/markdown-link'
import YAML from 'yaml'

/**
 * What the scanner knows about one file: its names, location and size.
 *
 * @experimental
 */
export interface FileMeta {
  /** File name including extension, such as `Plan.md`. */
  name: string
  /** File name without extension, such as `Plan`. */
  basename: string
  /** Vault-relative path including extension, always '/'-separated. */
  path: string
  /** Vault-relative folder, '' for vault root. */
  folder: string
  /** Extension without the leading dot, e.g. 'md'. */
  ext: string
  /** Size in bytes. */
  size: number
  /** When the file was created (its birth time, not Node's `ctime`). */
  ctime: Date
  /** When the content was last changed. */
  mtime: Date
}

/**
 * One outgoing link or embed: the target as written, the note it resolved
 * to, and the alias.
 *
 * @experimental
 */
export interface LinkRef {
  /** Raw link target as written, without alias/heading/block suffix. */
  target: string
  /** Resolved vault-relative path, if the target exists in the vault. */
  path: string | null
  /** Display alias if one was written. */
  display: string | null
}

/**
 * One file in the vault, with its frontmatter, tags, links, embeds and
 * backlinks. A markdown file is one with the extension `md`, in any case. Any
 * other file has empty properties, tags, links and embeds, but can have
 * backlinks.
 *
 * @experimental
 */
export interface VaultNote {
  file: FileMeta
  /** Parsed frontmatter (empty object when absent or malformed). */
  properties: Record<string, unknown>
  /** Normalized tags without '#': frontmatter + inline, deduped, original case. */
  tags: string[]
  /** Outgoing [[wikilinks]] (excluding embeds). */
  links: LinkRef[]
  /** Outgoing ![[embeds]]. */
  embeds: LinkRef[]
  /** Vault-relative paths of the other notes that link to or embed this one. */
  backlinks: string[]
}

/**
 * The result of a scan: every note, and a lookup by vault-relative path. The
 * fields are plain, so any provider that fills them in can stand in for
 * `scanVault`.
 *
 * @experimental
 */
export interface VaultIndex {
  /** The folder that was scanned, as given. */
  root: string
  notes: VaultNote[]
  /** Lookup by vault-relative path. */
  byPath: Map<string, VaultNote>
}

/** Whether a file with the extension `ext` is a markdown note. */
function isMarkdown(ext: string): boolean {
  return ext.toLowerCase() === 'md'
}

const SKIPPED_DIRS = new Set(['.obsidian', '.git', '.trash', 'node_modules'])

/**
 * The YAML frontmatter of `content` as an object. Returns `{}` when there is
 * no frontmatter, the YAML is invalid, or it is not a mapping. A byte-order
 * mark, padded fences and leading blank lines are tolerated.
 *
 * @experimental
 */
export function parseFrontmatter(content: string): Record<string, unknown> {
  // Lenient framing: hand-authored vault notes drift into BOMs, padded
  // fences, and leading blank lines, and a read-only scan should still see
  // their properties.
  const yaml = splitLenient(content)?.yaml
  if (yaml === undefined) return {}
  try {
    // `logLevel: 'error'` still throws on invalid YAML. It stops `yaml` from
    // emitting process warnings, such as one for each unknown `!tag`.
    const parsed = YAML.parse(yaml, { logLevel: 'error' })
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Strip one leading '#' from each tag, and leave out a tag with no name. */
export function normalizeTags(tags: string[]): string[] {
  return tags.map((t) => t.replace(/^#/, '')).filter((t) => t !== '')
}

/** The tags under the `tags` key, or under `tag` when `tags` is absent or null. */
export function frontmatterTags(properties: Record<string, unknown>): string[] {
  const raw = properties.tags ?? properties.tag
  if (typeof raw === 'string' || typeof raw === 'number') {
    // Comma- or space-separated string form.
    return normalizeTags(String(raw).split(/[,\s]+/))
  }
  if (Array.isArray(raw)) {
    return normalizeTags(
      raw
        .filter((t): t is string | number => typeof t === 'string' || typeof t === 'number')
        .map(String),
    )
  }
  return []
}

/**
 * Inline `#tags` in a body, by `@osdlc/markdown-tags`. Default dialect `obsidian`.
 *
 * @experimental
 */
export function extractInlineTags(
  body: string,
  tagDialect: TagDialect = DEFAULT_TAG_DIALECT,
): string[] {
  return inlineTags(body, tagDialect)
}

/**
 * Outgoing `[[wikilinks]]` and `![[embeds]]`, by `@osdlc/markdown-link`, which
 * skips code. Markdown links are left out: `LinkRef` means a wikilink. The
 * returned `path` is always null; `scanVault` and `createVaultIndex` fill it.
 *
 * @experimental
 */
export function extractLinks(body: string): { links: LinkRef[]; embeds: LinkRef[] } {
  const links: LinkRef[] = []
  const embeds: LinkRef[] = []
  for (const link of bodyLinksSpanned(body)) {
    if (link.kind === 'markdown') continue
    ;(link.kind === 'embed' ? embeds : links).push({
      target: link.target,
      path: null,
      display: link.alias,
    })
  }
  return { links, embeds }
}

/** Node's filesystem and path modules, as `scanVault` uses them. */
interface NodeIo {
  fs: typeof import('node:fs/promises')
  path: typeof import('node:path')
}

let nodeIoOnce: Promise<NodeIo> | null = null

/** Load Node's IO modules, once per process. See the module note above. */
function nodeIo(): Promise<NodeIo> {
  nodeIoOnce ??= (async () => ({
    fs: await import('node:fs/promises'),
    path: await import('node:path'),
  }))()
  return nodeIoOnce
}

async function walk(
  dir: string,
  realDir: string,
  filesOut: string[],
  io: NodeIo,
  ancestorRealDirs: Set<string>,
): Promise<void> {
  ancestorRealDirs.add(realDir)
  const entries = await io.fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue
    const full = io.path.join(dir, entry.name)
    // `readdir` types a symlink as neither file nor directory, so its target
    // decides which arm it takes; `stat` throws on a broken link, so it is skipped.
    const kind = entry.isSymbolicLink() ? await io.fs.stat(full).catch(() => null) : entry
    if (kind === null) continue
    if (kind.isDirectory()) {
      // A real subdirectory of a real path is itself real, so only a symlink
      // needs the `realpath` call. The check below is for every directory: a
      // symlink to a folder above the root leads back to the root, which is an
      // ordinary entry of that folder.
      const childRealDir = entry.isSymbolicLink()
        ? await io.fs.realpath(full)
        : io.path.join(realDir, entry.name)
      if (ancestorRealDirs.has(childRealDir)) continue
      await walk(full, childRealDir, filesOut, io, ancestorRealDirs)
    } else if (kind.isFile()) {
      filesOut.push(full)
    }
  }
  ancestorRealDirs.delete(realDir)
}

function toVaultPath(root: string, absolute: string, path: NodeIo['path']): string {
  return path.relative(root, absolute).split(path.sep).join('/')
}

/**
 * Options for {@link scanVault}.
 *
 * @experimental
 */
export interface ScanOptions {
  /** Additionally index non-markdown files (file metadata and backlinks only). Default true. */
  includeNonMarkdown?: boolean
  /**
   * Which inline `#tag` rule to read: `obsidian` (the default), `unicode` or
   * `ascii`, as `@osdlc/markdown-tags` defines them.
   */
  tagDialect?: TagDialect
}

/**
 * Walks the folder `root` and returns the index of its notes.
 *
 * The walk skips entries whose name starts with a dot, `node_modules` and
 * `.trash`. It keeps folders whose name starts with an underscore and ignores
 * Obsidian's excluded-files setting. It follows a symbolic link to a file or a
 * folder, including one that points outside `root`, and skips a link that
 * would loop back into a folder already being walked or that is broken. It
 * reads every markdown file (`.md`, in any case) whole, with no size limit. Use it on folders you
 * trust.
 *
 * Rejects when `root` cannot be read, or when a file or folder that was listed
 * cannot be read.
 *
 * @experimental
 */
export async function scanVault(root: string, options: ScanOptions = {}): Promise<VaultIndex> {
  const io = await nodeIo()
  const includeNonMarkdown = options.includeNonMarkdown ?? true
  const files: string[] = []
  await walk(root, await io.fs.realpath(root), files, io, new Set())
  files.sort()

  const notes: VaultNote[] = []
  for (const absolute of files) {
    const vaultPath = toVaultPath(root, absolute, io.path)
    const lastSlash = vaultPath.lastIndexOf('/')
    const fileName = lastSlash === -1 ? vaultPath : vaultPath.slice(lastSlash + 1)
    const lastDot = fileName.lastIndexOf('.')
    const ext = lastDot === -1 ? '' : fileName.slice(lastDot + 1)
    const markdown = isMarkdown(ext)
    if (!markdown && !includeNonMarkdown) continue

    const stats = await io.fs.stat(absolute)
    const meta: FileMeta = {
      name: fileName,
      basename: lastDot === -1 ? fileName : fileName.slice(0, lastDot),
      path: vaultPath,
      folder: lastSlash === -1 ? '' : vaultPath.slice(0, lastSlash),
      ext,
      size: stats.size,
      ctime: stats.birthtime,
      mtime: stats.mtime,
    }

    if (!markdown) {
      notes.push({ file: meta, properties: {}, tags: [], links: [], embeds: [], backlinks: [] })
      continue
    }

    const content = await io.fs.readFile(absolute, 'utf8')
    const properties = parseFrontmatter(content)
    const body = splitLenient(content)?.body ?? content
    const { links, embeds } = extractLinks(body)
    const tags = [
      ...new Set([...frontmatterTags(properties), ...inlineTags(body, options.tagDialect)]),
    ]
    notes.push({ file: meta, properties, tags, links, embeds, backlinks: [] })
  }

  const index: VaultIndex = { root, notes, byPath: new Map(notes.map((n) => [n.file.path, n])) }
  resolveVaultLinks(index)
  return index
}

/**
 * `target` ('./x', '../y/z') joined onto the vault folder `folder`, as a
 * vault-relative path, or null when it climbs out of the vault.
 */
function relativeToFolder(folder: string, target: string): string | null {
  const parts = folder === '' ? [] : folder.split('/')
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else {
      parts.push(segment)
    }
  }
  return parts.join('/')
}

/**
 * The scanner's link-target resolver over `index`: a target as written (no
 * alias or heading suffix) to the note it names, or null. `resolveVaultLinks`
 * resolves every body link with it, and a consumer resolving a link it found
 * elsewhere — a frontmatter value, an expression argument — uses it too, so the
 * same target lands on the same note wherever it was written. A relative
 * target ('./sib', '../b/note') is read from `from`'s folder, or from the vault
 * root when no `from` is given.
 *
 * When more than one file matches, the shortest path wins, wherever the link is
 * written. The basename table is built on the first target that needs it and
 * reused after that, so build a resolver per pass over an index rather than
 * holding one across changes to it.
 *
 * @experimental
 */
export function createLinkResolver(
  index: VaultIndex,
): (target: string, from?: VaultNote) => VaultNote | null {
  let byNameOnce: Map<string, VaultNote[]> | null = null
  const byName = (): Map<string, VaultNote[]> => {
    if (byNameOnce) return byNameOnce
    byNameOnce = new Map()
    for (const note of index.notes) {
      const key = note.file.basename.toLowerCase()
      const list = byNameOnce.get(key) ?? []
      list.push(note)
      byNameOnce.set(key, list)
    }
    return byNameOnce
  }

  return (target: string, from?: VaultNote): VaultNote | null => {
    let clean = target.replace(/\\/g, '/').replace(/^\//, '')
    const anchored = /^\.\.?\//.test(clean)
    if (anchored) {
      // A relative target ('./sib', '../b/note', Obsidian's relative link
      // format) names a path from the linking note's folder. It resolves to one
      // vault path, and only a file at that path matches it.
      const relative = relativeToFolder(from?.file.folder ?? '', clean)
      if (relative === null) return null
      clean = relative
    }
    const lastSlash = clean.lastIndexOf('/')
    const name = (lastSlash === -1 ? clean : clean.slice(lastSlash + 1)).toLowerCase()
    const withoutExt = name.replace(/\.[^.]+$/, '')
    const hasExtension = withoutExt !== name

    // An extensionless target means the '.md' note before a bare file of that
    // name. A target with no folder can name a note in any folder, so a bare file
    // at the vault root ('TODO') waits until no note matches.
    const qualified = anchored || lastSlash !== -1
    const bareAtPath = hasExtension ? undefined : index.byPath.get(clean)
    const direct = hasExtension
      ? (index.byPath.get(clean) ?? index.byPath.get(`${clean}.md`))
      : (index.byPath.get(`${clean}.md`) ?? (qualified ? bareAtPath : undefined))
    if (direct) return direct

    // `byName` is keyed on basename — the file name with its extension removed —
    // so a target that names a file with its extension ('note.png') only reaches
    // that file once the extension comes off. Those exact-file-name matches are
    // tried first, so an image embed can't land on a same-basename note. The
    // fallback bucket is the name with a trailing '.md' removed, which is what an
    // extensionless target ('note') and a dotted basename ('v1.2') both key on;
    // it holds '.md' notes, then files with no extension ('Makefile'), since a
    // target that names no extension cannot mean 'note.png'.
    const exact = hasExtension
      ? (byName().get(withoutExt) ?? []).filter((c) => c.file.name.toLowerCase() === name)
      : []
    const looseBucket = byName().get(name.replace(/\.md$/, '')) ?? []
    const loose = looseBucket.filter((c) => isMarkdown(c.file.ext))
    const bare = looseBucket.filter((c) => c.file.ext === '')

    const pick = (candidates: VaultNote[]): VaultNote | null => {
      if (qualified) {
        // A folder-qualified target names a run of whole path segments, so a
        // match has to start on a segment boundary: 'aab/note.md' ends with the
        // string 'b/note.md' but sits in no folder named 'b'. An extensionless
        // target means the '.md' file first; one written with an extension means
        // that file first. A folder that matches no candidate leaves the target
        // unresolved rather than falling back to any same-basename file.
        const lower = clean.toLowerCase()
        const suffixes = hasExtension ? [lower, `${lower}.md`] : [`${lower}.md`, lower]
        for (const suffix of suffixes) {
          const hit = shortestPath(
            candidates.filter((c) => {
              const path = c.file.path.toLowerCase()
              return path === suffix || (!anchored && path.endsWith(`/${suffix}`))
            }),
          )
          if (hit) return hit
        }
        return null
      }
      return shortestPath(candidates)
    }

    return pick(exact) ?? pick(loose) ?? bareAtPath ?? pick(bare)
  }
}

/** The note with the shortest path, the first of them on a tie, or null for none. */
function shortestPath(notes: VaultNote[]): VaultNote | null {
  let shortest: VaultNote | null = null
  for (const note of notes) {
    if (!shortest || note.file.path.length < shortest.file.path.length) shortest = note
  }
  return shortest
}

/**
 * Resolve link targets to vault paths and populate backlinks, in place, over
 * an already-built index. Shared by `scanVault` and `createVaultIndex`.
 */
export function resolveVaultLinks(index: VaultIndex): void {
  const resolve = createLinkResolver(index)
  for (const note of index.notes) {
    for (const ref of [...note.links, ...note.embeds]) {
      const resolved = resolve(ref.target, note)
      if (resolved) {
        ref.path = resolved.file.path
        if (resolved !== note && !resolved.backlinks.includes(note.file.path)) {
          resolved.backlinks.push(note.file.path)
        }
      }
    }
  }
}
