import { describe, expect, test } from 'vitest'
import { createApp, h } from 'vue'

import DsTable from '../../app/components/DsTable.vue'

/** Mount with a `UTable` that records the `columns` it is given. */
function columnsGiven(props: Record<string, unknown>): unknown {
  let given: unknown = 'not rendered'
  const app = createApp({ render: () => h(DsTable, props) })
  app.component('UTable', {
    props: ['data', 'columns'],
    render: (ctx: { columns: unknown }) => {
      given = ctx.columns
      return h('table')
    },
  })
  app.mount(document.createElement('div'))
  app.unmount()
  return given
}

describe('DsTable', () => {
  test('without `columns`, UTable is left to derive them from the data', () => {
    expect(columnsGiven({ data: [{ id: 1, name: 'x' }] })).toBeUndefined()
  })

  test('given `columns` pass through', () => {
    const columns = [{ accessorKey: 'name' }]
    expect(columnsGiven({ data: [{ id: 1, name: 'x' }], columns })).toEqual(columns)
  })
})
