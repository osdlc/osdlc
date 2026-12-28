/**
 * Record a keyboard shortcut from the next key press, as a chord string
 * (`utils/chords.ts`). TanStack Hotkeys' recorder runs the session: it takes the
 * press before anything else on the page, and Escape, Tab, Backspace or leaving
 * the window ends it.
 *
 * @experimental
 */
import { onScopeDispose, readonly, ref, type Ref } from 'vue'
import { HotkeyRecorder } from '@tanstack/hotkeys'

import { chordFromEvent } from '../utils/chords'
import type { DsOs } from '../utils/os'

export interface ChordRecorder {
  /** Waiting for a key press. */
  recording: Readonly<Ref<boolean>>
  /** The last press could not be a shortcut; recording goes on. */
  rejected: Readonly<Ref<boolean>>
  /** Wait for a press and hand its chord to `onRecord`. A session already waiting is replaced. */
  start(onRecord: (chord: string) => void): void
  cancel(): void
}

/** A chord recorder for the calling scope; the scope's end stops it. `os` decides what `mod` is. */
export function useChordRecorder(os: Readonly<Ref<DsOs>>): ChordRecorder {
  const recording = ref(false)
  const rejected = ref(false)
  let done: ((chord: string) => void) | undefined

  function end() {
    recording.value = false
    rejected.value = false
    done = undefined
  }

  const recorder = new HotkeyRecorder(() => ({
    platform: os.value,
    // The recorder also names presses in ways a chord string cannot, so the event decides.
    validate: (_, { event }) => chordFromEvent(event, os.value) !== undefined,
    onReject: () => (rejected.value = true),
    onCancel: end,
    onClear: end,
    onRecord: (_, { event }) => {
      const chord = chordFromEvent(event, os.value)
      const record = done
      end()
      if (chord !== undefined) record?.(chord)
    },
  }))
  onScopeDispose(() => recorder.destroy())

  return {
    recording: readonly(recording),
    rejected: readonly(rejected),
    start(onRecord) {
      recorder.cancel()
      recorder.start()
      done = onRecord
      recording.value = true
    },
    cancel: () => recorder.cancel(),
  }
}
