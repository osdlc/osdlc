/**
 * Several API keys for one agent: parse a list, try the keys in order, and
 * skip a key that was rejected or is out of credit. The agent here is a `node`
 * script, so no agent CLI is needed.
 */

import { expect, test } from 'vitest'

import {
  callAgent,
  callWithKeys,
  classifyFailure,
  customAdapter,
  KeyRing,
  parseKeyList,
  type AgentCallSpec,
  type FailureOutput,
  type KeyedCall,
  type RetireCause,
  type RetiredKey,
} from '@osdlc/agent-call'

/** Rejects the key `bad`, is out of credit on `spent`, and answers with any other key. */
const agent = {
  ...customAdapter({
    name: 'stub',
    binary: 'node',
    args: () => [
      '-e',
      `const key = process.env.EXAMPLE_API_KEY
       if (key === 'bad') { console.error('Invalid API key'); process.exit(1) }
       if (key === 'spent') { console.error('Credit balance is too low'); process.exit(1) }
       console.log('answered with ' + key)`,
    ],
  }),
  classifyFailure: (output: FailureOutput) => classifyFailure('claude', output),
}

test('parseKeyList splits a secret on commas and whitespace', () => {
  expect(parseKeyList('work-key, personal-key\n')).toEqual(['work-key', 'personal-key'])
  expect(parseKeyList(' only-key ')).toEqual(['only-key'])
  expect(parseKeyList(undefined)).toEqual([])
})

test('callWithKeys passes over a rejected key and one out of credit', async () => {
  const keys = parseKeyList('bad,spent,good')
  const ring = new KeyRing('EXAMPLE_API_KEY', keys)
  const spec: AgentCallSpec = { prompt: 'x' }

  const first: KeyedCall = await callWithKeys(ring, spec, (s) => callAgent(agent, s))
  expect(first.result?.text).toBe('answered with good')
  expect(first.position).toBe(3)
  const passedOver: RetiredKey[] = first.passedOver
  expect(passedOver).toEqual([
    { position: 1, cause: 'auth' },
    { position: 2, cause: 'quota' },
  ])

  // The ring remembers: the next call starts at the key that worked.
  const second = await callWithKeys(ring, spec, (s) => callAgent(agent, s))
  expect(second.position).toBe(3)
  expect(second.passedOver).toEqual([])
  const causes: RetireCause[] = ring.retired().map((k) => k.cause)
  expect(causes).toEqual(['auth', 'quota'])
})

test('a ring whose keys are all retired runs nothing', async () => {
  const ring = new KeyRing('EXAMPLE_API_KEY', ['bad'])
  const spec: AgentCallSpec = { prompt: 'x' }
  const first = await callWithKeys(ring, spec, (s) => callAgent(agent, s))
  expect(first.exhausted).toBe(true)
  expect(first.result?.error?.cause).toEqual({ kind: 'auth' })

  const second = await callWithKeys(ring, spec, (s) => callAgent(agent, s))
  expect(second).toEqual({ result: undefined, position: null, passedOver: [], exhausted: true })
})
