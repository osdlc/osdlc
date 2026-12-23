import { afterEach, describe, expect, test } from 'vitest'

import { mountComponent, type MountedComponent } from '../setup/mountComponent'
import type { DsGridColumnType, DsGridLink, DsGridValue } from '../../app/utils/dataGrid'
import DsDataGridCell from '../../app/components/DsDataGridCell.vue'

let mounted: MountedComponent | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

function render(type: DsGridColumnType, value: DsGridValue, extra: Record<string, unknown> = {}) {
  mounted = mountComponent(DsDataGridCell, {
    column: { id: 'c', label: 'C', type },
    value,
    ...extra,
  })
  return mounted.host.firstElementChild as HTMLElement
}

const text = (el: Element) => el.textContent!.trim()

describe('DsDataGridCell', () => {
  test('text shows as written with a title', () => {
    const el = render('text', 'hello')
    expect(text(el)).toBe('hello')
    expect(el.getAttribute('title')).toBe('hello')
    expect(el.classList.contains('dgc--text')).toBe(true)
  })

  test('numbers group from 10,000, or as the grid says', () => {
    expect(text(render('number', 1969))).toBe('1969')
    mounted!.unmount()
    expect(text(render('number', 50000))).toBe('50,000')
    mounted!.unmount()
    expect(text(render('number', 1969, { grouping: true }))).toBe('1,969')
    mounted!.unmount()
    const el = render('number', 50000, { grouping: false })
    expect(text(el)).toBe('50000')
    expect(el.classList.contains('dgc--number')).toBe(true)
  })

  test('a date shows as written', () => {
    const el = render('date', '2026-01-02')
    expect(text(el)).toBe('2026-01-02')
    expect(el.classList.contains('dgc--date')).toBe(true)
  })

  test('a checkbox draws an icon with yes or no for screen readers', () => {
    const on = render('checkbox', true)
    expect(on.classList.contains('dgc--checkbox')).toBe(true)
    expect(on.querySelector('i')).not.toBeNull()
    expect(on.querySelector('.sr-only')!.textContent).toBe('yes')
    mounted!.unmount()
    expect(render('checkbox', false).querySelector('.sr-only')!.textContent).toBe('no')
  })

  test('a list draws one chip per item, titled with the joined text', () => {
    const el = render('list', ['a', 'b, c'])
    expect([...el.querySelectorAll('.dgc__chip')].map(text)).toEqual(['a', 'b, c'])
    expect(el.getAttribute('title')).toBe('a, b, c')
  })

  test('a link is an untabbable button that emits openLink and stops the click', () => {
    const opened: DsGridLink[] = []
    let bubbled = 0
    const link = { label: 'Alpha', target: 'Projects/Alpha' }
    const el = render('link', link, { onOpenLink: (l: DsGridLink) => opened.push(l) })
    mounted!.host.addEventListener('click', () => bubbled++)
    expect(el.tagName).toBe('BUTTON')
    expect(el.getAttribute('tabindex')).toBe('-1')
    expect(el.getAttribute('title')).toBe('Projects/Alpha')
    expect(text(el)).toBe('Alpha')
    el.click()
    expect(opened).toEqual([link])
    expect(bubbled).toBe(0)
  })

  test('a link with no target is titled with its label', () => {
    expect(render('link', { label: 'Beta' }).getAttribute('title')).toBe('Beta')
  })

  test.each([
    ['text', null],
    ['text', ''],
    ['number', Number.NaN],
    ['list', []],
    ['link', null],
  ] as [DsGridColumnType, DsGridValue][])('an empty %s cell draws nothing', (type, value) => {
    const el = render(type, value)
    expect(el.classList.contains('dgc--empty')).toBe(true)
    expect(el.getAttribute('aria-label')).toBe('empty')
    expect(text(el)).toBe('')
  })

  test.each([
    ['number', 'n/a'],
    ['checkbox', 'maybe'],
    ['date', 'soon'],
    ['link', 'plain text'],
    ['list', 'red'],
  ] as [DsGridColumnType, DsGridValue][])(
    'text in a %s column shows as mistyped',
    (type, value) => {
      const el = render(type, value)
      expect(el.classList.contains('dgc--mistyped')).toBe(true)
      expect(el.getAttribute('title')).toBe(`Not a ${type}: ${value}`)
      expect(text(el)).toBe(String(value))
    },
  )

  test('a valid date string is not mistyped; a 0 or false is not empty', () => {
    expect(render('date', '2026-01-02T10:00Z').classList.contains('dgc--mistyped')).toBe(false)
    mounted!.unmount()
    expect(text(render('number', 0))).toBe('0')
    mounted!.unmount()
    expect(render('checkbox', false).classList.contains('dgc--empty')).toBe(false)
  })
})
