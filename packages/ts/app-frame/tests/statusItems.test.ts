/**
 * The title bar's health and activity registries: priority, plus the duplicate
 * and disposer contract `registerSettings` keeps.
 */
import { ref } from 'vue'
import { describe, expect, test, vi } from 'vitest'
import {
  registerActivityItem,
  registerStatusItem,
  useActivityDecl,
  useStatusDecl,
} from '../app/composables/useStatusItems'

const item = (label: string) => () => ref({ level: 'ok' as const, label })

describe('the health registry', () => {
  test('the highest priority wins, the first registered on a tie', () => {
    const offA = registerStatusItem({ id: 'a', useStatus: item('a') })
    const offB = registerStatusItem({ id: 'b', useStatus: item('b') })
    const offC = registerStatusItem({ id: 'c', priority: 5, useStatus: item('c') })
    expect(useStatusDecl().value?.id).toBe('c')
    offC()
    expect(useStatusDecl().value?.id).toBe('a')
    offA()
    offB()
    expect(useStatusDecl().value).toBeNull()
  })

  test('a duplicate id is ignored and its disposer does not remove the original', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const off = registerStatusItem({ id: 'dup', useStatus: item('first') })
    const offDup = registerStatusItem({ id: 'dup', useStatus: item('second') })
    offDup()
    expect(useStatusDecl().value?.useStatus().value.label).toBe('first')
    expect(warn).toHaveBeenCalled()
    off()
    warn.mockRestore()
  })
})

describe('the activity registry', () => {
  test('registers and disposes', () => {
    const off = registerActivityItem({
      id: 'jobs',
      to: '/apps/jobs',
      useActivity: () => ref({ running: 0, label: 'Nothing running' }),
    })
    expect(useActivityDecl().value?.to).toBe('/apps/jobs')
    off()
    expect(useActivityDecl().value).toBeNull()
  })
})
