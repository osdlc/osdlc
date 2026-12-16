/**
 * The one way repo-cleaner builds a git client, so no git call it makes can
 * wait on a prompt nobody will answer: an agent, CI, a sweep of 45
 * checkouts, or `clean` past its own question.
 */

import type { CommandRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'

/**
 * The environment every git call runs with, read against `env` (the
 * process's own by default):
 *
 * - `GIT_TERMINAL_PROMPT=0`: git fails where it would ask for a username or
 *   password on the terminal.
 * - `GCM_INTERACTIVE=never`: Git Credential Manager opens no prompt.
 * - `SSH_ASKPASS_REQUIRE=force` with `SSH_ASKPASS=false`: ssh (OpenSSH 8.4
 *   and later) asks the askpass program, which fails, rather than the
 *   terminal, for a key's passphrase, a password, or an unknown host key.
 *   This leaves `core.sshCommand` and `GIT_SSH_COMMAND` alone. With
 *   `SSH_ASKPASS` already set, which may be a script that answers, ssh is
 *   left as it is.
 *
 * `GIT_ASKPASS` and `core.askPass` are left alone too: a script there often
 * answers with a token, and replacing it would break that.
 */
export function noPromptEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...(env['SSH_ASKPASS'] === undefined
      ? { SSH_ASKPASS: 'false', SSH_ASKPASS_REQUIRE: 'force' }
      : {}),
  }
}

/** A git client in `cwd` on `runner` (the real git when absent), with {@link noPromptEnv}. */
export function gitClient(cwd: string, runner: CommandRunner | undefined): Git {
  return new Git(cwd, { runner, env: noPromptEnv() })
}
