// A core control: `DsButton` takes an intent, not a colour. The example mounts it the way an app
// would use it in a template, with the layer imported by its package name.
import { expect, test } from 'vitest'

import DsButton from '@osdlc/ui/app/components/DsButton.vue'

import { mountComponent } from '../tests/setup/mountComponent'

test('DsButton renders its label and emits click', () => {
  let clicks = 0
  const { host, unmount } = mountComponent(
    DsButton,
    { intent: 'primary', onClick: () => (clicks += 1) },
    { default: () => 'Save' },
  )
  const button = host.querySelector('button')
  expect(button?.textContent).toContain('Save')
  button?.click()
  expect(clicks).toBe(1)
  unmount()
})
