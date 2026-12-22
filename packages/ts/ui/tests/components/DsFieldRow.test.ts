/**
 * `DsFieldRow` rendering rules: the info popover only appears when there is
 * something to say, its content matches which of help/storedAs/note were
 * passed, and `required` marks the row without touching the slotted control.
 */
import { describe, expect, test } from 'vitest'
import { h, nextTick } from 'vue'

import { mountComponent } from '../setup/mountComponent'
import DsFieldRow from '../../app/components/DsFieldRow.vue'

describe('DsFieldRow', () => {
  test('the default slot gets labelledBy, the id of the label', () => {
    const mounted = mountComponent(
      DsFieldRow,
      { label: 'Name' },
      {
        default: ((slot: { labelledBy?: string }) =>
          h('input', { 'aria-labelledby': slot.labelledBy })) as () => unknown,
      },
    )
    const id = mounted.host.querySelector('input')!.getAttribute('aria-labelledby')!
    const label = mounted.host.querySelector(`#${CSS.escape(id ?? '')}`)

    expect(id).toBeTruthy()
    expect(label?.tagName).toBe('SPAN')
    expect(label?.textContent?.trim()).toBe('Name')

    mounted.unmount()
  })

  test('renders the label and the slotted control, no popover trigger with nothing to say', () => {
    const mounted = mountComponent(DsFieldRow, { label: 'Name' }, { default: () => h('input') })

    expect(mounted.host.textContent).toContain('Name')
    expect(mounted.host.querySelector('input')).not.toBeNull()
    expect(mounted.host.querySelector('button[aria-label="About Name"]')).toBeNull()

    mounted.unmount()
  })

  test('description renders under the control even with no popover', () => {
    const mounted = mountComponent(DsFieldRow, {
      label: 'Name',
      description: 'Slugged into the filename.',
    })

    expect(mounted.host.textContent).toContain('Slugged into the filename.')

    mounted.unmount()
  })

  test('required adds a marker and folds into the group label', () => {
    const mounted = mountComponent(DsFieldRow, { label: 'Description', required: true })

    expect(mounted.host.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      'Description (required)',
    )
    expect(mounted.host.textContent).toContain('*')

    mounted.unmount()
  })

  test('help alone opens a popover with just the help line', async () => {
    const mounted = mountComponent(DsFieldRow, {
      label: 'Model',
      help: 'A model override for this component.',
    })

    const trigger = mounted.host.querySelector('button[aria-label="About Model"]')
    expect(trigger).not.toBeNull()
    expect(mounted.host.textContent).not.toContain('A model override')

    trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(mounted.host.textContent).toContain('A model override for this component.')
    expect(mounted.host.textContent).not.toContain('Stored as')

    mounted.unmount()
  })

  test('storedAs renders the literal key with generic wording, no frontmatter language', async () => {
    const mounted = mountComponent(DsFieldRow, { label: 'License', storedAs: 'license' })

    const trigger = mounted.host.querySelector('button[aria-label="About License"]')!
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(mounted.host.textContent).toContain('Stored as')
    expect(mounted.host.querySelector('code')?.textContent).toBe('license')
    expect(mounted.host.textContent).not.toContain('frontmatter')

    mounted.unmount()
  })

  test('note only shows when a caller passes one, appended after help and storedAs', async () => {
    const withNote = mountComponent(DsFieldRow, {
      label: 'Destinations',
      help: 'Where this publishes.',
      storedAs: 'targets',
      note: 'Configuration for this vault. Never published.',
    })
    withNote.host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(withNote.host.textContent).toContain('Configuration for this vault. Never published.')
    withNote.unmount()

    const withoutNote = mountComponent(DsFieldRow, { label: 'Name', help: 'Fixed once created.' })
    withoutNote.host
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(withoutNote.host.textContent).not.toContain('Never published')
    withoutNote.unmount()
  })

  test('docHref alone opens a popover, and renders a Learn more link to it', async () => {
    const mounted = mountComponent(DsFieldRow, {
      label: 'Allowed tools',
      docHref: '/help?doc=agent-pants/field-allowed-tools',
    })

    const trigger = mounted.host.querySelector('button[aria-label="About Allowed tools"]')
    expect(trigger).not.toBeNull()

    trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    const link = mounted.host.querySelector('a')
    expect(link?.getAttribute('href')).toBe('/help?doc=agent-pants/field-allowed-tools')
    expect(link?.textContent).toContain('Learn more')

    mounted.unmount()
  })

  test('clicking the Learn more link closes the popover', async () => {
    const mounted = mountComponent(DsFieldRow, {
      label: 'Model',
      help: 'A model override for this component.',
      docHref: '/help?doc=agent-pants/field-model',
    })

    const trigger = mounted.host.querySelector('button[aria-label="About Model"]')!
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()
    expect(mounted.host.querySelector('a')).not.toBeNull()

    mounted.host.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(mounted.host.querySelector('a')).toBeNull()

    mounted.unmount()
  })

  test('no docHref, no link — help/storedAs/note popovers stay as they were', async () => {
    const mounted = mountComponent(DsFieldRow, { label: 'License', storedAs: 'license' })

    mounted.host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    expect(mounted.host.querySelector('a')).toBeNull()

    mounted.unmount()
  })

  test('the popover content carries an accessible name', async () => {
    const mounted = mountComponent(DsFieldRow, { label: 'Owner', storedAs: 'owner' })

    mounted.host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await nextTick()

    const groups = mounted.host.querySelectorAll('[role="group"][aria-label="About Owner"]')
    expect(groups.length).toBe(1)

    mounted.unmount()
  })

  test('the description describes the group, and its id is given to the slot', () => {
    const mounted = mountComponent(
      DsFieldRow,
      { label: 'Kind', description: 'A service runs a command.' },
      {
        default: ((slot: { describedBy?: string }) =>
          h('input', { 'aria-describedby': slot.describedBy })) as () => unknown,
      },
    )
    const group = mounted.host.querySelector('[role="group"]')!
    const id = group.getAttribute('aria-describedby')!

    expect(id).toBeTruthy()
    expect(mounted.host.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim()).toBe(
      'A service runs a command.',
    )
    expect(mounted.host.querySelector('input')?.getAttribute('aria-describedby')).toBe(id)

    mounted.unmount()
  })

  test('with no description the group is described by nothing', () => {
    const mounted = mountComponent(DsFieldRow, { label: 'Kind' })

    expect(mounted.host.querySelector('[role="group"]')?.hasAttribute('aria-describedby')).toBe(
      false,
    )

    mounted.unmount()
  })
})
