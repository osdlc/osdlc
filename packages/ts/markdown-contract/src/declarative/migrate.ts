/**
 * The migration from YAML contract version 1 to version 2, behind `markdown-contract migrate`.
 * It works on the YAML document, so key order survives, and so do comments, except one on a key
 * that is dropped, which a warning repeats. Two cases need care:
 * - Required fields: v1 fields are required unless marked `optional:`. v2 lists the required
 *   ones in `required: [...]`.
 * - Bounds beside a `format`: v1 ignored `min`, `max` and `pattern` next to a `format`, but v2
 *   would apply them, so they are dropped with a warning and the findings stay the same.
 */
import {
  type Document,
  isAlias,
  isNode,
  Pair,
  parseDocument,
  Scalar,
  stringify as stringifyYaml,
  visit,
  YAMLMap,
  YAMLSeq,
} from 'yaml'

import { loadConfig } from './config.js'
import { compileContractObject } from './compile.js'
import { parseDeclarativeDoc } from './parse.js'

const LEAF_KEYS = new Set(['table', 'list', 'code', 'maxWords'])

interface Cx {
  doc: Document
  file: string
  warnings: string[]
  /** The mappings that had `optional: true`, collected before any key is dropped. */
  optional: Set<unknown>
}

const isMap = (v: unknown): v is YAMLMap => v instanceof YAMLMap
const isSeq = (v: unknown): v is YAMLSeq => v instanceof YAMLSeq

const keyOf = (p: Pair): string => String((p.key as Scalar).value)

function getPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((p) => keyOf(p) === key)
}
function has(map: YAMLMap, key: string): boolean {
  return getPair(map, key) !== undefined
}
function scalarOf(map: YAMLMap, key: string): unknown {
  const p = getPair(map, key)
  return p && p.value instanceof Scalar ? (p.value as Scalar).value : undefined
}
function renameKey(map: YAMLMap, from: string, to: string): void {
  const p = getPair(map, from)
  if (p) (p.key as Scalar).value = to
}
/** Changes a scalar value in place, which keeps a comment on it. */
function setScalar(map: YAMLMap, key: string, value: unknown): void {
  const p = getPair(map, key)
  if (p?.value instanceof Scalar) p.value.value = value
}
/**
 * Writes out each alias of a scalar (`strict: *t` as `strict: true`), so the rewrite reads its
 * value and a later change to the anchored scalar does not reach it. An alias of a mapping or a
 * list stays.
 */
function writeOutScalarAliases(doc: Document): void {
  const anchored = new Map<string, unknown>()
  visit(doc, (_, node) => {
    if (!isNode(node)) return undefined
    if (!isAlias(node)) {
      if (node.anchor !== undefined) anchored.set(node.anchor, node)
      return undefined
    }
    const target = anchored.get(node.source)
    if (!(target instanceof Scalar)) return undefined
    const copy = target.clone() as Scalar
    delete copy.anchor
    if (copy.value === null) copy.source = 'null' // an empty value would vanish from a list
    const { commentBefore, comment } = node
    return Object.assign(copy, { commentBefore, comment })
  })
}
/** Removes a key. A comment on it goes too, so a warning repeats its text. */
function deleteKey(cx: Cx, map: YAMLMap, key: string): void {
  const i = map.items.findIndex((p) => keyOf(p) === key)
  if (i < 0) return
  const [pair] = map.items.splice(i, 1)
  const text = [pair?.key, pair?.value]
    .filter(isNode)
    .flatMap((n) => [n.commentBefore, n.comment])
    .filter((c) => typeof c === 'string')
    .map((c) => c.trim().replace(/\s*\n\s*/g, ' '))
    .join(' / ')
  if (text !== '') cx.warnings.push(`${cx.file}: dropped the comment on '${key}': ${text}`)
}
/** Insert a key: value pair at a position (default: end), returning the new pair. */
function insertPair(cx: Cx, map: YAMLMap, key: string, value: unknown, at?: number): Pair {
  const pair = new Pair(new Scalar(key), cx.doc.createNode(value))
  map.items.splice(at ?? map.items.length, 0, pair)
  return pair
}
function flowSeq(cx: Cx, values: unknown[]): YAMLSeq {
  const node = cx.doc.createNode(values) as YAMLSeq
  node.flow = true
  return node
}

// ── schema nodes (frontmatter fields, table cells, list items) ──────────────────────

/** Rewrites one v1 schema node in place in its v2 form. */
function transformSchemaNode(cx: Cx, node: unknown, path: string): void {
  if (!isMap(node)) return // malformed: the compiler will reject it
  const type = scalarOf(node, 'type')

  // An object field's `optional` is consumed by its parent. Anywhere else (a table cell, a list
  // item, an array element) it had no effect, and v2 rejects the key.
  if (has(node, 'optional')) {
    deleteKey(cx, node, 'optional')
    cx.warnings.push(`${cx.file}: ${path}: dropped 'optional' (it had no effect here in version 1)`)
  }

  switch (type) {
    case 'string': {
      if (has(node, 'format')) {
        // v1 ignored these beside a format. Drop them so v2 does not start applying them.
        for (const inert of ['min', 'max', 'pattern']) {
          if (has(node, inert)) {
            deleteKey(cx, node, inert)
            cx.warnings.push(
              `${cx.file}: ${path}: dropped '${inert}' (version 1 ignored it beside 'format'; version 2 would apply it)`,
            )
          }
        }
      } else {
        renameKey(node, 'min', 'minLength')
        renameKey(node, 'max', 'maxLength')
      }
      break
    }
    case 'number': {
      if (scalarOf(node, 'int') === true) {
        setScalar(node, 'type', 'integer')
      }
      deleteKey(cx, node, 'int') // `int: false` was the default
      renameKey(node, 'min', 'minimum')
      renameKey(node, 'max', 'maximum')
      break
    }
    case 'array': {
      renameKey(node, 'min', 'minItems')
      renameKey(node, 'max', 'maxItems')
      renameKey(node, 'of', 'items')
      transformSchemaNode(cx, getPair(node, 'items')?.value, `${path}.items`)
      break
    }
    case 'object':
      transformObjectSchema(cx, node, path)
      break
    default:
      break // enum / const / boolean bases: wrappers only
  }

  // After the base type is final (`int` may have turned `number` into `integer`),
  // `nullable: true` becomes `type: [T, "null"]`. Any other value (`nullable: false`) is the v2
  // default, so the key is just dropped.
  if (has(node, 'nullable') && scalarOf(node, 'nullable') !== true) {
    deleteKey(cx, node, 'nullable')
  } else if (has(node, 'nullable')) {
    const base = scalarOf(node, 'type')
    if (typeof base === 'string') {
      deleteKey(cx, node, 'nullable')
      const tp = getPair(node, 'type')
      if (tp) {
        const { commentBefore, comment } = tp.value as Scalar
        tp.value = Object.assign(flowSeq(cx, [base, 'null']), { commentBefore, comment })
      }
    } else {
      cx.warnings.push(
        `${cx.file}: ${path}: 'nullable' on an enum/const base has no v2 spelling — migrate by hand`,
      )
    }
  }
}

/**
 * Rewrites a v1 object schema (`fields` and `strict`, fields required by default) in place in
 * its v2 form (`properties`, a `required` list and `additionalProperties`). Also used for the
 * frontmatter root, which gets an explicit `type: object`.
 */
function transformObjectSchema(cx: Cx, node: YAMLMap, path: string): void {
  const fieldsPair = getPair(node, 'fields')
  const required: string[] = []

  if (fieldsPair && isMap(fieldsPair.value)) {
    const fields = fieldsPair.value as YAMLMap
    for (const p of fields.items) {
      const name = keyOf(p)
      const child = p.value
      const optional = cx.optional.has(isAlias(child) ? child.resolve(cx.doc) : child)
      if (isMap(child)) deleteKey(cx, child, 'optional')
      if (!optional) required.push(name)
      transformSchemaNode(cx, child, `${path}.${name}`)
    }
    ;(fieldsPair.key as Scalar).value = 'properties'
  }

  const strict = scalarOf(node, 'strict') === true
  deleteKey(cx, node, 'strict')

  // Key order: type, required, additionalProperties, properties.
  const typeAt = node.items.findIndex((p) => keyOf(p) === 'type')
  let at = typeAt + 1
  if (typeAt < 0) {
    insertPair(cx, node, 'type', 'object', 0)
    at = 1
  }
  if (required.length > 0) {
    const p = insertPair(cx, node, 'required', null, at++)
    p.value = flowSeq(cx, required)
  }
  if (strict) insertPair(cx, node, 'additionalProperties', false, at)
}

// ── body grammar ─────────────────────────────────────────────────────────────────────

function transformBodyLevel(cx: Cx, level: unknown, path: string): void {
  if (!isMap(level)) return
  renameKey(level, 'allowUnknown', 'additionalSections')
  const sectionsPair = getPair(level, 'sections')
  if (sectionsPair && isSeq(sectionsPair.value)) {
    ;(sectionsPair.value as YAMLSeq).items.forEach((n, i) => {
      transformBodyNode(cx, n, `${path}.sections[${i}]`)
    })
  }
}

function transformBodyNode(cx: Cx, node: unknown, path: string): void {
  if (!isMap(node)) return

  // A gap has its own bounds. v1 ignored count keys beside it, and v2 rejects them.
  if (has(node, 'gap')) {
    for (const key of ['optional', 'repeatable', 'min', 'max']) {
      if (has(node, key)) {
        deleteKey(cx, node, key)
        cx.warnings.push(`${cx.file}: ${path}: dropped '${key}' (it had no effect on a gap)`)
      }
    }
    return
  }

  // `optional: false` and `repeatable: false` were the defaults, so the keys are just dropped.
  for (const key of ['optional', 'repeatable']) {
    if (scalarOf(node, key) === false) deleteKey(cx, node, key)
  }

  // Occurrence: optional / repeatable / min / max become minContains / maxContains.
  const wasOptional = scalarOf(node, 'optional') === true
  const wasRepeatable = scalarOf(node, 'repeatable') === true
  const min = scalarOf(node, 'min')
  const max = scalarOf(node, 'max')
  if (wasOptional || wasRepeatable) {
    deleteKey(cx, node, 'optional')
    deleteKey(cx, node, 'repeatable')
    deleteKey(cx, node, 'min')
    deleteKey(cx, node, 'max')
    if (wasOptional && !wasRepeatable) {
      insertPair(cx, node, 'minContains', 0, 1)
      insertPair(cx, node, 'maxContains', 1, 2)
    } else {
      const lo = wasOptional ? 0 : typeof min === 'number' ? min : 1
      if (wasOptional && typeof min === 'number' && min > 0) {
        cx.warnings.push(
          `${cx.file}: ${path}: optional+repeatable with min ${min} — v2 counted slots cannot express "absent or ≥${min}"; emitted minContains: 0`,
        )
      }
      insertPair(cx, node, 'minContains', lo, 1)
      if (typeof max === 'number') insertPair(cx, node, 'maxContains', max, 2)
    }
  }

  // `children: { … }` becomes `sections`, `order` and `additionalSections` on the node itself.
  const childrenPair = getPair(node, 'children')
  if (childrenPair && isMap(childrenPair.value)) {
    const children = childrenPair.value as YAMLMap
    transformBodyLevel(cx, children, `${path}.children`)
    deleteKey(cx, node, 'children')
    for (const p of children.items) node.items.push(p)
  }

  // Content leaves: `list.everyItem` becomes `items`. `table.cells.*` are schema nodes.
  const contentPair = getPair(node, 'content')
  if (contentPair && isMap(contentPair.value)) {
    const content = contentPair.value as YAMLMap
    const keys = content.items.map(keyOf)
    const leaves =
      keys.length === 1 && LEAF_KEYS.has(keys[0]!)
        ? [content] // single leaf
        : content.items.map((p) => p.value).filter(isMap) // named-leaf map
    for (const leaf of leaves) transformLeaf(cx, leaf as YAMLMap, `${path}.content`)
  }
}

function transformLeaf(cx: Cx, leaf: YAMLMap, path: string): void {
  const listPair = getPair(leaf, 'list')
  if (listPair && isMap(listPair.value)) {
    const list = listPair.value as YAMLMap
    renameKey(list, 'everyItem', 'items')
    const items = getPair(list, 'items')
    if (items && isMap(items.value)) transformSchemaNode(cx, items.value, `${path}.list.items`)
  }
  const tablePair = getPair(leaf, 'table')
  if (tablePair && isMap(tablePair.value)) {
    const cells = getPair(tablePair.value as YAMLMap, 'cells')
    if (cells && isMap(cells.value)) {
      for (const p of (cells.value as YAMLMap).items) {
        transformSchemaNode(cx, p.value, `${path}.table.cells.${keyOf(p)}`)
      }
    }
  }
}

// ── documents ────────────────────────────────────────────────────────────────────────

function transformContractObject(cx: Cx, raw: YAMLMap, path: string): void {
  const fm = getPair(raw, 'frontmatter')
  if (fm && isMap(fm.value)) transformObjectSchema(cx, fm.value as YAMLMap, `${path}.frontmatter`)
  const body = getPair(raw, 'body')
  if (body && isMap(body.value)) transformBodyLevel(cx, body.value, `${path}.body`)
}

/**
 * Rewrites one `mcVersion: 1` contract or config document as `mcVersion: 2`, keeping key order
 * and comments. An alias of a single value is written out. `file` labels the warnings and errors. A warning names a v1 spelling that has no
 * exact v2 form, a v1 key that had no effect and was dropped so the findings stay the same, or a
 * comment that was dropped with its key.
 *
 * @throws {Error} When the text is not valid YAML, not a YAML mapping, not `mcVersion: 1`, or of an
 *   unknown kind.
 */
export function migrateV1ToV2(text: string, file: string): { out: string; warnings: string[] } {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) {
    throw new Error(`${file}: invalid YAML: ${doc.errors[0]!.message.split('\n')[0]}`)
  }
  const cx: Cx = { doc, file, warnings: [], optional: new Set() }
  writeOutScalarAliases(doc)
  visit(doc, {
    Map: (_, map) => {
      if (scalarOf(map, 'optional') === true) cx.optional.add(map)
    },
  })
  const root = doc.contents
  if (!isMap(root)) throw new Error(`${file}: not a YAML mapping`)

  if (scalarOf(root, 'mcVersion') !== 1) throw new Error(`${file}: not an mcVersion 1 document`)
  setScalar(root, 'mcVersion', 2)

  const kind = scalarOf(root, 'kind')
  if (kind === 'contract') {
    transformContractObject(cx, root, 'contract')
  } else if (kind === 'config') {
    const rules = getPair(root, 'rules')
    if (rules && isSeq(rules.value)) {
      for (const r of (rules.value as YAMLSeq).items) {
        if (!isMap(r)) continue
        const c = getPair(r as YAMLMap, 'contract')
        if (c && isMap(c.value)) transformContractObject(cx, c.value as YAMLMap, 'config.rule')
      }
    }
  } else {
    throw new Error(`${file}: unknown kind ${JSON.stringify(kind)}`)
  }

  return { out: doc.toString({ lineWidth: 0 }), warnings: cx.warnings }
}

/** Whether `text` is a YAML mapping that already declares `mcVersion: 2`. */
export function isVersion2(text: string): boolean {
  const root = parseDocument(text).contents
  return isMap(root) && scalarOf(root, 'mcVersion') === 2
}

/**
 * Loads migrated text the way `loadContract` or `loadConfig` would, so a result that v2 rejects
 * is caught before it is printed or written. A config's contract refs to other files are not
 * followed: those files are migrated on their own.
 *
 * @throws {Error} When the result does not load, with the loader's message.
 */
export function assertLoads(out: string): void {
  const doc = parseDeclarativeDoc(out)
  if (doc.kind === 'contract') {
    compileContractObject(doc.raw)
    return
  }
  const rules = Array.isArray(doc.raw.rules) ? doc.raw.rules : []
  const checked = {
    ...doc.raw,
    contracts: {},
    rules: rules.map((r: unknown) =>
      r !== null &&
      typeof r === 'object' &&
      typeof (r as { contract?: unknown }).contract === 'string'
        ? { ...(r as object), contract: {} }
        : r,
    ),
  }
  loadConfig(stringifyYaml(checked), '.')
}
