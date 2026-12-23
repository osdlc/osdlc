/**
 * The stage and panel-region mounts of provider code are contained by
 * `ShellSlotBoundary`: a split stage's lens, a one-tiled view's stage cards,
 * and a panel region's bodies. A provider that throws in setup
 * costs its own slot and shows the failure line, and the chrome around it
 * still renders. The dock's half is in `shellSlotBoundary.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, createApp, defineComponent, h, markRaw, nextTick, ref, type App } from 'vue'
import ShellPanelRegion from '../app/components/ShellPanelRegion.vue'
import ShellStageCards from '../app/components/ShellStageCards.vue'
import StageColumn from '../app/components/StageColumn.vue'
import type { PanelContribution } from '../app/composables/useContributions'

const Boom = markRaw(
  defineComponent({
    name: 'Boom',
    setup() {
      throw new Error('provider exploded')
    },
  }),
)

const scopeItems = [
  { id: 'v1', label: 'Vault one' },
  { id: 'v2', label: 'Vault two' },
]
const activeDoc = { key: 'v1:a.md', scopeItem: 'v1', path: 'a.md', view: 'boom-lens' }

// A card that throws only in one view, as a provider does on input it cannot read.
const Picky = markRaw(
  defineComponent({
    name: 'Picky',
    props: { context: { type: Object, required: true } },
    setup: (props) => () => {
      const view = (props.context as { view: { subFunctionId?: string } }).view
      if (view.subFunctionId === 'broken') throw new Error('cannot draw broken')
      return h('p', { 'data-picky': '' }, `drawn in ${view.subFunctionId}`)
    },
  }),
)
const liveView = ref<{ moduleId?: string; subFunctionId?: string }>({})
// The split stage's document context, and the lens that draws it.
const lensView = ref<{ moduleId?: string; subFunctionId?: string }>({})
const lensImpl = ref<object>(Boom)
const stageCards = ref<{ id: string; title: string; component: object }[]>([
  { id: 'boom-card', title: 'Boom card', component: Boom },
])

vi.mock('../app/composables/useCapabilities', async (importOriginal) => ({
  capabilityContextKey: (
    await importOriginal<typeof import('../app/composables/useCapabilities')>()
  ).capabilityContextKey,
  resolveLens: (view: string | undefined) =>
    view === 'boom-lens'
      ? { id: 'boom-lens', title: 'Boom lens', component: lensImpl.value }
      : undefined,
  useDocumentCapabilityContext: () =>
    computed(() => ({
      subject: 'file',
      selection: { scopeItem: 'v1', path: 'a.md' },
      scope: scopeItems,
      view: lensView.value,
    })),
  useCapabilityContext: () => computed(() => ({ view: liveView.value })),
  useStageCards: () => stageCards,
  stageCardContext: (item: { id: string }, scope: unknown, view: unknown) => ({
    subject: 'scopeItem',
    selection: { scopeItem: item.id },
    scope,
    view,
  }),
}))
vi.mock('../app/composables/useActiveScope', () => ({
  useActiveScope: () => computed(() => scopeItems),
}))
vi.mock('../app/composables/useDocumentTabs', () => ({
  canSplitFrom: () => false,
  documentTabSource: () => ({
    id: 'documents',
    count: () => 0,
    activeIndex: () => -1,
    activate: () => {},
  }),
  droppedDocumentKey: () => null,
  endTabDrag: () => {},
  focusStage: () => {},
  splitToStage: () => false,
  useDocumentTabs: () => ({ active: computed(() => activeDoc) }),
  useTabDrag: () => ref(null),
}))

let app: App | null = null
let host: HTMLElement | null = null
let errors: unknown[][] = []
let restore: { mockRestore: () => void } | null = null

beforeEach(() => {
  liveView.value = {}
  lensView.value = {}
  lensImpl.value = Boom
  stageCards.value = [{ id: 'boom-card', title: 'Boom card', component: Boom }]
  errors = []
  restore = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args)
  }) as unknown as { mockRestore: () => void }
})

afterEach(() => {
  app?.unmount()
  host?.remove()
  app = host = null
  restore?.mockRestore()
})

const Stub = defineComponent({ setup: () => () => h('span', { 'data-stub': '' }) })

async function mount(render: () => ReturnType<typeof h>): Promise<HTMLElement> {
  host = document.createElement('div')
  document.body.append(host)
  app = createApp({ render })
  for (const name of ['ShellDocumentTabs', 'ShellSubFunctionTabs', 'ShellScopeNotice']) {
    app.component(name, Stub)
  }
  app.mount(host)
  for (let i = 0; i < 100; i++) {
    if (host.querySelector('[data-shell-slot-failed]')) return host
    await nextTick()
  }
  throw new Error('never arrived: the failure line')
}

describe('provider mounts are contained', () => {
  test("a split stage's throwing lens shows the failure line beside its tab strip", async () => {
    const el = await mount(() =>
      h(StageColumn, { stage: 'side', focused: false, tiled: false, kind: '', arity: '' }),
    )
    const lens = el.querySelector('[data-shell-stage-lens]')
    expect(lens?.querySelector('[data-shell-slot-failed]')?.textContent).toContain(
      'provider exploded',
    )
    expect(el.querySelector('[data-stub]')).not.toBeNull()
  })

  test('a throwing stage card fails in its own tiles, which all still render', async () => {
    const el = await mount(() => h(ShellStageCards))
    const tiles = el.querySelectorAll('[data-shell-stage-card="boom-card"]')
    expect(tiles).toHaveLength(2)
    for (const tile of tiles) {
      expect(tile.querySelector('[data-shell-slot-failed]')?.textContent).toContain(
        'provider exploded',
      )
    }
  })

  test("a panel region's throwing panel fails alone; its sibling still renders", async () => {
    const Fine = markRaw(defineComponent({ setup: () => () => h('p', 'panel body') }))
    const panels = [
      { id: 'a.boom', title: 'Boom', component: Boom },
      { id: 'a.fine', title: 'Fine', component: Fine },
    ] as unknown as PanelContribution[]
    const el = await mount(() => h(ShellPanelRegion, { panels, activeId: 'a.boom' }))
    expect(
      el.querySelector('[data-panel-id="a.boom"] [data-shell-slot-failed]')?.textContent,
    ).toContain('provider exploded')
    expect(el.querySelector('[data-panel-id="a.fine"]')?.textContent).toContain('panel body')
  })
})

describe('a contained stage card gets a fresh verdict for new input', () => {
  test('a card that threw in one view draws again in the next', async () => {
    stageCards.value = [{ id: 'picky', title: 'Picky', component: Picky }]
    liveView.value = { moduleId: 'm', subFunctionId: 'broken' }
    const el = await mount(() => h(ShellStageCards))
    liveView.value = { moduleId: 'm', subFunctionId: 'fine' }
    for (let i = 0; i < 100; i++) {
      if (el.querySelectorAll('[data-picky]').length === 2) break
      await nextTick()
    }
    expect(el.querySelector('[data-shell-slot-failed]')).toBeNull()
    expect(el.querySelectorAll('[data-picky]')).toHaveLength(2)
  })
})

/** Poll until `ready` holds, or throw naming what never arrived. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (ready()) return
    await nextTick()
  }
  throw new Error(`never arrived: ${what}`)
}

describe('a contained mount gets a fresh verdict for new input', () => {
  test("a split stage's lens that threw draws again when its context changes", async () => {
    lensImpl.value = Picky
    lensView.value = { moduleId: 'm', subFunctionId: 'broken' }
    const el = await mount(() =>
      h(StageColumn, { stage: 'side', focused: false, tiled: false, kind: '', arity: '' }),
    )
    // Same document, so the boundary's `:key` does not change.
    lensView.value = { moduleId: 'm', subFunctionId: 'fine' }
    await until(() => el.querySelector('[data-picky]') !== null, 'the lens drawn again')
    expect(el.querySelector('[data-shell-slot-failed]')).toBeNull()
  })

  test('a panel that threw draws again when its component is swapped under the same id', async () => {
    const Fine = markRaw(defineComponent({ setup: () => () => h('p', 'panel body') }))
    const panels = ref([{ id: 'a.boom', title: 'Boom', component: Boom }])
    const el = await mount(() =>
      h(ShellPanelRegion, {
        panels: panels.value as unknown as PanelContribution[],
        activeId: 'a.boom',
      }),
    )
    panels.value = [{ id: 'a.boom', title: 'Boom', component: Fine }]
    await until(
      () =>
        el.querySelector('[data-panel-id="a.boom"]')?.textContent?.includes('panel body') === true,
      'the swapped panel body',
    )
    expect(el.querySelector('[data-shell-slot-failed]')).toBeNull()
  })
})
