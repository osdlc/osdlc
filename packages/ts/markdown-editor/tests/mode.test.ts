/**
 * Mode switching at the state level: compartment reconfiguration, and the
 * derived large-file force — over-threshold docs read as source.
 */

import { describe, expect, test } from 'vitest'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { getMode, modeForced, markdownEditorExtensions, setMode } from '../src/index.ts'
import { modeCompartment, modeFacet } from '../src/state.ts'
import { inlineDecorations, makeState, stubProvider } from './helpers.ts'

describe('mode switching', () => {
  test('reconfiguration flips the mode and preserves the document', () => {
    const doc = '# Title\n\n**bold** [[Alpha]]'
    const state = makeState(doc, { selection: 0 })
    expect(getMode(state)).toBe('live')

    const toSource = state.update({
      effects: modeCompartment.reconfigure(modeFacet.of('source')),
    })
    expect(getMode(toSource.state)).toBe('source')
    expect(toSource.state.doc.toString()).toBe(doc)
    expect(toSource.state.selection.main.head).toBe(state.selection.main.head)

    const backToLive = toSource.state.update({
      effects: modeCompartment.reconfigure(modeFacet.of('live')),
    })
    expect(getMode(backToLive.state)).toBe('live')
  })

  test('source mode stops hiding, live mode resumes', () => {
    // Cursor parked on the last line so line 1 markup is hideable.
    const state = makeState('**bold**\n\nx', { selection: 11 })
    expect(inlineDecorations(state).some((deco) => deco.kind === 'hide')).toBe(true)

    const source = state.update({
      effects: modeCompartment.reconfigure(modeFacet.of('source')),
    }).state
    expect(inlineDecorations(source).some((deco) => deco.kind === 'hide')).toBe(false)

    const live = source.update({
      effects: modeCompartment.reconfigure(modeFacet.of('live')),
    }).state
    expect(inlineDecorations(live).some((deco) => deco.kind === 'hide')).toBe(true)
  })
})

describe('large-file guard', () => {
  /** Tiny threshold, so only the default-threshold test builds 600KB docs. */
  const THRESHOLD = 100
  const small = (doc: string) => makeState(doc, { overrides: { sourceModeThreshold: THRESHOLD } })

  /** Headless stand-in for an EditorView, counting dispatches for setMode. */
  function stubView(initial: EditorState): {
    view: EditorView
    current(): EditorState
    dispatches(): number
  } {
    let state = initial
    let dispatches = 0
    const view = {
      get state() {
        return state
      },
      dispatch(spec: TransactionSpec) {
        dispatches++
        state = state.update(spec).state
      },
    } as unknown as EditorView
    return { view, current: () => state, dispatches: () => dispatches }
  }

  test('exactly at the threshold is NOT forced (boundary is strict >)', () => {
    const state = small('a'.repeat(THRESHOLD))
    expect(modeForced(state)).toBeNull()
    expect(getMode(state)).toBe('live')
  })

  test('one byte over the threshold forces source', () => {
    const state = small('a'.repeat(THRESHOLD + 1))
    expect(modeForced(state)).toBe('large-file')
    expect(getMode(state)).toBe('source')
  })

  test('getMode reads source while forced even with mode "live" configured', () => {
    const state = makeState('a'.repeat(THRESHOLD + 1), {
      mode: 'live',
      overrides: { sourceModeThreshold: THRESHOLD },
    })
    expect(state.facet(modeFacet)).toBe('live')
    expect(getMode(state)).toBe('source')
  })

  test('setMode to the stored mode (live) is a silent no-op while forced', () => {
    // No dispatch because the stored mode is already live, not because live
    // is refused: the guard keeps the effective mode source either way.
    const { view, current, dispatches } = stubView(small('a'.repeat(THRESHOLD + 1)))
    setMode(view, 'live')
    expect(dispatches()).toBe(0)
    expect(getMode(current())).toBe('source')
    expect(modeForced(current())).toBe('large-file')
  })

  test('setMode to source while forced is recorded, so shrinking keeps source', () => {
    const { view, current } = stubView(small('a'.repeat(THRESHOLD + 1)))
    setMode(view, 'source')
    expect(current().facet(modeFacet)).toBe('source')
    view.dispatch({ changes: { from: 0, to: 20 } })
    expect(modeForced(current())).toBeNull()
    expect(getMode(current())).toBe('source')
  })

  test('switching to source and back to live while forced ends live once the doc shrinks', () => {
    const { view, current } = stubView(small('a'.repeat(THRESHOLD + 1)))
    setMode(view, 'source')
    setMode(view, 'live')
    expect(current().facet(modeFacet)).toBe('live')
    expect(getMode(current())).toBe('source')
    view.dispatch({ changes: { from: 0, to: 10 } })
    expect(modeForced(current())).toBeNull()
    expect(getMode(current())).toBe('live')
  })

  test('the force is dynamic: growing past flips to source, shrinking restores', () => {
    const state = small('a'.repeat(THRESHOLD - 10))
    expect(getMode(state)).toBe('live')

    const grown = state.update({ changes: { from: 0, insert: 'b'.repeat(20) } }).state
    expect(modeForced(grown)).toBe('large-file')
    expect(getMode(grown)).toBe('source')

    const shrunk = grown.update({ changes: { from: 0, to: 20 } }).state
    expect(modeForced(shrunk)).toBeNull()
    expect(getMode(shrunk)).toBe('live')
  })

  test('the default threshold is 600 000 bytes', () => {
    // EditorState.create directly: makeState eagerly parses the doc, which a
    // 600KB body does not need for a byte-size assertion.
    const make = (doc: string) =>
      EditorState.create({
        doc,
        extensions: markdownEditorExtensions({ provider: stubProvider() }),
      })
    expect(modeForced(make('a'.repeat(600_000)))).toBeNull()
    expect(modeForced(make('a'.repeat(600_001)))).toBe('large-file')
  })
})
