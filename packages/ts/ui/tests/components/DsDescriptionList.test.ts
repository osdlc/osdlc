/**
 * The optional `label`: a value that is a mark ("…") is hidden from screen
 * readers and the label is read in its place. Without a label, nothing is hidden.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsDescriptionList from '../../app/components/DsDescriptionList.vue'

describe('DsDescriptionList', () => {
  test('a label hides the mark and is read in its place', () => {
    const r = mountComponent(DsDescriptionList, {
      items: [{ term: 'Words', value: '…', label: 'Still loading' }],
    })
    const dd = r.host.querySelector('dd')!
    expect(dd.querySelector('[aria-hidden="true"]')?.textContent?.trim()).toBe('…')
    expect(dd.querySelector('.sr-only')?.textContent).toBe('Still loading')
    r.unmount()
  })

  test('without a label the value is read as it is', () => {
    const r = mountComponent(DsDescriptionList, { items: [{ term: 'Words', value: '14' }] })
    const dd = r.host.querySelector('dd')!
    expect(dd.querySelector('[aria-hidden]')).toBeNull()
    expect(dd.querySelector('.sr-only')).toBeNull()
    expect(dd.textContent?.trim()).toBe('14')
    r.unmount()
  })
})
