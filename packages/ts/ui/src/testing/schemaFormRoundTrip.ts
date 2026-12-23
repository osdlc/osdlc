/**
 * The round trip a host runs over its own documents: `DsSchemaForm` mounted on one document in the
 * test's DOM and driven as a person drives it, through the nodes it marks with
 * `data-schema-pointer` and `data-schema-kind`. It reports what it found and asserts nothing; it
 * imports no test runner, so it runs under any test runner.
 *
 * Each scalar leaf is edited in turn from the document, and the form is given the document back
 * between edits, as a host gives it a value from outside. A leaf is driven through its own node:
 * the generated one where a host's field for a part shares its pointer. A text box gets one
 * character more, a number one more, a switch is flipped and a choice takes its next option. The
 * control is the first `input`, `textarea`, `select` or switch in the node, other than a union's
 * shape choice, which drives a leaf only when it is the node's one control: a new shape may hold
 * another JSON type, so only that edit may change the leaf's type. A leaf a raw JSON block draws is
 * edited through the block's text, by its JSON type: text gains a character, a number one, and
 * `true` and `false` swap.
 *
 * @experimental
 */
import { createApp, h, nextTick, shallowReactive, type Component } from 'vue'

import DsSchemaForm from '../../app/components/DsSchemaForm.vue'
import {
  schemaFormGet,
  schemaFormIsObject,
  schemaFormJoin,
  schemaFormParent,
  schemaFormSameJson,
  schemaFormSet,
  schemaFormUnder,
  type DsSchema,
  type DsSchemaField,
} from '../../app/utils/schemaForm'
import { FORM_STUBS } from './stubs'

export { FORM_STUBS }

export interface SchemaFormRoundTrip {
  /** Nothing edited: the form's value equals the document as JSON, key order included. */
  unchanged: boolean
  /** Leaf pointers of the document that no control and no raw block draws. */
  undrawn: string[]
  /**
   * For each scalar leaf edited in turn: the pointers that changed beside it. Empty when none
   * did.
   */
  leaked: { edited: string; changed: string[] }[]
  /**
   * Scalar leaves the helper could not edit: no control it can drive, or a control whose edit
   * changed nothing or wrote another JSON type. A tag is never one: `variants` covers it. A host
   * asserts it is empty, or names the leaves it expects, so an empty `leaked` never means
   * "nothing was edited".
   */
  inert: string[]
  /**
   * For each registered field that was mounted: whether the part the form holds at its pointer is
   * still the document's after an edit beside it, key order included.
   */
  fields: { pointer: string; kept: boolean }[]
  /**
   * For each union with a tag: whether choosing each other variant, and the first again after
   * each, gave the document back.
   */
  variants: { pointer: string; restored: boolean }[]
}

/** A value's JSON type: `null`, `array`, or what `typeof` says. */
const jsonType = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

/** The document's leaves, in its order: each scalar, and each empty object or list. */
function leavesOf(value: unknown, pointer = ''): { pointer: string; value: unknown }[] {
  const children: [string, unknown][] = Array.isArray(value)
    ? value.map((item, i) => [String(i), item])
    : schemaFormIsObject(value)
      ? Object.entries(value)
      : []
  if (children.length === 0) return [{ pointer, value }]
  return children.flatMap(([key, child]) => leavesOf(child, schemaFormJoin(pointer, key)))
}

/**
 * The pointers where `b` differs from `a`: a value changed, a key or an item added or gone, and an
 * object whose keys changed order.
 */
function changesOf(a: unknown, b: unknown, pointer = ''): string[] {
  if (a === b) return []
  if (Array.isArray(a) && Array.isArray(b)) {
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
      const at = schemaFormJoin(pointer, String(i))
      return i < a.length && i < b.length ? changesOf(a[i], b[i], at) : [at]
    }).flat()
  }
  if (schemaFormIsObject(a) && schemaFormIsObject(b)) {
    const common = Object.keys(a).filter((key) => Object.hasOwn(b, key))
    const inB = Object.keys(b).filter((key) => Object.hasOwn(a, key))
    const gone = Object.keys(a).filter((key) => !Object.hasOwn(b, key))
    const added = Object.keys(b).filter((key) => !Object.hasOwn(a, key))
    return [
      ...(common.some((key, i) => key !== inB[i]) ? [pointer] : []),
      ...[...gone, ...added].map((key) => schemaFormJoin(pointer, key)),
      ...common.flatMap((key) => changesOf(a[key], b[key], schemaFormJoin(pointer, key))),
    ]
  }
  return [pointer]
}

/** A scalar's next value in a raw block: text gains a character, a number one, a boolean flips. */
function nextScalar(value: unknown): unknown {
  if (typeof value === 'string') return `${value}x`
  if (typeof value === 'number') return value + 1
  return typeof value === 'boolean' ? !value : undefined
}

const kindOf = (node: Element) => node.getAttribute('data-schema-kind')

/** The elements matching `selector` in `node` that belong to it, not to a node drawn inside it. */
const ownOf = <E extends Element = HTMLElement>(node: Element, selector: string): E[] =>
  [...node.querySelectorAll<E>(selector)].filter(
    (el) => el.closest('[data-schema-pointer]') === node,
  )

/** The variant choice a tag's node holds. */
const choiceOf = (node: Element) => ownOf<HTMLSelectElement>(node, 'select[data-schema-variant]')[0]

/** The node's raw JSON block, as text or read-only. */
const rawOf = (node: Element) => ownOf(node, '[data-schema-raw], [data-schema-json]')[0]

/** A tag: the node the form draws once, as kind `enum`, holding the variant choice. */
const isTag = (node: Element) => kindOf(node) === 'enum' && choiceOf(node) !== undefined

/** A mounted form: the element it is drawn in, the value it holds, and the document. */
interface Run {
  readonly host: HTMLElement
  readonly state: { value: unknown }
  readonly document: unknown
}

/** Every render, and what a field puts off to a later tick, has landed. */
async function settle(): Promise<void> {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function fire(el: HTMLElement, type: string, bubbles = true): Promise<void> {
  el.dispatchEvent(new Event(type, { bubbles }))
  await settle()
}

/** The document again, as a host's value from outside. */
async function reset(run: Run): Promise<void> {
  if (run.state.value === run.document) return
  run.state.value = run.document
  await settle()
}

/** The drawn nodes by their pointer, in the DOM's order. */
function nodesOf(host: Element): Map<string, Element[]> {
  const byPointer = new Map<string, Element[]>()
  for (const node of host.querySelectorAll('[data-schema-pointer]')) {
    const pointer = node.getAttribute('data-schema-pointer')!
    byPointer.set(pointer, [...(byPointer.get(pointer) ?? []), node])
  }
  return byPointer
}

/**
 * The node that draws `leaf`: its own (the generated one, where a host's field for a part shares
 * the pointer), or else the raw block of the nearest node above it.
 */
function drawerOf(
  drawn: Map<string, Element[]>,
  leaf: string,
): { node: Element; at: string } | undefined {
  const own = drawn.get(leaf)
  if (own) return { node: own.find((node) => kindOf(node) !== 'field') ?? own[0]!, at: leaf }
  for (let at = schemaFormParent(leaf); ; at = schemaFormParent(at)) {
    const above = drawn.get(at)
    if (above) {
      const node = above.find(rawOf)
      return node ? { node, at } : undefined
    }
    if (at === '') return undefined
  }
}

/** Picks the options after the chosen one in turn until the value changes. */
async function pickNext(run: Run, select: HTMLSelectElement): Promise<void> {
  const count = select.options.length
  const from = select.selectedIndex
  for (let step = 1; step < count; step++) {
    const option = select.options[(from + step + count) % count]!
    if (option.value === '' || option.index === from) continue
    const before = run.state.value
    select.value = option.value
    await fire(select, 'change')
    if (run.state.value !== before) return
  }
}

/**
 * One edit of `leaf` through the node that draws it: `none` when it has no control to drive,
 * `shape` when the control was a union's shape choice, else `value`.
 */
async function edit(
  run: Run,
  drawer: { node: Element; at: string },
  leaf: string,
  value: unknown,
): Promise<'none' | 'value' | 'shape'> {
  const raw = rawOf(drawer.node)
  if (raw) {
    const next = nextScalar(value)
    // A read-only block is a `<pre>`, with nothing to type in.
    if (raw.tagName !== 'TEXTAREA' || next === undefined) return 'none'
    const at = drawer.at
    const block = schemaFormSet(schemaFormGet(run.document, at), leaf.slice(at.length), next)
    ;(raw as HTMLTextAreaElement).value = JSON.stringify(block, null, 2)
    await fire(raw, 'input')
    return 'value'
  }
  const controls = [
    ...drawer.node.querySelectorAll<HTMLElement>('input, textarea, select, [role="switch"]'),
  ]
  const control = controls.find((c) => !c.matches('[data-schema-variant]')) ?? controls[0]
  if (!control) return 'none'
  if (control.tagName === 'SELECT') {
    await pickNext(run, control as HTMLSelectElement)
  } else if (control.tagName === 'INPUT' || control.tagName === 'TEXTAREA') {
    const input = control as HTMLInputElement | HTMLTextAreaElement
    input.value = typeof value === 'number' ? String(value + 1) : `${input.value}x`
    await fire(control, 'input')
    await fire(control, 'change')
    await fire(control, 'blur', false)
  } else {
    control.click()
    await settle()
  }
  return control.matches('[data-schema-variant]') ? 'shape' : 'value'
}

/**
 * Each scalar leaf but a tag, edited in turn from the document: the leaves undrawn, inert and
 * leaked, and the pointers of `fields` whose part changed after an edit beside it.
 */
async function editLeaves(run: Run, fields: readonly string[], tags: readonly string[]) {
  const undrawn: string[] = []
  const inert: string[] = []
  const leaked: SchemaFormRoundTrip['leaked'] = []
  const lost = new Set<string>()
  for (const { pointer: leaf, value } of leavesOf(run.document)) {
    const drawer = drawerOf(nodesOf(run.host), leaf)
    if (!drawer) {
      undrawn.push(leaf)
      continue
    }
    if (tags.includes(leaf) || schemaFormIsObject(value) || Array.isArray(value)) continue
    const edited = await edit(run, drawer, leaf, value)
    const after = run.state.value
    const now = schemaFormGet(after, leaf)
    const retyped = edited === 'value' && jsonType(now) !== jsonType(value)
    if (edited === 'none' || retyped || schemaFormSameJson(now, value)) inert.push(leaf)
    const changed = changesOf(run.document, after).filter((p) => !schemaFormUnder(p, leaf))
    if (changed.length > 0) leaked.push({ edited: leaf, changed })
    for (const pointer of fields) {
      const beside = !schemaFormUnder(leaf, pointer)
      const part = schemaFormGet(run.document, pointer)
      if (beside && !schemaFormSameJson(schemaFormGet(after, pointer), part)) lost.add(pointer)
    }
    await reset(run)
  }
  return { undrawn, inert, leaked, lost }
}

/** Each union with a tag: each other variant picked at the tag's node, and the first after it. */
async function changeVariants(
  run: Run,
  tags: readonly string[],
): Promise<SchemaFormRoundTrip['variants']> {
  const variants: SchemaFormRoundTrip['variants'] = []
  for (const tag of tags) {
    // Found again after each pick: a pick may draw the choice anew.
    const choice = () => {
      const node = nodesOf(run.host).get(tag)?.find(isTag)
      return node && choiceOf(node)
    }
    const pick = async (option: string) => {
      const select = choice()
      if (!select) return
      select.value = option
      await fire(select, 'change')
    }
    const select = choice()
    // '' when the value is no variant the schema has: there is no first to choose again.
    const first = select?.value ?? ''
    const others = [...(select?.options ?? [])]
      .map((o) => o.value)
      .filter((o) => o !== '' && o !== first)
    let restored = first !== ''
    for (const other of first === '' ? [] : others) {
      await pick(other)
      await pick(first)
      restored &&= schemaFormSameJson(run.state.value, run.document)
      await reset(run)
    }
    variants.push({ pointer: schemaFormParent(tag), restored })
  }
  return variants
}

/**
 * Mounts `DsSchemaForm` on `document` in the test's DOM and reports. It asserts nothing. `fields`
 * are the host's fields, given to the form; `components` are the host's own components, registered
 * by name on the helper's app over `FORM_STUBS`.
 */
export async function schemaFormRoundTrip(
  schema: DsSchema,
  document: unknown,
  options: { fields?: DsSchemaField[]; components?: Record<string, Component> } = {},
): Promise<SchemaFormRoundTrip> {
  const run: Run = {
    host: globalThis.document.createElement('div'),
    state: shallowReactive({ value: document }),
    document,
  }
  globalThis.document.body.appendChild(run.host)
  const app = createApp({
    render: () =>
      h(DsSchemaForm, {
        schema,
        modelValue: run.state.value,
        fields: options.fields,
        'onUpdate:modelValue': (value: unknown) => {
          run.state.value = value
        },
      }),
  })
  // A name in both is registered once: the host's.
  for (const [name, component] of Object.entries({ ...FORM_STUBS, ...options.components })) {
    app.component(name, component)
  }
  app.mount(run.host)
  try {
    await settle()
    const unchanged = schemaFormSameJson(run.state.value, document)
    await reset(run)
    const all = [...nodesOf(run.host).values()].flat()
    const pointersOf = (nodes: Element[]) => [
      ...new Set(nodes.map((node) => node.getAttribute('data-schema-pointer')!)),
    ]
    const fields = pointersOf(all.filter((node) => kindOf(node) === 'field'))
    const tags = pointersOf(all.filter(isTag))
    const { undrawn, inert, leaked, lost } = await editLeaves(run, fields, tags)
    return {
      unchanged,
      undrawn,
      leaked,
      inert,
      fields: fields.map((pointer) => ({ pointer, kept: !lost.has(pointer) })),
      variants: await changeVariants(run, tags),
    }
  } finally {
    app.unmount()
    run.host.remove()
  }
}
