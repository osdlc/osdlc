/**
 * `sessionIdFromArgv` reads back what the adapters and the interactive builders write, and
 * what the harness reference corpus states about each CLI's session flags.
 */
import { describe, expect, test } from 'vitest'

import { fact } from '../../harness-knowledge/src/index.js'

import {
  adapterFor,
  claudeResumeArgv,
  interactiveArgv,
  sessionIdFromArgv,
  type AgentCallSpec,
  type AgentName,
} from '../src/index.js'

const ID = '0b9f6c1e-2a4d-4c8e-9f3a-7d5e1b2c3a4f'
const planned = (tool: string, spec: Partial<AgentCallSpec>): string[] =>
  adapterFor(tool as AgentName).plan({ prompt: 'x', ...spec }).argv

describe('sessionIdFromArgv', () => {
  test.each(['claude', 'codex', 'cursor', 'opencode', 'pi'])(
    'reads back the id %s resumes with',
    (tool) => {
      expect(sessionIdFromArgv(tool, planned(tool, { session: { resume: ID } }))).toBe(ID)
    },
  )

  test.each(['claude', 'cursor', 'pi'])('reads back the id %s is opened with', (tool) => {
    const argv = planned(tool, { session: { id: ID } })
    expect(argv).toContain(ID)
    expect(sessionIdFromArgv(tool, argv)).toBe(ID)
  })

  test('reads back the interactive command lines', () => {
    const launch = interactiveArgv('claude', {
      binary: 'claude',
      prompt: 'do it',
      claude: { conversationId: ID },
    })
    expect(sessionIdFromArgv('claude', launch)).toBe(ID)
    expect(sessionIdFromArgv('claude', ['claude', ...claudeResumeArgv(ID)])).toBe(ID)
  })

  test.each([
    ['claude', 'claude-code'],
    ['opencode', 'opencode'],
    ['pi', 'pi'],
  ])('reads the flag the corpus says assigns an id for %s', (tool, harness) => {
    const assign = fact(harness, 'cli/session-id')?.['assign_argv'] as string[]
    const argv = [tool, ...assign.map((word) => (/^[{<]id[}>]$/.test(word) ? ID : word))]
    expect(argv).toContain(ID)
    expect(sessionIdFromArgv(tool, argv)).toBe(ID)
  })

  test('the forms a person types', () => {
    expect(sessionIdFromArgv('claude', ['claude', '--model', 'x', '-r', ID, 'go on'])).toBe(ID)
    expect(sessionIdFromArgv('codex', ['codex', 'resume', ID])).toBe(ID)
    expect(sessionIdFromArgv('codex', ['codex', '-m', 'x', 'resume', ID, 'go on'])).toBe(ID)
    expect(sessionIdFromArgv('cursor', ['agent', '--resume', 'chat_1'])).toBe('chat_1')
    expect(sessionIdFromArgv('opencode', ['opencode', '-s', 'ses_1'])).toBe('ses_1')
    expect(sessionIdFromArgv('pi', ['pi', '--session', 'work-1'])).toBe('work-1')
    // A later flag is read when an earlier one carries no id.
    expect(sessionIdFromArgv('claude', ['claude', '-r', '--session-id', ID])).toBe(ID)
  })

  test('null when the line names no session, or what follows the flag is not an id', () => {
    expect(sessionIdFromArgv('claude', ['claude'])).toBeNull()
    // --resume with no id opens a picker; a name is not the id.
    expect(sessionIdFromArgv('claude', ['claude', '--resume', '--model', 'x'])).toBeNull()
    expect(sessionIdFromArgv('claude', ['claude', '--resume', 'fix-the-build'])).toBeNull()
    expect(sessionIdFromArgv('codex', ['codex', 'resume', '--last'])).toBeNull()
    expect(sessionIdFromArgv('codex', ['codex', 'exec', ID])).toBeNull()
    expect(sessionIdFromArgv('pi', ['pi', '--session', './sessions/a.jsonl'])).toBeNull()
    expect(sessionIdFromArgv('pi', ['pi', '--session', 'chat.jsonl'])).toBeNull()
    // The program's own name is not a subcommand.
    expect(sessionIdFromArgv('codex', ['resume', ID])).toBeNull()
    expect(sessionIdFromArgv('antigravity', ['agy', '--resume', ID])).toBeNull()
  })

  test('null for a tool named like an inherited property', () => {
    for (const tool of ['constructor', 'toString', '__proto__']) {
      expect(sessionIdFromArgv(tool, [tool, '--resume', ID])).toBeNull()
    }
  })

  test('null for a fork: the id on the line is the parent session', () => {
    expect(sessionIdFromArgv('claude', ['claude', '--resume', ID, '--fork-session'])).toBeNull()
    expect(sessionIdFromArgv('opencode', ['opencode', '--session', 'ses_1', '--fork'])).toBeNull()
    expect(sessionIdFromArgv('codex', ['codex', 'fork', ID])).toBeNull()
    expect(sessionIdFromArgv('pi', ['pi', '--fork', 'work-1'])).toBeNull()
  })
})
