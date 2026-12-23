/**
 * Command catalogue tests: the roster, per-command active/enabled state from
 * `commandStates`, headless runs of every block/heading/list command with
 * swap-writer assertions (lines outside the selection stay byte-identical),
 * toggle round-trips, the `runCommand` payload seam, and the link helpers —
 * all against real editor state under happy-dom.
 */

import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register()
}

const { describe, expect, test } = await import('vitest')
const { ensureSyntaxTree, syntaxTree } = await import('@codemirror/language')
const { EditorView } = await import('@codemirror/view')
const { allCommands, commandStates, findCommand, runCommand } =
  await import('../../src/commands/catalogue.ts')
const { setLinkAt, removeLinkAt } = await import('../../src/commands.ts')
const { anchorContext } = await import('../../src/anchors.ts')
const { getMode, lineSeparatorFor } = await import('../../src/state.ts')
const { makeState, stubProvider } = await import('../helpers.ts')
type MakeStateOptions = import('../helpers.ts').MakeStateOptions
type EditorState = import('@codemirror/state').EditorState
type Transaction = import('@codemirror/state').Transaction
type EditorViewType = import('@codemirror/view').EditorView

function makeView(doc: string, options: MakeStateOptions = {}) {
  return new EditorView({ state: makeState(doc, options), parent: document.body })
}

/** Run a catalogue command headless by id, returning the resulting state (tree parsed). */
function runById(state: EditorState, id: string): EditorState {
  const command = findCommand(state, id)
  if (!command) throw new Error(`unknown command: ${id}`)
  let result = state
  const target = {
    state,
    dispatch: (tr: Transaction) => {
      result = tr.state
    },
  }
  command.run(target as unknown as EditorViewType)
  ensureSyntaxTree(result, result.doc.length, 5000)
  return result
}

function active(state: EditorState, id: string): boolean {
  return commandStates(state)[id]?.active ?? false
}

describe('command roster', () => {
  test('every commands-cluster command is in the catalogue', () => {
    const ids = allCommands(makeState('x')).map((command) => command.id)
    for (const id of [
      'heading.1',
      'heading.2',
      'heading.3',
      'heading.4',
      'heading.5',
      'heading.6',
      'heading.clear',
      'format.bold',
      'format.italic',
      'format.strikethrough',
      'format.highlight',
      'format.code',
      'link.insert',
      'link.remove',
      'list.task',
      'list.bullet',
      'list.ordered',
      'insert.hr',
      'block.quote',
      'block.callout',
      'block.code',
      'editor.save',
      'editor.toggle-mode',
      'insert.attachment',
    ]) {
      expect(ids).toContain(id)
    }
  })

  test('slash metadata: every command has it except the slash:false pair', () => {
    for (const command of allCommands(makeState('x'))) {
      if (command.id === 'editor.save' || command.id === 'editor.toggle-mode') {
        expect(command.slash).toBe(false)
      } else if (command.slash !== false) {
        // Sibling clusters may add slash:false entries; ours all carry metadata.
        expect(command.slash === undefined || typeof command.slash === 'object').toBe(true)
      }
    }
  })

  test('only the four PR-1 chords exist among the commands-cluster commands', () => {
    // Sibling clusters own their own chord budgets (e.g. table.* binds
    // mod+enter); this asserts only over the ids this cluster defines.
    const SIBLING_IDS = /^(table\.|insert\.table$|block\.details$)/
    const chords = new Map(
      allCommands(makeState('x'))
        .filter((command) => !SIBLING_IDS.test(command.id) && command.keybinding)
        .map((command) => [command.id, command.keybinding]),
    )
    expect(chords.get('format.bold')).toBe('mod+b')
    expect(chords.get('format.italic')).toBe('mod+i')
    expect(chords.get('link.insert')).toBe('mod+shift+k')
    expect(chords.get('editor.save')).toBe('mod+s')
    expect(chords.size).toBe(4)
  })
})

describe('commandStates', () => {
  test('format.bold is active with the cursor inside **bold** and not outside', () => {
    const inside = makeState('**bold** x\n\nx', { selection: 4 })
    expect(commandStates(inside)['format.bold']).toEqual({ active: true, enabled: true })
    const outside = makeState('**bold** x\n\nx', { selection: 10 })
    expect(commandStates(outside)['format.bold']?.active).toBe(false)
  })

  test('format.italic is active inside *em* and not outside', () => {
    const inside = makeState('*em* x\n\nx', { selection: 2 })
    expect(commandStates(inside)['format.italic']?.active).toBe(true)
    const outside = makeState('*em* x\n\nx', { selection: 6 })
    expect(commandStates(outside)['format.italic']?.active).toBe(false)
  })

  test('format.strikethrough and format.highlight track their nodes', () => {
    const state = makeState('~~gone~~ ==hi== x\n\nx', { selection: 3 })
    expect(active(state, 'format.strikethrough')).toBe(true)
    expect(active(state, 'format.highlight')).toBe(false)
    const inHighlight = makeState('~~gone~~ ==hi== x\n\nx', { selection: 12 })
    expect(active(inHighlight, 'format.highlight')).toBe(true)
    expect(active(inHighlight, 'format.strikethrough')).toBe(false)
    const outside = makeState('~~gone~~ ==hi== x\n\nx', { selection: 17 })
    expect(active(outside, 'format.strikethrough')).toBe(false)
    expect(active(outside, 'format.highlight')).toBe(false)
  })

  test('format.code is active inside `code` and not outside', () => {
    expect(active(makeState('`code` x\n\nx', { selection: 3 }), 'format.code')).toBe(true)
    expect(active(makeState('`code` x\n\nx', { selection: 8 }), 'format.code')).toBe(false)
  })

  test('heading.N is active exactly at the cursor line level', () => {
    const state = makeState('alpha\n## bravo\ncharlie', { selection: 10 })
    expect(active(state, 'heading.2')).toBe(true)
    expect(active(state, 'heading.3')).toBe(false)
    const plain = makeState('alpha\n## bravo\ncharlie', { selection: 2 })
    expect(active(plain, 'heading.2')).toBe(false)
  })

  test('list.bullet/list.ordered/list.task follow the cursor ancestry', () => {
    const bullet = makeState('- item\n\nx', { selection: 4 })
    expect(active(bullet, 'list.bullet')).toBe(true)
    expect(active(bullet, 'list.ordered')).toBe(false)
    const ordered = makeState('1. item\n\nx', { selection: 5 })
    expect(active(ordered, 'list.ordered')).toBe(true)
    expect(active(ordered, 'list.bullet')).toBe(false)
    const task = makeState('- [ ] item\n\nx', { selection: 8 })
    expect(active(task, 'list.task')).toBe(true)
    const plain = makeState('item\n\nx', { selection: 2 })
    expect(active(plain, 'list.bullet')).toBe(false)
    expect(active(plain, 'list.task')).toBe(false)
  })

  test('list commands are active with the cursor at column 0 of a list line', () => {
    const doc = 'para\n\n- item\n\n1. one'
    expect(active(makeState(doc, { selection: 6 }), 'list.bullet')).toBe(true)
    expect(active(makeState(doc, { selection: doc.indexOf('1.') }), 'list.ordered')).toBe(true)
    expect(active(makeState(doc, { selection: 5 }), 'list.bullet')).toBe(false)
  })

  test('block.quote and block.callout distinguish quote from callout', () => {
    const quote = makeState('> quoted\n\nx', { selection: 4 })
    expect(active(quote, 'block.quote')).toBe(true)
    expect(active(quote, 'block.callout')).toBe(false)
    const callout = makeState('> [!tip] T\n> body\n\nx', { selection: 14 })
    expect(active(callout, 'block.quote')).toBe(true)
    expect(active(callout, 'block.callout')).toBe(true)
    const outside = makeState('> quoted\n\nx', { selection: 10 })
    expect(active(outside, 'block.quote')).toBe(false)
  })

  test('block.code is active inside a fence and not outside', () => {
    const doc = '```\ncode\n```\n\nx'
    expect(active(makeState(doc, { selection: 6 }), 'block.code')).toBe(true)
    expect(active(makeState(doc, { selection: 14 }), 'block.code')).toBe(false)
  })

  test('link.insert is active inside [label](url) and not outside', () => {
    const inside = makeState('[label](url) x\n\nx', { selection: 3 })
    expect(commandStates(inside)['link.insert']?.active).toBe(true)
    const outside = makeState('[label](url) x\n\nx', { selection: 14 })
    expect(commandStates(outside)['link.insert']?.active).toBe(false)
  })

  test('link.remove is enabled only with an enclosing link (markdown or wiki)', () => {
    expect(
      commandStates(makeState('[label](url) x\n\nx', { selection: 3 }))['link.remove']?.enabled,
    ).toBe(true)
    expect(
      commandStates(makeState('[[Alpha]] x\n\nx', { selection: 3 }))['link.remove']?.enabled,
    ).toBe(true)
    expect(commandStates(makeState('plain x', { selection: 3 }))['link.remove']?.enabled).toBe(
      false,
    )
  })

  test('editor.save is enabled only when onSave is injected, and stays out of the slash menu', () => {
    const without = makeState('x')
    expect(commandStates(without)['editor.save']?.enabled).toBe(false)
    const withSave = makeState('x', { overrides: { onSave: () => {} } })
    expect(commandStates(withSave)['editor.save']?.enabled).toBe(true)
    expect(findCommand(withSave, 'editor.save')?.slash).toBe(false)
  })

  test('edit commands are disabled when readOnly', () => {
    const state = makeState('**bold** x\n\nx', { overrides: { readOnly: true } })
    const states = commandStates(state)
    expect(states['format.bold']?.enabled).toBe(false)
    expect(states['format.italic']?.enabled).toBe(false)
    expect(states['link.insert']?.enabled).toBe(false)
    expect(states['editor.toggle-mode']?.enabled).toBe(false)
  })
})

describe('findCommand', () => {
  test('returns the command for a known id and undefined for an unknown one', () => {
    const state = makeState('x')
    expect(findCommand(state, 'format.bold')?.id).toBe('format.bold')
    expect(findCommand(state, 'no.such-command')).toBeUndefined()
  })
})

describe('inline toggles', () => {
  test('format.strikethrough wraps and round-trips through the tree', () => {
    const state = makeState('word x', { selection: { anchor: 0, head: 4 } })
    const wrapped = runById(state, 'format.strikethrough')
    expect(wrapped.doc.toString()).toBe('~~word~~ x')
    expect(runById(wrapped, 'format.strikethrough').doc.toString()).toBe('word x')
  })

  test('format.highlight wraps and round-trips', () => {
    const state = makeState('word x', { selection: { anchor: 0, head: 4 } })
    const wrapped = runById(state, 'format.highlight')
    expect(wrapped.doc.toString()).toBe('==word== x')
    expect(runById(wrapped, 'format.highlight').doc.toString()).toBe('word x')
  })

  test('format.code wraps, and unwraps via the tree from a cursor inside', () => {
    const state = makeState('code x', { selection: { anchor: 0, head: 4 } })
    const wrapped = runById(state, 'format.code')
    expect(wrapped.doc.toString()).toBe('`code` x')
    const cursorInside = makeState('`code` x', { selection: 3 })
    expect(runById(cursorInside, 'format.code').doc.toString()).toBe('code x')
  })
})

describe('heading commands', () => {
  const doc = 'alpha\n## bravo\ncharlie'

  test('heading.3 re-marks an existing heading, touching only its marker', () => {
    const next = runById(makeState(doc, { selection: 10 }), 'heading.3')
    expect(next.doc.toString()).toBe('alpha\n### bravo\ncharlie')
    const lines = next.doc.toString().split('\n')
    expect(lines[0]).toBe('alpha')
    expect(lines[2]).toBe('charlie')
  })

  test('the same level toggles the heading off', () => {
    const next = runById(makeState(doc, { selection: 10 }), 'heading.2')
    expect(next.doc.toString()).toBe('alpha\nbravo\ncharlie')
  })

  test('a plain line gains the prefix, and the toggle round-trips', () => {
    const on = runById(makeState(doc, { selection: 2 }), 'heading.1')
    expect(on.doc.toString()).toBe('# alpha\n## bravo\ncharlie')
    expect(runById(on, 'heading.1').doc.toString()).toBe(doc)
  })

  test('heading.clear strips the prefix and leaves plain lines alone', () => {
    const next = runById(makeState(doc, { selection: 10 }), 'heading.clear')
    expect(next.doc.toString()).toBe('alpha\nbravo\ncharlie')
    const noop = runById(makeState(doc, { selection: 2 }), 'heading.clear')
    expect(noop.doc.toString()).toBe(doc)
  })

  test('a heading inside a blockquote or list item is found past the container marks', () => {
    const quoted = makeState('> ## Title', { selection: 6 })
    expect(active(quoted, 'heading.2')).toBe(true)
    expect(runById(quoted, 'heading.2').doc.toString()).toBe('> Title')
    expect(runById(quoted, 'heading.3').doc.toString()).toBe('> ### Title')
    expect(runById(quoted, 'heading.clear').doc.toString()).toBe('> Title')
    expect(runById(makeState('- ## Title', { selection: 6 }), 'heading.2').doc.toString()).toBe(
      '- Title',
    )
  })

  test('a plain line inside a container gains the prefix after its marks', () => {
    expect(runById(makeState('> Title', { selection: 4 }), 'heading.2').doc.toString()).toBe(
      '> ## Title',
    )
    expect(runById(makeState('- Title', { selection: 4 }), 'heading.1').doc.toString()).toBe(
      '- # Title',
    )
  })

  test("a list item's continuation paragraph gains the prefix at its indent", () => {
    const doc = '- a\n\n  Sub'
    const next = runById(makeState(doc, { selection: doc.indexOf('Sub') + 1 }), 'heading.2')
    expect(next.doc.toString()).toBe('- a\n\n  ## Sub')
  })

  test('a multi-line selection sets every selected line', () => {
    const next = runById(makeState('a\nb\nc', { selection: { anchor: 0, head: 5 } }), 'heading.1')
    expect(next.doc.toString()).toBe('# a\n# b\n# c')
  })

  test('an indented heading is re-marked, toggled and cleared in place', () => {
    expect(runById(makeState('  ## foo', { selection: 0 }), 'heading.3').doc.toString()).toBe(
      '  ### foo',
    )
    expect(runById(makeState(' # foo', { selection: 0 }), 'heading.1').doc.toString()).toBe(' foo')
    expect(runById(makeState('  ## foo', { selection: 0 }), 'heading.clear').doc.toString()).toBe(
      '  foo',
    )
    expect(active(makeState('  ## foo', { selection: 0 }), 'heading.2')).toBe(true)
  })

  test('a heading inside a quote or list item is found past the container marker', () => {
    expect(runById(makeState('> # foo', { selection: 0 }), 'heading.1').doc.toString()).toBe(
      '> foo',
    )
    expect(runById(makeState('> # foo', { selection: 0 }), 'heading.clear').doc.toString()).toBe(
      '> foo',
    )
    expect(runById(makeState('- # foo', { selection: 0 }), 'heading.2').doc.toString()).toBe(
      '- ## foo',
    )
    expect(active(makeState('> # foo', { selection: 0 }), 'heading.1')).toBe(true)
  })
})

describe('list commands', () => {
  // Lines b and c selected; a and d must stay byte-identical.
  const doc = 'a\nb\nc\nd'
  const selection = { anchor: 2, head: 5 }

  test('list.bullet toggles bullets on the selected lines only', () => {
    const on = runById(makeState(doc, { selection }), 'list.bullet')
    expect(on.doc.toString()).toBe('a\n- b\n- c\nd')
    const lines = on.doc.toString().split('\n')
    expect(lines[0]).toBe('a')
    expect(lines[3]).toBe('d')
    expect(runById(on, 'list.bullet').doc.toString()).toBe(doc)
  })

  test('list.ordered numbers the selection 1..n and round-trips', () => {
    const on = runById(makeState(doc, { selection }), 'list.ordered')
    expect(on.doc.toString()).toBe('a\n1. b\n2. c\nd')
    expect(runById(on, 'list.ordered').doc.toString()).toBe(doc)
  })

  test('toggling between list kinds replaces the marker', () => {
    const bullets = makeState('- b\n- c', { selection: { anchor: 0, head: 7 } })
    const ordered = runById(bullets, 'list.ordered')
    expect(ordered.doc.toString()).toBe('1. b\n2. c')
    const back = runById(ordered, 'list.bullet')
    expect(back.doc.toString()).toBe('- b\n- c')
  })
})

describe('list.task', () => {
  test('plain text round-trips through the task marker', () => {
    const on = runById(makeState('x', { selection: 0 }), 'list.task')
    expect(on.doc.toString()).toBe('- [ ] x')
    expect(runById(on, 'list.task').doc.toString()).toBe('x')
  })

  test('a bullet line converts its marker to a task marker', () => {
    const next = runById(makeState('- item\n\nx', { selection: 3 }), 'list.task')
    expect(next.doc.toString()).toBe('- [ ] item\n\nx')
  })
})

describe('block.quote', () => {
  test('quotes the selected lines and round-trips', () => {
    const on = runById(makeState('a\nb', { selection: { anchor: 0, head: 3 } }), 'block.quote')
    expect(on.doc.toString()).toBe('> a\n> b')
    expect(runById(on, 'block.quote').doc.toString()).toBe('a\nb')
  })

  test('lines outside the selection stay byte-identical', () => {
    const next = runById(makeState('a\nb\nc', { selection: 2 }), 'block.quote')
    expect(next.doc.toString()).toBe('a\n> b\nc')
  })
})

describe('block.callout', () => {
  test('wraps the selection with a [!note] header and round-trips', () => {
    const on = runById(makeState('a\nb', { selection: { anchor: 0, head: 3 } }), 'block.callout')
    expect(on.doc.toString()).toBe('> [!note]\n> a\n> b')
    expect(runById(on, 'block.callout').doc.toString()).toBe('a\nb')
  })

  test('unwrapping keeps a custom title as plain text', () => {
    const state = makeState('> [!note] Title\n> body\n\nx', { selection: 20 })
    const next = runById(state, 'block.callout')
    expect(next.doc.toString()).toBe('Title\nbody\n\nx')
  })

  test('a header with trailing whitespace is still a callout, and unwraps', () => {
    const doc = '> [!note] \n> body\n\nafter'
    const state = makeState(doc, { selection: doc.indexOf('body') })
    expect(active(state, 'block.callout')).toBe(true)
    expect(runById(state, 'block.callout').doc.toString()).toBe('body\n\nafter')
  })

  test('unwrapping a callout that opens a list item keeps the list marker', () => {
    const cases: [string, string][] = [
      ['- > [!note]\n  > body', '- body'],
      ['1. > [!tip]\n   > body\n2. next', '1. body\n2. next'],
      ['- item\n- > [!note]\n  > body', '- item\n- body'],
      ['- > [!note]\n  > one\n  > two', '- one\n  two'],
    ]
    for (const [doc, expected] of cases) {
      const state = makeState(doc, { selection: doc.lastIndexOf('> ') + 3 })
      expect(runById(state, 'block.callout').doc.toString(), doc).toBe(expected)
    }
  })

  test('lines outside the wrapped selection stay byte-identical', () => {
    const next = runById(makeState('pre\nmid\npost', { selection: 5 }), 'block.callout')
    expect(next.doc.toString()).toBe('pre\n> [!note]\n> mid\npost')
  })
})

describe('block.code', () => {
  test('fences the selected lines and round-trips from inside the fence', () => {
    const on = runById(makeState('code', { selection: 2 }), 'block.code')
    expect(on.doc.toString()).toBe('```\ncode\n```')
    expect(runById(on, 'block.code').doc.toString()).toBe('code')
  })

  test('surrounding lines stay byte-identical', () => {
    const next = runById(makeState('a\ncode\nb', { selection: 4 }), 'block.code')
    expect(next.doc.toString()).toBe('a\n```\ncode\n```\nb')
    const back = runById(next, 'block.code')
    expect(back.doc.toString()).toBe('a\ncode\nb')
  })

  test('a selection ending at a line start leaves that line outside', () => {
    const state = makeState('a\nb\nc', { selection: { anchor: 0, head: 2 } })
    expect(runById(state, 'block.code').doc.toString()).toBe('```\na\n```\nb\nc')
    expect(runById(state, 'block.details').doc.toString()).toBe(
      '<details>\n<summary>Details</summary>\n\na\n\n</details>\n\nb\nc',
    )
  })

  test('a toggle after a whole-line selection takes the block off again', () => {
    for (const id of ['block.code', 'block.callout', 'block.quote']) {
      const state = makeState('a\nb\nc', { selection: { anchor: 0, head: 2 } })
      const on = runById(state, id)
      expect(active(on, id), id).toBe(true)
      expect(runById(on, id).doc.toString(), id).toBe('a\nb\nc')
    }
  })

  test('fencing text that holds a fence uses a longer one', () => {
    const inner = '```js\ncode\n```\ntext'
    const state = makeState(inner, { selection: { anchor: 0, head: inner.length } })
    const on = runById(state, 'block.code')
    expect(on.doc.toString()).toBe(`\`\`\`\`\n${inner}\n\`\`\`\``)
    expect(syntaxTree(on).topNode.firstChild?.to).toBe(on.doc.length)
    expect(runById(on, 'block.code').doc.toString()).toBe(inner)
  })

  test('unwrapping a fence that opens a list item keeps the list marker', () => {
    const cases: [string, string][] = [
      ['- ```js\n  code\n  ```', '- code'],
      ['- intro\n- ```\n  code\n  ```\n- next', '- intro\n- code\n- next'],
      ['1. ```\n   x\n   y\n   ```', '1. x\n   y'],
      ['- ```\n  ```\n- next', '- \n- next'],
    ]
    for (const [doc, expected] of cases) {
      const state = makeState(doc, { selection: doc.indexOf('```') + 3 })
      expect(runById(state, 'block.code').doc.toString(), doc).toBe(expected)
    }
  })

  test('removing a fence keeps its info string line out of the body', () => {
    const state = makeState('```js\nconst a = 1\n```\n\nx', { selection: 8 })
    const next = runById(state, 'block.code')
    expect(next.doc.toString()).toBe('const a = 1\n\nx')
  })
})

describe('insert.hr', () => {
  test('inserts a blank-separated rule below a text line', () => {
    const next = runById(makeState('text', { selection: 2 }), 'insert.hr')
    expect(next.doc.toString()).toBe('text\n\n---')
  })

  test('an existing blank line is reused as the separator', () => {
    const next = runById(makeState('text\n', { selection: 5 }), 'insert.hr')
    expect(next.doc.toString()).toBe('text\n\n---')
  })

  test('a fully blank context takes the rule in place', () => {
    const next = runById(makeState('', { selection: 0 }), 'insert.hr')
    expect(next.doc.toString()).toBe('---')
  })
})

/** No command may write a literal '\n' into a CRLF document. */
describe('commands in a CRLF document', () => {
  function crlfState(doc: string, selection: number): EditorState {
    return makeState(doc, { selection, overrides: { lineSeparator: lineSeparatorFor(doc) } })
  }

  const PROSE = 'alpha\r\nbeta'
  const HEADED = '# alpha\r\nbeta'
  const LINKED = '[label](url)\r\nbeta'
  const TABLE = '| a | b |\r\n| --- | --- |\r\n| 1 | 2 |\r\ntail'
  const IN_CELL = TABLE.indexOf('1 |')

  /**
   * Per command, a CRLF document and a cursor that makes it do work — a
   * command that no-ops would otherwise pass the sweep for free.
   */
  const SWEPT: Record<string, [doc: string, selection: number]> = {
    'heading.1': [PROSE, 3],
    'heading.2': [PROSE, 3],
    'heading.3': [PROSE, 3],
    'heading.4': [PROSE, 3],
    'heading.5': [PROSE, 3],
    'heading.6': [PROSE, 3],
    'heading.clear': [HEADED, 3],
    'format.bold': [PROSE, 3],
    'format.italic': [PROSE, 3],
    'format.strikethrough': [PROSE, 3],
    'format.highlight': [PROSE, 3],
    'format.code': [PROSE, 3],
    'link.insert': [PROSE, 3],
    'link.remove': [LINKED, 3],
    'list.task': [PROSE, 3],
    'list.bullet': [PROSE, 3],
    'list.ordered': [PROSE, 3],
    'insert.hr': [PROSE, 3],
    'block.quote': [PROSE, 3],
    'block.callout': [PROSE, 3],
    'block.code': [PROSE, 3],
    'block.details': [PROSE, 3],
    'insert.table': [PROSE, 3],
    'table.row.insert-above': [TABLE, IN_CELL],
    'table.row.insert-below': [TABLE, IN_CELL],
    'table.row.delete': [TABLE, IN_CELL],
    'table.col.insert-left': [TABLE, IN_CELL],
    'table.col.insert-right': [TABLE, IN_CELL],
    'table.col.delete': [TABLE, IN_CELL],
    'table.align.left': [TABLE, IN_CELL],
    'table.align.center': [TABLE, IN_CELL],
    'table.align.right': [TABLE, IN_CELL],
  }

  /** Commands the sweep cannot reach, each for a stated reason. */
  const UNSWEPT: Record<string, string> = {
    'editor.save': 'hands the document to the host; never edits it',
    'editor.toggle-mode': 'reconfigures the mode facet; never edits the document',
    'insert.attachment': 'edits only through runWith, which needs picked Files',
  }

  test('every catalogue command is swept or listed as unsweepable', () => {
    const ids = allCommands(crlfState(PROSE, 3)).map((command) => command.id)
    const placed = new Set([...Object.keys(SWEPT), ...Object.keys(UNSWEPT)])
    expect(ids.filter((id) => !placed.has(id))).toEqual([])
    expect([...placed].filter((id) => !ids.includes(id))).toEqual([])
  })

  for (const [id, [doc, selection]] of Object.entries(SWEPT)) {
    test(`${id} writes no bare LF`, () => {
      const text = runById(crlfState(doc, selection), id).sliceDoc()
      expect(text).not.toBe(doc)
      expect(text.match(/(?<!\r)\n/g)).toBeNull()
    })
  }

  test('block.callout breaks the header line with CRLF', () => {
    const next = runById(crlfState(PROSE, 3), 'block.callout')
    expect(next.sliceDoc()).toBe('> [!note]\r\n> alpha\r\nbeta')
    expect(next.doc.lines).toBe(3)
  })

  test('block.code breaks both fence lines with CRLF', () => {
    const next = runById(crlfState(PROSE, 3), 'block.code')
    expect(next.sliceDoc()).toBe('```\r\nalpha\r\n```\r\nbeta')
    expect(next.doc.lines).toBe(4)
  })

  test('insert.hr breaks the rule onto its own CRLF line, cursor after it', () => {
    const next = runById(crlfState(PROSE, 3), 'insert.hr')
    expect(next.sliceDoc()).toBe('alpha\r\n\r\n---\r\nbeta')
    expect(next.doc.lines).toBe(4)
    expect(next.selection.main.head).toBe(10)
  })
})

describe('link commands and helpers', () => {
  test('link.remove replaces a markdown link with its label', () => {
    const view = makeView('see [label](url) x', { selection: 7 })
    expect(runCommand(view, 'link.remove')).toBe(true)
    expect(view.state.doc.toString()).toBe('see label x')
    view.destroy()
  })

  test('link.remove replaces a wikilink with its alias', () => {
    const view = makeView('[[Alpha|The First]] x', { selection: 4 })
    expect(runCommand(view, 'link.remove')).toBe(true)
    expect(view.state.doc.toString()).toBe('The First x')
    view.destroy()
  })

  test('link.remove is a refusal outside any link', () => {
    const view = makeView('plain x', { selection: 2 })
    expect(runCommand(view, 'link.remove')).toBe(false)
    expect(view.state.doc.toString()).toBe('plain x')
    view.destroy()
  })

  test('setLinkAt writes a markdown link, alias defaulting to the range text', () => {
    const view = makeView('hello world')
    setLinkAt(view, { from: 0, to: 5 }, { kind: 'markdown', target: 'https://x.y' })
    expect(view.state.doc.toString()).toBe('[hello](https://x.y) world')
    view.destroy()
  })

  test('setLinkAt writes a wikilink; alias === target drops the pipe', () => {
    const view = makeView('x ')
    setLinkAt(view, { from: 2, to: 2 }, { kind: 'wikilink', target: 'Note' })
    expect(view.state.doc.toString()).toBe('x [[Note]]')
    view.destroy()
  })

  test('setLinkAt honors an explicit alias', () => {
    const view = makeView('x ')
    setLinkAt(view, { from: 2, to: 2 }, { kind: 'wikilink', target: 'Note', alias: 'hi' })
    expect(view.state.doc.toString()).toBe('x [[Note|hi]]')
    view.destroy()
  })

  test('setLinkAt over a CRLF line break ends the cursor after the link', () => {
    const view = makeView('x\r\ny', { overrides: { lineSeparator: '\r\n' } })
    setLinkAt(view, { from: 0, to: 3 }, { kind: 'markdown', target: 'u' })
    expect(view.state.sliceDoc()).toBe('[x\r\ny](u)')
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
    view.destroy()
  })

  test('removeLinkAt on a CRLF multi-line label ends the cursor after the label', () => {
    const view = makeView('[ab\r\ncd](u) tail', {
      selection: 2,
      overrides: { lineSeparator: '\r\n' },
    })
    removeLinkAt(view, { from: 2, to: 2 })
    expect(view.state.sliceDoc()).toBe('ab\r\ncd tail')
    expect(view.state.selection.main.head).toBe(5)
    view.destroy()
  })

  test('removeLinkAt on a CRLF multi-line label at the doc end does not throw', () => {
    const view = makeView('x\r\n[a\r\nb](u)', {
      selection: 5,
      overrides: { lineSeparator: '\r\n' },
    })
    removeLinkAt(view, { from: 5, to: 5 })
    expect(view.state.sliceDoc()).toBe('x\r\na\r\nb')
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
    view.destroy()
  })

  test('setLinkAt and removeLinkAt leave a read-only editor alone', () => {
    const view = makeView('a [b](c)', { overrides: { readOnly: true } })
    setLinkAt(view, { from: 0, to: 1 }, { kind: 'wikilink', target: 'Alpha' })
    expect(view.state.doc.toString()).toBe('a [b](c)')
    removeLinkAt(view, { from: 4, to: 4 })
    expect(view.state.doc.toString()).toBe('a [b](c)')
    view.destroy()
  })

  test('removeLinkAt without an enclosing link is a no-op', () => {
    const view = makeView('plain x')
    removeLinkAt(view, { from: 1, to: 2 })
    expect(view.state.doc.toString()).toBe('plain x')
    view.destroy()
  })
})

describe('editor.toggle-mode', () => {
  test('flips between live and source', () => {
    const view = makeView('x')
    expect(getMode(view.state)).toBe('live')
    expect(runCommand(view, 'editor.toggle-mode')).toBe(true)
    expect(getMode(view.state)).toBe('source')
    expect(runCommand(view, 'editor.toggle-mode')).toBe(true)
    expect(getMode(view.state)).toBe('live')
    view.destroy()
  })
})

describe('runCommand and the payload seam', () => {
  test('returns false for an unknown id', () => {
    const view = makeView('hello')
    expect(runCommand(view, 'nope')).toBe(false)
    view.destroy()
  })

  test('returns false for a disabled command and leaves the doc alone', () => {
    const view = makeView('hello', { overrides: { readOnly: true } })
    expect(runCommand(view, 'format.bold')).toBe(false)
    expect(view.state.doc.toString()).toBe('hello')
    view.destroy()
  })

  test('runs an enabled command', () => {
    const view = makeView('hello', { selection: { anchor: 0, head: 5 } })
    expect(runCommand(view, 'format.bold')).toBe(true)
    expect(view.state.doc.toString()).toBe('**hello**')
    view.destroy()
  })

  test('a payload falls back to run for a command without runWith', () => {
    const view = makeView('hello', { selection: { anchor: 0, head: 5 } })
    expect(runCommand(view, 'format.bold', { ignored: true })).toBe(true)
    expect(view.state.doc.toString()).toBe('**hello**')
    view.destroy()
  })

  test('insert.attachment is disabled without a picker or a saving provider', () => {
    const view = makeView('x')
    expect(commandStates(view.state)['insert.attachment']?.enabled).toBe(false)
    expect(runCommand(view, 'insert.attachment')).toBe(false)
    view.destroy()
  })

  test('insert.attachment without a payload asks the chrome to pick', () => {
    let picked = 0
    const view = makeView('x', { overrides: { onPickAttachment: () => picked++ } })
    expect(runCommand(view, 'insert.attachment')).toBe(true)
    expect(picked).toBe(1)
    view.destroy()
  })

  test('insert.attachment without a payload or picker returns false even when enabled', () => {
    const provider = { ...stubProvider(), saveAttachment: async () => 'assets/a.png' }
    const view = makeView('x', { overrides: { provider } })
    expect(commandStates(view.state)['insert.attachment']?.enabled).toBe(true)
    expect(runCommand(view, 'insert.attachment')).toBe(false)
    view.destroy()
  })

  test('insert.attachment with files prefers runWith and returns true', () => {
    const provider = { ...stubProvider(), saveAttachment: async () => 'assets/a.png' }
    const view = makeView('x', { overrides: { provider } })
    const files = [new File(['data'], 'a.png', { type: 'image/png' })]
    expect(runCommand(view, 'insert.attachment', files)).toBe(true)
    view.destroy()
  })
})

describe('link helpers: destinations, nesting and CRLF', () => {
  const crlfView = (doc: string, selection: number | { anchor: number; head: number }) =>
    new EditorView({
      state: makeState(doc, { selection, overrides: { lineSeparator: lineSeparatorFor(doc) } }),
      parent: document.body,
    })

  test('setLinkAt wraps a markdown target containing a space in <> so it parses back', () => {
    const view = makeView('see doc')
    setLinkAt(view, { from: 4, to: 7 }, { kind: 'markdown', target: 'my file.md' })
    expect(view.state.doc.toString()).toBe('see [doc](<my file.md>)')
    view.destroy()
  })

  test('setLinkAt writes backslashes so the anchor reads the same target back', () => {
    for (const target of ['a\\*b', 'my \\*file', 'dir\\', 'x\\\\y', 'a\\b']) {
      const view = makeView('see doc')
      setLinkAt(view, { from: 4, to: 7 }, { kind: 'markdown', target })
      const written = makeState(view.state.doc.toString(), { selection: 6 })
      expect(anchorContext(written).link?.target, written.doc.toString()).toBe(target)
      view.destroy()
    }
  })

  test('setLinkAt writes < > and parens in a form the parser reads back', () => {
    // Lezer reads no `<` or `>` inside a `<...>` destination, escaped or not,
    // so these stay bare; unbalanced parens and a leading `<` are escaped.
    for (const target of ['a<b', 'a>b', 'q?x=<1>', '<ab', 'a(b', 'a)b', 'a(b)c', 'a(b c']) {
      const view = makeView('see doc')
      setLinkAt(view, { from: 4, to: 7 }, { kind: 'markdown', target })
      const written = makeState(view.state.doc.toString(), { selection: 6 })
      expect(anchorContext(written).link?.target, written.doc.toString()).toBe(target)
      view.destroy()
    }
    const view = makeView('see doc')
    setLinkAt(view, { from: 4, to: 7 }, { kind: 'markdown', target: 'a<b' })
    expect(view.state.doc.toString()).toBe('see [doc](a<b)')
    view.destroy()
  })

  test('removeLinkAt unlinks the wikilink nested inside a markdown link label', () => {
    const view = makeView('[see [[note|N]] here](https://x.y)', { selection: 8 })
    removeLinkAt(view, { from: 5, to: 15 })
    expect(view.state.doc.toString()).toBe('[see N here](https://x.y)')
    view.destroy()
  })

  test('link.insert over a CRLF selection puts the cursor between the parens', () => {
    const doc = 'aa\r\nbb\r\ncc\r\ndd'
    const view = crlfView(doc, { anchor: 0, head: 5 })
    expect(runCommand(view, 'link.insert')).toBe(true)
    expect(view.state.sliceDoc()).toBe('[aa\r\nbb]()\r\ncc\r\ndd')
    expect(view.state.selection.main.head).toBe(8)
    view.destroy()
  })

  test('link.insert over a whole CRLF doc does not throw', () => {
    const doc = 'aa\r\nbb\r\ncc'
    const view = crlfView(doc, { anchor: 0, head: 8 })
    expect(runCommand(view, 'link.insert')).toBe(true)
    expect(view.state.selection.main.head).toBe(11)
    view.destroy()
  })

  test('link.remove on a link label spanning CRLF lines does not throw', () => {
    const doc = '[aa\r\nbb\r\ncc](u)'
    const view = crlfView(doc, 1)
    expect(runCommand(view, 'link.remove')).toBe(true)
    expect(view.state.sliceDoc()).toBe('aa\r\nbb\r\ncc')
    expect(view.state.selection.main.head).toBe(8)
    view.destroy()
  })

  test('setLinkAt over a CRLF range does not throw', () => {
    const doc = 'aa\r\nbb\r\ncc'
    const view = crlfView(doc, 0)
    setLinkAt(view, { from: 0, to: 8 }, { kind: 'markdown', target: 'u' })
    expect(view.state.sliceDoc()).toBe('[aa\r\nbb\r\ncc](u)')
    expect(view.state.selection.main.head).toBe(13)
    view.destroy()
  })
})
