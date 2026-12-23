/**
 * Layout pruning against a catalogue subset (no dead ids, no empty
 * composites, no empty groups) and the default layout's fidelity to the
 * engine's real compiled catalogue.
 */

import { describe, expect, test } from 'vitest'

const { EditorState } = await import('@codemirror/state')
const { allCommands, markdownEditorExtensions } = await import('@osdlc/markdown-editor')
const { MD_TOOLBAR_DEFAULT_LAYOUT, mdFilterToolbarLayout } =
  await import('../app/utils/mdToolbarLayout')

type EditorCommand = import('@osdlc/markdown-editor').EditorCommand
type LinkResolution = import('@osdlc/markdown-editor').LinkResolution
type MdToolbarGroup = import('../app/utils/mdToolbarLayout').MdToolbarGroup
type MdToolbarItem = import('../app/utils/mdToolbarLayout').MdToolbarItem

/** A four-command subset of the catalogue, to exercise pruning. */
const LIVE: Pick<EditorCommand, 'id' | 'group'>[] = [
  { id: 'format.bold', group: 'format' },
  { id: 'format.italic', group: 'format' },
  { id: 'link.insert', group: 'link' },
  { id: 'editor.save', group: 'editor' },
]

function flatIds(items: readonly MdToolbarItem[]): string[] {
  return items.flatMap((item) => {
    if (item.kind === 'command') return [item.id]
    if (item.kind === 'heading-menu' || item.kind === 'more-actions') return [...item.ids]
    return []
  })
}

describe('mdFilterToolbarLayout', () => {
  test('a four-command subset keeps only present ids and drops emptied groups', () => {
    const filtered = mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, LIVE)

    expect(filtered.map((group) => group.id)).toEqual(['format', 'link', 'more'])
    const ids = filtered.flatMap((group) => flatIds(group.items))
    expect(ids).toEqual(['format.bold', 'format.italic', 'link.insert', 'editor.save'])
    // No insert-group commands, no keepInsertMenu: the menu itself is gone.
    const kinds = filtered.flatMap((group) => group.items.map((item) => item.kind))
    expect(kinds).not.toContain('insert-menu')
  })

  test('insert menu survives on insert-group commands or keepInsertMenu', () => {
    const withInsert = mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, [
      ...LIVE,
      { id: 'insert.table', group: 'insert' },
    ])
    const insertGroup = withInsert.find((group) => group.id === 'insert')
    expect(insertGroup?.items.some((item) => item.kind === 'insert-menu')).toBe(true)

    const kept = mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, LIVE, { keepInsertMenu: true })
    const keptGroup = kept.find((group) => group.id === 'insert')
    expect(keptGroup?.items.some((item) => item.kind === 'insert-menu')).toBe(true)
  })

  test('composite items narrow their ids to the present subset', () => {
    const filtered = mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, [
      ...LIVE,
      { id: 'heading.2', group: 'heading' },
    ])
    const heading = filtered
      .find((group) => group.id === 'heading')
      ?.items.find((item) => item.kind === 'heading-menu')
    expect(heading && 'ids' in heading ? [...heading.ids] : null).toEqual(['heading.2'])
  })

  test('an empty catalogue filters to an empty layout', () => {
    expect(mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, [])).toEqual([])
  })

  test('a duplicate group id keeps the first occurrence only', () => {
    // A plugin group reusing the default 'format' id, carrying a live command
    // of its own — without dedupe it would render as a second 'format' group.
    const impostor: MdToolbarGroup = {
      id: 'format',
      items: [{ kind: 'command', id: 'extra.cmd' }],
    }
    const filtered = mdFilterToolbarLayout(
      [...MD_TOOLBAR_DEFAULT_LAYOUT, impostor],
      [...LIVE, { id: 'extra.cmd', group: 'editor' }],
    )

    expect(filtered.map((group) => group.id)).toEqual([...new Set(filtered.map((g) => g.id))])
    const formats = filtered.filter((group) => group.id === 'format')
    expect(formats).toHaveLength(1)
    expect(flatIds(formats[0]?.items ?? [])).toEqual(['format.bold', 'format.italic'])
  })
})

describe('MD_TOOLBAR_DEFAULT_LAYOUT', () => {
  /** Minimal vault seam; nothing here resolves. */
  const provider = {
    searchNotes: async () => [],
    searchTags: async () => [],
    resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
    assetUrl: () => null,
  }

  test('every id it names exists in the engine’s compiled catalogue', () => {
    const state = EditorState.create({
      doc: '',
      extensions: markdownEditorExtensions({ provider }),
    })
    const catalogue = allCommands(state)
    const live = new Set(catalogue.map((command) => command.id))

    const named = MD_TOOLBAR_DEFAULT_LAYOUT.flatMap((group) => flatIds(group.items))
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((id) => !live.has(id))).toEqual([])

    // Against the full catalogue nothing prunes: same groups, same ids.
    const filtered = mdFilterToolbarLayout(MD_TOOLBAR_DEFAULT_LAYOUT, catalogue)
    expect(filtered.map((group) => group.id)).toEqual(MD_TOOLBAR_DEFAULT_LAYOUT.map((g) => g.id))
    expect(filtered.flatMap((group) => flatIds(group.items))).toEqual(named)
    expect(filtered.some((group) => group.items.some((item) => item.kind === 'insert-menu'))).toBe(
      true,
    )
  })
})
