/** How the checks run other programs, through @osdlc/command-seam. */

import { spawn } from 'node:child_process'

import { failureText, spawnRunner, streamRunner, type EnvOverrides } from '@osdlc/command-seam'

/** A failed command, with what it wrote. */
export class RunFailed extends Error {
  readonly stdout: string
  constructor(message: string, stdout: string) {
    super(message)
    this.name = 'RunFailed'
    this.stdout = stdout
  }
}

/**
 * Runs `command` and returns its stdout. A non-zero exit throws
 * {@link RunFailed}: the message starts with the command line, then what it
 * wrote to stderr and stdout, or its exit code when it wrote nothing.
 */
export function capture(command: string, argv: string[], cwd: string, env?: EnvOverrides): string {
  const r = spawnRunner(command).run(argv, { cwd, env })
  if (r.exitCode === 0 && r.neverExited !== true) return r.stdout
  throw new RunFailed(
    `${[command, ...argv].join(' ')} failed: ${failureText(r, { both: true }) || `exit ${r.exitCode}`}`,
    r.stdout,
  )
}

/**
 * Runs `command` with the output shown as it runs, and returns the result's
 * exit code: the child's, or 1 when it never reported one.
 */
export function stream(command: string, argv: string[], cwd: string, env?: EnvOverrides): number {
  return streamRunner(command).run(argv, { cwd, env }).exitCode
}

/**
 * Runs `command` with the output shown as it runs, and also returns what it
 * wrote to stderr. The exit code is 1 when the child never reported one.
 */
export function tee(
  command: string,
  argv: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(command, argv, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['inherit', 'inherit', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      stderr += text
      process.stderr.write(text)
    })
    child.on('error', (e) => done({ exitCode: 1, stderr: `${stderr}${e.message}` }))
    child.on('close', (code) => done({ exitCode: code ?? 1, stderr }))
  })
}
