import { describe, expect, test } from 'vitest'

import { jsonDraftOf, jsonDraftRead, jsonDraftStale } from '../../app/utils/jsonDraft'

describe('jsonDraft', () => {
  test('a draft starts as the value indented by two spaces', () => {
    const draft = jsonDraftOf({ from: 'a friend', tried: true })
    expect(draft.text).toBe('{\n  "from": "a friend",\n  "tried": true\n}')
    expect(draft.error).toBeUndefined()
    expect(draft.from).toBe('{"from":"a friend","tried":true}')
  })

  test('text that parses gives its value', () => {
    const start = jsonDraftOf({ from: 'a friend' })
    const read = jsonDraftRead('{ "from": "a cousin" }', start)
    expect(read).toEqual({
      ok: true,
      value: { from: 'a cousin' },
      // The text as typed, over the value it gives.
      draft: { text: '{ "from": "a cousin" }', from: '{"from":"a cousin"}' },
    })
  })

  test('text that does not parse keeps the draft and its message', () => {
    const start = jsonDraftOf({ from: 'a friend' })
    const read = jsonDraftRead('{ "from": ', start)
    expect(read.ok).toBe(false)
    expect(read.draft.text).toBe('{ "from": ')
    expect(read.draft.from).toBe(start.from)
    let message = ''
    try {
      JSON.parse('{ "from": ')
    } catch (error) {
      message = (error as Error).message
    }
    expect(read.draft.error).toBe(message)
    expect(message).not.toBe('')

    // Typed on until it parses, the message goes.
    const fixed = jsonDraftRead('{ "from": "a cousin" }', read.draft)
    expect(fixed.ok).toBe(true)
    expect(fixed.draft.error).toBeUndefined()
  })

  test('a value changed from outside ends the draft', () => {
    const value = { from: 'a friend' }
    const typing = jsonDraftRead('{ "from": ', jsonDraftOf(value)).draft
    // The same value, or an equal one, is not a change.
    expect(jsonDraftStale(typing, value)).toBe(false)
    expect(jsonDraftStale(typing, { from: 'a friend' })).toBe(false)
    expect(jsonDraftStale(typing, { from: 'a neighbour' })).toBe(true)
    expect(jsonDraftStale(typing, undefined)).toBe(true)

    // After a write, the value written is the draft's own.
    const written = jsonDraftRead('[1, 2]', typing)
    expect(jsonDraftStale(written.draft, [1, 2])).toBe(false)
    expect(jsonDraftStale(written.draft, value)).toBe(true)
  })
})
