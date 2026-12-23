/**
 * A zod-mode settings field never shows its raw key as its title. A key that is
 * not a plain word ('notify.os') needs a `fieldLabels` entry; this walks every
 * section the frame registers and fails on one without it.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { unlabeledKeys, zodToFields } from '../app/utils/zodFields'
import { shellNotifyLabels, shellNotifySchema } from '../app/utils/shellNotifySettings'

afterEach(() => vi.unstubAllGlobals())

describe('field labels', () => {
  const schema = z.object({ 'notify.os': z.boolean(), vimMode: z.boolean() })

  test('a key that is not a plain word is flagged until it has a label', () => {
    expect(unlabeledKeys(schema)).toEqual(['notify.os'])
    expect(unlabeledKeys(schema, { 'notify.os': 'Desktop notifications' })).toEqual([])
  })

  test('a label replaces the derived title', () => {
    const fields = zodToFields(schema, { 'notify.os': 'Desktop notifications' })
    expect(fields.map((f) => f.label)).toEqual(['Desktop notifications', 'Vim mode'])
  })

  test('the OS-notification switch has a title and a description', () => {
    const [field] = zodToFields(shellNotifySchema, shellNotifyLabels)
    expect(field).toMatchObject({ key: 'notify.os', label: 'Desktop notifications' })
    expect(field!.description).toContain('operating system')
  })
})

describe('the frame settings sections', () => {
  test('every zod-mode field has a title that is not its key', async () => {
    const sections: Array<{ id: string; schema?: unknown; fieldLabels?: Record<string, string> }> =
      []
    vi.stubGlobal('defineNuxtPlugin', (setup: () => void) => setup)
    vi.stubGlobal('defineAsyncComponent', (loader: unknown) => loader)
    vi.stubGlobal('registerSettings', (section: (typeof sections)[number]) => {
      sections.push(section)
      return () => {}
    })
    const setup = (await import('../app/plugins/settings.client')).default as unknown as () => void
    setup()
    const zodSections = sections.filter((s) => s.schema)
    expect(zodSections.map((s) => s.id)).toContain('shell.notifications')
    for (const section of zodSections) {
      expect(unlabeledKeys(section.schema, section.fieldLabels), section.id).toEqual([])
    }
  })
})
