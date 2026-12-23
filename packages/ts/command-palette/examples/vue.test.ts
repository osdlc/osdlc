// @vitest-environment jsdom
import { useHotkeys } from '@tanstack/vue-hotkeys'
import { expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, vModelText, withDirectives } from 'vue'

import type { PaletteGroup, PaletteItem } from '@osdlc/command-palette'
import { createPaletteContributions, useCommandPalette } from '@osdlc/command-palette/vue'

const contributions = createPaletteContributions<{ groups: PaletteGroup[] }>()
const chosen: string[] = []

/** The README's palette, as a render function so that the example needs no template compiler. */
const Palette = defineComponent(() => {
  const open = ref(false)
  useHotkeys([
    {
      hotkey: 'Mod+K',
      callback: () => (open.value = !open.value),
      options: { ignoreDefaultPrevented: true, requireReset: true },
    },
  ])

  const contribution = contributions.useContribution('main')
  const palette = useCommandPalette({
    groups: () => [
      ...(contribution.value?.groups ?? []),
      { label: 'Actions', items: [{ key: 'new', label: 'New note' }] },
    ],
    open,
    onSelect: (item: PaletteItem, modifiers) => {
      chosen.push(modifiers.meta ? `${item.key} in a new tab` : item.key)
    },
  })
  const { query, groups: shown, announcement } = palette

  return () =>
    open.value &&
    h('dialog', { open: true }, [
      withDirectives(
        h('input', {
          'onUpdate:modelValue': (value: string) => (query.value = value),
          ...palette.getInputProps(),
        }),
        [[vModelText, query.value]],
      ),
      h(
        'div',
        palette.getListProps(),
        shown.value.map((group, i) =>
          h('div', palette.getGroupProps(group, i), [
            group.label && h('div', palette.getGroupLabelProps(i), group.label),
            group.items.map((item) => h('div', palette.getOptionProps(item), item.label)),
          ]),
        ),
      ),
      h('p', palette.getStatusProps(), announcement.value),
    ])
})

test("the README's palette: open it, find a page's row, choose it", async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const page = defineComponent(() => {
    contributions.contribute('main', {
      groups: [{ label: 'This page', items: [{ key: 'share', label: 'Share' }] }],
    })
    return () => h(Palette)
  })
  const app = createApp(page)
  app.mount(host)
  const key = (target: EventTarget, name: string, held: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...held }))

  key(document.body, 'k', { ctrlKey: true })
  await nextTick()
  const input = host.querySelector('input')!
  const options = () => [...host.querySelectorAll('[role=option]')].map((el) => el.textContent)
  expect(options()).toEqual(['Share', 'New note'])

  input.value = 'sha'
  input.dispatchEvent(new Event('input'))
  await nextTick()
  expect(options()).toEqual(['Share'])
  expect(host.querySelector('[data-active]')!.textContent).toBe('Share')

  key(input, 'Enter', { metaKey: true })
  await nextTick()
  expect(chosen).toEqual(['share in a new tab'])
  expect(host.querySelector('dialog')).toBeNull()

  app.unmount()
  expect(contributions.useContribution('main').value).toBeNull()
})

test("the README's shortcuts: one toggles, one picks a scope, and fields and editors keep their keys", async () => {
  const open = ref(false)
  const scope = ref<string | null>('all')
  const scopes = [
    { key: 'all', label: 'All' },
    { key: 'records', label: 'Records', prefix: '/' },
  ]
  const app = createApp(
    defineComponent(() => {
      const palette = useCommandPalette({ groups: [], open, scope, scopes })
      useHotkeys([
        {
          hotkey: 'Mod+K',
          callback: () => {
            if (!open.value) scope.value = 'all'
            open.value = !open.value
          },
          options: { ignoreDefaultPrevented: true, requireReset: true },
        },
        {
          hotkey: '/',
          callback: () => {
            scope.value = 'records'
            open.value = true
          },
        },
      ])
      return () => [
        h('input', palette.getInputProps()),
        scopes.map((chip) => h('button', palette.getScopeProps(chip), chip.label)),
        h('div', { class: 'editor', onKeydown: (event: Event) => event.preventDefault() }),
      ]
    }),
  )
  const host = document.createElement('div')
  document.body.append(host)
  app.mount(host)
  const key = (target: EventTarget, name: string, init: KeyboardEventInit = {}, type = 'keydown') =>
    target.dispatchEvent(
      new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...init }),
    )

  key(host.querySelector('input')!, '/')
  expect(open.value).toBe(false)
  key(document.body, 'k', { ctrlKey: true })
  key(document.body, 'k', { ctrlKey: true, repeat: true })
  expect(open.value).toBe(true)
  key(document.body, 'k', {}, 'keyup')
  key(document.body, 'Control', {}, 'keyup')
  key(document.body, 'k', { ctrlKey: true })
  expect(open.value).toBe(false)
  key(document.body, '/')
  await nextTick()
  expect([open.value, scope.value]).toEqual([true, 'records'])
  expect(host.querySelector('[aria-pressed=true]')!.textContent).toBe('Records')
  // An editor that handles ⌘K itself keeps it.
  key(document.body, '/', {}, 'keyup')
  key(host.querySelector('.editor')!, 'k', { ctrlKey: true })
  expect(open.value).toBe(true)
  key(document.body, 'k', {}, 'keyup')
  key(document.body, 'k', { ctrlKey: true })
  key(document.body, 'k', {}, 'keyup')
  key(document.body, 'k', { ctrlKey: true })
  expect([open.value, scope.value]).toEqual([true, 'all'])
  app.unmount()
})
