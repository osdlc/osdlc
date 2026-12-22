// The codemod renames by the layer's own list of old names, so a look-alike word is left alone.
import { describe, expect, test } from 'vitest'

import { migrate, NAMES, renamed, renamedFile } from '../scripts/migrate-ds.mjs'

describe('migrate', () => {
  test('renames components, composables, utilities and constants', () => {
    const before = `<DButton /> useDTheme() dGridFits(x) D_SCHEMA_FORM type DGridColumn`
    expect(migrate(before)).toBe(
      `<DsButton /> useDsTheme() dsGridFits(x) DS_SCHEMA_FORM type DsGridColumn`,
    )
  })

  test('renames tokens, data attributes and class names', () => {
    const before = `var(--d-bg-base) var(--dpe-bg) var(--dg-row-h) [data-d-zoom] .d-quiet-scroll`
    expect(migrate(before)).toBe(
      `var(--ds-bg-base) var(--ds-pe-bg) var(--ds-grid-row-h) [data-ds-zoom] .ds-quiet-scroll`,
    )
  })

  test('leaves words that are not in the list', () => {
    const same = `DOM DOMException useDialogMount UButton --ui-bg id-d-x`
    expect(migrate(same)).toBe(same)
  })

  test('is a no-op on its own output', () => {
    const once = migrate('<DButton /> --d-bg-base useDOs()')
    expect(migrate(once)).toBe(once)
  })
})

describe('the list', () => {
  test('every old name has a distinct new name', () => {
    const next = (NAMES as string[]).map(renamed)
    expect(new Set(next).size).toBe(next.length)
    expect(next.every((n: string) => !(NAMES as string[]).includes(n))).toBe(true)
  })

  test('renames files named after an old name', () => {
    expect(renamedFile('app/components/DButton.vue')).toBe('app/components/DsButton.vue')
    expect(renamedFile('app/components/Other.vue')).toBeNull()
  })
})
