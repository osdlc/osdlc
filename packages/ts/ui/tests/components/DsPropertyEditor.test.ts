/**
 * The editor's own decisions: which kind an open edit uses, what each draft
 * is seeded from and when it is seeded again, what an add under Auto saves,
 * where at-rest errors show, and where focus goes.
 */
import { describe, expect, test } from 'vitest'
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
})
