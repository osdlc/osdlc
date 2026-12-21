/* oxlint-disable no-console -- an example prints what it read */
/**
 * Starts a process with arguments that `ps` cannot print apart, then shows what `ps` prints
 * and what `readProcArgs` returns for it.
 *
 *     node examples/ps-versus-exact.ts
 */
import { execFileSync, spawn } from 'node:child_process'

import { procArgsSupport, readProcArgs } from '@osdlc/macos-procargs'

const support = procArgsSupport()
if (!support.supported) {
  console.log(`cannot read here (${support.reason}): ${support.message}`)
} else {
  // A prompt of several words, an empty argument, and a value that looks like two arguments.
  const args = ['--prompt', 'fix the  login bug', '', '--name=My App --verbose']
  // The child says it is running once its script starts; `spawn` alone fires before that.
  const child = spawn(
    process.execPath,
    // `--` ends Node's own options: Node 26 reads a `--prompt` after `-e` as one of them.
    ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)", '--', ...args],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { GREETING: 'hello world', PATHS: '/a b:/c' } },
  )
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once('data', () => resolve())
    child.once('exit', (code, signal) =>
      reject(new Error(`the child exited before it was read (code ${code}, signal ${signal})`)),
    )
  })
  const pid = child.pid!

  const joined = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' })
  const exact = readProcArgs(pid)
  child.kill()

  console.log('ps prints one line:')
  console.log(`  ${joined.trim()}`)
  console.log(`readProcArgs returns ${exact?.argv.length} arguments:`)
  for (const arg of exact?.argv ?? []) console.log(`  ${JSON.stringify(arg)}`)
  console.log('and the environment the process started with:')
  console.log(`  ${JSON.stringify(exact?.env)}`)
}
