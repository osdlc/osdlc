import { describe, expect, test } from 'vitest'
import { h, nextTick } from 'vue'
import { readDelimited } from '@osdlc/gfm-table'
import { mountComponent } from '../setup/mountComponent'
import { dsGridFromDelimited } from '../../app/utils/dataGridSources'
import DsDataGridFile from '../../app/components/DsDataGridFile.vue'

const source = (text: string) => dsGridFromDelimited(readDelimited(text))

const bodyRows = (host: HTMLElement) => host.querySelectorAll('.dg__body-row')
const cellTexts = (row: Element) =>
  [...row.querySelectorAll('[role="gridcell"]')].map((c) => c.textContent?.trim())

describe('DsDataGridFile', () => {
  test('renders the header, typed rows and the reader meta', () => {
    const m = mountComponent(DsDataGridFile, {
      source: source('name,year,link\nAda,1843,https://example.org/ada\nGrace,1952,\n'),
      label: 'people.csv',
    })
    const headers = [...m.host.querySelectorAll('[role="columnheader"]')].map((h) =>
      h.textContent?.trim(),
    )
    expect(headers).toEqual(['#', 'name', 'year', 'link'])
    expect(bodyRows(m.host)).toHaveLength(2)
    expect(cellTexts(bodyRows(m.host)[0]!)).toEqual(['Ada', '1843', 'example.org/ada'])
    expect(m.host.querySelector('[role="grid"]')?.getAttribute('aria-label')).toBe('people.csv')
    const chips = [...m.host.querySelectorAll('.dgf__chip')].map((c) =>
      c.textContent?.replace(/\s+/g, ' ').trim(),
    )
    expect(chips).toEqual(['delimiter comma', 'header first row'])
    expect(m.host.querySelector('[data-testid="data-grid-file-problems"]')).toBeNull()
    expect(m.host.querySelector('[data-testid="data-grid-file-issues"]')).toBeNull()
    m.unmount()
  })

  test('lists read problems by line and toggles the list', async () => {
    const m = mountComponent(DsDataGridFile, {
      source: source('a;b\n1;2\n3\n"x"y;4\n'),
    })
    const button = m.host.querySelector<HTMLButtonElement>(
      '[data-testid="data-grid-file-problems"]',
    )!
    expect(button.textContent?.trim()).toBe('2 read problems')
    const items = [...m.host.querySelectorAll('[data-testid="data-grid-file-issues"] li')].map(
      (li) => li.textContent?.replace(/\s+/g, ' ').trim(),
    )
    expect(items).toEqual([
      'line 3 · 1 fields, header has 2',
      'line 4 · Text after a closing quote; kept as written',
    ])
    expect(m.host.querySelectorAll('.dg__row--issue')).toHaveLength(2)
    button.click()
    await nextTick()
    expect(m.host.querySelector('[data-testid="data-grid-file-issues"]')).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    m.unmount()
  })

  test('caps the listed problems and counts the rest', () => {
    const lines = ['a,b']
    for (let i = 0; i < 30; i++) lines.push('1')
    const m = mountComponent(DsDataGridFile, { source: source(lines.join('\n')), issueLimit: 10 })
    const items = m.host.querySelectorAll('[data-testid="data-grid-file-issues"] li')
    expect(items).toHaveLength(11)
    expect(items[10]!.textContent?.trim()).toBe('and 20 more')
    m.unmount()
  })

  test('emits openLink with the row key', () => {
    const opened: unknown[] = []
    const m = mountComponent(DsDataGridFile, {
      source: source('t,link\na,https://example.org/a\n'),
      onOpenLink: (link: unknown, key: string) => opened.push([link, key]),
    })
    m.host.querySelector<HTMLButtonElement>('.dgc--link')!.click()
    expect(opened).toEqual([[{ label: 'example.org/a', target: 'https://example.org/a' }, 'r0']])
    m.unmount()
  })

  test('windows many rows', () => {
    const lines = ['id,v']
    for (let i = 0; i < 20_000; i++) lines.push(`${i},${i * 2}`)
    const m = mountComponent(DsDataGridFile, { source: source(lines.join('\n')) })
    expect(bodyRows(m.host).length).toBeLessThan(60)
    expect(m.host.querySelector('[role="grid"]')?.getAttribute('aria-rowcount')).toBe('20001')
    expect(m.host.querySelector('.dg__footer')?.textContent).toContain('20,000 rows')
    m.unmount()
  })

  test('an empty file shows the empty state', () => {
    const m = mountComponent(DsDataGridFile, { source: source('') })
    expect(bodyRows(m.host)).toHaveLength(0)
    expect(m.host.querySelector('.dg__empty')).not.toBeNull()
    m.unmount()
  })

  describe('editable', () => {
    const keydown = (el: Element, key: string) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    const cellAt = (host: HTMLElement, r: number, c: number) =>
      host.querySelector<HTMLElement>(`[data-r="${r}"][data-c="${c}"]`)!

    test('off by default: the grid is read-only and no editor opens', async () => {
      const m = mountComponent(DsDataGridFile, { source: source('a,b\n1,2\n') })
      expect(m.host.querySelector('[role="grid"]')?.getAttribute('aria-readonly')).toBe('true')
      cellAt(m.host, 0, 0).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      keydown(m.host.querySelector('.dg__sort')!, 'F2')
      await nextTick()
      expect(m.host.querySelector('.dg__editor')).toBeNull()
      m.unmount()
    })

    test('an edit opens with the raw field and is forwarded with the typed text', async () => {
      const edits: unknown[] = []
      const m = mountComponent(DsDataGridFile, {
        source: source('name,price\n"Ada, L",1.50\n'),
        editable: true,
        onEdit: (e: unknown) => edits.push(e),
      })
      cellAt(m.host, 0, 1).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await nextTick()
      const input = m.host.querySelector<HTMLInputElement>('.dg__editor')!
      expect(input.value).toBe('1.50')
      input.value = '2.50'
      input.dispatchEvent(new Event('input'))
      keydown(input, 'Enter')
      await nextTick()
      expect(edits).toEqual([{ rowKey: 'r0', columnId: 'c1', value: 2.5, text: '2.50' }])
      m.unmount()
    })

    test('a padding cell of a short row opens empty', async () => {
      const m = mountComponent(DsDataGridFile, {
        source: source('a,b,c\n1,2,3\n4\n'),
        editable: true,
      })
      cellAt(m.host, 1, 2).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await nextTick()
      expect(m.host.querySelector<HTMLInputElement>('.dg__editor')!.value).toBe('')
      m.unmount()
    })

    test('header labels edit when the file has a header, and the edit is forwarded', async () => {
      const edits: unknown[] = []
      const m = mountComponent(DsDataGridFile, {
        source: source(' name ,year\nAda,1815\n'),
        editable: true,
        onEditHeader: (e: unknown) => edits.push(e),
      })
      keydown(m.host.querySelector('.dg__sort')!, 'F2')
      await nextTick()
      const input = m.host.querySelector<HTMLInputElement>('.dg__header-editor')!
      expect(input.value).toBe(' name ')
      input.value = 'Name'
      input.dispatchEvent(new Event('input'))
      keydown(input, 'Enter')
      await nextTick()
      expect(edits).toEqual([{ columnId: 'c0', text: 'Name' }])
      m.unmount()
    })

    test('a headerless file has no header editing', async () => {
      const m = mountComponent(DsDataGridFile, { source: source('1,2\n3,4\n'), editable: true })
      keydown(m.host.querySelector('.dg__sort')!, 'F2')
      await nextTick()
      expect(m.host.querySelector('.dg__header-editor')).toBeNull()
      m.unmount()
    })
  })

  test('the actions slot draws in the toolbar', () => {
    const m = mountComponent(
      DsDataGridFile,
      { source: source('a\n1\n') },
      { actions: () => h('button', { class: 'host-action' }, 'Source') },
    )
    expect(m.host.querySelector('.dg__toolbar .dgf__actions .host-action')).not.toBeNull()
    m.unmount()
  })
})
