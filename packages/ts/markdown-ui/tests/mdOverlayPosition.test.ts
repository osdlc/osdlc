/**
 * Contract check on `useAnchoredPosition` through the layer's import spelling
 * (`@osdlc/ui/app/composables/useAnchoredPosition`): the two placement
 * behaviours the overlays lean on — the flip near the viewport bottom and
 * the clamp at an edge — driven with synthetic rects and a fake measured
 * element, as the components receive them from `readAnchors` in a browser.
 * Full coverage of the maths is the composable's own suite,
 * the `@osdlc/ui` package.
 */

import { expect, test } from 'vitest'
import {
  useAnchoredPosition,
  type AnchorRect,
} from '@osdlc/ui/app/composables/useAnchoredPosition'
import { effectScope, ref } from 'vue'

const MARGIN = 8
const OFFSET = 4

async function place(anchor: AnchorRect, size: { width: number; height: number }) {
  const el = ref<HTMLElement | null>({
    offsetWidth: size.width,
    offsetHeight: size.height,
  } as unknown as HTMLElement)
  const scope = effectScope()
  const api = scope.run(() => useAnchoredPosition({ el, anchor: () => anchor, open: () => true }))
  if (!api) throw new Error('a fresh effect scope must run its setup')
  await api.measure()
  scope.stop()
  return { position: api.position.value, placement: api.placement.value }
}

test('flips above when the viewport bottom cuts it off', async () => {
  const bottom = window.innerHeight - 10
  const { position, placement } = await place(
    { left: 100, top: bottom - 20, right: 220, bottom },
    { width: 200, height: 40 },
  )
  expect(placement).toBe('above')
  expect(position.top).toBe(bottom - 20 - 40 - OFFSET)
})

test('clamps at the right edge', async () => {
  const { position } = await place(
    { left: window.innerWidth - 20, top: 100, right: window.innerWidth - 4, bottom: 120 },
    { width: 200, height: 40 },
  )
  expect(position.left).toBe(window.innerWidth - 200 - MARGIN)
})
