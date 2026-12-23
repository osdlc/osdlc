/**
 * The shared focus seam: one listener pair, a key that follows focus within
 * an element, and the two ways it is withdrawn (a scope, a module unload).
 */
import { effectScope } from 'vue'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'

import { resetContextKeys, useContextKeys } from '../app/composables/useContextKeys'
import { disposeModules, registerModule } from '../app/composables/useContributions'
import { registerContextMenu } from '../app/composables/useContextMenu'
import { registerDeepLink } from '../app/composables/useDeepLinks'
import { registerFocusKey, useFocusedElement } from '../app/composables/useFocusedElement'
import { registerSettings } from '../app/composables/useSettings'

beforeAll(() => {
  Object.assign(globalThis, { registerSettings, registerContextMenu, registerDeepLink })
})

afterEach(() => {
  disposeModules()
  resetContextKeys()
  ;(document.activeElement as HTMLElement | null)?.blur()
  document.body.replaceChildren()
})

const keys = useContextKeys()

/** An editor region with an input inside it, and an input outside it. */
function page() {
  const region = document.createElement('div')
  region.className = 'editor'
  const inner = document.createElement('input')
  region.append(inner)
  const outer = document.createElement('input')
  document.body.append(region, outer)
  return { inner, outer }
}

const inEditor = (el: Element) => el.closest('.editor') !== null

describe('useFocusedElement', () => {
  test('follows focusin and clears when focus leaves the document', () => {
    const { inner } = page()
    const focused = useFocusedElement()
    inner.focus()
    expect(focused.value).toBe(inner)
    inner.blur()
    expect(focused.value).toBeNull()
  })

  test('a held element that left the page is read again from the document', () => {
    const { outer } = page()
    const focused = useFocusedElement()
    outer.focus()
    outer.remove()
    // A removal fires no `focusout`; the next read corrects the ref.
    expect(useFocusedElement().value).toBeNull()
    expect(focused.value).toBeNull()
  })
})

describe('registerFocusKey', () => {
  test('holds while focus is inside the element, and is removed with its scope', () => {
    const { inner, outer } = page()
    const scope = effectScope()
    scope.run(() => registerFocusKey('editorFocus', inEditor))
    expect(keys.get('editorFocus')).toBe(false)
    inner.focus()
    expect(keys.get('editorFocus')).toBe(true)
    outer.focus()
    expect(keys.get('editorFocus')).toBe(false)
    scope.stop()
    expect(keys.get('editorFocus')).toBeUndefined()
    inner.focus()
    expect(keys.get('editorFocus')).toBeUndefined()
  })

  test('ctx.registerFocusKey owns the key and removes it when the module unloads', () => {
    const { inner } = page()
    const handle = registerModule({
      id: 'm',
      title: 'M',
      setup: (ctx) => void ctx.registerFocusKey('editorFocus', inEditor),
    })
    inner.focus()
    expect(keys.get('editorFocus')).toBe(true)
    const second = registerModule({
      id: 'n',
      title: 'N',
      setup: (ctx) => void ctx.registerFocusKey('editorFocus', inEditor),
    })
    expect(second.state).toBe('FAILED')
    handle.unregister()
    expect(keys.get('editorFocus')).toBeUndefined()
  })
})
