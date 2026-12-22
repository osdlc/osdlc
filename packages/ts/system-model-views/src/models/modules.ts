/**
 * The code at a level (a package, a repo, a directory) as a tree, and a squarified
 * treemap layout of it. The tree is built from the `module` nodes the loc producer
 * parents to packages and repos, grouped by directory, with each nested package as one
 * cell sized by its own total. Cell area is logic lines.
 *
 * Plain data: the Vue treemap and the docs site's SVG draw the same layout.
 */
import type { Node, NodeLoc, SystemModelQuery } from '@osdlc/system-model-contract'
import { refOf } from './build.ts'
import type { LevelSpec, ModuleCell } from './types.ts'

/**
 * Fixed categorical slot per language, so a language keeps its colour on every package
 * (colour follows the language, never its rank on one page). Others draw neutral.
 *
 * @experimental
 */
export const LANGUAGE_SLOTS: readonly string[] = [
  'TypeScript',
  'Rust',
  'Vue',
  'JavaScript',
  'Python',
  'CSS',
  'Shell',
  'HTML',
]

/**
 * The slot a language draws in, or -1 for the neutral overflow.
 *
 * @experimental
 */
export function languageSlot(language: string | undefined): number {
  return language === undefined ? -1 : LANGUAGE_SLOTS.indexOf(language)
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0)

/**
 * The module tree under element `id` (a package or a repo); see {@link codeTree}.
 *
 * @experimental
 */
export async function moduleTree(q: SystemModelQuery, id: string): Promise<ModuleCell | undefined> {
  const n = await q.node(id)
  if (!n) return undefined
  const repo =
    n.kind === 'repo' ? n.id : typeof n.props.repo === 'string' ? n.props.repo : undefined
  return codeTree(q, { id, label: n.label, dir: n.dir ?? '', ...(repo ? { repo } : {}) }, n)
}

/**
 * The code at one level as a tree: the modules of the package (or repo) that holds the
 * level's directory, those inside the directory, grouped by subdirectory, plus each
 * package directly under that owner as one block sized by its own total. The workspace
 * root of a combined model is its repos as blocks. `undefined` when nothing has logic
 * lines (or the loc producer did not run). Directory chains with one child collapse
 * into one cell (`src/lib`).
 *
 * @experimental
 */
export async function codeTree(
  q: SystemModelQuery,
  level: LevelSpec,
  ownerNode?: Node,
): Promise<ModuleCell | undefined> {
  const base = level.dir
  const inside = (d: string) => base === '' || d === base || d.startsWith(`${base}/`)
  const sameRepo = (n: Node) =>
    level.repo === undefined || n.props.repo === undefined || n.props.repo === level.repo
  let leaves: Node[] = []
  let blocks: Node[]
  if (level.repo === undefined && base === '' && !ownerNode) {
    blocks = (await q.nodes({ kind: 'repo' })).filter((r) => r.dir === '')
  } else {
    const packages = (await q.nodes({ kind: 'package' })).filter(sameRepo)
    // The deepest package whose directory holds the level's, else the repo.
    const owner =
      ownerNode ??
      packages
        .filter(
          (p) =>
            p.dir !== undefined && (p.dir === '' || base === p.dir || base.startsWith(`${p.dir}/`)),
        )
        .sort((a, b) => b.dir!.length - a.dir!.length)[0] ??
      (level.repo ? await q.node(level.repo) : undefined)
    if (!owner) return undefined
    leaves = (await q.nodes({ kind: 'module', parent: owner.id })).filter((m) =>
      inside(String(m.props.path)),
    )
    blocks = packages.filter(
      (p) =>
        p.parent === owner.id &&
        p.id !== owner.id &&
        p.dir !== undefined &&
        inside(p.dir) &&
        p.dir !== owner.dir,
    )
  }
  if (!leaves.length && !blocks.length) return undefined
  const rel = (path: string) =>
    base && path.startsWith(base + '/') ? path.slice(base.length + 1) : base === path ? '' : path

  const root: ModuleCell = {
    name: level.label,
    path: base,
    kind: 'dir',
    logic: 0,
    files: 0,
    children: [],
  }
  const dirs = new Map<string, ModuleCell>([['', root]])
  const dirFor = (path: string): ModuleCell => {
    const i = path.lastIndexOf('/')
    if (i === -1) return root
    const d = path.slice(0, i)
    let cell = dirs.get(d)
    if (!cell) {
      const parent = dirFor(d)
      cell = {
        name: d.slice(d.lastIndexOf('/') + 1),
        path: base ? `${base}/${d}` : d,
        kind: 'dir',
        logic: 0,
        files: 0,
        children: [],
      }
      parent.children!.push(cell)
      dirs.set(d, cell)
    }
    return cell
  }
  for (const m of leaves)
    dirFor(rel(String(m.props.path))).children!.push({
      name: m.label,
      path: String(m.props.path),
      kind: 'module',
      logic: num(m.props.logic),
      files: 1,
      language: String(m.props.language),
      role: String(m.props.role),
    })
  for (const p of blocks) {
    const loc = p.props.loc as NodeLoc | undefined
    // A repo block sits at the root; a package at its directory.
    const at = p.kind === 'repo' ? '' : rel(p.dir!)
    ;(at ? dirFor(at) : root).children!.push({
      name: p.label,
      path: p.kind === 'repo' ? p.label : p.dir!,
      kind: 'package',
      ref: refOf(p),
      logic: loc?.total.logic ?? 0,
      files: loc?.total.files ?? 0,
      ...(loc?.total.byLanguage[0] ? { language: loc.total.byLanguage[0].language } : {}),
    })
  }
  sum(root)
  if (!root.logic) return undefined
  prune(root)
  collapse(root)
  return root
}

function sum(c: ModuleCell): void {
  if (!c.children) return
  c.logic = 0
  c.files = 0
  for (const k of c.children) {
    sum(k)
    c.logic += k.logic
    c.files += k.files
  }
  c.children.sort((a, b) => b.logic - a.logic || a.name.localeCompare(b.name))
}

/** Cells with no logic lines have no area; leave them out. */
function prune(c: ModuleCell): void {
  if (!c.children) return
  c.children = c.children.filter((k) => k.logic > 0)
  c.children.forEach(prune)
}

function collapse(c: ModuleCell): void {
  for (const [i, k] of (c.children ?? []).entries()) {
    let cur = k
    while (cur.kind === 'dir' && cur.children?.length === 1 && cur.children[0]!.kind === 'dir') {
      const only = cur.children[0]!
      cur = { ...only, name: `${cur.name}/${only.name}` }
    }
    c.children![i] = cur
    collapse(cur)
  }
}

/**
 * One rectangle of a laid-out treemap.
 *
 * @experimental
 */
export interface TreemapRect {
  x: number
  y: number
  w: number
  h: number
  cell: ModuleCell
  depth: number
  /** True when the cell has children but too little room to draw them. */
  folded: boolean
}

/**
 * Options for `layoutTreemap`.
 *
 * @experimental
 */
export interface TreemapOptions {
  /** Space a directory keeps above its children for its name. Default 14. */
  header?: number
  /** Inset of a directory's children from its edges. Default 2. */
  pad?: number
  /** A directory smaller than this in either side is drawn as one block. Default 28. */
  minSide?: number
  /**
   * Cells that would be smaller than this many square units are folded, with their
   * siblings below them, into one `N more` block. Default 64 (an 8 × 8 square).
   */
  minArea?: number
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk) of `root` in a `w` × `h` box: every
 * cell's rectangle, parents before children. The root itself is not included.
 *
 * @experimental
 */
export function layoutTreemap(
  root: ModuleCell,
  w: number,
  h: number,
  opts: TreemapOptions = {},
): TreemapRect[] {
  const header = opts.header ?? 14
  const pad = opts.pad ?? 2
  const minSide = opts.minSide ?? 28
  const minArea = opts.minArea ?? 64
  const out: TreemapRect[] = []
  const lumps = new WeakSet<ModuleCell>()
  /** Children are sorted largest first: keep the ones big enough, fold the rest into one. */
  const visible = (cells: ModuleCell[], area: number): ModuleCell[] => {
    const total = cells.reduce((s, c) => s + c.logic, 0)
    const keep = cells.findIndex((c) => (c.logic / total) * area < minArea)
    if (keep === -1 || cells.length - keep < 2) return cells
    const rest = cells.slice(keep)
    const lump: ModuleCell = {
      name: `${rest.length} more`,
      path: '',
      kind: 'dir',
      logic: rest.reduce((s, c) => s + c.logic, 0),
      files: rest.reduce((s, c) => s + c.files, 0),
      children: rest,
    }
    lumps.add(lump)
    return [...cells.slice(0, keep), lump]
  }
  const place = (
    cells: ModuleCell[],
    x: number,
    y: number,
    w: number,
    h: number,
    depth: number,
  ) => {
    for (const r of squarify(visible(cells, w * h), x, y, w, h)) {
      const kids = r.cell.children
      const roomy = !lumps.has(r.cell) && r.w >= minSide && r.h >= minSide + header
      const rect = { ...r, depth, folded: !!kids?.length && !roomy }
      out.push(rect)
      if (kids?.length && roomy)
        place(kids, r.x + pad, r.y + header, r.w - 2 * pad, r.h - header - pad, depth + 1)
    }
  }
  place(root.children ?? [], 0, 0, w, h, 0)
  return out
}

type Placed = { x: number; y: number; w: number; h: number; cell: ModuleCell }

function squarify(cells: ModuleCell[], x: number, y: number, w: number, h: number): Placed[] {
  const total = cells.reduce((s, c) => s + c.logic, 0)
  if (!total || w <= 0 || h <= 0) return []
  const scale = (w * h) / total
  const items = cells.map((cell) => ({ cell, area: cell.logic * scale }))
  const out: Placed[] = []
  let row: typeof items = []
  const worst = (r: typeof items, side: number) => {
    const s = r.reduce((a, b) => a + b.area, 0)
    const max = Math.max(...r.map((i) => i.area))
    const min = Math.min(...r.map((i) => i.area))
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min))
  }
  const lay = () => {
    const s = row.reduce((a, b) => a + b.area, 0)
    if (w >= h) {
      const rw = s / h
      let cy = y
      for (const i of row) {
        const ih = i.area / rw
        out.push({ x, y: cy, w: rw, h: ih, cell: i.cell })
        cy += ih
      }
      x += rw
      w -= rw
    } else {
      const rh = s / w
      let cx = x
      for (const i of row) {
        const iw = i.area / rh
        out.push({ x: cx, y, w: iw, h: rh, cell: i.cell })
        cx += iw
      }
      y += rh
      h -= rh
    }
    row = []
  }
  for (const item of items) {
    const side = Math.min(w, h)
    if (row.length && worst([...row, item], side) > worst(row, side)) lay()
    row.push(item)
  }
  if (row.length) lay()
  return out
}
