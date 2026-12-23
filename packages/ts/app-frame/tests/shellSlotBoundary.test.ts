/**
 * Containment for provider-supplied components (`ShellSlotBoundary`), and the
 * dock's use of it.
 *
 * The property under test: a throwing contribution costs its own slot and
 * nothing else. Mounted rather than read as source — an error boundary is
 * entirely a runtime behaviour, and the interesting half is what the SIBLING
 * still renders afterwards.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createApp, defineComponent, h, markRaw, nextTick } from 'vue'
import { mountHeadless, type StubNode } from '@osdlc/panes-vue/testing/headlessRenderer'
import ShellSlotBoundary from '../app/components/ShellSlotBoundary.vue'
import ShellContextDock from '../app/components/ShellContextDock.vue'
import { registerCapability, resetCapabilities } from '../app/composables/useCapabilities'
import { disposeModules } from '../app/composables/useContributions'
import { clearShellSelection, selectScopeItem } from '../app/composables/useShellSelection'

/** Every text node in the tree, joined — what the pane would read as. */
function textOf(node: StubNode): string {
  return [node.text, ...node.children.map(textOf)].join(' ')
}

function find(node: StubNode, prop: string): StubNode | null {
  if (prop in node.props) return node
  for (const child of node.children) {
    const hit = find(child, prop)
    if (hit) return hit
  }
  return null
}

const Boom = markRaw(
  defineComponent({
    name: 'Boom',
    setup() {
      throw new Error('panel exploded')
    },
  }),
)

const Fine = markRaw(
  defineComponent({
    name: 'Fine',
    setup: () => () => h('p', {}, 'panel body'),
  }),
)

let errors: unknown[][] = []
let restore: { mockRestore: () => void } | null = null

beforeEach(() => {
  errors = []
  restore = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args)
  }) as unknown as { mockRestore: () => void }
  resetCapabilities()
  disposeModules()
  // `useActiveSubFunction` reads the route; nothing here depends on which.
  ;(globalThis as Record<string, unknown>).useRoute = () => ({ path: '/', query: {} })
})

afterEach(() => {
  restore?.mockRestore()
  delete (globalThis as Record<string, unknown>).useRoute
})

describe('ShellSlotBoundary', () => {
  test('a throwing slot is replaced by its own failure line, siblings unharmed', async () => {
    const Host = defineComponent({
      setup: () => () =>
        h('div', {}, [
          h(ShellSlotBoundary, { label: 'Broken' }, { default: () => h(Boom) }),
          h(ShellSlotBoundary, { label: 'Working' }, { default: () => h(Fine) }),
        ]),
    })

    const { root, app } = mountHeadless(Host)
    // The boundary's verdict lands in a ref, so the swap to the failure line is
    // the next render, not the one the throw happened in.
    await nextTick()
    const text = textOf(root)

    expect(text).toContain('This panel failed')
    expect(text).toContain('panel exploded')
    // The sibling boundary rendered its own slot, so the failure was contained.
    expect(text).toContain('panel body')
    app.unmount()
  })

  test('the failure is reported once, prefixed with the hosting chrome', async () => {
    const Host = defineComponent({
      setup: () => () => h(ShellSlotBoundary, { label: 'Broken' }, { default: () => h(Boom) }),
    })
    const { app } = mountHeadless(Host)
    await nextTick()

    const logged = errors.filter((args) => String(args[0]).startsWith('[shell-dock]'))
    expect(logged).toHaveLength(1)
    expect(String(logged[0]?.[0])).toBe('[shell-dock] Broken failed to render')
    app.unmount()
  })
  test('a rejected click handler is logged but leaves the panel mounted', async () => {
    const Saver = defineComponent({
      setup: () => () =>
        h(
          'button',
          {
            'data-save': '',
            onClick: async () => {
              await Promise.resolve()
              throw new Error('network down')
            },
          },
          'Save',
        ),
    })
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      render: () => h(ShellSlotBoundary, { label: 'Saver' }, { default: () => h(Saver) }),
    })
    app.mount(host)
    try {
      host.querySelector<HTMLElement>('[data-save]')!.click()
      for (let i = 0; !errors.some((args) => String(args[0]).startsWith('[shell-dock]')); i++) {
        if (i > 100) throw new Error('the handler error was never reported')
        await new Promise((r) => setTimeout(r, 0))
      }
      await nextTick()

      expect(host.querySelector('[data-shell-slot-failed]')).toBeNull()
      expect(host.querySelector('[data-save]')).not.toBeNull()
    } finally {
      app.unmount()
      host.remove()
    }
  })
})

describe('ShellContextDock contains a throwing panel', () => {
  test('the tab strip and the sibling tab survive a panel that throws in setup', async () => {
    registerCapability({
      id: 'boom',
      title: 'Boom',
      subjects: ['scope'],
      order: 10,
      component: Boom,
    })
    registerCapability({
      id: 'fine',
      title: 'Fine',
      subjects: ['scope'],
      order: 20,
      component: Fine,
    })

    const { root, app } = mountHeadless(ShellContextDock)
    await nextTick()
    const text = textOf(root)

    // The dock itself still rendered: its body, both tabs, and the failure line
    // in place of the broken panel only.
    expect(find(root, 'data-shell-dock-body')).not.toBeNull()
    expect(find(root, 'data-shell-slot-failed')).not.toBeNull()
    expect(text).toContain('Boom')
    expect(text).toContain('Fine')
    expect(text).toContain('panel exploded')
    app.unmount()
  })
})

describe('ShellContextDock re-renders a failed panel for a new subject', () => {
  test('a panel that threw for one file renders again for the next', async () => {
    // Throws only for one input, as a provider does on an unreadable file.
    const Picky = markRaw(
      defineComponent({
        name: 'Picky',
        props: { context: { type: Object, required: true } },
        setup: (props) => () => {
          const path = (props.context as { selection: { path?: string } }).selection.path
          if (path === 'bad.md') throw new Error('cannot read bad.md')
          return h('p', {}, `info for ${path}`)
        },
      }),
    )
    registerCapability({
      id: 'picky',
      title: 'Picky',
      subjects: ['file'],
      order: 10,
      component: Picky,
    })

    const { root, app } = mountHeadless(ShellContextDock)
    async function settleOn(want: string): Promise<string> {
      for (let i = 0; i < 100; i++) {
        await nextTick()
        if (textOf(root).includes(want)) return textOf(root)
      }
      throw new Error(`never arrived: ${want}`)
    }
    try {
      selectScopeItem('v1', 'good.md')
      await settleOn('info for good.md')
      selectScopeItem('v1', 'bad.md')
      await settleOn('cannot read bad.md')
      selectScopeItem('v1', 'good.md')
      const text = await settleOn('info for good.md')
      expect(text).not.toContain('This panel failed')
    } finally {
      app.unmount()
      clearShellSelection()
    }
  })
})
