#!/usr/bin/env node
import { EXIT_AGENT_ERROR } from './errors.js'
import { main } from './main.js'

// Aborting stops the agent. It has its own process group, so nothing else does: not the end of this
// process, and not a closed terminal, which is why SIGHUP is here too.
const abort = new AbortController()
let interrupted = false
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    interrupted = true
    abort.abort()
  })
}

// A write fails when the terminal or the pipe's reader is gone (EIO, EPIPE). A signal often comes
// with that, and then the exit code stays the signal's. Otherwise the run is a failure.
let writeFailed = false
const onWriteError = (err: unknown): void => {
  if (interrupted || writeFailed) return
  writeFailed = true
  process.exitCode = EXIT_AGENT_ERROR
  abort.abort()
  stderr(`agent-call: cannot write the output: ${(err as Error).message}\n`)
}
const writer = (stream: NodeJS.WriteStream): ((text: string) => void) => {
  stream.on('error', onWriteError)
  return (text) => {
    try {
      stream.write(text)
    } catch (err) {
      onWriteError(err)
    }
  }
}
const stdout = writer(process.stdout)
const stderr = writer(process.stderr)

const code = await main(process.argv.slice(2), {
  stdout,
  stderr,
  cwd: process.cwd(),
  signal: abort.signal,
})
process.exitCode = writeFailed ? EXIT_AGENT_ERROR : code
