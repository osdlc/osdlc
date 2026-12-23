/**
 * A Vue renderer backed by plain objects instead of a DOM, for tests.
 *
 * Tests using it assert on emitted events and on this stub tree, not on real
 * DOM, so `@vue/runtime-dom`'s DOM layer is unneeded — and a test process
 * has no `document` for it to run against.
 */
import { createRenderer } from 'vue'

/**
 * A node of the plain-object tree `mountHeadless` renders into. `tag` is the
 * element name, or `#root`, `#text`, `#comment` or `#static`. The Vue compiler
 * turns a long run of static markup into one HTML string: that becomes a single
 * `#static` node with the HTML as its `text`.
 * @experimental
 */
export interface StubNode {
  tag: string
  text: string
  props: Record<string, unknown>
  children: StubNode[]
  parent: StubNode | null
}

function node(tag: string, text = ''): StubNode {
  return { tag, text, props: {}, children: [], parent: null }
}

function detach(child: StubNode) {
  const siblings = child.parent?.children
  if (!siblings) return
  const i = siblings.indexOf(child)
  if (i !== -1) siblings.splice(i, 1)
  child.parent = null
}

function insert(child: StubNode, parent: StubNode, anchor?: StubNode | null) {
  detach(child)
  const i = anchor ? parent.children.indexOf(anchor) : -1
  if (i === -1) parent.children.push(child)
  else parent.children.splice(i, 0, child)
  child.parent = parent
}

const { createApp } = createRenderer<StubNode, StubNode>({
  createElement: (tag) => node(tag),
  createText: (text) => node('#text', text),
  createComment: (text) => node('#comment', text),
  setText: (n, text) => void (n.text = text),
  setElementText: (n, text) => {
    n.children.length = 0
    n.text = text
  },
  patchProp: (el, key, _prev, next) => void (el.props[key] = next),
  insert,
  remove: detach,
  insertStaticContent: (html, parent, anchor) => {
    const content = node('#static', html)
    insert(content, parent, anchor)
    return [content, content]
  },
  parentNode: (n) => n.parent,
  nextSibling: (n) => {
    const siblings = n.parent?.children
    if (!siblings) return null
    return siblings[siblings.indexOf(n) + 1] ?? null
  },
})

/**
 * Mount `component` into a fresh stub tree.
 *
 * Returns both the app (for `.unmount()`) and the root container node, so a
 * test can walk the rendered stub tree — e.g. to assert a node is absent —
 * without either the app or the root going stale relative to the other.
 * @experimental
 */
export function mountHeadless(component: Parameters<typeof createApp>[0]) {
  const app = createApp(component)
  const root = node('#root')
  app.mount(root)
  return { app, root }
}

/**
 * Poll until `predicate` holds, rather than draining a fixed number of ticks —
 * a tick count races whatever the code under test awaits.
 * @experimental
 */
export async function waitFor(predicate: () => boolean, what: string, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
