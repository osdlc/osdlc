#!/usr/bin/env node
// The `story-shots` command, in four modes: the screenshot baseline check, the
// baseline update (`--update`), the accessibility check (`--a11y`) and the
// keyboard walk (`--walk`). It runs the package's runner script,
// dist/runner/story-shots.sh, with bash, passing every argument through.
// Requires the built dist/ (`pnpm run build`).
//
// One run at a time per machine: each starts a container full of browsers, and
// two at once overload the Docker engine and crash pages. A lock file makes a
// second run wait (D-10). STORY_SHOTS_LOCK names another file, or `off`.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { claimLock, holderGone, processIdentity, releaseLock } from '@osdlc/file-lock'

const RETRY_MS = 2000
// A second signal this long after the first gives up on stopping the container.
// Sooner, it may be the first one again, passed on by a package manager.
const GIVE_UP_MS = 1500

const script = fileURLToPath(new URL('../dist/runner/story-shots.sh', import.meta.url))
const args = process.argv.slice(2)

const noBash = (error) => {
  console.error(`story-shots: could not run bash: ${error.message}`)
  return 127
}

/** Takes the lock, waiting for as long as another run holds it. Returns its token. */
async function takeLock(path) {
  const me = {
    pid: process.pid,
    startedAt: processIdentity(process.pid),
    dir: resolve(args[0] ?? '.'),
  }
  // The start time tells the holder from a later process that got its pid.
  const isStale = holderGone(({ pid, startedAt }) =>
    typeof pid === 'number' ? [{ pid, startedAt: startedAt ?? undefined }] : [],
  )
  for (let told = false; ;) {
    // Readable by every user, so another user's run can wait for this one.
    const claim = claimLock(path, me, { isStale, mode: 0o644 })
    if (claim.ok) return claim.token
    // No holder: the lock changed hands during the claim, so just try again.
    if (claim.holder && !told) {
      const holder = claim.holder.content
      const whom = holder ? `${holder.dir} (pid ${holder.pid})` : `the holder of ${path}`
      console.error(`story-shots: waiting for ${whom} to finish`)
      told = true
    }
    await sleep(RETRY_MS)
  }
}

/**
 * Runs the script. Resolves once its container is gone, or a second signal
 * gives up on it, to its exit code, or to the signal that interrupted it.
 */
function runScript() {
  return new Promise((done) => {
    const container = `story-shots-${process.pid}-${randomBytes(4).toString('hex')}`
    // stdio is inherited: the script streams Docker's and Playwright's output live.
    const child = spawn('bash', [script, ...args], {
      stdio: 'inherit',
      env: { ...process.env, STORY_SHOTS_CONTAINER: container },
    })
    // The container ignores a signal passed on to it and would run to the end
    // on its own, so stop it by name. Repeat, since it may not have started yet.
    // The script ends when its container does.
    let signalled
    let signalledAt
    let stopping
    let killing = false
    const stop = () => {
      child.kill('SIGTERM')
      // One at a time: a stuck engine must not collect them.
      if (killing) return
      killing = true
      const kill = spawn('docker', ['kill', container], {
        stdio: 'ignore',
        timeout: 10_000,
        killSignal: 'SIGKILL',
      })
      for (const event of ['error', 'exit']) kill.on(event, () => (killing = false))
    }
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, () => {
        if (!signalled) {
          signalled = signal
          signalledAt = performance.now()
          console.error('story-shots: stopping the container; interrupt again to leave it')
          stop()
          stopping = setInterval(stop, 1000)
        } else if (performance.now() - signalledAt > GIVE_UP_MS) {
          console.error(
            `story-shots: the container may still be running; stop it with \`docker kill ${container}\``,
          )
          // The script's `docker run` too, which would hold our output open.
          spawnSync('pkill', ['-KILL', '-P', String(child.pid)])
          child.kill('SIGKILL')
        }
      })
    const finish = (code) => {
      clearInterval(stopping)
      done(signalled ?? code)
    }
    child.on('error', (error) => finish(noBash(error)))
    child.on('exit', (code) => finish(code ?? 1))
  })
}

/**
 * Ends the command. An interrupted one dies of its signal, not with an exit
 * code: a shell loop around the command stops on Ctrl-C only then.
 */
async function end(result) {
  if (typeof result === 'number') process.exit(result)
  process.removeAllListeners(result)
  process.kill(process.pid, result)
  // The signal ends the process here.
  await sleep(RETRY_MS)
  process.exit(1)
}

// A bad argument, a missing build or a stopped Docker is reported now, not
// after waiting for another run.
const preflight = spawnSync('bash', [script, ...args], {
  stdio: 'inherit',
  env: { ...process.env, STORY_SHOTS_PREFLIGHT: '1' },
})
if (preflight.error) process.exit(noBash(preflight.error))
if (preflight.status !== 0) process.exit(preflight.status ?? 1)

if (process.env.STORY_SHOTS_LOCK === 'off') await end(await runScript())

const lock = resolve(process.env.STORY_SHOTS_LOCK || join(tmpdir(), 'story-shots.lock'))
let token
try {
  token = await takeLock(lock)
} catch (error) {
  console.error(
    `story-shots: could not take the lock ${lock}: ${error.message}\n` +
      'story-shots: remove that file if no run is using it, or set STORY_SHOTS_LOCK to another path',
  )
  process.exit(1)
}
const result = await runScript()
releaseLock(lock, token)
await end(result)
