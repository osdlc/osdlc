import { buildIndex, normalizeTarget, resolveTarget } from './resolve.ts'
import type { GraphEdge, GraphNode, VaultGraph } from './types.ts'

/**
 * Extensions that become attachment nodes when something embeds/links them.
 *
 * **A copy, not the authority.** `@osdlc/markdown-link` holds the authoritative
 * list. `tests/attachment-extensions.test.ts` fails if the two disagree.
 */
export const ATTACHMENT_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'avif',
  'bmp',
  'ico',
  'tiff',
  'heic',
  'mp4',
  'webm',
  'ogv',
  'mov',
  'mkv',
  'mp3',
  'wav',
  'm4a',
  '3gp',
  'flac',
  'ogg',
  'oga',
  'opus',
  'pdf',
  'base',
  'canvas',
])

/** One inline [[wikilink]] or ![[embed]] occurrence from a note body. */
export interface GraphSourceBodyLink {
  /** Raw target as written, without alias/heading/block suffix. */
  target: string
  embed?: boolean
}

/** One wikilink found in a frontmatter value. */
export interface GraphSourceFrontmatterLink {
  target: string
  /** Top-level frontmatter key the link came from. */
  field: string
}

/**
 * The neutral per-note input `buildGraph` consumes. Producers: the
 * `fromVaultIndex` adapter over `@osdlc/markdown-corpus`, or any scanner
 * that extracts the same facts (path, frontmatter, links, tags) itself.
 */
export interface GraphSourceNote {
  /** Vault-relative path with extension ("Garden/Trees/birch.md"). */
  path: string
  /** Display title; empty/absent falls back to the filename stem. */
  title?: string | null
  /** Scalar / array-of-scalar frontmatter (see `trimFrontmatter`), copied
   *  onto the node as `fm` and consulted for `type:` derivation. */
  frontmatter?: Record<string, unknown>
  bodyLinks?: GraphSourceBodyLink[]
  frontmatterLinks?: GraphSourceFrontmatterLink[]
  tags?: string[]
  size?: number
  wordCount?: number
  /** Milliseconds epoch. */
  mtime?: number
  ctime?: number
}

/** A non-note file links may resolve to; its node appears lazily on reference. */
export interface GraphSourceAttachment {
  /** Vault-relative path with extension. */
  path: string
  size?: number
  /** Milliseconds epoch. */
  mtime?: number
  ctime?: number
}

export interface BuildGraphOptions {
  attachments?: GraphSourceAttachment[]
}

const stem = (path: string) =>
  path
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/, '')

/**
 * Words `GraphNode.type` reserves for the synthetic node kinds. A real note
 * must never derive one of them: `stats` counts kinds off that same field, and
 * consumers render by it, so a note in a folder called `Ghost/` would both be
 * counted as a ghost and drawn as one.
 */
const RESERVED_TYPES = new Set(['attachment', 'ghost', 'tag'])

/** 'note' unless the frontmatter or the parent folder says something better. */
export function deriveType(fm: Record<string, unknown>, dir: string): string {
  const declared = typeof fm.type === 'string' ? fm.type.trim() : ''
  const parent = dir.split('/').pop() ?? ''
  const derived = declared !== '' ? declared : parent.toLowerCase()
  return derived === '' || RESERVED_TYPES.has(derived.toLowerCase()) ? 'note' : derived
}

/**
 * Build the full graph payload from already-extracted note facts. Pure: no
 * filesystem access — scanning/parsing stays with the caller (or the
 * `fromVaultIndex` adapter). Link targets resolve Obsidian-style against the
 * note + attachment paths; misses become `ghost:` nodes.
 */
export function buildGraph(notes: GraphSourceNote[], options: BuildGraphOptions = {}): VaultGraph {
  const t0 = performance.now()
  const attachments = options.attachments ?? []
  const index = buildIndex([...notes.map((n) => n.path), ...attachments.map((a) => a.path)])
  const attachmentsByPath = new Map(attachments.map((a) => [a.path, a]))
  const notePaths = new Set(notes.map((n) => n.path))

  const nodes = new Map<string, GraphNode>()
  const edgeMap = new Map<string, GraphEdge>()
  let unresolvedLinks = 0

  const nodeIdFor = (path: string) =>
    path.toLowerCase().endsWith('.md') ? path.replace(/\.md$/i, '') : path

  const baseNode = (id: string, path: string): GraphNode => {
    const dirSegs = path.split('/').slice(0, -1)
    return {
      id,
      path,
      title: stem(path),
      folder: dirSegs[0] ?? '',
      dir: dirSegs.join('/'),
      type: 'note',
      tags: [],
      fm: {},
      size: 0,
      wordCount: 0,
      mtime: 0,
      ctime: 0,
      inDegree: 0,
      outDegree: 0,
    }
  }

  // Attachment nodes are created lazily — only when something references them.
  const attachmentNode = (id: string, path: string): GraphNode => {
    const node = baseNode(id, path)
    node.type = 'attachment'
    const source = attachmentsByPath.get(path)
    node.size = source?.size ?? 0
    node.mtime = source?.mtime ?? 0
    node.ctime = source?.ctime ?? 0
    return node
  }

  const ghostNode = (target: string): GraphNode => {
    const node = baseNode(`ghost:${normalizeTarget(target)}`, '')
    node.title = target
    node.type = 'ghost'
    node.folder = ''
    node.dir = ''
    node.unresolved = true
    return node
  }

  for (const note of notes) {
    const id = nodeIdFor(note.path)
    const node = baseNode(id, note.path)
    if (typeof note.title === 'string' && note.title.trim() !== '') node.title = note.title
    node.type = deriveType(note.frontmatter ?? {}, node.dir)
    node.tags = note.tags ?? []
    node.fm = note.frontmatter ?? {}
    node.size = note.size ?? 0
    node.wordCount = note.wordCount ?? 0
    node.mtime = note.mtime ?? 0
    node.ctime = note.ctime ?? 0
    nodes.set(id, node)
  }

  const attachmentIds = new Map<string, string>()
  // An attachment's id is its path, unless a note already holds that id: the
  // sidecar `scan.pdf.md` drops its `.md` and lands on `scan.pdf`. Then the
  // attachment takes `attachment:<path>`, so neither node swallows the other.
  const attachmentIdFor = (path: string): string => {
    let id = attachmentIds.get(path)
    if (id === undefined) {
      id = nodes.has(path) ? `attachment:${path}` : path
      attachmentIds.set(path, id)
      nodes.set(id, attachmentNode(id, path))
    }
    return id
  }

  for (const note of notes) {
    const sourceId = nodeIdFor(note.path)
    const links = [
      ...(note.bodyLinks ?? []).map((l) => ({
        target: l.target,
        kind: l.embed ? ('embed' as const) : ('wikilink' as const),
        field: undefined as string | undefined,
      })),
      ...(note.frontmatterLinks ?? []).map((l) => ({
        target: l.target,
        kind: 'frontmatter' as const,
        field: l.field as string | undefined,
      })),
    ]
    for (const link of links) {
      // As written in this note: an ambiguous name and a `./` or `../` target
      // resolve from where the link sits.
      const resolved = resolveTarget(index, link.target, note.path)
      let targetId: string
      if (resolved) {
        if (resolved === note.path) continue // self-links add nothing visual
        targetId = notePaths.has(resolved) ? nodeIdFor(resolved) : attachmentIdFor(resolved)
      } else {
        unresolvedLinks++
        const ghost = ghostNode(link.target)
        targetId = ghost.id
        if (!nodes.has(targetId)) nodes.set(targetId, ghost)
      }
      // NUL-joined: node ids are vault-relative paths and fields are YAML keys,
      // both of which routinely contain spaces — a space delimiter merges
      // `a b → c` with `a → b c`.
      const key = `${sourceId}\0${targetId}\0${link.kind}\0${link.field ?? ''}`
      const existing = edgeMap.get(key)
      if (existing) {
        existing.count++
      } else {
        edgeMap.set(key, {
          source: sourceId,
          target: targetId,
          kind: link.kind,
          ...(link.field ? { field: link.field } : {}),
          count: 1,
        })
      }
    }
  }

  const edges = [...edgeMap.values()]
  for (const edge of edges) {
    nodes.get(edge.source)!.outDegree++
    nodes.get(edge.target)!.inDegree++
  }

  const all = [...nodes.values()]
  return {
    nodes: all,
    edges,
    builtAt: Date.now(),
    stats: {
      notes: notes.length,
      attachments: all.filter((n) => n.type === 'attachment').length,
      ghosts: all.filter((n) => n.type === 'ghost').length,
      edges: edges.length,
      unresolvedLinks,
      buildMs: Math.round(performance.now() - t0),
    },
  }
}
