/**
 * Runs the fake GitHub API as a process of its own, so a gh run that blocks
 * its caller (the synchronous `Gh` client, the Rust crate's tests) still gets
 * an answer.
 *
 *   node serve.ts <dir>
 *
 * It makes a certificate for 127.0.0.1 in `<dir>` with `openssl`, starts the
 * fake on a free port, and then writes `<dir>/ready.json`:
 * `{ "host": "127.0.0.1:<port>", "certFile": "<dir>/cert.pem" }`. Give gh the
 * certificate through `SSL_CERT_FILE`. It runs until it is stopped.
 *
 * Node runs it from source (its type stripping), so it uses erasable syntax
 * only.
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { spawnRunner } from '@osdlc/command-seam'

import { startFakeGithub } from './fake-github.ts'

const dir = process.argv[2]
if (dir === undefined) {
  process.stderr.write('usage: node serve.ts <dir>\n')
  process.exit(2)
}

const certFile = join(dir, 'cert.pem')
const keyFile = join(dir, 'key.pem')
const openssl = spawnRunner('openssl', { absolutePathOnly: true })
const made = openssl.run(
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyFile,
    '-out',
    certFile,
    '-days',
    '2',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1,DNS:localhost',
  ],
  { cwd: dir, timeoutMs: 60_000 },
)
if (made.exitCode !== 0) {
  process.stderr.write(`openssl could not make a certificate: ${made.stderr || made.error || ''}\n`)
  process.exit(1)
}

const fake = await startFakeGithub({
  key: readFileSync(keyFile, 'utf8'),
  cert: readFileSync(certFile, 'utf8'),
})
// Written whole and then renamed, so a reader never sees half of it.
const ready = join(dir, 'ready.json')
writeFileSync(`${ready}.tmp`, JSON.stringify({ host: fake.host, certFile }))
renameSync(`${ready}.tmp`, ready)

const stop = () => {
  void fake.close().then(() => process.exit(0))
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
