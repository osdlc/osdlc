import { afterEach, expect, test } from 'vitest'

import {
  setActiveMarkdownSurface,
  useActiveMarkdownSurface,
} from '../app/composables/useActiveMarkdownSurface'
import type { MdSurfaceApi } from '../app/utils/mdTypes'

afterEach(() => setActiveMarkdownSurface(null))

test('starts with no active surface', () => {
  expect(useActiveMarkdownSurface().value).toBeNull()
})

test('holds the surface that was set, shared by every caller, until it is cleared', () => {
  const api = { focus() {} } as unknown as MdSurfaceApi
  setActiveMarkdownSurface(api)
  expect(useActiveMarkdownSurface().value).toBe(api)
  expect(useActiveMarkdownSurface()).toBe(useActiveMarkdownSurface())
  setActiveMarkdownSurface(null)
  expect(useActiveMarkdownSurface().value).toBeNull()
})
