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
import { levelDir, oneWalk, packagesIn, repoDir, repoOf, rootRepos } from './repo.ts'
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
  const dir = n.kind === 'repo' ? await repoDir(q, n) : (n.dir ?? '')
  return codeTree(q, { id, label: n.label, dir, ...(repo ? { repo } : {}) }, n)
}

/**
 * The code at one level as a tree: the modules of the package (or repo) that holds the
 * level's directory, those inside the directory, grouped by subdirectory, plus each
 * package directly under that owner as one block sized by its own total. A repo and the
 * package at its root hold one directory, so they count as one owner. When a repo
 * owns the level, a repo nested in it is a block too, if its parent, or the model being of
 * one walk, says that it is nested there; one with no line counts is drawn as what it holds.
 * What is inside a block's directory is not drawn beside it; two packages that share a
 * directory are two blocks. The workspace root of a model of several repos is its repos as
 * blocks. `undefined` when nothing has logic lines (or the loc producer did not run).
 * Directory chains with one child collapse into one cell (`src/lib`).
 *
 * The level names the repo that was walked, as the `repo` props of a combined model do. A
 * nested repo named there owns what is beneath its directory when the nodes have no such prop.
 *
 * `ownerNode` names the owner instead of the directory; unless it is a repo, it is then the
 * only owner.
 *
 * @experimental
 */
export async function codeTree(
  q: SystemModelQuery,
  level: LevelSpec,
  ownerNode?: Node,
): Promise<ModuleCell | undefined> {
  const base = await levelDir(q, level)
  const inside = (d: string) => base === '' || d === base || d.startsWith(`${base}/`)
  const leaves: Node[] = []
  let blocks: Node[] = []
  const roots = await rootRepos(q)
  if (roots.length > 1 && base === '' && level.repo === undefined && !ownerNode) {
    blocks = roots
  } else {
    // A single-repo model's levels name no repo: it is the one there is.
    const repo =
      level.repo !== undefined
        ? await q.node(level.repo)
        : roots.length === 1
          ? roots[0]
          : undefined
    const near = await packagesIn(q, level.repo)
    const top = repo ? await repoDir(q, repo) : ''
    // The deepest package in the repo whose directory holds the level's, else the repo.
    const owner =
      ownerNode ??
      near
        .filter(
          (p) =>
            p.dir !== undefined &&
            p.dir.length >= top.length &&
            (p.dir === '' || base === p.dir || base.startsWith(`${p.dir}/`)),
        )
        .sort((a, b) => b.dir!.length - a.dir!.length)[0] ??
      repo
    if (!owner) return undefined
    const at = owner.id === repo?.id ? top : (owner.dir ?? '')
    // A workspace root's package sits beside its members under the repo, not above them.
    const owners = new Set([owner.id])
    if (!ownerNode || ownerNode.kind === 'repo') {
      const holder = owner.kind === 'repo' ? owner.id : await repoOf(q, owner)
      const same = new Set((await packagesIn(q, holder)).map((p) => p.id))
      for (const p of near) if (p.dir === at && same.has(p.id)) owners.add(p.id)
      if (repo && at === top) owners.add(repo.id)
    }
    const lines = (n: Node) => (n.props.loc as NodeLoc | undefined)?.total.logic ?? 0
    const elements = [
      ...(await q.nodes({ kind: 'package' })),
      ...(await q.nodes({ kind: 'module' })),
    ]
    const pathOf = (n: Node) => String(n.props.path ?? n.dir ?? '')
    // A repo can hold code of several walks: its own, and those of the repos it is nested in.
    let walked: unknown = top === '' ? repo?.id : undefined
    const ours = (n: Node) =>
      walked === undefined || n.props.repo === undefined || n.props.repo === walked
    const within = (n: Node) => n.dir !== undefined && inside(n.dir) && n.dir !== at
    // Where the repo's node is of the walk it is nested in, so can those of the repos in it be:
    // unless what such a repo holds in this walk does not fit the path without that prefix.
    const outer = top === '' && repo?.dir ? `${repo.dir}/` : ''
    const here = (r: Node) => {
      const cut = r.dir!.slice(outer.length)
      return elements.some(
        (n) =>
          n.parent === r.id && ours(n) && pathOf(n) !== cut && !pathOf(n).startsWith(`${cut}/`),
      )
    }
    const nested = (await q.nodes({ kind: 'repo' }))
      .filter((r) => r.dir && r.id !== repo?.id)
      .map((r) =>
        outer && r.dir!.startsWith(outer) && !here(r)
          ? { ...r, dir: r.dir!.slice(outer.length) }
          : r,
      )
      .filter(within)
      .sort((a, b) => a.dir!.length - b.dir!.length)
    // A nested repo may name no parent; in a model of one walk it is in whichever is around it.
    const guess =
      !!repo &&
      owners.has(repo.id) &&
      nested.some((r) => r.parent === undefined) &&
      (await oneWalk(q))
    const held = (n: Node) =>
      n.parent !== undefined ? owners.has(n.parent) : n.kind === 'repo' && guess
    // One with no counts cannot be a block: what it holds is drawn in its place.
    for (const r of nested) if (!lines(r) && held(r)) owners.add(r.id)
    // What is held at the level says which walk a nested repo is read from: that of its parents
    // where it is one of them.
    if (repo && walked === undefined) {
      const found = new Set(
        elements
          .filter((n) => n.parent !== undefined && owners.has(n.parent) && inside(pathOf(n)))
          .map((n) => n.props.repo),
      )
      const home = await repoOf(q, repo)
      walked = found.has(home) ? home : [...found][0]
    }
    const below = [...(await q.nodes({ kind: 'package' })), ...nested].filter(
      (n) => lines(n) > 0 && held(n) && within(n) && ours(n),
    )
    // A block counts all that is beneath its directory, so nothing there is drawn beside it. Of
    // a nested repo and the package at its root, the package is the block.
    const covers = (o: Node, path: string) => path.startsWith(`${o.dir}/`)
    blocks = below.filter(
      (n) =>
        !below.some(
          (o) =>
            covers(o, n.dir!) || (n.kind === 'repo' && o.kind === 'package' && n.dir === o.dir),
        ),
    )
    for (const parent of owners)
      for (const m of await q.nodes({ kind: 'module', parent })) {
        const path = String(m.props.path)
        if (ours(m) && inside(path) && !blocks.some((o) => covers(o, path))) leaves.push(m)
      }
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
    // A root repo's block sits at the root; a package or a nested repo at its directory.
    const at = rel(p.dir!)
    ;(at ? dirFor(at) : root).children!.push({
      name: p.label,
      path: p.dir || p.label,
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
  /**
   * A directory narrower than this, or shorter than this plus `header`, is drawn as one
   * block. Default 28.
   */
  minSide?: number
  /**
   * Two or more siblings that would each be smaller than this many square units are folded
   * into one `N more` block. Default 64 (an 8 × 8 square).
   */
  minArea?: number
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk) of `root` in a `w` × `h` box: a rectangle
 * for each cell with logic lines, parents before children. The cells below a folded one and
 * the root itself are not included.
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
  /** Largest first, keep the ones big enough and fold the rest into one. No lines, no area. */
  const visible = (all: ModuleCell[], area: number): ModuleCell[] => {
    const cells = all.filter((c) => c.logic > 0).sort((a, b) => b.logic - a.logic)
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
      const iw = r.w - 2 * pad
      const ih = r.h - header - pad
      const roomy =
        !lumps.has(r.cell) && r.w >= minSide && r.h >= minSide + header && iw > 0 && ih > 0
      const rect = { ...r, depth, folded: !!kids?.length && !roomy }
      out.push(rect)
      if (kids?.length && roomy) place(kids, r.x + pad, r.y + header, iw, ih, depth + 1)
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
