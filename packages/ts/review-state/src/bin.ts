/**
 * The `review-state` command: runs {@link main} on the process's own arguments and streams.
 * `bin/review-state.js` imports the built copy of this file.
 */
import { main } from './cli.ts'

process.exitCode = main(process.argv.slice(2), {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
  cwd: process.cwd(),
  name: 'review-state',
})
