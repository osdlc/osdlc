// The module registry, used the way an app uses it: define a module, register it, read its
// contributions back, and withdraw it. Nothing here stubs a Nuxt auto-import.
import { afterEach, expect, test, vi } from 'vitest'

import { contextMenuItemsFor } from '../app/composables/useContextMenu'
import { useDeepLinks } from '../app/composables/useDeepLinks'
import { useSettings } from '../app/composables/useSettings'
import { disposeModules, useContributions } from '../app/composables/useContributions'
import { defineModule, registerModule } from '../src/registry'

afterEach(() => {
  disposeModules()
  vi.unstubAllGlobals()
})

test('a registered module contributes its commands, and the handle withdraws them', () => {
  const notes = defineModule({
    id: 'notes',
    title: 'Notes',
    contributes: {
      commands: [{ id: 'notes.new', title: 'New note', run: () => {} }],
    },
  })

  const handle = registerModule(notes)
  expect(useContributions().commands.map((c) => c.id)).toContain('notes.new')

  handle.unregister()
  expect(useContributions().commands.map((c) => c.id)).not.toContain('notes.new')
})

test('settings, a context menu and a deep link register and withdraw without Nuxt auto-imports', async () => {
  const navigateTo = vi.fn()
  vi.stubGlobal('useAppConfig', () => ({}))
  vi.stubGlobal('navigateTo', navigateTo)

  const handle = registerModule(
    defineModule({
      id: 'notes',
      title: 'Notes',
      contributes: {
        settings: [{ id: 'notes-settings', title: 'Notes' }],
        contextMenus: { note: [{ id: 'notes.open', label: 'Open', run: () => {} }] },
        deepLinks: [{ pattern: 'notes/:id', to: '/notes/:id' }],
      },
    }),
  )

  expect(useSettings().sections.map((s) => s.id)).toContain('notes-settings')
  expect(contextMenuItemsFor('note', {}).map((i) => i.id)).toContain('notes.open')
  await useDeepLinks().resolve('/deeplink/notes/7')
  expect(navigateTo).toHaveBeenCalledWith('/notes/7')

  handle.unregister()
  expect(useSettings().sections.map((s) => s.id)).not.toContain('notes-settings')
  expect(contextMenuItemsFor('note', {})).toEqual([])
})
