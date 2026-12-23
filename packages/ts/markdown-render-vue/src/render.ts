/**
 * hast → VNodes.
 *
 * Never `v-html`: the tree is walked into real VNodes with `h()`, which is what
 * makes component overrides possible at all (a `<markdown-embed>` becomes a
 * live component, not an inert element). It is also the last line of defence
 * when the tree was not sanitized (`sanitize: false`, or a host-built hast): the
 * walker refuses `on*` handlers, `javascript:`-style URLs, `srcdoc`, the
 * elements that run or embed code or move where it loads from (`script`,
 * `iframe`, `object`, `embed`, `base` and their like), and SVG animation of an
 * `href` or a handler.
 *
 * Routing is table-driven and pure — {@link matchOverride} is unit-testable
 * without a DOM or a component instance. The class table itself lives in
 * `@osdlc/markdown-render`'s `routing-signals.ts`, shared with its
 * `plugins/provenance.ts`: every class and fence language that routes an
 * element here is one provenance strips off an element a note wrote, and the
 * two must not drift.
 */

import { h, type Component, type VNode } from 'vue'
import type { Position } from 'unist'

import {
  CLASS_ROUTES,
  FENCE_LANG_PROP,
  classNames,
  isSafeAssetUrl,
  isSafeLinkPath,
} from '@osdlc/markdown-render'

export interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  value?: string
  /** Where the node sits in the source; absent on a synthesized node. */
  position?: Position
}

/**
 * Component override map: route key → component.
 *
 * `undefined` is a value, not an absence: {@link matchOverride} skips a falsy
 * entry and falls through to the next key, so `{ pre: undefined }` merged over
 * the built-ins turns a built-in route back off.
 */
export type ComponentMap = Record<string, Component | undefined>

export interface RenderContext {
  /** Built-in routes with the host's `components` prop merged over them. */
  components: ComponentMap
  /** `data-line` of the nearest ancestor that had one. */
  line?: number
}

/** Attribute-name fixups where lowercasing is wrong. */
const ATTR_NAME_OVERRIDES: Record<string, string> = {
  className: 'class',
  htmlFor: 'for',
  httpEquiv: 'http-equiv',
  acceptCharset: 'accept-charset',
  xmlLang: 'xml:lang',
  xmlBase: 'xml:base',
  xmlSpace: 'xml:space',
  xmlnsXLink: 'xmlns:xlink',
  // The dash-cased SVG names that do not hyphenate at every capital.
  strokeDashArray: 'stroke-dasharray',
  strokeDashOffset: 'stroke-dashoffset',
  strokeLineCap: 'stroke-linecap',
  strokeLineJoin: 'stroke-linejoin',
  strokeMiterLimit: 'stroke-miterlimit',
}

/**
 * SVG attribute names that are genuinely camelCase in the DOM.
 *
 * HTML attribute names are case-insensitive, so lowercasing a hast property is
 * right for `colSpan` → `colspan`. SVG's are not: `viewbox` is a different
 * attribute from `viewBox`, and a browser ignores it — the graphic loses its
 * coordinate system and paints at its intrinsic size. hast carries these in
 * exactly the casing the attribute wants (`property-information`'s svg
 * schema), and the string renderer emits them unchanged, so the walker has to
 * as well or the same hast renders two different pictures.
 *
 * Only the names the attribute spells the same way hast does. The dash-cased
 * ones are {@link DASHED_SVG_ATTRS}.
 */
const CASE_SENSITIVE_SVG_ATTRS = new Set([
  'attributeName',
  'attributeType',
  'baseFrequency',
  'baseProfile',
  'calcMode',
  'clipPathUnits',
  'contentScriptType',
  'contentStyleType',
  'defaultAction',
  'diffuseConstant',
  'edgeMode',
  'externalResourcesRequired',
  'filterRes',
  'filterUnits',
  'focusHighlight',
  'glyphRef',
  'gradientTransform',
  'gradientUnits',
  'hatchContentUnits',
  'hatchUnits',
  'initialVisibility',
  'kernelMatrix',
  'kernelUnitLength',
  'keyPoints',
  'keySplines',
  'keyTimes',
  'lengthAdjust',
  'limitingConeAngle',
  'markerHeight',
  'markerUnits',
  'markerWidth',
  'maskContentUnits',
  'maskUnits',
  'mediaCharacterEncoding',
  'mediaContentEncodings',
  'mediaSize',
  'mediaTime',
  'numOctaves',
  'pathLength',
  'patternContentUnits',
  'patternTransform',
  'patternUnits',
  'pointsAtX',
  'pointsAtY',
  'pointsAtZ',
  'preserveAlpha',
  'preserveAspectRatio',
  'primitiveUnits',
  'refX',
  'refY',
  'repeatCount',
  'repeatDur',
  'requiredExtensions',
  'requiredFeatures',
  'requiredFonts',
  'requiredFormats',
  'snapshotTime',
  'specularConstant',
  'specularExponent',
  'spreadMethod',
  'startOffset',
  'stdDeviation',
  'stitchTiles',
  'surfaceScale',
  'syncBehavior',
  'syncBehaviorDefault',
  'syncMaster',
  'syncTolerance',
  'syncToleranceDefault',
  'systemLanguage',
  'tableValues',
  'targetX',
  'targetY',
  'textLength',
  'transformBehavior',
  'viewBox',
  'viewTarget',
  'xChannelSelector',
  'yChannelSelector',
  'zoomAndPan',
])

/**
 * SVG attributes that hast camelCases and the DOM hyphenates at every capital
 * (`fillOpacity` → `fill-opacity`), from `property-information`'s svg schema
 * without the ones only SVG fonts, `nav-*` or `rendering-intent` used. The few
 * that hyphenate elsewhere are in {@link ATTR_NAME_OVERRIDES}.
 */
const DASHED_SVG_ATTRS = new Set([
  'alignmentBaseline',
  'baselineShift',
  'clipPath',
  'clipRule',
  'colorInterpolation',
  'colorInterpolationFilters',
  'colorProfile',
  'colorRendering',
  'dominantBaseline',
  'enableBackground',
  'fillOpacity',
  'fillRule',
  'floodColor',
  'floodOpacity',
  'fontFamily',
  'fontSize',
  'fontSizeAdjust',
  'fontStretch',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'glyphOrientationHorizontal',
  'glyphOrientationVertical',
  'imageRendering',
  'letterSpacing',
  'lightingColor',
  'markerEnd',
  'markerMid',
  'markerStart',
  'maskType',
  'paintOrder',
  'pointerEvents',
  'shapeRendering',
  'stopColor',
  'stopOpacity',
  'strokeOpacity',
  'strokeWidth',
  'textAnchor',
  'textDecoration',
  'textRendering',
  'transformOrigin',
  'unicodeBidi',
  'vectorEffect',
  'wordSpacing',
  'writingMode',
])

/** `fooBar` → `foo-bar`: a hyphen before every capital, then lowercase. */
function hyphenate(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
}

/**
 * hast property name → DOM attribute name. hast camelCases (`dataBlockId`,
 * `colSpan`); the DOM wants `data-block-id` and `colspan`, and Vue passes
 * whatever key we give it straight to `setAttribute`. SVG has names of three
 * more shapes: {@link CASE_SENSITIVE_SVG_ATTRS} travel through untouched,
 * {@link DASHED_SVG_ATTRS} hyphenate, and `xLinkHref` is `xlink:href`.
 */
export function attrName(key: string): string {
  if (Object.hasOwn(ATTR_NAME_OVERRIDES, key)) return ATTR_NAME_OVERRIDES[key]!
  // `data*` hyphenates at every capital; `aria*` is `aria-` plus ONE lowercase
  // word (`ariaDescribedBy` → `aria-describedby`), as property-information has it.
  if (/^aria[A-Z]/.test(key)) return 'aria-' + key.slice(4).toLowerCase()
  if (/^data[A-Z]/.test(key) || DASHED_SVG_ATTRS.has(key)) return hyphenate(key)
  if (/^xLink[A-Z]/.test(key)) return 'xlink:' + key.slice(5).toLowerCase()
  if (CASE_SENSITIVE_SVG_ATTRS.has(key)) return key
  return key.toLowerCase()
}

/**
 * Every HTML attribute whose name starts with `on` is an event handler, and
 * there is no non-handler exception to carve out. Vue hands a lowercase
 * `onclick` straight to `setAttribute`, which makes it live.
 */
const EVENT_HANDLER = /^on/i

/**
 * Vue strips a leading `^` (set as an attribute) or `.` (set as a property)
 * from a prop name, so `^onclick` would arrive as `onclick` past every check
 * below. HTML gives neither a meaning.
 */
const VUE_PREFIX = /^[\^.]/

/**
 * Elements that run or embed code; Vue creates a `<script>` and the browser
 * executes it. `<base>` is here because it moves where the page's own relative
 * URLs, scripts included, load from.
 */
const CODE_ELEMENTS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'frame',
  'frameset',
  'webview',
  'base',
])

/**
 * A name the HTML parser could have given an element. Vue's server renderer
 * writes a tag name as it is, so `script ` or `img onerror=x` would come out as
 * markup, and `createElement` throws on one.
 */
const TAG_NAME = /^[a-z][^\s/>\0]*$/i

/** The name a browser acts on: inside an `<svg>`, `svg:script` is a script too. */
function localName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1).toLowerCase()
}

/** SVG animation can set a link's `href` to a script URL after every attribute was checked. */
const ANIMATION_ELEMENTS = new Set([
  'animate',
  'animatecolor',
  'animatemotion',
  'animatetransform',
  'set',
])

/**
 * An attribute value as the one string `toVueProps` writes. Empty, which no URL
 * check passes, for an object that cannot become a string.
 */
function valueText(value: unknown): string {
  try {
    return Array.isArray(value) ? value.join(' ') : String(value)
  } catch {
    return ''
  }
}

/** Is this an animation of an `href` or a handler, whatever prefix the note gave either name? */
function animatesCode(node: HastNode): boolean {
  if (!ANIMATION_ELEMENTS.has(localName(node.tagName ?? ''))) return false
  return Object.entries(node.properties ?? {}).some(([key, value]) => {
    if (key.toLowerCase() !== 'attributename') return false
    const target = localName(valueText(value).trim())
    return target === 'href' || EVENT_HANDLER.test(target)
  })
}

/** Attributes holding a URL a note could point at a script, by the check each needs. */
const LINK_ATTRS = new Set(['href', 'xlink:href', 'action', 'formaction'])
const ASSET_ATTRS = new Set(['src', 'poster'])

/**
 * Is this attribute allowed to reach the DOM? `srcdoc` is markup; a URL must
 * pass its scheme check, as the string it is written as. `protocol` is no HTML
 * attribute, but Vue sets it as the property of that name, which turns a
 * checked `mailto:` link into a `javascript:` one. `__proto__` would set the
 * prototype of the props, whose own names nothing here checks and Vue reads.
 */
function attrAllowed(name: string, value: unknown): boolean {
  if (name === 'srcdoc' || name === 'protocol' || name === '__proto__') return false
  const isLink = LINK_ATTRS.has(name)
  if (!isLink && !ASSET_ATTRS.has(name)) return true
  if (typeof value === 'boolean' || typeof value === 'number') return true
  return isLink ? isSafeLinkPath(valueText(value)) : isSafeAssetUrl(valueText(value))
}

/**
 * hast properties → props for `h()`.
 *
 * Handlers are dropped here, not left to the sanitizer. The walker is the last
 * thing between a hast tree and the DOM, and it is reachable with the tree
 * unsanitized — `options.sanitize: false` is documented, and a host may build
 * its own hast — so passing `attrName('onClick') → 'onclick'` through would be
 * a one-word XSS, with the sanitizer as the single point of failure. Refusing
 * them unconditionally costs nothing: the components that need real listeners
 * attach them themselves, after this spread.
 */
export function toVueProps(
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  if (!properties) return props
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || value === null || value === false) continue
    if (EVENT_HANDLER.test(key) || VUE_PREFIX.test(key)) continue
    const name = attrName(key)
    if (!attrAllowed(name, value)) continue
    if (name === 'class') {
      props.class = Array.isArray(value) ? value.join(' ') : String(value)
    } else if (Array.isArray(value)) {
      props[name] = value.join(' ')
    } else if (typeof value === 'object' && (LINK_ATTRS.has(name) || ASSET_ATTRS.has(name))) {
      // Such as a `URL`: written as the string that was checked.
      props[name] = valueText(value)
    } else if (name === 'download' && value === true) {
      // A string property to Vue, which would name the saved file "true".
      props[name] = ''
    } else {
      props[name] = value
    }
  }
  return props
}

/** Class list of a hast element, whatever shape `className` came in as. */
export function classList(node: HastNode): string[] {
  return classNames(node.properties)
}

/**
 * All text under a node, concatenated — for a fence's `<pre>`, its source.
 *
 * Exact for a code fence whatever the highlighter did to it: highlighting
 * splits the body into nested spans, and only the text nodes carry characters.
 */
export function hastNodeText(node: HastNode): string {
  if (node.type === 'text') return String(node.value ?? '')
  return (node.children ?? []).map(hastNodeText).join('')
}

/**
 * Route an element to an override, most specific first.
 *
 * Keys, in the order they are tried:
 *   `markdown-embed` · `lang:<fence-language>` · `math-inline` ·
 *   `a.wikilink` · `a.tag` · `div.callout` · `input.checkbox` · `<tagName>`
 *
 * `lang:` keys are how a host injects a block renderer for a fence language —
 * `{'lang:base': BasesBlock}` claims every ```base fence.
 */
export function matchOverride(
  node: HastNode,
  components: ComponentMap,
): { key: string; component: Component } | undefined {
  for (const key of routeKeys(node)) {
    const component = components[key]
    if (component) return { key, component }
  }
  return undefined
}

/**
 * Every override key this element could match, most specific first.
 *
 * The class routes come from `CLASS_ROUTES` rather than being spelled out
 * here, so provenance's strip table and this one are the same table.
 */
export function routeKeys(node: HastNode): string[] {
  const tag = node.tagName ?? ''
  const classes = classList(node)
  const keys: string[] = []

  if (tag === 'markdown-embed') keys.push('markdown-embed')
  if (tag === 'pre') {
    const lang = node.properties?.[FENCE_LANG_PROP]
    if (typeof lang === 'string' && lang) keys.push(`lang:${lang}`)
  }
  for (const route of CLASS_ROUTES) {
    if (tag === route.tag && classes.includes(route.className)) keys.push(route.key)
  }
  if (tag === 'input' && node.properties?.type === 'checkbox') keys.push('input.checkbox')
  if (tag) keys.push(tag)

  return keys
}

/** Render one hast node. Returns `null` for nodes with no visual output. */
export function renderNode(
  node: HastNode,
  context: RenderContext,
  key: string | number,
): VNode | string | null {
  if (node.type === 'text') return String(node.value ?? '')
  if (node.type !== 'element' || !node.tagName) return null
  if (!TAG_NAME.test(node.tagName)) return null
  if (CODE_ELEMENTS.has(localName(node.tagName)) || animatesCode(node)) return null

  const line = numericLine(node) ?? context.line
  // In the else branch `line` is always a number — it differs from
  // `context.line`, so `numericLine` must have produced it — but that is not
  // something the checker can narrow, and `line?: number` will not take an
  // explicit undefined.
  const childContext: RenderContext =
    line === context.line ? context : { ...context, ...(line !== undefined ? { line } : {}) }

  const routed = matchOverride(node, context.components)
  if (routed) {
    const props: Record<string, unknown> = { node, key }
    if (routed.key === 'input.checkbox') props.line = line
    return h(routed.component, props, {
      default: () => renderChildren(node.children, childContext),
    })
  }

  const props = toVueProps(node.properties)
  props.key = key
  const children = renderChildren(node.children, childContext)
  return VOID_ELEMENTS.has(node.tagName) ? h(node.tagName, props) : h(node.tagName, props, children)
}

/**
 * Render a child list, dropping nodes with no output.
 *
 * Keys come from the node, not its position. An index key makes a routed
 * component inherit a neighbour's instance whenever blocks shift: insert a
 * paragraph above a `MermaidBlock` and Vue patches the old instance's props
 * instead of unmounting it, so the rendered diagram, the copy-button state or
 * the loaded transclusion moves to a different block.
 */
export function renderChildren(
  children: HastNode[] | undefined,
  context: RenderContext,
): Array<VNode | string> {
  const out: Array<VNode | string> = []
  const seen = new Map<string, number>()
  ;(children ?? []).forEach((child, index) => {
    // Text renders to a bare string, which carries no key at all.
    const key = child.type === 'element' ? childKey(child, index, seen) : index
    const rendered = renderNode(child, context, key)
    if (rendered !== null) out.push(rendered)
  })
  return out
}

/**
 * A child's key: its identity in the source where it has one, else its tag
 * and position.
 *
 * `seen` de-duplicates within the parent. Keys that repeat are not just a Vue
 * warning but a mis-patch, and siblings CAN share an identity — a wrapping
 * list item leaves two `<li data-line="4">` next to each other.
 */
function childKey(node: HastNode, index: number, seen: Map<string, number>): string {
  const base = nodeKey(node, index)
  const count = seen.get(base) ?? 0
  seen.set(base, count + 1)
  return count === 0 ? base : `${base}~${count}`
}

/**
 * One node's key, for callers assembling their own child list —
 * `heading-sections.ts`'s `renderSections` does. `fallback` stands in when the node names
 * nothing in the source; give it something stable within the list.
 */
export function nodeKey(node: HastNode, fallback: string | number): string {
  return `${node.tagName ?? ''}:${sourceIdentity(node) ?? `#${fallback}`}`
}

/**
 * What names this node in the source: an explicit block id, an id, then the
 * `data-line` the pipeline stamps on every block — a source position, which is
 * the identity a block keeps as unrelated blocks come and go around it.
 */
function sourceIdentity(node: HastNode): string | undefined {
  const properties = node.properties
  if (!properties) return undefined
  const blockId = properties.dataBlockId
  if (typeof blockId === 'string' && blockId) return `b${blockId}`
  const id = properties.id
  if (typeof id === 'string' && id) return `i${id}`
  const line = properties.dataLine
  if (line !== undefined && line !== null && line !== '') return `l${String(line)}`
  return undefined
}

/** The `data-line` of a node as a number; `undefined` when absent, empty or not finite. */
export function numericLine(node: HastNode): number | undefined {
  const raw = node.properties?.dataLine
  if (raw === undefined || raw === null || raw === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

/**
 * Selector for what handles its own click inside a title or header that also
 * acts on one: a link, a form control, a host's own button.
 */
export const OWN_CLICK_SELECTOR = 'a, button, input, select, textarea, label, summary'

/** Elements that must not be given children. */
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
