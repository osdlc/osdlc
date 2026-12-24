/**
 * A module treemap as an SVG string: the one drawing both the Vue detail panel and a
 * static page show. Area is logic lines; colour is the module's language, in a fixed slot
 * per language (`LANGUAGE_SLOTS`); directories frame their children; a nested package or
 * repo is a hatched block in the colour of its largest language; a directory too small to
 * divide, and the `N more` block that small cells fold into, is one faded block. Every cell
 * carries a `<title>` with its path and counts.
 *
 * Colours are CSS custom properties (`--tm-c0`…`--tm-c7`, `--tm-n`, `--tm-ink`,
 * `--tm-bg`) so one string serves light and dark: the host sets them with
 * {@link treemapVars}. A nested package's or repo's cell carries `data-id` and,
 * when `href` names a page, a link.
 *
 * The SVG has no element ids, so a page can hold several inline and each keeps its own colours.
 */
import { categorical, ink, neutral, surface } from '@osdlc/graph-canvas-vue/palette'
import {
  LANGUAGE_SLOTS,
  languageSlot,
  layoutTreemap,
  type ModuleCell,
  type TreemapRect,
} from '@osdlc/system-model-views'
import { safeHref } from './safe-href.ts'

/**
 * Options for `treemapSvg`.
 *
 * @experimental
 */
export interface TreemapSvgOptions {
  width: number
  height: number
  /** The page of a nested package or repo. */
  href?: (cell: ModuleCell) => string | undefined
  /** Where a link opens: `_top` for an SVG embedded as its own document. */
  target?: string
  /** CSS put inside the SVG, for a standalone file that sets its own colours. */
  style?: string
}

/**
 * CSS for a standalone SVG file: its colours, light by default and dark when the reader prefers it.
 *
 * @experimental
 */
export function standaloneTreemapStyle(): string {
  const decl = (vars: Record<string, string>) =>
    Object.entries(vars)
      .map(([k, v]) => `${k}:${v}`)
      .join(';')
  return `svg{${decl(treemapVars('light'))}}@media (prefers-color-scheme:dark){svg{${decl(treemapVars('dark'))}}}`
}

/**
 * The custom properties the SVG reads, for one colour mode.
 *
 * @experimental
 */
export function treemapVars(theme: 'light' | 'dark'): Record<string, string> {
  const vars: Record<string, string> = {
    '--tm-n': neutral(theme),
    '--tm-ink': ink(theme),
    '--tm-bg': surface(theme),
  }
  categorical(theme).forEach((c, i) => (vars[`--tm-c${i}`] = c))
  return vars
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmt = (n: number) => n.toLocaleString('en-US')
const r1 = (n: number) => Math.round(n)
const r10 = (n: number) => Math.round(n * 10) / 10

function tip(c: ModuleCell): string {
  if (c.kind === 'module')
    return `${c.path} · ${c.language} · ${fmt(c.logic)} logic lines${c.role === 'tests' ? ' · tests' : ''}`
  const name = !c.path
    ? c.name
    : `${c.path}${c.kind === 'package' ? ` (${c.ref?.kind ?? 'package'})` : '/'}`
  return `${name} · ${fmt(c.logic)} logic lines in ${fmt(c.files)} files`
}

function label(r: TreemapRect): string {
  const room = Math.floor((r.w - 6) / 6.2)
  if (room < 3 || r.h < 13) return ''
  return r.cell.name.length > room ? `${r.cell.name.slice(0, room - 1)}…` : r.cell.name
}

const fillOf = (c: ModuleCell) => {
  const slot = languageSlot(c.language)
  return slot === -1 ? 'var(--tm-n)' : `var(--tm-c${slot})`
}

/** How far apart the hatch lines are along an axis: 5px measured across the lines. */
const HATCH_STEP = 5 * Math.SQRT2

/**
 * Path data for diagonal lines that fill a box. The lines are drawn out and not a `<pattern>`,
 * because a pattern is referenced by an id: with several SVGs in one page every reference finds
 * the first one, and a pattern takes its colours from where it is defined.
 */
function hatchPath(x: number, y: number, w: number, h: number): string {
  let d = ''
  // Each line holds the points where x + y is `sum`. A multiple of the step lines up the boxes.
  for (let i = Math.ceil((x + y) / HATCH_STEP); i * HATCH_STEP < x + y + w + h; i++) {
    const sum = i * HATCH_STEP
    const from = Math.max(x, sum - y - h)
    const run = r10(Math.min(x + w, sum - y) - from)
    if (run > 0) d += `M${r10(from)} ${r10(sum - from)}l${run} ${-run}`
  }
  return d
}

/**
 * What a legend explains: the languages of the tree's modules and of its nested packages and
 * repos (each has the colour of its largest language), in slot order, then Other when one of
 * those draws neutral; and whether there is a nested package or repo.
 *
 * @experimental
 */
export function treemapLegend(root: ModuleCell): {
  languages: { language: string; color: string }[]
  packages: boolean
} {
  const seen = new Set<string>()
  let packages = false
  const walk = (c: ModuleCell) => {
    if (c.kind === 'package') packages = true
    if (c.kind !== 'dir')
      seen.add(LANGUAGE_SLOTS.includes(c.language ?? '') ? c.language! : 'Other')
    c.children?.forEach(walk)
  }
  walk(root)
  return {
    languages: [
      ...LANGUAGE_SLOTS.filter((l) => seen.has(l)).map((l) => ({
        language: l,
        color: `var(--tm-c${languageSlot(l)})`,
      })),
      ...(seen.has('Other') ? [{ language: 'Other', color: 'var(--tm-n)' }] : []),
    ],
    packages,
  }
}

/**
 * Renders a treemap as a standalone SVG string.
 *
 * @experimental
 */
export function treemapSvg(root: ModuleCell, opts: TreemapSvgOptions): string {
  const { width: w, height: h } = opts
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" class="sm-tm-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(`${root.name}: ${fmt(root.logic)} logic lines by directory and module`)}" style="font:10px ui-sans-serif,sans-serif">`,
    ...(opts.style ? [`<style>${opts.style}</style>`] : []),
    `<rect width="${w}" height="${h}" fill="var(--tm-bg)"/>`,
  ]
  for (const r of layoutTreemap(root, w, h)) {
    const c = r.cell
    const inner = (inset: number) =>
      [
        r1(r.x + inset),
        r1(r.y + inset),
        r1(Math.max(0, r.w - 2 * inset)),
        r1(Math.max(0, r.h - 2 * inset)),
      ] as const
    const box = (inset: number) => {
      const [x, y, width, height] = inner(inset)
      return `x="${x}" y="${y}" width="${width}" height="${height}" rx="2"`
    }
    const hatch = c.kind === 'package' ? hatchPath(...inner(1)) : ''
    const block = c.kind !== 'dir' || r.folded
    const body = block
      ? `<rect ${box(1)} fill="${r.folded ? 'var(--tm-n)' : fillOf(c)}" fill-opacity="${r.folded ? 0.45 : 0.82}"/>` +
        (hatch
          ? `<path d="${hatch}" fill="none" stroke="var(--tm-bg)" stroke-width="0.75" stroke-opacity="0.6"/>`
          : '')
      : `<rect ${box(0.5)} fill="none" stroke="var(--tm-ink)" stroke-opacity="0.18"/>`
    const text = label(r)
    const txt = text
      ? `<text x="${r1(r.x + 4)}" y="${r1(r.y + 11)}" fill="var(--tm-ink)" font-weight="${c.kind === 'module' ? 400 : 600}" pointer-events="none">${esc(text)}</text>`
      : ''
    const g = `<g${c.ref ? ` data-id="${esc(c.ref.id)}" style="cursor:pointer"` : ''}><title>${esc(tip(c))}</title>${body}${txt}</g>`
    const to = c.kind === 'package' ? safeHref(opts.href?.(c)) : undefined
    const target = opts.target ? ` target="${esc(opts.target)}"` : ''
    parts.push(to ? `<a href="${esc(to)}"${target}>${g}</a>` : g)
  }
  parts.push('</svg>')
  return parts.join('')
}
