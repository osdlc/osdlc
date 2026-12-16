/* oxlint-disable no-console -- an example prints what it read */
/**
 * Prints how one process was started.
 *
 *     node examples/read-pid.ts [pid]
 *
 * With no pid it reads itself. It prints the names of the environment variables and not
 * their values, since a value is often a secret.
 */
import { procArgsSupport, readProcArgs } from '@osdlc/macos-procargs'

const support = procArgsSupport()
if (!support.supported) {
  console.log(`cannot read here (${support.reason}): ${support.message}`)
} else {
  const pid = process.argv[2] === undefined ? process.pid : Number(process.argv[2])
  const read = readProcArgs(pid)
  if (read === null) {
    console.log(`pid ${pid}: not known (it has gone, is another user's, or is not a pid)`)
  } else {
    console.log(`pid         ${pid}`)
    console.log(`executable  ${read.executable}`)
    for (const [i, arg] of read.argv.entries()) {
      console.log(`argv[${i}]     ${JSON.stringify(arg)}`)
    }
    if (read.env === null) {
      console.log('environment left out by the kernel')
    } else {
      const names = Object.keys(read.env)
      const more = names.length > 5 ? ', ...' : ''
      console.log(`environment ${names.length} variables: ${names.slice(0, 5).join(', ')}${more}`)
    }
  }
}
