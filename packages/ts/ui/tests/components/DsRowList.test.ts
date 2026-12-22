/**
 * `DsRowList`'s `divided` reaches its `DsListRow`s through provide and inject:
 * the list drops its gap, and each row its own border.
 */
import { describe, expect, test } from 'vitest'
import { h } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsListRow from '../../app/components/DsListRow.vue'
import DsRowList from '../../app/components/DsRowList.vue'

const THREE = () => ['Job A', 'Job B', 'Job C'].map((title) => h(DsListRow, { title }))

describe('DsRowList', () => {
  test('divided: no gap on the list, a rule between the rows, no border on a row', () => {
    const mounted = mountComponent(DsRowList, { divided: true }, { default: THREE })
    const list = mounted.host.querySelector('ul')!
    const rows = [...list.querySelectorAll('li')]

    expect(list.className).not.toMatch(/\bgap-/)
    expect(list.classList.contains('divide-y')).toBe(true)
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.className).not.toMatch(/\bborder\b|\bborder-|\brounded-/)
    }

    mounted.unmount()
  })

  test('divided: a link row is a block, so the rule above it is drawn', () => {
    const mounted = mountComponent(
      DsRowList,
      { divided: true },
      {
        default: () => [
          h(DsListRow, { title: 'Job A', to: '/a' }),
          h(DsListRow, { title: 'Job B', to: '/b' }),
        ],
      },
    )
    const rows = [...mounted.host.querySelectorAll('ul > li')]

    expect(rows).toHaveLength(2)
    // `divide-y` borders the `<li>`; a `display: contents` box draws no border.
    for (const row of rows) {
      expect(row.classList.contains('contents')).toBe(false)
      expect(row.classList.contains('block')).toBe(true)
      expect(row.querySelector('a')?.className).not.toMatch(/\bborder\b|\brounded-/)
    }

    mounted.unmount()
  })

  test('plain: the gap, and bordered rows, as before', () => {
    const mounted = mountComponent(DsRowList, {}, { default: THREE })
    const list = mounted.host.querySelector('ul')!
    const rows = [...list.querySelectorAll('li')]

    expect(list.classList.contains('gap-1.5')).toBe(true)
    expect(list.classList.contains('divide-y')).toBe(false)
    for (const row of rows) expect(row.classList.contains('border')).toBe(true)

    mounted.unmount()
  })

  test('plain: a link row stays `contents`, its anchor the bordered box', () => {
    const mounted = mountComponent(
      DsRowList,
      {},
      { default: () => h(DsListRow, { title: 'A', to: '/a' }) },
    )

    expect(mounted.host.querySelector('li')?.classList.contains('contents')).toBe(true)
    expect(mounted.host.querySelector('a')?.classList.contains('border')).toBe(true)

    mounted.unmount()
  })

  test('a row outside any list keeps its border', () => {
    const mounted = mountComponent(DsListRow, { title: 'Alone' })

    expect(mounted.host.querySelector('li')?.classList.contains('border')).toBe(true)

    mounted.unmount()
  })
})
