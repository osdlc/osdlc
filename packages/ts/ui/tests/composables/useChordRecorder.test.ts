// @vitest-environment happy-dom
import { effectScope, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useChordRecorder, type ChordRecorder } from '../../app/composables/useChordRecorder'
import type { DsOs } from '../../app/utils/os'

let scope: EffectScope
let recorder: ChordRecorder
const os = ref<DsOs>('mac')

beforeEach(() => {
  os.value = 'mac'
  scope = effectScope()
  recorder = scope.run(() => useChordRecorder(os))!
})
afterEach(() => scope.stop())

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  document.body.dispatchEvent(event)
  return event
}

describe('useChordRecorder', () => {
  test('hands over the next chord and stops', () => {
    const record = vi.fn()
    recorder.start(record)
    expect(recorder.recording.value).toBe(true)
    press({ key: 'Meta', code: 'MetaLeft', metaKey: true })
    expect(press({ key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented).toBe(true)
    expect(record).toHaveBeenCalledExactlyOnceWith('mod+k')
    expect(recorder.recording.value).toBe(false)
    press({ key: 'j', code: 'KeyJ', metaKey: true })
    expect(record).toHaveBeenCalledOnce()
  })

  test('follows the platform', () => {
    os.value = 'linux'
    const record = vi.fn()
    recorder.start(record)
    press({ key: 'k', code: 'KeyK', ctrlKey: true })
    expect(record).toHaveBeenCalledWith('mod+k')
  })

  test('goes on after a press that cannot be a shortcut', () => {
    os.value = 'linux'
    const record = vi.fn()
    recorder.start(record)
    press({ key: 'k', code: 'KeyK', metaKey: true })
    expect(recorder.rejected.value).toBe(true)
    expect(recorder.recording.value).toBe(true)
    press({ key: 'k', code: 'KeyK', ctrlKey: true })
    expect(record).toHaveBeenCalledWith('mod+k')
    expect(recorder.rejected.value).toBe(false)
  })

  test('Escape ends it with nothing recorded, and so does the scope', () => {
    const record = vi.fn()
    recorder.start(record)
    press({ key: 'Escape', code: 'Escape' })
    expect(recorder.recording.value).toBe(false)
    recorder.start(record)
    scope.stop()
    expect(press({ key: 'k', code: 'KeyK', metaKey: true }).defaultPrevented).toBe(false)
    expect(record).not.toHaveBeenCalled()
  })

  test.each(['Tab', 'Backspace'])('%s ends it with nothing recorded', (key) => {
    const record = vi.fn()
    recorder.start(record)
    press({ key, code: key })
    expect(recorder.recording.value).toBe(false)
    expect(record).not.toHaveBeenCalled()
  })

  test('leaving the window ends it', () => {
    recorder.start(vi.fn())
    window.dispatchEvent(new Event('blur'))
    expect(recorder.recording.value).toBe(false)
  })

  test('starting again replaces the waiting session', () => {
    const first = vi.fn()
    const second = vi.fn()
    recorder.start(first)
    recorder.start(second)
    press({ key: 'k', code: 'KeyK', metaKey: true })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith('mod+k')
  })
})
