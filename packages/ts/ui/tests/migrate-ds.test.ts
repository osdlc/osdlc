// The codemod renames by the layer's own list of old names, so a look-alike word is left alone.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { migrate, NAMES, renamed, renamedFile } from '../scripts/migrate-ds.mjs'

describe('migrate', () => {
  test('renames components, composables, utilities and constants', () => {
    const before = `<DButton /> useDTheme() dGridFits(x) D_SCHEMA_FORM type DGridColumn`
    expect(migrate(before)).toBe(
      `<DsButton /> useDsTheme() dsGridFits(x) DS_SCHEMA_FORM type DsGridColumn`,
    )
  })

  test('renames the components that came back after the rename', () => {
    const before = `<DPathChange /> <d-path-change-tree /> DAttachmentView DFileSaveBanners`
    expect(migrate(before)).toBe(
      `<DsPathChange /> <ds-path-change-tree /> DsAttachmentView DsFileSaveBanners`,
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

  test('leaves class names, modifiers and tags of other libraries', () => {
    const same = `<div class="d-flex d-none d-table card--d-large"><d-pad /></div> d-toaster`
    expect(migrate(same)).toBe(same)
  })

  test('renames the kebab-case tags, class names and state keys of the layer', () => {
    const before = `<d-button></d-button><d-schema-form /> .d-toast-enter-active 'd-os-override' d-text-caption`
    expect(migrate(before)).toBe(
      `<ds-button></ds-button><ds-schema-form /> .ds-toast-enter-active 'ds-os-override' ds-text-caption`,
    )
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

describe('the command', () => {
  test('runs through a linked package folder, as pnpm installs it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'migrate-ds-'))
    try {
      symlinkSync(join(import.meta.dirname, '..'), join(dir, 'ui'), 'junction')
      const file = join(dir, 'a.vue')
      writeFileSync(file, '<DButton />')
      const run = (...args: string[]) =>
        execFileSync(process.execPath, [join(dir, 'ui/scripts/migrate-ds.mjs'), ...args, file], {
          encoding: 'utf8',
        })

      expect(run()).toContain('1 file(s) would change')
      expect(readFileSync(file, 'utf8')).toBe('<DButton />')
      expect(run('--write')).toContain('1 file(s) edited')
      expect(readFileSync(file, 'utf8')).toBe('<DsButton />')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
