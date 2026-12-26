/**
 * The titlebar search ghost's Enter, mounted into jsdom. The default titlebar
 * mounts the indicator with no listeners, so an unhandled Enter must not throw
 * the typed query away: it opens the command palette and keeps the text. The
 * listener is looked up when Enter lands, so one bound after mount counts, and
 * the Enter hint only promises a full search when a host listens. And a host on
 * the default layout can bind one: the layout forwards a `titlebar-search` slot
 * into the titlebar's `#search`.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { parse } from 'vue/compiler-sfc'
import { computed, createApp, defineComponent, h, nextTick, ref, type App } from 'vue'
import ShellSearchIndicator from '../app/components/ShellSearchIndicator.vue'
import { UIcon } from './stubs/components'

const paletteOpen = ref(false)
const paletteHint = ref<string | undefined>('⌘K')
const scopeDotsOn = { value: true }
const oneDot = [{ id: 'v', color: '#f00' }]

// Nuxt auto-imports reach the SFC as free identifiers on `globalThis`.
const globals = globalThis as Record<string, unknown>
const autoImports = {
  computed,
  ref,
  useScopeDots: () => ref(oneDot),
  useShellRegions: () => computed(() => ({ scopeDots: scopeDotsOn.value })),
  useCommandPaletteOpen: () => paletteOpen,
  useCommandHint: () => paletteHint,
}

let app: App | null = null
let host: HTMLElement | null = null

beforeEach(() => {
  Object.assign(globals, autoImports)
  paletteOpen.value = false
  scopeDotsOn.value = true
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  for (const name of Object.keys(autoImports)) delete globals[name]
})

async function mount(
  props: Record<string, unknown> | (() => Record<string, unknown>) = {},
): Promise<HTMLInputElement> {
  host = document.createElement('div')
  document.body.append(host)
  const read = typeof props === 'function' ? props : () => props
  app = createApp({ render: () => h(ShellSearchIndicator, read()) })
  app.component('UIcon', UIcon)
  app.component(
    'ShellScopeDots',
    defineComponent({ setup: () => () => h('span', { 'data-scope-dots': '' }) }),
  )
  app.mount(host)
  await nextTick()
  const input = host.querySelector<HTMLInputElement>('[data-shell-search-input]')
  if (!input) throw new Error('never arrived: the flyout field')
  return input
}

test('names the palette’s own shortcut, and none when it has none', async () => {
  await mount()
  const shown = () => host!.querySelector('.shell-search__hint')?.textContent
  expect(shown()).toBe('⌘K')
  paletteHint.value = 'Ctrl+U'
  await nextTick()
  expect(shown()).toBe('Ctrl+U')
  paletteHint.value = undefined
  await nextTick()
  expect(shown()).toBeUndefined()
  paletteHint.value = '⌘K'
})

async function typeAndEnter(input: HTMLInputElement, text: string): Promise<KeyboardEvent> {
  input.value = text
  input.dispatchEvent(new Event('input'))
  await nextTick()
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  input.dispatchEvent(event)
  await nextTick()
  return event
}

describe('ShellSearchIndicator Enter', () => {
  test('with no submit listener, opens the palette and keeps the query', async () => {
    const input = await mount()
    await typeAndEnter(input, 'invoice')
    expect(paletteOpen.value).toBe(true)
    expect(input.value).toBe('invoice')
  })

  test('with a submit listener, hands the query over and clears the field', async () => {
    const submitted: string[] = []
    const input = await mount({ onSubmit: (q: string) => submitted.push(q) })
    await typeAndEnter(input, 'invoice')
    expect(submitted).toEqual(['invoice'])
    expect(input.value).toBe('')
    expect(paletteOpen.value).toBe(false)
  })

  test('a listener bound after mount is the one Enter goes to', async () => {
    const submitted: string[] = []
    const listening = ref(false)
    const input = await mount(() =>
      listening.value ? { onSubmit: (q: string) => submitted.push(q) } : {},
    )
    listening.value = true
    await nextTick()
    await typeAndEnter(input, 'invoice')
    expect(submitted).toEqual(['invoice'])
    expect(paletteOpen.value).toBe(false)
  })

  test('the Enter hint names what Enter does: full search only when a host listens', async () => {
    await mount()
    const hints = host!.querySelector('.shell-search__hints')!.textContent ?? ''
    expect(hints).not.toContain('full search')
    expect(hints).toContain('palette')
    app!.unmount()
    host!.remove()
    await mount({ onSubmit: () => {} })
    expect(host!.querySelector('.shell-search__hints')!.textContent).toContain('full search')
  })
})

describe('the default layout', () => {
  type Node = { type: number; tag?: string; props?: Prop[]; children?: Node[] }
  type Prop = { name: string; value?: { content: string }; arg?: { content: string } }

  function find(node: Node, match: (n: Node) => boolean): Node | undefined {
    if (match(node)) return node
    for (const child of node.children ?? []) {
      const hit = find(child, match)
      if (hit) return hit
    }
    return undefined
  }

  test("forwards a host's titlebar-search slot into the titlebar's search region", () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '../app/layouts/default.vue')
    const ast = parse(readFileSync(file, 'utf8'), { filename: file }).descriptor.template!
      .ast as unknown as Node
    const titlebar = find(ast, (n) => n.tag === 'ShellTitlebar')
    expect(titlebar, 'the layout mounts ShellTitlebar').toBeDefined()
    const search = (titlebar!.children ?? []).find(
      (n) =>
        n.tag === 'template' &&
        n.props?.some((p) => p.name === 'slot' && p.arg?.content === 'search'),
    )
    expect(search, 'a #search template on ShellTitlebar').toBeDefined()
    const slot = find(
      search!,
      (n) =>
        n.tag === 'slot' &&
        n.props?.some((p) => p.name === 'name' && p.value?.content === 'titlebar-search') === true,
    )
    expect(slot, '<slot name="titlebar-search"> inside it').toBeDefined()
  })
})

describe('ShellSearchIndicator scope dots region', () => {
  test('draws the scope dots with the scopeDots region on', async () => {
    await mount()
    expect(host?.querySelector('[data-scope-dots]')).not.toBeNull()
  })

  test('draws none with the scopeDots region off', async () => {
    scopeDotsOn.value = false
    await mount()
    expect(host?.querySelector('[data-scope-dots]')).toBeNull()
  })
})
