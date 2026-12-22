// Layout and surfaces: `DsPage` holds a `DsPageHeader` and the page body.
import { expect, test } from 'vitest'
import { h } from 'vue'

import DsPage from '@osdlc/ui/app/components/DsPage.vue'
import DsPageHeader from '@osdlc/ui/app/components/DsPageHeader.vue'

import { mountComponent } from '../tests/setup/mountComponent'

test('a page shows its header title and its body', () => {
  const { host, unmount } = mountComponent(
    DsPage,
    {},
    {
      default: () => [h(DsPageHeader, { title: 'Settings' }), h('p', 'Body')],
    },
  )
  expect(host.querySelector('h1')?.textContent).toContain('Settings')
  expect(host.textContent).toContain('Body')
  unmount()
})
