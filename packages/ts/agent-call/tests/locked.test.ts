import { describe, expect, test } from 'vitest'

import { customAdapter } from '../src/adapters/custom.js'
import { claudeAdapter } from '../src/adapters/claude.js'
import type { AgentAdapter } from '../src/adapters/types.js'
import { callAgent, planCall } from '../src/run.js'
import type { AgentCallSpec } from '../src/spec.js'

// What each built-in adapter does with a locked spec, and which fields it
// refuses, is in the conformance suite (plan.json). These are the cases the
// suite cannot hold.

const locked: AgentCallSpec = {
  prompt: 'Judge this.',
  permissions: { mode: 'read-only', locked: true },
}

describe('permissions.locked', () => {
  test('an adapter that ignores the field is refused before anything starts', async () => {
    let args = 0
    const inner = customAdapter({
      name: 'unaware',
      binary: '/bin/sh',
      args: () => (args++, ['-c', 'exit 0']),
    })
    const unaware: AgentAdapter = {
      ...inner,
      plan: (spec) => ({ ...inner.plan({ prompt: spec.prompt }), spec }),
    }
    const refusal = /^unaware: permissions\.locked is not supported/
    expect(() => planCall(unaware, locked)).toThrow(refusal)
    let started = false
    await expect(callAgent(unaware, locked, { onSpawn: () => (started = true) })).rejects.toThrow(
      refusal,
    )
    expect(started).toBe(false)
    expect(args).toBe(2)
    expect((await callAgent(unaware, { prompt: 'x' })).ok).toBe(true)
  })

  test('an untyped value that is not false asks for the lock', () => {
    const plan = (value: unknown) =>
      planCall(claudeAdapter(), {
        prompt: 'x',
        permissions: { mode: 'read-only', locked: value as boolean },
      }).argv.includes('--restricted')
    expect(['yes', 1, 'false', 0].map(plan)).toEqual([true, true, true, true])
    expect([false, undefined, null].map(plan)).toEqual([false, false, false])
  })
})
