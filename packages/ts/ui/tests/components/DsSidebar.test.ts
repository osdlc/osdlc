import { expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsSidebar from '../../app/components/DsSidebar.vue'

test.each([
  [true, 'Expand sidebar', 'false'],
  [false, 'Collapse sidebar', 'true'],
])('collapsed %s: the toggle reads "%s", expanded %s', (collapsed, label, expanded) => {
  const m = mountComponent(DsSidebar, { collapsed })
  const toggle = m.host.querySelector('button')!
  expect(toggle.getAttribute('aria-label')).toBe(label)
  expect(toggle.getAttribute('aria-expanded')).toBe(expanded)
  expect(toggle.hasAttribute('aria-pressed')).toBe(false)
  m.unmount()
})
