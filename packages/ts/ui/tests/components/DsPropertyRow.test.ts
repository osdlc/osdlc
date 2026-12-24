/**
 * A row at rest shows its value as one line. A `Date` (what a YAML parser
 * hands back for a bare date or a timestamp) reads as a day for a date and as
 * local time in the row's zone for a date and time.
 */
import { describe, expect, test } from 'vitest'

import { mountComponent } from '../setup/mountComponent'
import DsPropertyRow from '../../app/components/DsPropertyRow.vue'

function shown(props: Record<string, unknown>): string {
  const mounted = mountComponent(DsPropertyRow, props)
  const text = mounted.host.querySelector('[data-property-value]')!.textContent!.trim()
  mounted.unmount()
  return text
}

describe('DsPropertyRow', () => {
  test('a Date of kind date shows its day', () => {
    expect(
      shown({ row: { key: 'due', value: new Date('2026-09-07T00:00:00Z') }, kind: 'date' }),
    ).toBe('2026-09-07')
  })

  test('a Date of kind datetime shows local time in the zone, not a UTC ISO string', () => {
    expect(
      shown({
        row: { key: 'at', value: new Date('2026-09-07T02:30:00Z') },
        kind: 'datetime',
        timezone: 'America/Chicago',
      }),
    ).toBe('2026-09-06T21:30')
  })

  test('a YAML list says how many items it has', () => {
    expect(shown({ row: { key: 'x', value: [{ a: 1 }] }, kind: 'yaml' })).toBe('1 item')
    expect(shown({ row: { key: 'x', value: [{ a: 1 }, { a: 2 }] }, kind: 'yaml' })).toBe('2 items')
  })

  test('a mapping under a kind of one line shows as JSON', () => {
    expect(shown({ row: { key: 'x', value: { a: 1 } }, kind: 'text' })).toBe('{"a":1}')
  })
})
