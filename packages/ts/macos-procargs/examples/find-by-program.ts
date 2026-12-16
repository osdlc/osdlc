/* oxlint-disable no-console -- an example prints what it read */
/**
 * Lists your running processes of one program, each with its exact arguments.
 *
 *     node examples/find-by-program.ts [name]
 *
 * `ps` says which processes there are, and `readProcArgs` says exactly how each was started.
 * The name is matched against the last part of the executable path and of the first
 * argument, so `node` finds `/opt/homebrew/bin/node`. Default `node`.
 */
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'

import { procArgsSupport, readProcArgs, type ProcArgs } from '@osdlc/macos-procargs'

const support = procArgsSupport()
if (!support.supported) {
  console.log(`cannot read here (${support.reason}): ${support.message}`)
} else {
  const name = process.argv[2] ?? 'node'
  const pids = execFileSync('ps', ['-ax', '-o', 'pid='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => pid > 0)

  const found: [number, ProcArgs][] = []
  let unread = 0
  for (const pid of pids) {
    const read = readProcArgs(pid)
    if (read === null) unread++
    else if (basename(read.executable) === name || basename(read.argv[0] ?? '') === name) {
      found.push([pid, read])
    }
  }

  console.log(`${pids.length} processes, ${unread} not readable (another user's, or gone)`)
  console.log(`${found.length} of yours run ${name}:`)
  for (const [pid, read] of found) {
    console.log(`  ${pid}  ${JSON.stringify(read.argv)}`)
  }
}
