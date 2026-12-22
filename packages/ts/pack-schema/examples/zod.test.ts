// Build a zod schema for a kind, and change how it words its failures.
import { expect, test } from 'vitest'
import { loadPack, mustCompile } from '@osdlc/pack-schema'
import {
  emitZod,
  type MessageHelpers,
  type PropOverlay,
  type RuleCheck,
  type ZodMessages,
  type ZodOptions,
  type ZodSpecIssue,
} from '@osdlc/pack-schema/zod'
import { writeNotesPack } from './notes.ts'

const ir = mustCompile(loadPack(writeNotesPack()).packs)
const note = { type: 'note', id: 'N-0001' }

test('emitZod builds a zod object for a kind', () => {
  const schema = emitZod(ir, 'notes.note')
  expect(schema.safeParse(note).success).toBe(true)
  expect(schema.safeParse({ ...note, id: 'x' }).success).toBe(false)
})

test('options change the wording, a prop or a rule', () => {
  const messages: ZodMessages = {
    requiredWhen: (_failure, _value, helpers: MessageHelpers) =>
      `closed notes need a date${helpers.pattern({ type: 'string' }) ?? ''}`,
  }
  const props: Record<string, PropOverlay> = { id: (base) => base }
  const rules: Record<string, RuleCheck> = {}
  const options: ZodOptions = { messages, props, rules, foreign: 'reject' }
  const result = emitZod(ir, 'notes.note', options).safeParse({ ...note, state: 'closed' })
  const issue: ZodSpecIssue | undefined = result.error?.issues[0]
  expect(issue?.message).toBe('closed notes need a date')
})
