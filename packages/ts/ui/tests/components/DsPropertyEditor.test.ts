/**
 * The editor's own decisions: which kind an open edit uses, what each draft
 * is seeded from and when it is seeded again, what a save keeps of a value the
 * widget cannot show, what the add row saves, where at-rest errors show, and
 * where focus goes.
 */
import { describe, expect, test, vi } from 'vitest'
import { nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsPropertyEditor from '../../app/components/DsPropertyEditor.vue'

type Emitted = [name: string, ...args: unknown[]]

/** Mount with reactive props, so a test can change rows, types or the edit after mount. */
function mountEditor(init: Record<string, unknown>) {
  const emitted: Emitted[] = []
  const on =
    (name: string) =>
    (...args: unknown[]) =>
      emitted.push([name, ...args])
  const state: Record<string, unknown> = reactive({
    rows: [],
    edit: null,
    ...init,
    'onUpdate:edit': (e: unknown) => {
      state.edit = e
    },
    onSet: on('set'),
    onSetType: on('setType'),
    onAdd: on('add'),
    onRename: on('rename'),
    onDelete: on('delete'),
    onText: on('text'),
  })
  const mounted = mountComponent(DsPropertyEditor, state)
  const row = (key: string) => mounted.host.querySelector(`[data-property-key="${key}"]`)!
  return { ...mounted, state, emitted, row }
}

async function settle() {
  for (let i = 0; i < 4; i++) await nextTick()
}

async function type(input: HTMLInputElement, value: string, change = false) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  if (change) input.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
}

function click(el: Element) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

const valueInput = (scope: Element) =>
  scope.querySelector('[data-property-input] input') as HTMLInputElement
const saveOf = (scope: Element) => scope.querySelector('[data-property-save]')!
const typeOf = (scope: Element) => scope.querySelector('[data-property-type]') as HTMLSelectElement

/** Press a key on `el`; true when the key was left to the browser. */
function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  return el.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
  )
}

async function pick(select: HTMLSelectElement, value: string) {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await settle()
}

const problem = (scope: Element) => scope.querySelector('.ds-pe-problem')?.textContent?.trim() ?? ''
const notes = (scope: Element) => scope.querySelector('[data-property-notes]')?.textContent ?? ''

describe('DsPropertyEditor: the kind of an open edit', () => {
  test('a picked type that differs from the vault drives the seed, the Saves-as note and the saved kind', async () => {
    const m = mountEditor({
      rows: [{ key: 'when', value: '2026-09-07' }],
      edit: { mode: 'value', key: 'when', type: 'datetime' },
      timezone: 'America/Chicago',
    })
    await settle()

    // A day alone seeds midnight in the zone.
    expect(valueInput(m.row('when')).value).toBe('2026-09-07 00:00')
    expect(notes(m.row('when'))).toContain('Saves as 2026-09-07T00:00')

    click(m.row('when').querySelector('[data-property-save]')!)
    await settle()
    expect(m.emitted).toEqual([
      ['setType', 'when', 'datetime'],
      ['set', 'when', '2026-09-07T00:00', 'datetime'],
    ])
    m.unmount()
  })

  test('picking Date and time on a date re-seeds the draft as that day at midnight', async () => {
    const m = mountEditor({
      rows: [{ key: 'when', value: '2026-09-07' }],
      edit: { mode: 'value', key: 'when' },
      timezone: 'America/Chicago',
    })
    await settle()
    expect(valueInput(m.row('when')).type).toBe('date')

    const select = m.row('when').querySelector('[data-property-type]') as HTMLSelectElement
    select.value = 'datetime'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    expect(valueInput(m.row('when')).value).toBe('2026-09-07 00:00')
    m.unmount()
  })

  test("the row's own kind wins over a picked type", async () => {
    const m = mountEditor({
      rows: [{ key: 'n', value: '12', kind: 'text' }],
      edit: { mode: 'value', key: 'n', type: 'number' },
    })
    await settle()

    expect(m.row('n').querySelector('[data-property-kind]')!.textContent!.trim()).toBe('Text')
    await type(valueInput(m.row('n')), '13')
    click(m.row('n').querySelector('[data-property-save]')!)
    await settle()
    expect(m.emitted.find((e) => e[0] === 'set')).toEqual(['set', 'n', '13', 'text'])
    m.unmount()
  })

  test("a picked type equal to the vault's falls back to the blueprint's kind", async () => {
    const m = mountEditor({
      rows: [{ key: 'd', value: '2026-09-07', blueprintKind: { kind: 'date', name: 'Meeting' } }],
      vaultTypes: { d: 'text' },
      edit: { mode: 'value', key: 'd' },
    })
    await settle()

    expect(valueInput(m.row('d')).type).toBe('date')
    expect(notes(m.row('d'))).toContain('That wins over the vault type here.')
    m.unmount()
  })

  test('the blueprint note says a picked type is used while editing', async () => {
    const m = mountEditor({
      rows: [{ key: 'd', value: '2026-09-07', blueprintKind: { kind: 'date', name: 'Meeting' } }],
      edit: { mode: 'value', key: 'd', type: 'number' },
    })
    await settle()

    expect(notes(m.row('d'))).toContain('The type you picked is used while you edit')
    m.unmount()
  })

  test("Auto names what the value reads as, not the vault's type", async () => {
    const m = mountEditor({
      rows: [{ key: 'n', value: 3 }],
      vaultTypes: { n: 'text' },
      edit: { mode: 'value', key: 'n' },
    })
    await settle()

    const first = m.row('n').querySelector('[data-property-type] option')!
    expect(first.textContent!.trim()).toBe('Auto (Number)')
    m.unmount()
  })
})

describe('DsPropertyEditor: at-rest drafts', () => {
  test("another row's change leaves unsaved text alone", async () => {
    const m = mountEditor({
      save: 'instant',
      rows: [
        { key: 'a', value: 'one' },
        { key: 'b', value: 'two' },
      ],
    })
    await settle()
    await type(valueInput(m.row('a')), 'edited')

    m.state.rows = [
      { key: 'a', value: 'one' },
      { key: 'b', value: 'three' },
    ]
    await settle()

    expect(valueInput(m.row('a')).value).toBe('edited')
    expect(valueInput(m.row('b')).value).toBe('three')
    m.unmount()
  })

  test('each row keeps its own parse error until it is edited or saved', async () => {
    const m = mountEditor({
      save: 'instant',
      rows: [
        { key: 'a', value: 1 },
        { key: 'b', value: 2 },
      ],
    })
    await settle()

    await type(valueInput(m.row('a')), 'x', true)
    expect(problem(m.row('a'))).toContain('x is not a number.')

    await type(valueInput(m.row('b')), 'y', true)
    expect(problem(m.row('b'))).toContain('y is not a number.')
    expect(problem(m.row('a'))).toContain('x is not a number.')

    // b saves: its error goes, a's stays.
    await type(valueInput(m.row('b')), '5', true)
    expect(m.emitted).toEqual([['set', 'b', 5, 'number']])
    expect(problem(m.row('b'))).toBe('')
    expect(problem(m.row('a'))).toContain('x is not a number.')

    // Typing in a clears its error.
    await type(valueInput(m.row('a')), 'x2')
    expect(problem(m.row('a'))).toBe('')
    m.unmount()
  })

  test('a re-seeded row drops its parse error', async () => {
    const m = mountEditor({ save: 'instant', rows: [{ key: 'a', value: 1 }] })
    await settle()
    await type(valueInput(m.row('a')), 'x', true)
    expect(problem(m.row('a'))).toContain('x is not a number.')

    m.state.rows = [{ key: 'a', value: 7 }]
    await settle()

    expect(valueInput(m.row('a')).value).toBe('7')
    expect(problem(m.row('a'))).toBe('')
    m.unmount()
  })

  test('a vault type change re-seeds the draft in the new kind', async () => {
    const m = mountEditor({
      save: 'instant',
      rows: [{ key: 'when', value: '2026-09-07' }],
      timezone: 'America/Chicago',
    })
    await settle()
    expect(valueInput(m.row('when')).value).toBe('2026-09-07')

    m.state.vaultTypes = { when: 'datetime' }
    await settle()

    expect(valueInput(m.row('when')).value).toBe('2026-09-07 00:00')
    m.unmount()
  })

  test('a timezone change re-seeds a date and time', async () => {
    const m = mountEditor({
      save: 'instant',
      rows: [{ key: 'at', value: '2026-09-07 01:00' }],
      timezone: 'UTC',
    })
    await settle()
    expect(m.row('at').textContent).toContain('Mon · UTC')

    // 01:00 on Monday in Chicago, not 01:00 UTC (Sunday evening there).
    m.state.timezone = 'America/Chicago'
    await settle()

    expect(m.row('at').textContent).toContain('Mon · America/Chicago')
    expect(valueInput(m.row('at')).value).toBe('2026-09-07 01:00')
    m.unmount()
  })
})

describe('DsPropertyEditor: add under Auto', () => {
  async function add(name: string, draft: string) {
    const m = mountEditor({ edit: { mode: 'add', name, draft } })
    await settle()
    click(m.host.querySelector('[data-property-add] [data-property-save]')!)
    await settle()
    m.unmount()
    return m.emitted
  }

  test('a date and time is trimmed and saved as typed', async () => {
    expect(await add('at', '  2026-09-07 07:30  ')).toEqual([
      ['add', 'at', '2026-09-07 07:30', 'datetime'],
    ])
  })

  test('a date is trimmed', async () => {
    expect(await add('due', ' 2026-09-07 ')).toEqual([['add', 'due', '2026-09-07', 'date']])
  })
})

describe('DsPropertyEditor: focus', () => {
  test('focus moves when the edit switches to another row or mode', async () => {
    const m = mountEditor({
      rows: [
        { key: 'a', value: 'one' },
        { key: 'b', value: 'two' },
      ],
    })
    await settle()

    m.state.edit = { mode: 'value', key: 'a' }
    await settle()
    expect(document.activeElement).toBe(valueInput(m.row('a')))

    m.state.edit = { mode: 'value', key: 'b' }
    await settle()
    expect(document.activeElement).toBe(valueInput(m.row('b')))

    m.state.edit = { mode: 'rename', key: 'b' }
    await settle()
    expect(document.activeElement).toBe(m.row('b').querySelector('[aria-label="New name for b"]'))
    m.unmount()
  })
  test('focus goes back to the button that opened the edit', async () => {
    const m = mountEditor({
      rows: [
        { key: 'a', value: 'one' },
        { key: 'b', value: 'two' },
      ],
      text: 'a: one',
    })
    await settle()
    const button = (name: string) => m.host.querySelector<HTMLElement>(`[aria-label="${name}"]`)!

    for (const name of ['Edit b', 'Rename b', 'Delete b']) {
      click(button(name))
      await settle()
      click(m.row('b').querySelector('[data-property-cancel]')!)
      await settle()
      expect(document.activeElement).toBe(button(name))
    }

    // A double-click on the value focuses no button of its own.
    ;(document.activeElement as HTMLElement).blur()
    m.row('a')
      .querySelector('[data-property-value]')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await settle()
    press(valueInput(m.row('a')), 'Escape')
    await settle()
    expect(document.activeElement).toBe(button('Edit a'))

    click(m.host.querySelector('[data-property-text-open]')!)
    await settle()
    press(m.host.querySelector('textarea')!, 'Escape')
    await settle()
    expect(document.activeElement).toBe(m.host.querySelector('[data-property-text-open]'))
    m.unmount()
  })

  test('after a rename focus goes to the renamed row, after a delete to "Add property"', async () => {
    const m = mountEditor({
      rows: [{ key: 'a', value: 'one' }],
      edit: { mode: 'rename', key: 'a' },
    })
    await settle()
    await type(m.row('a').querySelector('[aria-label="New name for a"]')!, 'c')
    click(saveOf(m.row('a')))
    expect(m.emitted).toEqual([['rename', 'a', 'c']])
    m.state.rows = [{ key: 'c', value: 'one' }]
    m.state.edit = null
    await settle()
    expect(document.activeElement).toBe(m.row('c').querySelector('[data-property-rename]'))

    m.state.edit = { mode: 'delete', key: 'c' }
    await settle()
    m.state.rows = []
    m.state.edit = null
    await settle()
    expect(document.activeElement).toBe(m.host.querySelector('[data-property-add-open]'))
    m.unmount()
  })

  test('after a delete or rename whose rows arrive later, focus is not left on the old row', async () => {
    for (const mode of ['delete', 'rename'] as const) {
      const m = mountEditor({ rows: [{ key: 'a', value: 'one' }], edit: { mode, key: 'a' } })
      await settle()
      if (mode === 'rename')
        await type(m.row('a').querySelector('[aria-label="New name for a"]')!, 'c')
      click(saveOf(m.row('a')))
      expect(m.emitted).toHaveLength(1)
      m.state.edit = null
      await settle()
      m.state.rows = mode === 'rename' ? [{ key: 'c', value: 'one' }] : []
      await settle()
      expect(document.activeElement).toBe(m.host.querySelector('[data-property-add-open]'))
      m.unmount()
    }
  })

  test('opening a list focuses its text field, not a Remove button', async () => {
    const m = mountEditor({
      rows: [{ key: 'tags', value: ['a', 'b'] }],
      edit: { mode: 'value', key: 'tags' },
    })
    await settle()
    expect(document.activeElement).toBe(valueInput(m.row('tags')))
    m.unmount()
  })
})

describe('DsPropertyEditor: a value its widget cannot show whole', () => {
  test('a mapping or text of several lines is edited as YAML, whatever type the key has', async () => {
    const m = mountEditor({
      rows: [
        { key: 'map', value: { a: 1 }, source: 'a: 1' },
        { key: 'lines', value: 'one\ntwo', source: '|\n  one\n  two' },
        { key: 'bp', value: [{ a: 1 }], blueprintKind: { kind: 'list', name: 'Meeting' } },
      ],
      vaultTypes: { map: 'text', lines: 'text' },
    })
    await settle()
    expect(m.row('map').querySelector('[data-property-value]')!.textContent!.trim()).toBe(
      '1 key: a',
    )
    for (const [key, source] of [
      ['map', 'a: 1'],
      ['lines', '|\n  one\n  two'],
      ['bp', '[\n  {\n    "a": 1\n  }\n]'],
    ] as const) {
      m.state.edit = { mode: 'value', key }
      await settle()
      expect(m.row(key).querySelector('textarea')!.value).toBe(source)
      click(saveOf(m.row(key)))
      expect(m.emitted.at(-1)).toEqual(['set', key, source, 'yaml'])
    }
    m.unmount()
  })

  test.each([
    ['text that is no date and time', '22/09/2026 09:30', 'datetime'],
    ['text that is no date', 'sometime in May', 'date'],
    ['a date and time shown as a date', '2026-09-07T10:00', 'date'],
    ['a fraction of a second', '2026-09-07T01:00:00.123Z', 'datetime'],
    ['a list of numbers', [2024, 2025], 'list'],
  ])('%s is as it was after a Save with nothing typed', async (_, value, kind) => {
    const m = mountEditor({
      rows: [{ key: 'k', value }],
      vaultTypes: { k: kind },
      dateFormat: { datetime: 'DD/MM/YYYY HH:mm' },
      edit: { mode: 'value', key: 'k' },
    })
    await settle()
    click(saveOf(m.row('k')))
    expect(m.emitted).toEqual([['set', 'k', value, kind]])
    m.unmount()
  })

  test('picking a date type for text that is no date sets the type and keeps the text', async () => {
    const m = mountEditor({
      rows: [{ key: 'due', value: 'sometime in May' }],
      edit: { mode: 'value', key: 'due' },
    })
    await settle()
    await pick(typeOf(m.row('due')), 'date')
    expect(valueInput(m.row('due')).value).toBe('')
    click(saveOf(m.row('due')))
    expect(m.emitted).toEqual([['setType', 'due', 'date']])
    m.unmount()
  })

  test('an edit changes only what was typed', async () => {
    const m = mountEditor({
      rows: [{ key: 'years', value: [2024, 2025, 2024] }],
      edit: { mode: 'value', key: 'years' },
    })
    await settle()
    click(m.row('years').querySelector('[aria-label="Remove tag 2025"]')!)
    await settle()
    await type(valueInput(m.row('years')), 'soon')
    press(valueInput(m.row('years')), 'Enter')
    await settle()
    click(saveOf(m.row('years')))
    expect(m.emitted).toEqual([['set', 'years', [2024, 2024, 'soon'], 'list']])
    m.unmount()
  })

  test('a time that cannot be read is not saved as the old one', async () => {
    const m = mountEditor({
      rows: [{ key: 'at', value: '2026-09-07 01:00' }],
      edit: { mode: 'value', key: 'at' },
    })
    await settle()
    const input = valueInput(m.row('at'))
    await type(input, 'tomorrw 7pm')
    press(input, 'Enter')
    await settle()
    expect(m.emitted).toEqual([])
    expect(input.value).toBe('tomorrw 7pm')
    expect(problem(m.row('at'))).toContain('not a date and time')

    await type(input, '2026-09-08 07:30')
    press(input, 'Enter')
    await settle()
    expect(m.emitted).toEqual([['set', 'at', '2026-09-08 07:30', 'datetime']])
    expect(problem(m.row('at'))).toBe('')
    m.unmount()
  })

  test('picking the type a time already has keeps text it cannot read, and the refusal', async () => {
    const m = mountEditor({
      rows: [{ key: 'at', value: '2026-09-07 01:00' }],
      edit: { mode: 'value', key: 'at' },
    })
    await settle()
    const input = valueInput(m.row('at'))
    await type(input, 'tomorrw 7pm')
    input.dispatchEvent(new Event('blur'))
    await settle()
    await pick(typeOf(m.row('at')), 'datetime')
    expect(valueInput(m.row('at')).value).toBe('tomorrw 7pm')
    click(saveOf(m.row('at')))
    await settle()
    expect(m.emitted).toEqual([])
    expect(problem(m.row('at'))).toContain('not a date and time')
    m.unmount()
  })

  test('folding over a time that cannot be read does not leave Save blocked', async () => {
    const m = mountEditor({
      rows: [{ key: 'at', value: '2026-09-07 01:00' }],
      edit: { mode: 'value', key: 'at' },
      folded: false,
      collapsible: true,
    })
    await settle()
    const input = valueInput(m.row('at'))
    await type(input, 'tomorrw 7pm')
    input.dispatchEvent(new Event('blur'))
    await settle()
    m.state.folded = true
    await settle()
    m.state.folded = false
    await settle()
    expect(valueInput(m.row('at')).value).toBe('2026-09-07 01:00')
    click(saveOf(m.row('at')))
    await settle()
    expect(m.emitted).toEqual([['set', 'at', '2026-09-07 01:00', 'datetime']])
    m.unmount()
  })

  test('a row that leaves and returns under a time that cannot be read does not block Save', async () => {
    const rows = [{ key: 'at', value: '2026-09-07 01:00' }]
    const m = mountEditor({ rows, edit: { mode: 'value', key: 'at' } })
    await settle()
    const input = valueInput(m.row('at'))
    await type(input, 'tomorrw 7pm')
    input.dispatchEvent(new Event('blur'))
    await settle()
    m.state.rows = []
    await settle()
    m.state.rows = rows
    await settle()
    click(saveOf(m.row('at')))
    await settle()
    expect(m.emitted).toEqual([['set', 'at', '2026-09-07 01:00', 'datetime']])
    m.unmount()
  })

  test('a focused time removed while it holds typed text saves nothing and blocks nothing', async () => {
    // Chrome blurs a focused element as it is removed; happy-dom does not.
    const remove = Node.prototype.removeChild
    const patched = vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function <
      T extends Node,
    >(this: Node, child: T): T {
      const el = document.activeElement
      if (el && el !== document.body && child.contains(el)) el.dispatchEvent(new Event('blur'))
      return remove.call(this, child) as T
    })
    try {
      const rows = [{ key: 'at', value: '2026-09-07 01:00' }]
      const m = mountEditor({ rows, edit: { mode: 'value', key: 'at' } })
      await settle()
      valueInput(m.row('at')).focus()
      await type(valueInput(m.row('at')), 'tomorrw 7pm')
      m.state.rows = []
      await settle()
      m.state.rows = rows
      await settle()
      click(saveOf(m.row('at')))
      await settle()
      expect(m.emitted).toEqual([['set', 'at', '2026-09-07 01:00', 'datetime']])

      valueInput(m.row('at')).focus()
      await type(valueInput(m.row('at')), '2026-09-08 05:00')
      press(valueInput(m.row('at')), 'Escape')
      await settle()
      expect(m.state.edit).toBeNull()
      expect(m.emitted).toHaveLength(1)
      m.unmount()
    } finally {
      patched.mockRestore()
    }
  })

  test('Save writes what the field shows when the row was reloaded under it', async () => {
    const m = mountEditor({
      rows: [{ key: 's', value: 'draft' }],
      edit: { mode: 'value', key: 's' },
    })
    await settle()
    m.state.rows = [{ key: 's', value: 'done' }]
    await settle()
    expect(valueInput(m.row('s')).value).toBe('draft')
    click(saveOf(m.row('s')))
    await settle()
    expect(m.emitted).toEqual([['set', 's', 'draft', 'text']])
    m.unmount()
  })

  test('a value a switch cannot show is saved as it was until the switch is pressed', async () => {
    const m = mountEditor({
      rows: [{ key: 'done', value: 'yes', kind: 'checkbox' }],
      edit: { mode: 'value', key: 'done' },
    })
    await settle()
    click(saveOf(m.row('done')))
    expect(m.emitted).toEqual([['set', 'done', 'yes', 'checkbox']])
    // On and off again: the switch shows No, so that is what is saved.
    for (let i = 0; i < 2; i++) {
      click(m.row('done').querySelector('[role="switch"]')!)
      await settle()
    }
    click(saveOf(m.row('done')))
    expect(m.emitted.at(-1)).toEqual(['set', 'done', false, 'checkbox'])
    m.unmount()
  })

  test('an edit opened over an at-rest time that cannot be read shows and saves the stored one', async () => {
    const m = mountEditor({ save: 'instant', rows: [{ key: 'at', value: '2026-09-07 01:00' }] })
    await settle()
    const input = valueInput(m.row('at'))
    await type(input, 'tomorrw')
    input.dispatchEvent(new Event('blur'))
    await settle()
    m.state.edit = { mode: 'value', key: 'at' }
    await settle()
    expect(valueInput(m.row('at')).value).toBe('2026-09-07 01:00')
    m.unmount()
  })
})

describe('DsPropertyEditor: the add row', () => {
  const addRow = (m: { host: HTMLElement }) => m.host.querySelector('[data-property-add]')!
  const nameInput = (m: { host: HTMLElement }) =>
    addRow(m).querySelector('[aria-label="Property name"]') as HTMLInputElement

  test('a picked type keeps what was typed', async () => {
    const m = mountEditor({ edit: { mode: 'add', name: 'code' } })
    await settle()
    await type(valueInput(addRow(m)), '007')
    await pick(typeOf(addRow(m)), 'text')
    expect(valueInput(addRow(m)).value).toBe('007')
    // A type that cannot show the text does not lose it for the next one.
    await pick(typeOf(addRow(m)), 'date')
    expect(valueInput(addRow(m)).value).toBe('')
    await pick(typeOf(addRow(m)), 'text')
    click(saveOf(addRow(m)))
    expect(m.emitted).toEqual([
      ['setType', 'code', 'text'],
      ['add', 'code', '007', 'text'],
    ])
    m.unmount()
  })

  test("a typed name's vault type takes the value typed before it", async () => {
    const m = mountEditor({ edit: { mode: 'add' }, vaultTypes: { tags: 'list', at: 'datetime' } })
    await settle()
    await type(valueInput(addRow(m)), 'a, b')
    await type(nameInput(m), 'tags')
    click(saveOf(addRow(m)))
    expect(m.emitted).toEqual([['add', 'tags', ['a', 'b'], 'list']])

    await type(nameInput(m), 'x')
    expect(valueInput(addRow(m)).value).toBe('a, b')
    await type(valueInput(addRow(m)), '2026-09-07 07:30')
    await type(nameInput(m), 'at')
    click(saveOf(addRow(m)))
    expect(m.emitted.at(-1)).toEqual(['add', 'at', '2026-09-07T07:30', 'datetime'])
    m.unmount()
  })

  test('Auto names what the value reads as while another type is picked', async () => {
    const m = mountEditor({ edit: { mode: 'add', name: 'n', kind: 'yaml' } })
    await settle()
    const auto = () => typeOf(addRow(m)).options[0]!.textContent!.trim()
    expect(auto()).toBe('Auto (Text)')
    await type(addRow(m).querySelector('textarea') as unknown as HTMLInputElement, '3')
    expect(auto()).toBe('Auto (Number)')
    m.unmount()
  })

  test("picking Auto over a key's vault type says that it clears the type", async () => {
    const m = mountEditor({ edit: { mode: 'add', name: 'tags' }, vaultTypes: { tags: 'list' } })
    await settle()
    await pick(typeOf(addRow(m)), 'auto')
    expect(notes(addRow(m))).toContain('Clears the type of tags in every note.')
    m.unmount()
  })
})

describe('DsPropertyEditor: guards', () => {
  test('Enter that confirms an IME candidate does not save', async () => {
    const m = mountEditor({
      rows: [{ key: 'a', value: 'x' }],
      edit: { mode: 'value', key: 'a' },
    })
    await settle()
    expect(press(valueInput(m.row('a')), 'Enter', { keyCode: 229 })).toBe(true)
    expect(m.emitted).toEqual([])
    m.unmount()
  })

  test('an edit open when the editor or its row is locked does not save', async () => {
    const m = mountEditor({
      rows: [{ key: 'a', value: 'x' }],
      edit: { mode: 'value', key: 'a', draft: 'typed' },
    })
    await settle()
    m.state.readonly = true
    await settle()
    click(saveOf(m.row('a')))
    await settle()
    expect(problem(m.row('a'))).toContain('read only')
    m.state.readonly = false
    m.state.rows = [{ key: 'a', value: 'x', readonly: true }]
    await settle()
    click(saveOf(m.row('a')))
    expect(m.emitted).toEqual([])

    m.state.rows = [{ key: 'a', value: 'x' }]
    await settle()
    click(saveOf(m.row('a')))
    expect(m.emitted).toEqual([['set', 'a', 'typed', 'text']])
    m.unmount()
  })

  test('a property may be named like a member of every object', async () => {
    const m = mountEditor({
      rows: [
        { key: 'constructor', value: 'x' },
        { key: 'toString', value: ['a'] },
      ],
      save: 'instant',
    })
    await settle()
    for (const [key, kind] of [
      ['constructor', 'Text'],
      ['toString', 'List'],
    ] as const) {
      expect(problem(m.row(key))).toBe('')
      expect(m.row(key).querySelector('.ds-pe-row__icon')!.getAttribute('aria-label')).toBe(kind)
    }
    m.unmount()
  })
})

describe('DsPropertyEditor: a type for this value alone', () => {
  test('an edit sends the picked kind with the value, and no vault type', async () => {
    const m = mountEditor({
      rows: [{ key: 'n', value: '3' }],
      edit: { mode: 'value', key: 'n' },
      typeScope: 'note',
    })
    await settle()
    await pick(typeOf(m.row('n')), 'number')
    expect(notes(m.row('n'))).not.toContain('every note')
    click(saveOf(m.row('n')))
    expect(m.emitted).toEqual([['set', 'n', 3, 'number']])
    m.unmount()
  })

  test('a type change alone is still sent, with the value it keeps', async () => {
    const m = mountEditor({
      rows: [{ key: 'due', value: 'sometime in May' }],
      edit: { mode: 'value', key: 'due' },
      typeScope: 'note',
    })
    await settle()
    await pick(typeOf(m.row('due')), 'date')
    click(saveOf(m.row('due')))
    expect(m.emitted).toEqual([['set', 'due', 'sometime in May', 'date']])
    m.unmount()
  })

  test('an empty property is added with the picked kind, and no vault type', async () => {
    const m = mountEditor({ edit: { mode: 'add' }, typeScope: 'note' })
    await settle()
    const add = m.host.querySelector('[data-property-add]')!
    await type(add.querySelector('[data-property-focus]') as HTMLInputElement, 'due')
    await pick(typeOf(add), 'date')
    expect(notes(add)).not.toContain('every note')
    click(saveOf(add))
    expect(m.emitted).toEqual([['add', 'due', '', 'date']])
    m.unmount()
  })

  test("a type the note's key already has seeds the picker, with no line about other notes", async () => {
    const m = mountEditor({
      rows: [{ key: 'due', value: '' }],
      edit: { mode: 'value', key: 'due' },
      typeScope: 'note',
      vaultTypes: { due: 'date' },
    })
    await settle()
    expect(typeOf(m.row('due')).value).toBe('date')
    expect(notes(m.row('due'))).toBe('')
    await pick(typeOf(m.row('due')), 'text')
    expect(notes(m.row('due'))).toBe('')
    click(saveOf(m.row('due')))
    expect(m.emitted).toEqual([['set', 'due', '', 'text']])
    m.unmount()
  })

  test("a blueprint's line does not mention the vault", async () => {
    const m = mountEditor({
      rows: [{ key: 'due', value: 'x', blueprintKind: { kind: 'date', name: 'Meeting' } }],
      edit: { mode: 'value', key: 'due' },
      typeScope: 'note',
    })
    await settle()
    expect(notes(m.row('due'))).toContain('The Meeting blueprint makes due Date')
    expect(notes(m.row('due'))).not.toContain('vault')
    m.unmount()
  })
})

describe('DsPropertyEditor: completions and keys between rows', () => {
  test('a text value offers its suggestions, and only then', async () => {
    const m = mountEditor({
      rows: [
        { key: 'status', value: 'open' },
        { key: 'title', value: 'x' },
      ],
      save: 'instant',
      suggestions: { status: ['open', 'done'] },
    })
    await settle()
    const list = m.row('status').querySelector('datalist')!
    expect([...list.querySelectorAll('option')].map((o) => o.value)).toEqual(['open', 'done'])
    expect(valueInput(m.row('status')).getAttribute('list')).toBe(list.id)
    expect(m.row('title').querySelector('datalist')).toBeNull()
    expect(valueInput(m.row('title')).hasAttribute('list')).toBe(false)
    m.unmount()
  })

  test("Enter and Escape in another row's field leave the open edit alone", async () => {
    const m = mountEditor({
      rows: [
        { key: 'a', value: 'x' },
        { key: 'b', value: 'y' },
      ],
      edit: { mode: 'rename', key: 'a', name: 'half' },
      save: 'instant',
    })
    await settle()
    const other = valueInput(m.row('b'))
    expect(press(other, 'Enter')).toBe(true)
    expect(press(other, 'Escape')).toBe(true)
    await settle()
    expect(m.emitted).toEqual([])
    expect(m.state.edit).toMatchObject({ mode: 'rename', key: 'a' })

    // So it is for the row being added.
    m.state.edit = { mode: 'add', name: 'c' }
    await settle()
    press(valueInput(m.row('b')), 'Enter')
    expect(m.emitted).toEqual([])
    m.state.edit = { mode: 'rename', key: 'a', name: 'half' }
    await settle()

    // The edit's own field still saves it.
    press(m.row('a').querySelector('[data-property-focus]')!, 'Enter')
    expect(m.emitted).toEqual([['rename', 'a', 'half']])
    m.unmount()
  })

  test('the Enter that takes a suggestion does not save the text before it', async () => {
    const m = mountEditor({
      rows: [{ key: 'status', value: '' }],
      edit: { mode: 'value', key: 'status' },
      suggestions: { status: ['open', 'done'] },
    })
    await settle()
    const field = valueInput(m.row('status'))
    await type(field, 'd')
    press(field, 'ArrowDown')
    press(field, 'Enter')
    expect(m.emitted).toEqual([])
    await type(field, 'done')
    press(field, 'Enter')
    expect(m.emitted).toEqual([['set', 'status', 'done', 'text']])
    m.unmount()
  })

  test('an arrow key with no suggestion to take, or before another edit, costs no Enter', async () => {
    const m = mountEditor({
      rows: [
        { key: 'status', value: '' },
        { key: 'title', value: 'x' },
      ],
      edit: { mode: 'value', key: 'status' },
      suggestions: { status: ['open', 'done'] },
    })
    await settle()
    await type(valueInput(m.row('status')), 'zzz')
    press(valueInput(m.row('status')), 'ArrowDown')
    press(valueInput(m.row('status')), 'Enter')
    expect(m.emitted).toEqual([['set', 'status', 'zzz', 'text']])

    await type(valueInput(m.row('status')), 'o')
    press(valueInput(m.row('status')), 'ArrowDown')
    press(valueInput(m.row('status')), 'Escape')
    m.state.edit = { mode: 'rename', key: 'title', name: 'name' }
    await settle()
    press(m.row('title').querySelector('[data-property-focus]')!, 'Enter')
    expect(m.emitted[1]).toEqual(['rename', 'title', 'name'])
    m.unmount()
  })

  test('Escape in a field cancels an edit whose row is gone', async () => {
    const m = mountEditor({
      rows: [{ key: 'b', value: 'y' }],
      edit: { mode: 'value', key: 'gone' },
      save: 'instant',
    })
    await settle()
    press(valueInput(m.row('b')), 'Escape')
    expect(m.state.edit).toBeNull()
    m.unmount()
  })
})
