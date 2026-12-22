import {
  defineNodeSource,
  NodeTreePane,
  useNodeTree,
  type NodePage,
  type ScopeTarget,
  type TreeRow,
} from '@osdlc/node-tree-vue'
import { expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'

// A source answers one question: what is under this address, one page at a time.
// The transport is yours; here it is a plain object.
const files: Record<string, string[]> = {
  '': ['docs', 'README.md'],
  docs: ['docs/intro.md', 'docs/usage.md', 'docs/faq.md'],
}

const source = defineNodeSource<ScopeTarget, typeof files>({
  id: 'example.files',
  async list({ parent, cursor, transport }): Promise<NodePage> {
    const all = transport[parent ?? ''] ?? []
    const start = Number(cursor ?? 0)
    const page = all.slice(start, start + 2)
    const end = start + page.length
    return {
      nodes: page.map((address) => ({
        address,
        parent,
        label: address.split('/').at(-1)!,
        kind: address in transport ? 'container' : 'leaf',
        hasChildren: address in transport,
      })),
      truncated: end < all.length,
      cursor: end < all.length ? String(end) : null,
    }
  },
})

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

const labels = (rows: readonly TreeRow<ScopeTarget>[]): string[] =>
  rows.filter((row) => row.role === 'node').map((row) => row.label)

test('useNodeTree reads one level at a time and pages a long folder', async () => {
  const tree = useNodeTree(source, [{ id: 'project' }], { transport: files })
  await settle()
  expect(labels(tree.rows.value)).toEqual(['docs', 'README.md'])

  await tree.toggle(tree.rows.value.find((row) => row.label === 'docs')!)
  expect(labels(tree.rows.value)).toEqual(['docs', 'intro.md', 'usage.md', 'README.md'])

  // A truncated page leaves a `more` row; it is the only way to the rest.
  const more = tree.rows.value.find((row) => row.role === 'more')!
  await tree.loadMore(more)
  expect(labels(tree.rows.value)).toContain('faq.md')
})

test('NodeTreePane draws the rows and reports what the user does', async () => {
  const tree = useNodeTree(source, [{ id: 'project' }], { transport: files })
  const toggled: string[] = []
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(
    defineComponent(
      () => () =>
        h(NodeTreePane, {
          rows: tree.rows.value,
          label: 'Project files',
          onToggle: (row: TreeRow<ScopeTarget>) => {
            toggled.push(row.label)
            void tree.toggle(row)
          },
        }),
    ),
  )
  app.mount(host)
  await settle()

  expect(host.querySelector('[aria-label="Project files"]')).not.toBeNull()
  host.querySelector<HTMLElement>('[data-node-disclosure]')!.click()
  await settle()
  expect(toggled).toEqual(['docs'])
  expect(host.textContent).toContain('intro.md')

  app.unmount()
  host.remove()
})
