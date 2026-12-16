import { describe, expect, test } from 'vitest'

import { noPromptEnv } from '../src/git-client.ts'

describe('noPromptEnv', () => {
  test('turns off git, Git Credential Manager and ssh prompts', () => {
    expect(noPromptEnv({})).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      SSH_ASKPASS: 'false',
      SSH_ASKPASS_REQUIRE: 'force',
    })
  })

  test('leaves ssh alone when SSH_ASKPASS is set, as it may be a script that answers', () => {
    expect(noPromptEnv({ SSH_ASKPASS: '/usr/local/bin/give-passphrase' })).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
    })
  })
})
