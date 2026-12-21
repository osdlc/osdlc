import { describe, expect, test } from 'vitest'
import { defineComponent, h } from 'vue'
import Pane from '../src/Pane.vue'
import { providePaneGroup, type PaneConfig, type PaneGroupController } from '../src/usePaneGroup.ts'
import { mountHeadless, waitFor } from '../src/testing/headlessRenderer.ts'

const PANES: PaneConfig[] = [
  { id: 'rail', mode: 'resizable', width: 240, collapsible: true, collapsed: true },
  { id: 'secondary', mode: 'resizable', width: 240, collapsible: true, collapsed: true },
  { id: 'main', mode: 'flex', minWidth: 320 },
]

/**
 * Mount one <Pane> per config and record every `peek` event each one emits.
 * `observe` runs inside the handler, for assertions about what a host can see
 * at the moment the event arrives.
 */
function mountPanes(panes: PaneConfig[] = PANES, observe?: (ctl: PaneGroupController) => void) {
  const events: Array<[string, boolean]> = []
  let controller!: PaneGroupController
  const Root = defineComponent({
    setup() {
      controller = providePaneGroup(panes, { indicatorDefault: 'peek' })
      return () =>
        panes.map((p) =>
          h(Pane, {
            key: p.id,
            paneId: p.id,
            onPeek: (open: boolean) => {
              events.push([p.id, open])
              observe?.(controller)
            },
          }),
        )
    },
  })
  const { app } = mountHeadless(Root)
  return { app, events, ctl: controller }
}

describe('the peek event tracks the controller, not just the acting pane', () => {
  test('the pane losing the peek slot to another pane reports it closed', async () => {
    const { app, events, ctl } = mountPanes()

    ctl.setPeeking('rail')
    await waitFor(() => events.length >= 1, 'rail to report its peek opened')
    expect(events).toEqual([['rail', true]])

    ctl.setPeeking('secondary')
    await waitFor(() => events.length >= 3, 'the peek slot handover to be reported')
    expect(events.slice(1)).toEqual(
      expect.arrayContaining([
        ['rail', false],
        ['secondary', true],
      ]),
    )

    app.unmount()
  })

  test('the controller clearing the slot reports the overlay closed', async () => {
    const { app, events, ctl } = mountPanes()

    ctl.setPeeking('rail')
    await waitFor(() => events.length >= 1, 'rail to report its peek opened')

    // An indicator-style change clears any open overlay (its width no longer
    // applies), and expanding the pane docks it. Both close it on the
    // controller, not through the pane's own `closePeek`.
    ctl.setIndicatorDefault('tab')
    await waitFor(() => events.length >= 2, 'rail to report its peek closed')
    expect(events).toEqual([
      ['rail', true],
      ['rail', false],
    ])

    app.unmount()
  })
})

describe('the peek event arrives after the controller has finished changing', () => {
  // Why the flush matters: see the `peeking` watch in src/Pane.vue.
  test('a close handler reads post-clamp widths', async () => {
    const seen: number[] = []
    const { app, events, ctl } = mountPanes(
      [
        {
          id: 'edge',
          mode: 'resizable',
          width: 240,
          minWidth: 200,
          collapsible: true,
          collapsed: true,
        },
        { id: 'wide', mode: 'resizable', width: 600, minWidth: 200 },
        { id: 'main', mode: 'flex', minWidth: 320 },
      ],
      (c) => seen.push(c.state.wide!.width),
    )
    ctl.containerWidth.value = 700
    ctl.enforceConstraints()
    expect(ctl.state.wide!.width).toBe(367) // edge collapsed to the 8px peek edge

    ctl.setPeeking('edge')
    await waitFor(() => events.length >= 1, 'edge to report its peek opened')

    // 'tab' is 21px, so 13px comes off `wide`.
    ctl.setIndicatorDefault('tab')
    await waitFor(() => events.length >= 2, 'edge to report its peek closed')
    expect(seen.at(-1)).toBe(354)

    app.unmount()
  })
})
