/**
 * The exit codes every command shares, with their meanings. One list, read by
 * `defineCommand` to check a command's `exits` and by help to show them.
 */

import { EXIT } from '../exit.ts'
import { EXIT_FAILURE } from '../failure.ts'

/**
 * One exit code and its meaning.
 * @experimental
 */
export interface HelpExit {
  code: number
  meaning: string
}

/**
 * The exit codes every app has, in order. A command's `exits` entry for one of
 * these codes replaces its meaning in that command's help.
 * @experimental
 */
export const UNIVERSAL_EXITS: readonly HelpExit[] = [
  { code: EXIT.ok, meaning: 'the command did what it was asked' },
  { code: EXIT.error, meaning: 'a well-formed command failed against the state it found' },
  { code: EXIT.usage, meaning: 'the command cannot run as typed; fix the command line' },
  { code: EXIT_FAILURE.missingTool, meaning: 'a program the run needs is not installed' },
  {
    code: EXIT_FAILURE.service,
    meaning: 'a service refused the caller or gave an unusable answer',
  },
  { code: EXIT_FAILURE.repository, meaning: 'there is no repository or remote to work on' },
  { code: EXIT_FAILURE.unreachable, meaning: 'a service could not be reached; try again later' },
]
