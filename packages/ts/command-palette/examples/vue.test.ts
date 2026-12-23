// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref, vModelText, withDirectives } from 'vue'

import type { PaletteGroup, PaletteItem } from '@osdlc/command-palette'
import {
  createPaletteContributions,
  useCommandPalette,
  usePaletteShortcuts,
} from '@osdlc/command-palette/vue'

const contributions = createPaletteContributions<{ groups: PaletteGroup[] }>()
const chosen: string[] = []

/** The README's palette, as a render function so that the example needs no template compiler. */
const Palette = defineComponent(() => {
  const open = ref(false)
  usePaletteShortcuts({ open, shortcuts: [{ chord: 'mod+k', toggle: true }] })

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
