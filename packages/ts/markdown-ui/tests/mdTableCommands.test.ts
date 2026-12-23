/**
 * `MdTableMenu`'s roster against the engine catalogue, through the pure
 * helper the strip renders from: every id (plus `insert.table`, the
 * toolbar's door into a table) is live on a default state, none is once
 * `core.tables` is omitted, and on a read-only state the ids stay live while
 * `commandStates` reports each disabled — the strip shows disabled buttons,
 * not a dead control.
 */

import { describe, expect, test } from 'vitest'
import { EditorState } from '@codemirror/state'
import {
  allCommands,
  commandStates,
  findCommand,
  markdownEditorExtensions,
  type LinkResolution,
} from '@osdlc/markdown-editor'
import {
  MD_TABLE_COMMAND_IDS,
  MD_TABLE_MENU_GROUPS,
  mdTableLiveGroups,
} from '../app/utils/mdTableCommands'

/** Minimal vault seam; nothing here resolves. */
const provider = {
  searchNotes: async () => [],
  searchTags: async () => [],
  resolveLink: (target: string): LinkResolution => ({ kind: 'missing', display: target }),
  assetUrl: () => null,
}

const DOC = '| a |\n| - |\n| b |'

function makeState(options: { omit?: string[]; readOnly?: boolean } = {}): EditorState {
  return EditorState.create({
    doc: DOC,
    // Cursor inside the table: the structural `table.*` commands enable on `inTable`.
    selection: { anchor: 2 },
    extensions: markdownEditorExtensions({ provider, ...options }),
  })
}

describe('table command ids', () => {
  test('the roster is nine ids in three groups of three', () => {
    expect(MD_TABLE_MENU_GROUPS.map((group) => group.length)).toEqual([3, 3, 3])
    expect(new Set(MD_TABLE_COMMAND_IDS).size).toBe(9)
  })

  test('every roster id and insert.table resolve on a default state', () => {
    const state = makeState()
    for (const id of [...MD_TABLE_COMMAND_IDS, 'insert.table']) {
      expect(findCommand(state, id)?.id).toBe(id)
    }
  })

  test('omitting core.tables removes every roster id', () => {
    const state = makeState({ omit: ['core.tables'] })
    for (const id of MD_TABLE_COMMAND_IDS) {
      expect(findCommand(state, id)).toBeUndefined()
    }
  })
})

describe('mdTableLiveGroups', () => {
  test('the full catalogue yields the whole roster, grouped as declared', () => {
    expect(mdTableLiveGroups(allCommands(makeState()))).toEqual(
      MD_TABLE_MENU_GROUPS.map((group) => [...group]),
    )
  })

  test('a catalogue without core.tables yields no groups', () => {
    expect(mdTableLiveGroups(allCommands(makeState({ omit: ['core.tables'] })))).toEqual([])
  })

  test('a partial catalogue keeps only its ids and drops emptied groups', () => {
    const partial = allCommands(makeState()).filter(
      (command) => command.id === 'table.row.delete' || command.id === 'table.align.left',
    )
    expect(mdTableLiveGroups(partial).map((group) => group.map((button) => button.id))).toEqual([
      ['table.row.delete'],
      ['table.align.left'],
    ])
  })

  test('read-only: every button stays listed and every state reports disabled', () => {
    const state = makeState({ readOnly: true })
    const listed = mdTableLiveGroups(allCommands(state))
      .flat()
      .map((button) => button.id)
    expect(listed).toEqual([...MD_TABLE_COMMAND_IDS])
    const states = commandStates(state)
    for (const id of MD_TABLE_COMMAND_IDS) {
      // The strip binds `:disabled="states[button.id]?.enabled === false"` from this.
      expect(states[id]?.enabled).toBe(false)
    }
    // Control: the same cursor on an editable state enables them.
    const editable = commandStates(makeState())
    for (const id of MD_TABLE_COMMAND_IDS) expect(editable[id]?.enabled).toBe(true)
  })
})
