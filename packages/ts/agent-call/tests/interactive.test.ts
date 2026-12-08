import { describe, expect, test } from 'vitest'

import { claudeResumeArgv, claudeSessionArgv, interactiveArgv } from '../src/index.js'

describe('claudeSessionArgv allowedTools', () => {
  test('one comma-joined --allowedTools value, before the system prompt', () => {
    expect(
      claudeSessionArgv({ allowedTools: ['Read', 'Bash(git add *)'], appendSystemPrompt: 'pin' }),
    ).toEqual(['--allowedTools', 'Read,Bash(git add *)', '--append-system-prompt', 'pin'])
  })

  test('no allowed tools, or an empty list, adds no flag', () => {
    expect(claudeSessionArgv({})).toEqual([])
    expect(claudeSessionArgv({ allowedTools: [] })).toEqual([])
  })

  test('a resume passes the allowed tools again: claude does not keep them with the session', () => {
    expect(claudeResumeArgv('abc', { allowedTools: ['Bash'] })).toEqual([
      '--resume=abc',
      '--allowedTools',
      'Bash',
    ])
  })

  test('an interactive launch keeps the first message behind --, so the variadic flag cannot take it', () => {
    const argv = interactiveArgv('claude', {
      binary: 'claude',
      prompt: 'do it',
      claude: { allowedTools: ['Read'] },
    })
    const at = argv.indexOf('--allowedTools')
    expect(argv.slice(at, at + 2)).toEqual(['--allowedTools', 'Read'])
    expect(argv.slice(-2)).toEqual(['--', 'do it'])
  })
})
