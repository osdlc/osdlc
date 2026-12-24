import { expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsStatusDot from '../../app/components/DsStatusDot.vue'

test('a labelled dot is a named image, an unlabelled one has no role', () => {
  const named = mountComponent(DsStatusDot, { status: 'error', 'aria-label': 'Failed' })
  const dot = named.host.querySelector('span')!
  expect([dot.getAttribute('role'), dot.getAttribute('aria-label')]).toEqual(['img', 'Failed'])
  named.unmount()

  const plain = mountComponent(DsStatusDot, { status: 'error' })
  expect(plain.host.querySelector('span')!.hasAttribute('role')).toBe(false)
  plain.unmount()
})
