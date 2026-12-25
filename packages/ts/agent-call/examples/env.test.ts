/**
 * Keeping variables away from the agent: `inheritEnv`, `unsetEnv` and
 * `BASELINE_ENV`, and a locked read-only call. Nothing here starts an agent CLI.
 */

import { describe, expect, test } from 'vitest'

import {
  adapterFor,
  BASELINE_ENV,
  callAgent,
  planCall,
  type AgentCallSpec,
} from '@osdlc/agent-call'

async function review() {
  const result = await callAgent(adapterFor('codex'), {
    prompt: 'Review the change.',
    inheritEnv: [...BASELINE_ENV, 'OPENAI_API_KEY'],
    unsetEnv: ['GH_TOKEN', 'GITHUB_TOKEN'],
  })
  return result
}

const judge: AgentCallSpec = {
  prompt: 'Does this change keep the documented behaviour? Answer yes or no.',
  permissions: {
    mode: 'read-only',
    locked: true,
    denyTools: ['Read(./.git/**)', 'Read(.env)', 'Read(.env.*)'],
  },
  inheritEnv: [...BASELINE_ENV, 'LC_*', 'ANTHROPIC_API_KEY'],
}

test('a locked call runs on claude and is refused elsewhere', () => {
  expect(planCall(adapterFor('claude'), judge).argv).toContain('--restricted')
  expect(() => planCall(adapterFor('codex'), judge)).toThrow('permissions.locked')
})

describe('environment control', () => {
  test('the baseline names what a CLI needs to start', () => {
    expect(BASELINE_ENV).toContain('PATH')
    expect(typeof review).toBe('function')
  })
})
