/**
 * Starts `terminal-host`'s `dev_server` example for a spec: a real shell behind
 * the crate's loopback HTTP/WebSocket adapter, on 127.0.0.1 and an OS-assigned
 * port. Specs reach it from a page served on another local port, which is why
 * the example adds CORS for local origins.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runChecked, spawnRunner } from '@osdlc/command-seam'

// The Cargo workspace of the Rust crates.
const CARGO_ROOT = fileURLToPath(new URL('../../../rust', import.meta.url))
const BUILD_TIMEOUT_MS = 600_000
const START_TIMEOUT_MS = 30_000

export interface DevServer {
  baseUrl: string
  token: string
  /** POST a control call the way the page's transport does. */
  call<T>(op: string, body?: unknown): Promise<T>
  stop(): Promise<void>
}

/** Where `buildDevServer` (the Playwright global setup) leaves the binary's path for the workers. */
export const DEV_SERVER_ENV = 'TERMINAL_DEV_SERVER_BIN'

/** Where cargo puts the example's binary, from the workspace's default target folder. */
const EXAMPLE_BIN = `${CARGO_ROOT}/target/debug/examples/dev_server`

/**
 * Build the workspace crate's example (cargo no-ops when it is current) and return its path.
 * Run once, by the global setup: specs run in parallel workers, and a worker that ran
 * `cargo build` itself could find the binary being replaced by another's.
 */
export function buildDevServer(): string {
  const cargo = spawnRunner('cargo')
  runChecked(
    cargo,
    ['build', '-p', 'terminal-host', '--features', 'http', '--example', 'dev_server'],
    {
      cwd: CARGO_ROOT,
      timeoutMs: BUILD_TIMEOUT_MS,
    },
  )
  return EXAMPLE_BIN
}

export async function startDevServer(): Promise<DevServer> {
  const binary = process.env[DEV_SERVER_ENV]
  if (!binary)
    throw new Error(`${DEV_SERVER_ENV} is not set: the Playwright global setup builds it`)
  // Long-lived process management: the command seam's runners buffer output
  // until the child exits, but a spec has to read the server's first line (its
  // port and token) while it keeps running, so this is a direct spawn. Stdin is
  // a pipe the server watches; closing it ends the server even if we are killed.
  const child: ChildProcess = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
  const line = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('dev_server printed no port in time')),
      START_TIMEOUT_MS,
    )
    let buffered = ''
    child.stdout!.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      const end = buffered.indexOf('\n')
      if (end >= 0) {
        clearTimeout(timer)
        resolve(buffered.slice(0, end))
      }
    })
    child.once('exit', (code) =>
      reject(new Error(`dev_server exited with ${code} before it was ready`)),
    )
  })
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    baseUrl,
    token,
    async call<T>(op: string, body?: unknown): Promise<T> {
      const res = await fetch(`${baseUrl}/api/terminal/${op}`, {
        method: 'POST',
        headers: { 'x-terminal-token': token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (!res.ok) throw new Error(`${op}: ${res.status} ${await res.text()}`)
      return res.status === 204 ? (undefined as T) : ((await res.json()) as T)
    },
    async stop() {
      child.stdin!.end()
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 5000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
        if (child.exitCode !== null) resolve()
      })
    },
  }
}

/** A shell with a plain prompt, so output is easy to match. */
export async function spawnShell(server: DevServer): Promise<string> {
  const info = await server.call<{ id: string }>('spawn', {
    command: '/bin/sh',
    args: ['-i'],
    env: { PS1: '$ ', ENV: '' },
    cols: 100,
    rows: 30,
  })
  return info.id
}
