import { afterEach, describe, expect, test } from 'vitest'
import { can, provideAccess, resetAccess } from '../app/composables/useAccess'
import { registerActiveScope, registerScopeFallbackItem } from '../app/composables/useActiveScope'
import {
  clearShellSelection,
  selectQuery,
  selectScopeItem,
} from '../app/composables/useShellSelection'
import {
  directoryFor,
  joinHostPath,
  registerScopeItemRoot,
  subjectDirectory,
} from '../app/composables/useSubjectDirectory'
import { ALL_PERMISSIONS, type AccessState } from '../app/utils/access'

const roots: Record<string, string> = { v1: '/home/me/notes', win: 'C:\\Users\\me\\vault' }
const rootOf = (id: string) => roots[id]

describe('joinHostPath', () => {
  test('joins with the root separator', () => {
    expect(joinHostPath('/home/me', 'a/b')).toBe('/home/me/a/b')
    expect(joinHostPath('/home/me/', 'a')).toBe('/home/me/a')
    expect(joinHostPath('C:\\Users\\me', 'a/b')).toBe('C:\\Users\\me\\a\\b')
    expect(joinHostPath('C:\\', 'a')).toBe('C:\\a')
    expect(joinHostPath('/', 'a')).toBe('/a')
    expect(joinHostPath('/home/me', '')).toBe('/home/me')
  })

  test('refuses dot segments', () => {
    expect(joinHostPath('/home/me', '../etc')).toBeUndefined()
    expect(joinHostPath('/home/me', 'a/./b')).toBeUndefined()
    expect(joinHostPath('C:\\v', 'a\\..\\b')).toBeUndefined()
    expect(joinHostPath('C:\\v', 'a\\..\\..\\x')).toBeUndefined()
    expect(joinHostPath('C:\\v', 'a/..\\b')).toBeUndefined()
    expect(joinHostPath('C:\\v', 'a\\b')).toBe('C:\\v\\a\\b')
  })
})

describe('directoryFor', () => {
  test('a file opens in its parent', () => {
    expect(directoryFor({ scopeItem: 'v1', path: 'daily/2026.md' }, rootOf)).toBe(
      '/home/me/notes/daily',
    )
    expect(directoryFor({ scopeItem: 'v1', path: 'top.md' }, rootOf)).toBe('/home/me/notes')
    expect(directoryFor({ scopeItem: 'win', path: 'a/b.md' }, rootOf)).toBe(
      'C:\\Users\\me\\vault\\a',
    )
  })

  test('a scope item opens at its root', () => {
    expect(directoryFor({ scopeItem: 'v1' }, rootOf)).toBe('/home/me/notes')
  })

  test('an item with no root, or no provider, has none', () => {
    expect(directoryFor({ scopeItem: 'gone', path: 'a.md' }, rootOf)).toBeUndefined()
    expect(directoryFor({ scopeItem: 'v1' }, null)).toBeUndefined()
  })
})

describe('subjectDirectory', () => {
  const ADMIN: AccessState = { context: 'desktop', grant: 'admin', permissions: ALL_PERMISSIONS }
  const LAN: AccessState = { context: 'webRemote', grant: 'full', permissions: ['write'] }
  const undo: Array<() => void> = []

  async function as(state: AccessState) {
    provideAccess({ load: async () => state })
    // `can` starts the load; wait for it to land.
    can('hostPaths')
    await new Promise((r) => setTimeout(r, 0))
    undo.push(registerScopeItemRoot(rootOf))
  }

  afterEach(() => {
    for (const fn of undo.splice(0)) fn()
    clearShellSelection()
    resetAccess()
  })

  test('follows the shell selection', async () => {
    await as(ADMIN)
    selectScopeItem('v1', 'daily/2026.md')
    expect(subjectDirectory()).toBe('/home/me/notes/daily')
    selectScopeItem('v1')
    expect(subjectDirectory()).toBe('/home/me/notes')
  })

  test('with no file, the one item in scope, else the fallback item', async () => {
    await as(ADMIN)
    undo.push(registerActiveScope(() => [{ id: 'v1', label: 'Notes' }]))
    expect(subjectDirectory()).toBe('/home/me/notes')
    selectQuery('todo')
    expect(subjectDirectory()).toBe('/home/me/notes')
    undo.push(
      registerActiveScope(() => [
        { id: 'v1', label: 'Notes' },
        { id: 'win', label: 'Win' },
      ]),
    )
    expect(subjectDirectory()).toBeUndefined()
    undo.push(registerScopeFallbackItem(() => ({ id: 'win', label: 'Win' })))
    expect(subjectDirectory()).toBe('C:\\Users\\me\\vault')
  })

  test('nothing usable is undefined', async () => {
    await as(ADMIN)
    expect(subjectDirectory()).toBeUndefined()
    selectScopeItem('gone', 'a.md')
    expect(subjectDirectory()).toBeUndefined()
  })

  test('a viewer without hostPaths gets none', async () => {
    await as(LAN)
    selectScopeItem('v1', 'a.md')
    expect(subjectDirectory()).toBeUndefined()
  })
})
