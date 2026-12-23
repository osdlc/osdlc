/**
 * The window adapter over `@osdlc/ui`'s palette registry: claims are keyed
 * by shell window id, the old names still resolve, and `ShellPalette`'s wiring
 * is pinned at the source level, as `shellCapture.test.ts` does. The registry
 * itself is tested in the ui package.
 */
import { dirname as pathDirname } from 'node:path'
import { fileURLToPath as urlToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { effectScope, nextTick, ref } from 'vue'

const windowId = ref('main')
vi.mock('../app/composables/useShellWindow', () => ({
  useShellWindow: () => ({
    get value() {
      return { id: windowId.value }
    },
  }),
}))

import {
  commandPaletteContributionFor,
  contributeCommandPalette,
  useCommandPaletteContribution,
  contributeCommandPaletteIn,
  contributedItemKey,
  resetCommandPaletteContributions,
  resolvePaletteContribution,
} from '../app/composables/useCommandPaletteContribution'

const HERE = pathDirname(urlToPath(import.meta.url))
const shellPalette = readFileSync(join(HERE, '../app/components/ShellPalette.vue'), 'utf8')

afterEach(() => {
  resetCommandPaletteContributions()
  windowId.value = 'main'
})

describe('window keying', () => {
  test('a claim shows in its window only, and goes when its scope does', () => {
    const scope = effectScope()
    scope.run(() => contributeCommandPaletteIn('main', { foot: 'workbench' }))
    expect(commandPaletteContributionFor('main')?.foot).toBe('workbench')
    expect(commandPaletteContributionFor('focus-abc')).toBeNull()
    scope.stop()
    expect(commandPaletteContributionFor('main')).toBeNull()
  })

  test('the re-exported resolver and key helper behave as before', () => {
    const run = () => {}
    const out = resolvePaletteContribution({ groups: [{ items: [{ key: 'a', label: 'A', run }] }] })
    expect(out.groups[0]!.items[0]!.key).toBe(contributedItemKey(0, 'a'))
    expect(out.runners.get(contributedItemKey(0, 'a'))).toBe(run)
  })
})

describe('window adapter', () => {
  test('two windows each see only their own claim', () => {
    const a = effectScope()
    const b = effectScope()
    a.run(() => contributeCommandPalette({ foot: 'main foot' }))
    windowId.value = 'focus-abc'
    b.run(() => contributeCommandPalette({ foot: 'focus foot' }))
    expect(commandPaletteContributionFor('main')?.foot).toBe('main foot')
    expect(commandPaletteContributionFor('focus-abc')?.foot).toBe('focus foot')
    a.stop()
    b.stop()
  })

  test('a claim drops when its scope is disposed', () => {
    const scope = effectScope()
    scope.run(() => contributeCommandPalette({ foot: 'x' }))
    scope.stop()
    expect(commandPaletteContributionFor('main')).toBeNull()
  })

  test('the latest claim in one window wins, and the earlier returns when it goes', () => {
    const a = effectScope()
    const b = effectScope()
    a.run(() => contributeCommandPalette({ foot: 'a' }))
    b.run(() => contributeCommandPalette({ foot: 'b' }))
    expect(commandPaletteContributionFor('main')?.foot).toBe('b')
    b.stop()
    expect(commandPaletteContributionFor('main')?.foot).toBe('a')
    a.stop()
  })

  test('the read side follows the window id', async () => {
    const scope = effectScope()
    scope.run(() => contributeCommandPalette({ foot: 'main foot' }))
    const read = scope.run(() => useCommandPaletteContribution())!
    expect(read.value?.foot).toBe('main foot')
    windowId.value = 'focus-abc'
    await nextTick()
    expect(read.value).toBeNull()
    scope.stop()
  })
})

describe('ShellPalette wiring', () => {
  test('contributed groups come before "Go to" and "Commands"', () => {
    expect(shellPalette).toMatch(
      /const groups = computed\(\(\) =>\s*\[\s*\.\.\.contributed\.value\.groups,\s*\{\s*label: 'Go to'/,
    )
  })

  test('a group with no rows draws no heading', () => {
    expect(shellPalette).toContain('].filter((group) => group.items.length > 0)')
  })

  test('contributed rows dispatch through their own runners', () => {
    expect(shellPalette).toContain(
      'for (const [key, run] of contributed.value.runners) map.set(key, run)',
    )
  })

  test('the token renders in the field and its × and ⌫ both remove it; × refocuses the input', () => {
    expect(shellPalette).toContain(
      '<template v-if="contribution?.token || contribution?.fieldIcon" #field-lead>',
    )
    expect(shellPalette).toContain('<span v-if="contribution.token" class="shell-palette__token"')
    expect(shellPalette).toContain(':aria-label="contribution.token.removeLabel"')
    expect(shellPalette).toMatch(/@click="removeTokenByClick"/)
    expect(shellPalette).toMatch(/removeToken\(\)\s*field\?\.querySelector\('input'\)\?\.focus\(\)/)
    expect(shellPalette).toContain('@backspace-empty="removeToken"')
    expect(shellPalette).toContain('contribution.value?.token?.remove()')
  })

  test('the field icon renders before the token', () => {
    expect(shellPalette).toMatch(/:name="contribution\.fieldIcon"[\s\S]*data-shell-palette-token/)
  })

  test('placeholder, look, foot and leads pass through', () => {
    expect(shellPalette).toContain(':placeholder="contribution?.placeholder"')
    expect(shellPalette).toContain(':look="contribution?.look"')
    expect(shellPalette).toContain('<template v-if="contribution?.foot" #foot>')
    expect(shellPalette).toContain(
      '<template v-if="contributed.leads.size > 0" #item-lead="{ item }">',
    )
  })
})
