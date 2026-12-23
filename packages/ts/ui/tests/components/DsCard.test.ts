import { expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsCard from '../../app/components/DsCard.vue'

test('a card with a description and no title shows the description, and no empty heading', () => {
  const m = mountComponent(DsCard, { description: 'Only a description' })
  expect(m.host.textContent).toContain('Only a description')
  expect(m.host.querySelector('h3')).toBeNull()
  m.unmount()
})
