/** Shared shapes for a built vault graph. Pure data — renderer-agnostic. */

export interface GraphNode {
  /** Notes: vault-relative path without `.md` ("Garden/Trees/birch").
   *  Attachments keep their extension, or are `attachment:<path>` when a note
   *  already holds that id (`scan.pdf.md` beside `scan.pdf`); ghosts are
   *  `ghost:<normalized target>`;
   *  client-synthesized tag nodes are `tag:<name>`. */
  id: string
  /** Vault-relative path with extension; '' for ghosts and tag nodes. */
  path: string
  title: string
  /** Top-level vault folder ("Garden"); '' for root files, ghosts and tag nodes. */
  folder: string
  /** Full parent directory within the vault ("Garden/Trees"). */
  dir: string
  /** Frontmatter `type`, else the immediate parent dir lowercased ("trees"),
   *  else 'note'. 'attachment' | 'ghost' | 'tag' mark the synthetic kinds and
   *  are reserved: a derived type that would claim one becomes 'note'. */
  type: string
  tags: string[]
  /** Scalar / array-of-scalar frontmatter, for selector matching and labels. */
  fm: Record<string, unknown>
  size: number
  wordCount: number
  /** Milliseconds epoch; 0 when unknown, as for ghosts and tag nodes. */
  mtime: number
  ctime: number
  inDegree: number
  outDegree: number
  unresolved?: boolean
}

export type EdgeKind = 'wikilink' | 'embed' | 'frontmatter' | 'tag'

export interface GraphEdge {
  source: string
  target: string
  kind: EdgeKind
  /** Top-level frontmatter key the link came from (kind = 'frontmatter'). */
  field?: string
  /** How many times this exact link occurs in the source note. */
  count: number
}

export interface GraphStats {
  notes: number
  attachments: number
  ghosts: number
  edges: number
  unresolvedLinks: number
  buildMs: number
}

export interface VaultGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  builtAt: number
  stats: GraphStats
}
