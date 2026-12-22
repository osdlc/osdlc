// The module registry, used the way an app uses it: define a module, register it, read its
// commands back, and withdraw it.
import { afterEach, beforeAll, expect, test } from 'vitest'

import { registerContextMenu } from '../app/composables/useContextMenu'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerSettings } from '../app/composables/useSettings'
import { disposeModules, useContributions } from '../app/composables/useContributions'
import { defineModule, registerModule } from '../src/registry'

beforeAll(() => {
  // `registerModule` fans out through Nuxt auto-imports, which are free identifiers in a test.
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink })
})

afterEach(() => disposeModules())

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
