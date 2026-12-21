/**
 * The editor without a view: build an `EditorState` from `markdownEditorExtensions`,
 * and read what the tree says about it. Runs in Node with no DOM.
 */

import { ensureSyntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  anchorContext,
  BUILTIN_PLUGINS,
  compilePlugins,
  defineEditorPlugin,
  enclosing,
  markdownEditorExtensions,
  toChordRows,
  toCodeMirrorKey,
  type AnchorContext,
  type CommandState,
  type EditorCommand,
  type EditorMode,
  type EditorPlugin,
  type LinkResolution,
  type MarkdownEditorOptions,
  type NoteSearchResult,
  type NoteSearchStatus,
  type TagSearchResult,
} from '@osdlc/markdown-editor'
import { DEFAULT_SOURCE_MODE_THRESHOLD, utf8ByteLength } from '@osdlc/markdown-editor/limits'
import { expect, test } from 'vitest'

const notes: NoteSearchResult[] = [{ path: 'notes/alpha.md', title: 'Alpha' }]
const tags: TagSearchResult[] = [{ tag: 'draft', count: 1 }]

const options: MarkdownEditorOptions = {
  provider: {
    searchNotes: async () => notes,
    searchTags: async () => tags,
    resolveLink: (target): LinkResolution =>
      target === 'Alpha'
        ? { kind: 'note', path: 'notes/alpha.md', display: 'Alpha' }
        : { kind: 'missing', display: target },
    assetUrl: () => null,
  },
}

function stateOf(doc: string, anchor = 0, mode: EditorMode = 'live'): EditorState {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(anchor),
    extensions: markdownEditorExtensions({ ...options, mode }),
  })
  ensureSyntaxTree(state, state.doc.length, 1000)
  return state.update({}).state
}

test('enclosing and anchorContext read the syntax tree around the cursor', () => {
  const state = stateOf('See [[Alpha]] now.', 8)
  expect(enclosing(state, 8, 8, 'Wikilink')).not.toBeNull()
  const context: AnchorContext = anchorContext(state)
  expect(context.cursor).toEqual({ pos: 8, line: 1 })
  expect(context.link?.kind).toBe('wikilink')
})

test('the built-in plugins compile, and a host plugin joins them', () => {
  const mention: EditorPlugin = defineEditorPlugin({
    id: 'host.mention',
    commands: [
      {
        id: 'host.mention.insert',
        label: 'Mention',
        keybinding: 'mod+shift+m',
        group: 'insert',
        run: () => true,
      },
    ],
  })
  const compiled = compilePlugins([...BUILTIN_PLUGINS, mention])
  const commands: readonly EditorCommand[] = compiled.commands
  expect(commands.some((command) => command.id === 'host.mention.insert')).toBe(true)
  expect(() => compilePlugins([mention, mention])).toThrow(/host.mention/)
  expect(compilePlugins([...BUILTIN_PLUGINS, mention], ['host.mention']).commands).toHaveLength(
    commands.length - 1,
  )
})

test('chords convert to CodeMirror spelling and list as shortcut rows', () => {
  expect(toCodeMirrorKey('mod+shift+k')).toBe('Mod-Shift-k')
  const rows = toChordRows(compilePlugins(BUILTIN_PLUGINS).commands)
  expect(rows.find((row) => row.id === 'link.insert')?.keybinding).toBe('mod+shift+k')
})

test('the large-file limit is readable without loading CodeMirror', () => {
  expect(DEFAULT_SOURCE_MODE_THRESHOLD).toBe(600_000)
  expect(utf8ByteLength('é')).toBe(2)
  expect(utf8ByteLength('😀')).toBe(4)
})

test('command and search types describe what a host receives', () => {
  const state: CommandState = { active: false, enabled: true }
  const status: NoteSearchStatus = { total: 3, index: 1, capped: false }
  expect(state.enabled && status.total === 3).toBe(true)
})
