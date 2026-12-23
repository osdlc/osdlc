import { describe, expect, test, vi } from 'vitest'
import { nextTick, reactive } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsMenu from '../../app/components/DsMenu.vue'

describe('DsMenu', () => {
  test('two groups with the same label keep their rows apart when the groups change', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edit = { label: 'Edit', items: [{ key: 'cut', label: 'Cut' }] }
    const view = { label: 'View', items: [{ key: 'zoom', label: 'Zoom' }] }
    const editToo = { label: 'Edit', items: [{ key: 'paste', label: 'Paste' }] }
    const props = reactive({ groups: [edit, view, editToo] })
    const mounted = mountComponent(DsMenu, props)
    const rows = () =>
      [...mounted.host.querySelectorAll('button')].map((el) => el.textContent!.trim())
    expect(rows()).toEqual(['Cut', 'Zoom', 'Paste'])
    props.groups = [view]
    await nextTick()
    expect(rows()).toEqual(['Zoom'])
    props.groups = [edit, view, editToo]
    await nextTick()
    expect(rows()).toEqual(['Cut', 'Zoom', 'Paste'])
    expect(warn.mock.calls.filter(([m]) => String(m).includes('Duplicate keys'))).toEqual([])
    warn.mockRestore()
    mounted.unmount()
  })
})
