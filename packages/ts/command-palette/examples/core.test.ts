import { expect, test } from 'vitest'

import {
  activeScopeKey,
  createClaimRegistry,
  createRecents,
  createSourceRunner,
  filterGroups,
  isComposingKey,
  isTextField,
  isUnmodified,
  matchChord,
  matchShortcut,
  modifiersOf,
  RESULT_COUNT_DELAY_MS,
  resultCountText,
  scopeForPrefix,
  settleActive,
  sourceItemKey,
  stateAfterShortcut,
  stepActive,
  stepScope,
  topHit,
  type PaletteGroup,
  type PaletteRanker,
  type PaletteShortcut,
  type PaletteSource,
} from '@osdlc/command-palette'

const groups: PaletteGroup[] = [
  {
    label: 'Actions',
    items: [
      { key: 'new', label: 'New note' },
      { key: 'trash', label: 'Empty trash', disabled: true },
      { key: 'news', label: 'Read the news' },
    ],
  },
]

test("the README's ranking function", () => {
  const startsWith: PaletteRanker = (all, query) =>
    all.map((group) => ({
      ...group,
      items: group.items.filter((item) => item.label.startsWith(query)),
    }))
  expect(filterGroups(groups, 'New', startsWith)[0]!.items.map((i) => i.key)).toEqual(['new'])
  expect(filterGroups(groups, 'New')[0]!.items.map((i) => i.key)).toEqual(['new', 'news'])
})

test("the README's async source", async () => {
  const notes: PaletteSource = {
    id: 'notes',
    label: 'Notes',
    minChars: 2,
    search: async (query) => [{ key: '42', label: `Roadmap (${query})` }],
  }
  const runner = createSourceRunner()
  const result = await runner.run([notes], 'road')
  expect(result).toEqual({
    groups: [
      { label: 'Notes', items: [{ key: sourceItemKey('notes', '42'), label: 'Roadmap (road)' }] },
    ],
    failed: false,
  })
  runner.cancel()
})

const press = (key: string, held = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...held,
})

test("the README's shortcuts", () => {
  const shortcuts: PaletteShortcut[] = [
    { chord: 'mod+k', scope: 'all', toggle: true, notInside: '.cm-editor' },
    { chord: 'mod+shift+p', scope: 'commands' },
    { chord: '/', scope: 'records' },
  ]
  const shortcut = matchShortcut(press('k', { metaKey: true }), null, shortcuts)
  expect(stateAfterShortcut({ open: false, scope: null }, shortcut!)).toEqual({
    open: true,
    scope: 'all',
  })
  expect(matchShortcut(press('/'), { tagName: 'INPUT' }, shortcuts)).toBeNull()
  expect(matchChord(press('s', { ctrlKey: true }), 'mod+s', 'other')).toBe(true)
})

test("the README's recents", () => {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  }
  const recents = createRecents({ storage, storageKey: 'recents:ada' })
  recents.remember('note:42')
  expect(recents.list()).toEqual(['note:42'])
  recents.prune(() => false)
  expect(recents.list()).toEqual([])
})

test('a UI layer without Vue: keys, chips, count and contributions', () => {
  const items = groups[0]!.items
  const event = press('ArrowDown')
  let active = topHit(items)
  if (!isComposingKey(event) && isUnmodified(event)) active = stepActive(items, active, 1)
  expect(active).toBe('news')
  expect(settleActive(items.slice(0, 1), active)).toBe('new')
  expect(modifiersOf(event).meta).toBe(false)
  expect(isTextField({ tagName: 'INPUT' })).toBe(true)

  const scopes = [
    { key: 'all', label: 'All' },
    { key: 'commands', label: 'Commands', prefix: '>' },
  ]
  const scope = activeScopeKey(scopes, null)
  const typed = { inputType: 'insertText', data: '>', isComposing: false }
  expect(scopeForPrefix(scopes, scope, typed, '')).toBe('commands')
  expect(stepScope(scopes, scope, 'End')).toBe('commands')

  expect(resultCountText(items.length)).toBe('3 results')
  expect(RESULT_COUNT_DELAY_MS).toBeGreaterThan(0)

  const registry = createClaimRegistry<string>()
  const seen: (string | null)[] = []
  registry.subscribe(() => seen.push(registry.current('main')))
  registry.claim('main', 'page rows').release()
  expect(seen).toEqual(['page rows', null])
})
